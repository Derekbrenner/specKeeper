/**
 * NEW-11 and UI-14: a model chooses which folders to document, from their
 * names. Every answer comes from a stand-in executable: no model is called.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { main } from "../src/cli/main.ts";
import { resolveProject } from "../src/cli/project.ts";
import { pickRequest } from "../src/model/pick.ts";
import { pickFolders } from "../src/pipeline/index.ts";
import { getRun, listRuns } from "../src/runs/index.ts";
import { API } from "../src/server/shared/api.ts";
import { ApiErrorSchema, PickFoldersResponseSchema } from "../src/server/shared/model.ts";
import { FakeClaude } from "./fake-claude.ts";
import { testApp } from "./server/helpers.ts";
import { git, repository, run, tree } from "./temp.ts";

const FILES = {
  "README.md": "# Shop SECRET_IN_CONTENT\n",
  "src/cart/cart.ts": "export const SECRET_IN_CONTENT = 1;\n",
  "src/cart/total.ts": "export const total = 2;\n",
  "src/checkout/pay.ts": "export const pay = 3;\n",
  "vendor/lib/lib.js": "module.exports = 4;\n",
  "private/keys.ts": "export const k = 5;\n",
};
/** Numbers follow the plan: 1 the top, 2 src/cart, 3 src/checkout, 4 vendor/lib (private/ is excluded). */
const ANSWER = {
  about: "A web shop.",
  analyze: [{ folder: 3, reason: "payment" }, { folder: 2, reason: "cart totals" }, { folder: 99, reason: "not in the list" }],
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

test("NEW-11: one request to opus holds names and no contents; its choice comes back by the plan's keys", async () => {
  const dir = await shop();
  const before = specs(dir);
  const fake = new FakeClaude({ output: ANSWER });
  const project = await resolveProject(dir);

  const report = await pickFolders(project, { env: fake.env }, { approve: async ({ folders, files }) => (assert.deepEqual([folders, files, fake.calls.length], [4, 5, 0]), true) });
  assert.deepEqual([report.outcome, report.about, report.leftOut], ["picked", "A web shop.", "Vendored code and the readme."]);
  assert.deepEqual(report.picks, [{ key: "src/cart/**", reason: "cart totals" }, { key: "src/checkout/**", reason: "payment" }], "in the plan's order, without the number that was not in the list");

  assert.equal(fake.calls.length, 1);
  const { argv, stdin } = fake.calls[0]!;
  assert.equal(argv[argv.indexOf("--model") + 1], "opus");
  assert.match(stdin, /2\. src\/cart\/ \(2 files\): cart\.ts, total\.ts/);
  assert.doesNotMatch(stdin, /SECRET_IN_CONTENT|private|keys\.ts/, "no contents, and no name that is excluded");
  assert.equal(stdin.includes(dir), false);

  const record = (await getRun(project, report.runId))!;
  assert.deepEqual([record.command, record.args, record.outcome, record.preview!.approval, record.usage!.costUsd], ["document", ["--pick"], "succeeded", "approved", 0.0123]);
  assert.match(record.outcomeReason!, /chose 2 of 4 folders; nothing was written/);
  assert.deepEqual(specs(dir), before);
});

test("NEW-11: nothing is sent without approval, and a model that cannot answer gives no choice", async () => {
  const dir = await shop();
  const project = await resolveProject(dir);
  const fake = new FakeClaude({ output: ANSWER });
  for (const hooks of [{}, { approve: async () => false }]) assert.equal((await pickFolders(project, { env: fake.env }, hooks)).outcome, "declined");
  assert.deepEqual([fake.calls.length, fake.authChecks], [0, 0]);

  const out = new FakeClaude({ auth: { loggedIn: false, authMethod: "none" } });
  const refused = await pickFolders(project, { env: out.env }, { approve: async () => true });
  assert.deepEqual([refused.outcome, refused.picks, out.calls.length], ["not-analyzed", [], 0]);
  assert.match(refused.reason!, /claude auth login/);

  const stop = new AbortController();
  const hanging = new FakeClaude({ hang: true });
  const waiting = pickFolders(project, { env: hanging.env, signal: stop.signal }, { approve: async () => true });
  for (let i = 0; i < 200 && hanging.calls.length === 0; i += 1) await new Promise((r) => setTimeout(r, 25));
  stop.abort();
  assert.equal((await waiting).outcome, "cancelled");
});

test("NEW-11: document --pick asks about the names, shows the choice, then asks about the files it chose", async () => {
  const dir = await shop();
  const fake = new FakeClaude({ output: ANSWER });
  const saved = { HOME: process.env["HOME"], PATH: process.env["PATH"] };
  Object.assign(process.env, { HOME: fake.env["HOME"], PATH: fake.env["PATH"] });
  try {
    let err = "";
    const asked: string[] = [];
    const io = { cwd: dir, stdout: () => {}, stderr: (t: string) => void (err += t), ask: async (q: string) => (asked.push(q), asked.length === 1) };
    assert.equal(await main(["document", "--pick"], io), 1, "the second question was answered no");
    assert.deepEqual(asked, ["Send these names to the model?", "Send these files to the model?"]);
    assert.match(err, /opus is sent the names of 4 folders and their 5 files, and nothing that is in them/);
    assert.match(err, /A web shop\.\nChosen \(2 of 4\):\n {2}src\/cart\/\*\*: cart totals/);
    assert.match(err, /Plan: 2 documents from 3 files/);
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
