/**
 * NEW-11 and UI-14: a model maps a project's folders into features, from their
 * names and the README's headings. Every answer comes from a stand-in executable: no model is called.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { main } from "../src/cli/main.ts";
import { resolveProject } from "../src/cli/project.ts";
import { PickResponseSchema, pickRequest, readmeHeadings } from "../src/model/pick.ts";
import { pickFolders, planDocuments } from "../src/pipeline/index.ts";
import { featuresFrom } from "../src/pipeline/pick.ts";
import { buildSpecSet } from "../src/documents/index.ts";
import { getRun, listRuns } from "../src/runs/index.ts";
import { API } from "../src/server/shared/api.ts";
import { ApiErrorSchema, PickFoldersResponseSchema } from "../src/server/shared/model.ts";
import { FakeClaude } from "./fake-claude.ts";
import { testApp } from "./server/helpers.ts";
import { git, repository, run, tree } from "./temp.ts";

const FILES = {
  "README.md": "# Shop\n\nSECRET_IN_CONTENT\n\n## Paying with sk-ant-api03-PLACEHOLDER\n\n```sh\n# SECRET_IN_CONTENT\n```\n".replace("PLACEHOLDER", "c4n4ry".repeat(8)),
  "src/cart/cart.ts": "export const SECRET_IN_CONTENT = 1;\n",
  "src/cart/total.ts": "export const total = 2;\n",
  "src/checkout/pay.ts": "export const pay = 3;\n",
  "vendor/lib/lib.js": "module.exports = 4;\n",
  "private/keys.ts": "export const k = 5;\n",
};
/** Numbers follow the plan: 1 the top, 2 src/cart, 3 src/checkout, 4 vendor/lib (private/ is excluded). */
const ANSWER = {
  about: "A web shop.",
  features: [
    { name: "Checkout", scope: "Paying for a cart.", folders: [3, 99], reason: "payment" },
    { name: "Cart", scope: "What is in the cart and its total.", folders: [2, 3], reason: "cart totals" },
  ],
  leftOut: "Vendored code and the readme.",
};

async function shop(): Promise<string> {
  const dir = repository(FILES);
  assert.equal((await run(dir, "init", "--no-connect")).code, 0);
  const { readFileSync, writeFileSync } = await import("node:fs");
  const toml = `${dir}/.speckeeper/project.toml`;
  writeFileSync(toml, readFileSync(toml, "utf8").replace(/exclude = \[/, 'exclude = [\n  "private/**",'));
  git(dir, "add", "-A");
  return dir;
}
const specs = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([p]) => !p.startsWith(".speckeeper/local/")));

test("NEW-11: one request to opus holds names and README headings and nothing else; its map comes back checked", async () => {
  const dir = await shop();
  const before = specs(dir);
  const fake = new FakeClaude({ output: ANSWER });
  const project = await resolveProject(dir);

  const report = await pickFolders(
    project,
    { env: fake.env, readme: true },
    {
      approve: async ({ folders, files, headings, preview }) => {
        assert.deepEqual([folders, files, fake.calls.length], [4, 5, 0]);
        assert.deepEqual(headings, ["# Shop", "## Paying with [redacted]"], "what is shown is what is sent");
        assert.deepEqual(preview.items.map((i) => [i.path, i.redactions]), [["headings of README.md", 1]]);
        return true;
      },
    },
  );
  assert.deepEqual([report.outcome, report.about, report.leftOut], ["picked", "A web shop.", "Vendored code and the readme."]);
  assert.deepEqual(report.picks, [{ key: "src/cart/**", reason: "cart totals" }, { key: "src/checkout/**", reason: "payment" }], "in the plan's order, without the number that was not in the list");
  assert.deepEqual(report.features, [
    { name: "Checkout", scope: "Paying for a cart.", reason: "payment", keys: ["src/checkout/**"], paths: ["src/checkout/**"] },
    { name: "Cart", scope: "What is in the cart and its total.", reason: "cart totals", keys: ["src/cart/**"], paths: ["src/cart/**"] },
  ], "a folder two features name stays with the first");
  assert.deepEqual(report.omitted, [{ key: "*", reason: null }, { key: "vendor/lib/**", reason: "code the project did not write" }]);

  assert.equal(fake.calls.length, 1);
  const { argv, stdin } = fake.calls[0]!;
  assert.equal(argv[argv.indexOf("--model") + 1], "opus");
  assert.match(stdin, /2\. src\/cart\/ \(2 files\): cart\.ts, total\.ts/);
  assert.match(stdin, /# Shop\n## Paying with \[redacted\]\n</);
  assert.doesNotMatch(stdin, /SECRET_IN_CONTENT|c4n4ry|private|keys\.ts/, "no other contents, and no name that is excluded");
  assert.equal(stdin.includes(dir), false);

  const record = (await getRun(project, report.runId))!;
  assert.deepEqual([record.command, record.args, record.outcome, record.preview!.approval, record.usage!.costUsd], ["document", ["--pick"], "succeeded", "approved", 0.0123]);
  assert.match(record.outcomeReason!, /mapped 2 features from 2 of 4 folders; nothing was written/);
  assert.deepEqual(specs(dir), before);
});

test("NEW-11: nothing is sent without approval, and a model that cannot answer gives no map", async () => {
  const dir = await shop();
  const project = await resolveProject(dir);
  const fake = new FakeClaude({ output: ANSWER });
  for (const hooks of [{}, { approve: async () => false }]) assert.equal((await pickFolders(project, { env: fake.env }, hooks)).outcome, "declined");
  assert.deepEqual([fake.calls.length, fake.authChecks], [0, 0]);

  // A caller that did not say that headings go does not send them.
  let shown: readonly string[] = ["not asked"];
  await pickFolders(project, { env: fake.env }, { approve: async ({ headings, preview }) => ((shown = [...headings, ...preview.items.map((i) => i.path)]), true) });
  assert.deepEqual(shown, []);
  assert.doesNotMatch(fake.calls[0]!.stdin, /Paying with|<readme-headings/);

  const out = new FakeClaude({ auth: { loggedIn: false, authMethod: "none" } });
  const refused = await pickFolders(project, { env: out.env }, { approve: async () => true });
  assert.deepEqual([refused.outcome, refused.features, refused.picks, out.calls.length], ["not-analyzed", [], [], 0]);
  assert.match(refused.reason!, /claude auth login/);

  const stop = new AbortController();
  const hanging = new FakeClaude({ hang: true });
  const waiting = pickFolders(project, { env: hanging.env, signal: stop.signal }, { approve: async () => true });
  for (let i = 0; i < 200 && hanging.calls.length === 0; i += 1) await new Promise((r) => setTimeout(r, 25));
  stop.abort();
  assert.equal((await waiting).outcome, "cancelled");
});

test("NEW-11: document --pick asks about the names and headings, shows the features, then asks about their files", async () => {
  const dir = await shop();
  const fake = new FakeClaude({ output: ANSWER });
  const saved = { HOME: process.env["HOME"], PATH: process.env["PATH"] };
  Object.assign(process.env, { HOME: fake.env["HOME"], PATH: fake.env["PATH"] });
  try {
    let err = "";
    const asked: string[] = [];
    const io = { cwd: dir, stdout: () => {}, stderr: (t: string) => void (err += t), ask: async (q: string) => (asked.push(q), asked.length === 1) };
    assert.equal(await main(["document", "--pick"], io), 1, "the second question was answered no");
    assert.deepEqual(asked, ["Send these names and headings to the model?", "Send these files to the model?"]);
    assert.match(err, /opus is sent the names of 4 folders and their 5 files, the 2 headings of the README below, and nothing else that is in them/);
    assert.match(err, /headings of README\.md, \d+ bytes, 1 redacted:\n {4}# Shop\n {4}## Paying with \[redacted\]\n/);
    assert.match(err, /A web shop\.\nFeatures \(2, from 2 of 4 folders\):\n {2}Checkout \(src\/checkout\/\*\*\): payment\n {4}Paying for a cart\.\n {2}Cart /);
    assert.match(err, /Left out: Vendored code and the readme\.\n {2}\*\n {2}vendor\/lib\/\*\*: code the project did not write\n/);
    assert.match(err, /Plan: 2 documents from 3 files/);
    assert.match(err, /Cart: a new document for src\/cart\/\*\*: 2 files\n/);
    assert.equal(fake.calls.length, 1, "only the choice was asked for");

    // Nobody to ask: nothing is sent.
    assert.equal((await run(dir, "document", "--pick")).code, 1);
    assert.equal(fake.calls.length, 1);
    for (const wrong of [["src"], ["--offline"]]) assert.match((await run(dir, "document", "--pick", ...wrong)).err, /--pick/);
    assert.equal(fake.calls.length, 1);
  } finally {
    Object.assign(process.env, saved);
  }
});

test("UI-14: looking at the plan asks no model; choosing folders does, and starts no documenting", async () => {
  const dir = await shop();
  const fake = new FakeClaude({ output: ANSWER });
  const t = testApp(dir, { env: fake.env });
  assert.equal((await t.get(API.plan)).status, 200);
  assert.deepEqual([fake.calls.length, fake.authChecks], [0, 0]);

  const { status, body } = await t.post(API.pickFolders, {});
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(PickFoldersResponseSchema.parse(body).picks.map((p) => p.key), ["src/cart/**", "src/checkout/**"]);
  assert.equal(fake.calls.length, 1);
  assert.deepEqual((await listRuns(await resolveProject(dir))).runs.map((r) => r.args), [["--pick"]]);

  fake.answer({ output: { nonsense: true } });
  const bad = await t.post(API.pickFolders, {});
  assert.equal(bad.status, 409);
  assert.match(ApiErrorSchema.parse(bad.body).error.message, /not valid/);
});

test("a very large project is cut to names that fit, and every folder stays in the list", () => {
  const folders = Array.from({ length: 1500 }, (_, i) => ({ number: i + 1, name: `packages/package-${i}/src/`, files: Array.from({ length: 80 }, (_, f) => `some-longer-name-${f}.ts`), documented: false }));
  const { prompt } = pickRequest.render({ folders }, "mark");
  assert.ok(prompt.length < 200_000, String(prompt.length));
  assert.match(prompt, /1500\. packages\/package-1499\/src\/ \(80 files\)/);
});

test("NEW-11: the map is checked: no folder is lost, none is in two features and vendored code is in none", () => {
  const folders = planDocuments(buildSpecSet([]), ["src/a/a.ts", "src/b/b.ts", "test/a/a.test.ts", "vendor/lib/x.js"], ["."]);
  const feature = (name: string, ...numbers: number[]) => ({ name, scope: `${name}.`, folders: numbers, reason: name });
  const map = featuresFrom({ features: [feature("A", 1, 3, 4), feature("Empty", 1, 77), feature("a", 2)] }, folders);
  assert.deepEqual(map.features.map((f) => [f.name, f.paths]), [["A", ["src/a/**", "src/b/**", "test/a/**"]]], "one name is one feature, and one without folders is none");
  assert.deepEqual(map.omitted, [{ key: "vendor/lib/**", reason: "code the project did not write" }]);
  assert.deepEqual(featuresFrom({ features: [] }, folders).omitted.map((o) => o.key), folders.map((f) => f.key));
  // A name goes into a title and into other requests.
  const answer = { about: "x", leftOut: "x", features: [feature("Two\nlines", 1)] };
  assert.equal(PickResponseSchema.safeParse(answer).success, false);
});

test("NEW-11: only headings are taken from a README", () => {
  const text = "---\ntitle: x\nkey: hidden\n---\n# One #\ntext\n\nTwo\n---\n\nhidden one\nhidden two\n---\n- hidden\n---\n~~~\n# hidden\n~~~\n<!--\n# hidden\n-->\n#hidden\n### Three\n";
  assert.deepEqual(readmeHeadings(text), ["# One", "## Two", "### Three"]);
});
