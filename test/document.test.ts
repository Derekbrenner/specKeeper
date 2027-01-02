/**
 * `speckeeper document` (NEW-02 to NEW-06, and by feature NEW-12 to NEW-21) and gate 1 acceptance steps 1 to 4,
 * in temporary repositories built from fixtures/repo. Every answer is
 * recorded or comes from a stand-in executable: no model is ever called.
 */
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli/main.ts";
import { resolveProject } from "../src/cli/project.ts";
import { parseDocument } from "../src/documents/index.ts";
import { digestText, evidencePath, parseEvidence } from "../src/evidence/index.ts";
import type { EvidenceFile } from "../src/evidence/index.ts";
import { REPLAY_VARIABLE } from "../src/model/index.ts";
import type { OutboundItem, VerifiedRule } from "../src/model/index.ts";
import { noteProject } from "../src/projects/track.ts";
import { REGISTRY_ENV, openRegistry } from "../src/server/registry.ts";
import { DEFAULT_BUDGET_BYTES, classifyFile, documentCode, planDocuments, selectFiles, sortProposals, surveyFiles } from "../src/pipeline/index.ts";
import type { DocumentEvent, DocumentHooks, DocumentOptions, DocumentReport } from "../src/pipeline/index.ts";
import { AUDIT_ITEM, DOMAIN_ITEM, FOUND_ITEM, OVERVIEW_ITEM, WRITING_ITEM } from "../src/pipeline/document.ts";
import { batchFiles, checkFeatureMap, notOwnBehavior } from "../src/pipeline/plan.ts";
import type { MappedFeature } from "../src/pipeline/plan.ts";
import { buildSpecSet } from "../src/documents/index.ts";
import type { ReviewModel } from "../src/review/index.ts";
import { getRun, listRuns, requestCancel } from "../src/runs/index.ts";
import { FakeClaude } from "./fake-claude.ts";
import { PROJECT_ROOT, utf8 } from "./helpers.ts";
import { commitAll, folder, git, put, readText, run, tree } from "./temp.ts";

const fixture = (path: string): string => join(PROJECT_ROOT, "fixtures", path);
const text = (path: string): string => readFileSync(fixture(path), "utf8");
const RESPONSE = fixture("document/response.json");
const FABRICATED = fixture("document/response-fabricated.json");
const SPEC = "specs/combat/weapons.md";
const EVIDENCE = evidencePath("combat.weapons");
const recorded = JSON.parse(text("document/response.json")) as { documents: Record<string, unknown>[] };

/** fixtures/repo copied into a temporary Git repository and committed, as the README's gate 1 says. */
function fixtureRepository(more: Record<string, string> = {}): string {
  const dir = folder();
  cpSync(fixture("repo"), dir, { recursive: true });
  put(dir, more);
  git(dir, "init", "-q");
  commitAll(dir);
  return dir;
}

/** Runs the CLI with answers replayed from `file`. */
async function replay(file: string, dir: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const before = process.env[REPLAY_VARIABLE];
  process.env[REPLAY_VARIABLE] = file;
  try {
    return await run(dir, ...argv);
  } finally {
    if (before === undefined) delete process.env[REPLAY_VARIABLE];
    else process.env[REPLAY_VARIABLE] = before;
  }
}

/** A file of recorded answers. */
const answers = (...responses: unknown[]): string => join(folder({ "answers.json": JSON.stringify(responses) }), "answers.json");

/** Everything in the project that is committed or would be: without run records and the lock. */
const kept = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => !path.startsWith(".speckeeper/local/")));
const outside = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => !path.startsWith(".speckeeper/") && !path.startsWith("specs/")));
const evidence = (dir: string, id = "combat.weapons"): EvidenceFile => {
  const parsed = parseEvidence(readFileSync(join(dir, evidencePath(id))), id);
  assert.ok(parsed.ok);
  return parsed.file;
};

/** The fixture repository after `init` and `document src/combat --yes`. */
async function documented(): Promise<string> {
  const dir = fixtureRepository();
  assert.equal((await run(dir, "init")).code, 0);
  const result = await replay(RESPONSE, dir, "document", "src/combat", "--yes");
  assert.equal(result.code, 0, result.err + result.out);
  return dir;
}

test("gate 1 step 1: init and document write the expected spec and evidence, and nothing else", async () => {
  const dir = fixtureRepository();
  const head = git(dir, "rev-parse", "HEAD").trim();
  assert.equal((await run(dir, "init")).code, 0);
  const before = outside(dir);

  const { code, out, err } = await replay(RESPONSE, dir, "document", "src/combat", "--yes");
  assert.equal(code, 0, err);
  assert.equal(readText(dir, SPEC), text("document/expected.md"));
  const file = evidence(dir);
  assert.deepEqual(Object.keys(file.rules), ["AUTOCANNON-01", "HIT-01", "LASER-01"]);
  // DOC-07 and the NEW-03 example: origin, commit, lines 14 to 17, the quote, the test, the model and the hint.
  const laser = file.rules["LASER-01"]!;
  assert.deepEqual(
    { ...laser, time: null, digest: null },
    {
      origin: "document",
      commit: head,
      time: null,
      model: "replay",
      digest: null,
      sources: [{ path: "src/combat/weapons.ts", lines: [14, 17], quote: "target.health -= LASER_DAMAGE;" }],
      tests: [{ path: "src/combat/weapons.test.ts", name: "laser damages on the firing tick" }],
      confirm_hint: "Damage timing is a gameplay decision that the code alone cannot justify.",
    },
  );
  assert.equal(file.rules["HIT-01"]!.confirm_hint, undefined);
  assert.equal(readText(dir, SPEC).includes("## Rationale"), false);

  // Nothing is committed or staged, and nothing changed outside specs/ and .speckeeper/ (APP-01).
  assert.equal(git(dir, "rev-parse", "HEAD").trim(), head);
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "");
  assert.deepEqual(outside(dir), before);
  assert.deepEqual(Object.keys(kept(dir)).filter((p) => p.startsWith("specs/") || p.startsWith(".speckeeper/")).sort(), [EVIDENCE, ".speckeeper/project.toml", SPEC].sort());

  // The end of the run (NEW-06, REV-04).
  assert.match(out, /Files written:\n  specs\/combat\/weapons\.md\n  \.speckeeper\/evidence\/combat\.weapons\.json\nRules added:\n  combat\.weapons#HIT-01\n  combat\.weapons#LASER-01\n  combat\.weapons#AUTOCANNON-01\n/);
  assert.match(out, /Worth confirming \(\d+\):\n  combat\.weapons#LASER-01 \(specs\/combat\/weapons\.md:16\) A laser hit applies its damage on the tick it is fired\.\n    Why: Damage timing is a gameplay decision that the code alone cannot justify\.\n/);
  assert.match(out, /Model: replay \(replay\), 0 requests, cost unknown\n/);
  // What was to be sent was listed first (NEW-02, PRV-02), and the replay announced.
  assert.match(err, /recorded file and no model is asked/);
  assert.match(err, /Plan: 1 document from 2 files at commit [0-9a-f]{12}\n  a new document for src\/combat\/\*\*: 2 files\nTo be sent to the model \(2\):\n  src\/combat\/weapons\.test\.ts \(file, \d+ bytes\)\n  src\/combat\/weapons\.ts \(file, \d+ bytes\)\nEstimate: \d+ input tokens, cost unknown\.\n/);
});

test("gate 1 step 2: check is clean and status shows three observed rules with LASER-01 first to confirm", async () => {
  const dir = await documented();
  const check = await run(dir, "check");
  assert.equal(check.code, 0, check.out);
  assert.match(check.out, /0 errors/);
  const status = JSON.parse((await run(dir, "status", "--json")).out) as ReviewModel;
  assert.deepEqual(status.totals.rules, { confirmed: 0, observed: 3, disputed: 0, awaitingReview: 0 });
  assert.equal(status.worthConfirming[0]!.address, "combat.weapons#LASER-01");
  assert.equal(status.worthConfirming[0]!.reason, "Damage timing is a gameplay decision that the code alone cannot justify.");
  assert.deepEqual(status.problems, []);

  // The list at the end of a run is the one status shows.
  const again = JSON.parse((await replay(RESPONSE, dir, "document", "src/combat", "--yes", "--json")).out) as DocumentReport;
  assert.deepEqual(again.worthConfirming, status.worthConfirming);
  assert.ok(again.worthConfirming.length <= 10 && again.worthConfirming.every((c) => c.reason !== ""));
});

test("gate 1 step 3: a second run changes no bytes, and a fabricated rule is dropped and reported", async () => {
  const dir = await documented();
  const before = kept(dir);
  const second = await replay(RESPONSE, dir, "document", "src/combat", "--yes", "--json");
  assert.equal(second.code, 0);
  assert.deepEqual(kept(dir), before);
  const report = JSON.parse(second.out) as DocumentReport;
  assert.equal(report.outcome, "unchanged");
  assert.deepEqual(report.write.filesWritten, []);
  assert.deepEqual(report.documents[0]!.matched.map((m) => [m.rule, m.by]), [["HIT-01", "text"], ["LASER-01", "text"], ["AUTOCANNON-01", "text"]]);
  // The plan found the document by the code it covers, and told the model its rules.
  assert.deepEqual(report.plan!.documents.map((d) => [d.existing?.id, d.knownRules, d.files.length]), [["combat.weapons", 3, 2]]);

  // From a clean copy, the response with a rule about code that is not there.
  const clean = fixtureRepository();
  await run(clean, "init");
  const fabricated = await replay(FABRICATED, clean, "document", "src/combat", "--yes");
  assert.equal(fabricated.code, 0, fabricated.err);
  assert.equal(readText(clean, SPEC), text("document/expected.md"));
  assert.deepEqual(Object.keys(evidence(clean).rules).sort(), ["AUTOCANNON-01", "HIT-01", "LASER-01"]);
  assert.match(fabricated.out, /Evidence rejected:\n  combat\.weapons \[BEAM\] The beam disappears on the tick after it is fired\.: src\/combat\/weapons\.ts:40-44 is not a range of lines in the file\n/);
  const { runs } = await listRuns(await resolveProject(clean), { command: "document" });
  assert.equal(runs[0]!.counts.evidenceRejected, 1);
  assert.equal(runs[0]!.counts.rulesAdded, 3);
});

test("gate 1 step 4: confirm gives the expected file, a rerun leaves it confirmed and context prints three labelled rules", async () => {
  const dir = await documented();
  assert.equal((await run(dir, "confirm", "combat.weapons#LASER-01")).code, 0);
  assert.equal(readText(dir, SPEC), text("document/expected-confirmed.md"));
  const before = kept(dir);
  assert.equal((await replay(RESPONSE, dir, "document", "src/combat", "--yes")).code, 0);
  assert.deepEqual(kept(dir), before);
  assert.equal(readText(dir, SPEC), text("document/expected-confirmed.md"));

  const context = await run(dir, "context", "src/combat/weapons.ts");
  assert.equal(context.code, 0);
  for (const id of ["HIT-01", "LASER-01", "AUTOCANNON-01"]) assert.ok(context.out.includes(`combat.weapons#${id}`), context.out);
  assert.equal(context.out.match(/\bobserved\b/g)?.length, 2, context.out);
  assert.equal(context.out.match(/\bconfirmed\b/g)?.length, 1, context.out);
});

test("a rejected rule does not come back while its cited lines are unchanged, in the same words or others", async () => {
  const dir = await documented();
  assert.equal((await run(dir, "reject", "combat.weapons#AUTOCANNON-01")).code, 0);
  const before = kept(dir);
  assert.equal(before[SPEC]!.includes("AUTOCANNON"), false);

  const same = JSON.parse((await replay(RESPONSE, dir, "document", "src/combat", "--yes", "--json")).out) as DocumentReport;
  assert.deepEqual(kept(dir), before);
  assert.deepEqual(same.documents[0]!.suppressed, [{ prefix: "AUTOCANNON", text: "An autocannon hit applies its damage three ticks after it is fired.", rejected: "AUTOCANNON-01", by: "same-text" }]);
  assert.deepEqual(same.documents[0]!.added, []);

  // A live model words it differently the next time. The same prefix on the same lines is held back too.
  const reworded = structuredClone(recorded);
  (reworded.documents[0]!["rules"] as { text: string }[])[2]!.text = "Autocannon damage lands three ticks after the shot.";
  const other = await replay(answers(reworded), dir, "document", "src/combat", "--yes");
  assert.deepEqual(kept(dir), before);
  assert.match(other.out, /Held back because a person rejected them:\n  combat\.weapons \[AUTOCANNON\] Autocannon damage lands three ticks after the shot\. \(rejected as AUTOCANNON-01, same prefix and lines, other words\)\n/);

  // Once the cited code changes, the behavior may be proposed again, under a new ID (DOC-11).
  const code = readText(dir, "src/combat/weapons.ts").replace("target, damage: AUTOCANNON_DAMAGE });", "target, damage: AUTOCANNON_DAMAGE }); // changed");
  writeFileSync(join(dir, "src/combat/weapons.ts"), code);
  git(dir, "add", "src");
  git(dir, "commit", "-q", "-m", "change the autocannon");
  const after = await replay(RESPONSE, dir, "document", "src/combat", "--yes", "--allow-dirty");
  assert.equal(after.code, 0, after.err + after.out);
  assert.match(readText(dir, SPEC), /- \[AUTOCANNON-02\] \{observed\} An autocannon hit applies its damage three ticks after it is fired\./);
});

test("a rule a person reworded and left observed survives a rerun, and is not added a second time", async () => {
  const dir = await documented();
  const edited = readText(dir, SPEC).replace("A shot that misses deals no damage.", "A missed shot never hurts anyone.");
  writeFileSync(join(dir, SPEC), edited);
  const before = kept(dir);
  const report = JSON.parse((await replay(RESPONSE, dir, "document", "src/combat", "--yes", "--json")).out) as DocumentReport;
  assert.deepEqual(kept(dir), before);
  assert.deepEqual(report.documents[0]!.matched.map((m) => [m.rule, m.by]), [["HIT-01", "recorded-text"], ["LASER-01", "text"], ["AUTOCANNON-01", "text"]]);
  assert.equal(JSON.parse((await run(dir, "status", "--json")).out).handEdited.length, 1);
});

test("only new behavior is added on a rerun, and no more than the limit", async () => {
  const dir = await documented();
  commitAll(dir);
  const extra = structuredClone(recorded);
  const rules = extra.documents[0]!["rules"] as Record<string, unknown>[];
  const more = (prefix: string, sentence: string): Record<string, unknown> => ({
    prefix,
    text: sentence,
    example: `Example of: ${sentence}`,
    evidence: [{ path: "src/combat/weapons.ts", lines: [24, 29], quote: "world.tick += 1;" }],
    tests: [{ path: "src/combat/weapons.test.ts", name: "no such test" }],
    confirm_hint: null,
  });
  rules.push(more("STEP", "Each step advances the tick by one."), more("STEP", "each step advances the tick by one"), more("QUEUE", "Damage that is due is applied when the tick arrives."), more("ORDER", "Pending damage keeps its order."));
  // The model may not rename the document, move it or widen what it covers.
  Object.assign(extra.documents[0]!, { id: "other.name", path: "specs/elsewhere.md", title: "Other", paths: ["**"] });

  const result = await replay(answers(extra), dir, "document", "src/combat", "--yes", "--max-rules", "2", "--json");
  assert.equal(result.code, 0, result.err + result.out);
  const report = JSON.parse(result.out) as DocumentReport;
  assert.deepEqual(report.write.rules.added, ["combat.weapons#STEP-01", "combat.weapons#QUEUE-01"]);
  assert.deepEqual(report.write.filesWritten, [SPEC, EVIDENCE]);
  assert.deepEqual(report.documents[0]!.overLimit.map((r) => r.prefix), ["ORDER"]);
  assert.match(report.notAnalyzed.map((n) => n.reason).join(), /1 more new rule was proposed than the 2 one run adds/);
  assert.deepEqual(report.documents[0]!.droppedTests.map((t) => t.reason), ["src/combat/weapons.test.ts has no test of that name", "src/combat/weapons.test.ts has no test of that name"]);
  const spec = parseDocument(utf8(readText(dir, SPEC)), SPEC);
  assert.deepEqual(spec.rules.map((r) => `${r.id} ${r.label}`), ["HIT-01 observed", "LASER-01 observed", "AUTOCANNON-01 observed", "STEP-01 observed", "QUEUE-01 observed"]);
  assert.equal(spec.id, "combat.weapons");
  assert.deepEqual(spec.meta!.paths, ["src/combat/**"]);
  assert.equal(existsSync(join(dir, "specs/elsewhere.md")), false);
  assert.deepEqual(evidence(dir).rules["STEP-01"]!.tests, []);
});

test("the run record shows three rules added, the diff, the replay provider, zero requests and unknown cost", async () => {
  const dir = await documented();
  const project = await resolveProject(dir);
  const { runs } = await listRuns(project);
  assert.equal(runs.length, 1);
  const record = (await getRun(project, runs[0]!.id))!;
  assert.deepEqual([record.command, record.args, record.outcome, record.provider, record.model], ["document", ["src/combat", "--yes"], "succeeded", "replay", "replay"]);
  assert.deepEqual(record.usage, { requests: 0, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costUsd: null, costAtLeastUsd: null, costBasis: null });
  assert.deepEqual(record.write.rules.added, ["combat.weapons#HIT-01", "combat.weapons#LASER-01", "combat.weapons#AUTOCANNON-01"]);
  assert.deepEqual(record.documents, [{ path: SPEC, id: "combat.weapons", state: "written", message: null }]);
  assert.deepEqual(record.preview!.items.map((i) => i.path), ["src/combat/weapons.test.ts", "src/combat/weapons.ts"]);
  assert.equal(record.preview!.approval, "not-required");
  assert.deepEqual(record.progress, { step: "Finished", detail: null, done: 1, total: 1 });
  assert.ok(record.diff.includes("+- [LASER-01] {observed} A laser hit applies its damage on the tick it is fired."));
  assert.ok(record.diff.includes(`+++ b/${EVIDENCE}`));

  const list = await run(dir, "runs");
  assert.match(list.out, /document src\/combat --yes\n  succeeded; 3 rules added, 2 files written\n/);
  const one = await run(dir, "runs", record.id);
  assert.match(one.out, /Model: replay \(replay\)\nRequests: 0\nTokens: unknown in, unknown out\nCost: unknown\nChanges: 3 rules added, 2 files written\n/);
  assert.ok(one.out.includes("+- [HIT-01] {observed} A shot that misses deals no damage."));
});

test("without --yes the plan is shown and the command waits: nothing is sent or written before the answer", async () => {
  const dir = fixtureRepository();
  await run(dir, "init");
  const before = kept(dir);
  process.env[REPLAY_VARIABLE] = RESPONSE;
  try {
    const io = (ask?: () => Promise<boolean>): { out: string; err: string; io: Parameters<typeof main>[1] } => {
      const got = { out: "", err: "", io: undefined as Parameters<typeof main>[1] };
      got.io = { cwd: dir, stdout: (t) => (got.out += t), stderr: (t) => (got.err += t), ...(ask ? { ask } : {}) };
      return got;
    };

    // Nobody to ask, as in a script.
    const script = io();
    assert.equal(await main(["document", "src/combat"], script.io), 1);
    assert.match(script.err, /Plan: 1 document from 2 files/);
    assert.match(script.err, /Estimate: \d+ input tokens/);
    assert.match(script.err, /Pass --yes to send these files\./);
    assert.match(script.out, /Nothing was sent to a model: what would be sent was not approved\./);
    assert.deepEqual(kept(dir), before);

    // A person who says no.
    let shown = "";
    const no = io(async () => {
      shown = no.err;
      assert.deepEqual(kept(dir), before);
      const waiting = (await listRuns(await resolveProject(dir), { outcomes: ["running"] })).runs[0]!;
      assert.deepEqual([waiting.preview!.approval, waiting.progress!.step, waiting.usage], ["pending", "Waiting for approval to send files", null]);
      assert.deepEqual(waiting.documents, [{ path: "src/combat/**", id: null, state: "pending", message: "new document, 2 files" }]);
      return false;
    });
    assert.equal(await main(["document", "src/combat"], no.io), 1);
    assert.match(shown, /a new document for src\/combat\/\*\*: 2 files\n[^]*Estimate: /);
    assert.deepEqual(kept(dir), before);
    const declined = (await listRuns(await resolveProject(dir))).runs[0]!;
    assert.deepEqual([declined.outcome, declined.preview!.approval, declined.usage, declined.documents[0]!.state], ["declined", "declined", null, "skipped"]);

    // A person who says yes.
    const yes = io(async () => true);
    assert.equal(await main(["document", "src/combat"], yes.io), 0);
    assert.equal(readText(dir, SPEC), text("document/expected.md"));
    assert.equal((await listRuns(await resolveProject(dir))).runs[0]!.preview!.approval, "approved");
  } finally {
    delete process.env[REPLAY_VARIABLE];
  }
});

test("--offline sends nothing, even with a recording or a working model, and says why it stopped", async () => {
  const dir = fixtureRepository();
  await run(dir, "init");
  const before = kept(dir);
  const { code, out, err } = await replay(RESPONSE, dir, "document", "src/combat", "--offline", "--yes");
  assert.equal(code, 0);
  assert.match(err, /Plan: 1 document from 2 files/);
  assert.match(out, /Nothing was sent to a model: --offline was given, so nothing was sent to a model and nothing was analyzed\./);
  assert.match(out, /Nothing was written\./);
  assert.deepEqual(kept(dir), before);

  const fake = new FakeClaude({ output: recorded });
  const report = await documentCode(await resolveProject(dir), { paths: ["src/combat"], offline: true, yes: true, env: fake.env });
  assert.deepEqual([report.outcome, report.ok, report.usage, report.provider], ["offline", true, null, "offline"]);
  assert.deepEqual([fake.calls.length, fake.authChecks], [0, 0]);
  assert.deepEqual(kept(dir), before);
  const record = (await getRun(await resolveProject(dir), report.runId))!;
  assert.deepEqual([record.outcome, record.preview!.approval], ["declined", "declined"]);
});

test("a provider that fails or answers nonsense leaves the code not analyzed and writes nothing", async () => {
  const dir = fixtureRepository();
  await run(dir, "init");
  const before = kept(dir);
  const project = await resolveProject(dir);

  const failing = new FakeClaude({ stdout: "", stderr: "the service is down", code: 1 });
  const down = await documentCode(project, { paths: ["src/combat"], yes: true, env: failing.env });
  assert.deepEqual([down.outcome, down.ok, down.documents[0]!.state], ["not-analyzed", false, "not-analyzed"]);
  assert.equal(down.notAnalyzed.length, 1);
  assert.equal(down.notAnalyzed[0]!.what, "src/combat/**");
  assert.equal(failing.calls.length, 1);
  assert.deepEqual(kept(dir), before);
  const record = (await getRun(project, down.runId))!;
  assert.deepEqual([record.outcome, record.documents[0]!.state, record.usage!.requests], ["not-analyzed", "not-analyzed", 1]);

  // Not a valid response at all, here because the path has `..` in it (APP-01).
  const invalid = structuredClone(recorded);
  invalid.documents[0]!["path"] = "specs/../src/main.md";
  const cli = await replay(answers(invalid), dir, "document", "src/combat", "--yes");
  assert.equal(cli.code, 1);
  assert.match(cli.out, /Not analyzed: the model gave no usable answer for 1 of 1 document\./);
  assert.match(cli.out, /src\/combat\/\*\*: the response is not valid: documents\.0\.path: must not contain \.\./);
  assert.deepEqual(kept(dir), before);
});

test("a response that names a target outside the spec root, or one that exists, writes nothing", async () => {
  const dir = fixtureRepository({ "specs/taken.md": text("patch/before.md") });
  await run(dir, "init");
  const before = kept(dir);
  const aimed = (path: string, id = "combat.weapons"): string => {
    const response = structuredClone(recorded);
    Object.assign(response.documents[0]!, { path, id });
    return answers(response);
  };
  for (const [file, message] of [
    [aimed("src/combat/weapons.md"), /which is not under specs\//],
    [aimed("specs/.hidden/weapons.md"), /dot files and dot directories are not read as specifications/],
    [aimed("specs/taken.md"), /which exists and covers other code/],
    [aimed("specs/new.md", parseDocument(utf8(text("patch/before.md")), "x.md").id!), /which another document has/],
  ] as const) {
    const { code, out } = await replay(file, dir, "document", "src/combat", "--yes");
    assert.equal(code, 1);
    assert.match(out, message);
    assert.match(out, /Nothing was written\./);
    assert.deepEqual(kept(dir), before);
  }
  const last = (await listRuns(await resolveProject(dir))).runs[0]!;
  assert.deepEqual([last.outcome, last.documents[0]!.state, last.counts.errors], ["failed", "failed", 1]);
});

const FOUR = ["alpha", "beta", "gamma", "delta"];
/** A project with four directories of code, and the four answers a run over them gets, in plan order. */
function fourDocuments(): { dir: string; file: string } {
  const dir = folder(Object.fromEntries(FOUR.map((name) => [`src/${name}/${name}.ts`, `export function ${name}(): number {\n  return 1;\n}\n`])));
  git(dir, "init", "-q");
  commitAll(dir);
  const inOrder = [...FOUR].sort();
  const file = answers(
    ...inOrder.map((name) => ({
      documents: [
        {
          id: name,
          path: `specs/${name}.md`,
          kind: "behavior",
          title: name,
          paths: [`src/${name}/**`],
          intent: `Answer for ${name}.`,
          rules: [{ prefix: "ONE", text: `Calling ${name} gives 1.`, example: `${name}() is 1.`, evidence: [{ path: `src/${name}/${name}.ts`, lines: [1, 3], quote: "return 1;" }], tests: [], confirm_hint: null }],
        },
      ],
    })),
  );
  return { dir, file };
}

test("cancelling a run over four documents after the second leaves two written and the run cancelled", async () => {
  for (const how of ["signal", "request"] as const) {
    const { dir, file } = fourDocuments();
    await run(dir, "init");
    const project = await resolveProject(dir);
    const stop = new AbortController();
    const events: DocumentEvent[] = [];
    let runId = "";
    const report = await documentCode(
      project,
      { paths: ["src"], yes: true, env: { [REPLAY_VARIABLE]: file }, signal: stop.signal },
      {
        progress: (event) => {
          events.push(event);
          if (event.type === "started") runId = event.runId;
          if (event.type !== "document" || event.index !== 1 || event.document.state !== "written") return;
          // As the workspace does it, by the run's ID, or as Ctrl-C does it.
          if (how === "signal") stop.abort();
          else void requestCancel(project, runId);
        },
      },
    );
    assert.deepEqual([report.outcome, report.ok], ["cancelled", false], how);
    const written = Object.keys(kept(dir)).filter((p) => p.startsWith("specs/")).sort();
    if (how === "signal") {
      assert.deepEqual(written, ["specs/alpha.md", "specs/beta.md"]);
      assert.deepEqual(report.documents.map((d) => d.state), ["written", "written", "cancelled", "cancelled"]);
      assert.deepEqual(report.write.rules.added, ["alpha#ONE-01", "beta#ONE-02"], "numbered over the project (ADDR-04)");
    }
    const record = (await getRun(project, report.runId))!;
    assert.equal(record.outcome, "cancelled");
    assert.ok(record.cancelRequestedAt !== null);
    assert.deepEqual(record.write.filesWritten.filter((f) => f.endsWith(".md")).sort(), written);
    // A request from elsewhere is noticed at the next check, which may be one document later.
    assert.ok(written.length >= 2 && written.length < 4, how);
    assert.deepEqual(record.documents.map((d) => d.state).filter((s) => s !== "written"), Array(4 - written.length).fill("cancelled"));
    assert.equal(record.pendingWrite, null);
    assert.ok(events.some((e) => e.type === "plan" && e.plan.documents.length === 4));
  }
});

test("all four documents are written when nobody stops the run, with progress per document", async () => {
  const { dir, file } = fourDocuments();
  await run(dir, "init");
  const seen: string[] = [];
  const report = await documentCode(await resolveProject(dir), { paths: [], yes: true, env: { [REPLAY_VARIABLE]: file } }, { progress: (e) => void (e.type === "document" && seen.push(`${e.index + 1}/${e.total} ${e.document.state}`)) });
  assert.equal(report.outcome, "written");
  assert.deepEqual(seen, ["1/4 running", "1/4 written", "2/4 running", "2/4 written", "3/4 running", "3/4 written", "4/4 running", "4/4 written"]);
  assert.deepEqual(report.documents.map((d) => [d.key, d.id, d.path, d.created]), [...FOUR].sort().map((n) => [`src/${n}/**`, n, `specs/${n}.md`, true]));
  assert.equal((await run(dir, "check")).code, 0);
});

test("secrets, ignored files and excluded files never reach the request, the record or the evidence", async () => {
  const canary = "sk-ant-api03-" + "c4n4ry".repeat(8);
  const dir = folder();
  cpSync(fixture("repo"), dir, { recursive: true });
  put(dir, {
    "src/combat/weapons.ts": text("repo/src/combat/weapons.ts") + `\nconst KEY = "${canary}";\n`,
    "src/combat/local.ts": `export const ignored = "${canary}";\n`,
    "src/combat/.env": `KEY=${canary}\n`,
    ".gitignore": "local.ts\n",
  });
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "add", "-f", "src/combat/local.ts", "src/combat/.env");
  commitAll(dir);
  await run(dir, "init");

  const fake = new FakeClaude({ output: recorded });
  const report = await documentCode(await resolveProject(dir), { paths: ["src/combat"], yes: true, env: fake.env });
  assert.equal(report.outcome, "written", JSON.stringify(report.errors));
  assert.equal(fake.calls.length, 1);
  const sent = fake.calls[0]!.stdin + fake.calls[0]!.argv.join(" ");
  assert.equal(sent.includes(canary), false);
  assert.ok(sent.includes("[redacted]"));
  assert.ok(sent.includes("target.health -= LASER_DAMAGE;"));
  assert.equal(sent.includes("ignored"), false);
  assert.deepEqual(report.plan!.leftOut, { excluded: 1, ignored: 1, notSource: 0 });
  assert.deepEqual(report.preview!.items.map((i) => [i.path, i.redactions]), [["src/combat/weapons.test.ts", 0], ["src/combat/weapons.ts", 1]]);
  assert.equal(JSON.stringify(kept(dir)[EVIDENCE]).includes(canary), false);
  assert.equal(Object.entries(tree(dir)).some(([path, content]) => path.startsWith(".speckeeper/") && content.includes(canary)), false);
  // A live answer is recorded with what it used.
  assert.deepEqual([report.provider, report.usage!.requests, report.usage!.costUsd], ["claude-code", 1, 0.0123]);
  assert.equal(evidence(dir).rules["LASER-01"]!.model, "claude-sonnet-5-6");
});

test("in a folder without Git the files are walked, the revision is unknown and --yes writes", async () => {
  const dir = folder();
  cpSync(fixture("repo"), dir, { recursive: true });
  put(dir, { "node_modules/x/index.ts": "export const x = 1;\n" });
  assert.equal((await run(dir, "init")).code, 0);
  const before = kept(dir);

  // Without --yes nothing can be undone and nobody can be asked: nothing is sent either.
  const project = await resolveProject(dir);
  const unasked = await documentCode(project, { paths: ["src/combat"], env: { [REPLAY_VARIABLE]: RESPONSE } }, { approve: async () => true });
  assert.deepEqual([unasked.outcome, unasked.usage], ["declined", null]);
  assert.match(unasked.reason!, /not in a Git repository/);
  assert.deepEqual(kept(dir), before);

  const { code, out, err } = await replay(RESPONSE, dir, "document", "--yes");
  assert.equal(code, 0, err + out);
  assert.match(err, /Plan: 1 document from 2 files at an unknown revision, because this folder is not in a Git repository/);
  assert.equal(readText(dir, SPEC), text("document/expected.md"));
  assert.deepEqual(Object.values(evidence(dir).rules).map((r) => r.commit), ["unknown", "unknown", "unknown"]);
  assert.equal((await listRuns(project)).runs[0]!.revision, "unknown");
  assert.equal((await run(dir, "check")).code, 0);

  // A second run changes nothing here either.
  const after = kept(dir);
  assert.equal((await replay(RESPONSE, dir, "document", "src/combat", "--yes")).code, 0);
  assert.deepEqual(kept(dir), after);
});

test("--dry-run asks the model, prints the diff and leaves specs and evidence alone", async () => {
  const dir = fixtureRepository();
  await run(dir, "init");
  const before = kept(dir);
  const { code, out } = await replay(FABRICATED, dir, "document", "src/combat", "--yes", "--dry-run");
  assert.equal(code, 0);
  assert.deepEqual(kept(dir), before);
  assert.ok(out.startsWith("--- /dev/null\n+++ b/specs/combat/weapons.md\n"), out);
  assert.ok(out.includes("+- [LASER-01] {observed} A laser hit applies its damage on the tick it is fired."));
  assert.match(out, /Files that would be written:\n  specs\/combat\/weapons\.md\n  \.speckeeper\/evidence\/combat\.weapons\.json\n/);
  assert.match(out, /Evidence rejected:\n  combat\.weapons \[BEAM\]/);
  assert.match(out, /Dry run: nothing was written\./);
  // It is recorded, because it asked a model, with nothing written.
  const record = (await listRuns(await resolveProject(dir))).runs[0]!;
  assert.deepEqual([record.outcome, record.outcomeReason, record.counts.rulesAdded, record.counts.filesWritten, record.hasDiff], ["succeeded", "dry run: nothing was written", 0, 0, false]);
  assert.deepEqual(record.args, ["src/combat", "--yes", "--dry-run"]);
});

test("the command line is checked before anything runs", async () => {
  const dir = fixtureRepository();
  for (const args of [["nowhere"], ["../elsewhere"], ["src/combat", "--max-rules", "0"], ["src/combat", "--model", "-x"], ["--unknown"]]) {
    const { code } = await replay(RESPONSE, dir, "document", ...args, "--yes");
    assert.notEqual(code, 0, args.join(" "));
  }
  // Nothing tracked there: a run that failed, and says so.
  put(dir, { "untracked/new.ts": "export const a = 1;\n" });
  const { code, out } = await replay(RESPONSE, dir, "document", "untracked", "--yes");
  assert.equal(code, 1);
  assert.match(out, /there are no tracked files to document under untracked; a new file counts once it is added to Git/);
  assert.equal(existsSync(join(dir, "specs")), false);
  assert.match((await run(dir, "help")).out, /speckeeper document \[paths\]/);
});

test("the survey lists tracked files after exclusions, and the plan groups them without overlap", async () => {
  const dir = folder({
    "a.ts": "",
    "src/combat/weapons.ts": "",
    "src/combat/weapons.test.ts": "",
    "src/combat/fx/beam.ts": "",
    "src/ui/menu.ts": "",
    "src/ui/secret.key": "",
    "src/ui/.eslintrc": "",
    "specs/x.md": "",
    ".speckeeper/project.toml": "schema = 1\nid = \"demo\"\nexclude = [\"**/*.key\"]\n",
    "untracked.ts": "",
  });
  git(dir, "init", "-q");
  git(dir, "add", "a.ts", "src", "specs", ".speckeeper");
  commitAll(dir);
  git(dir, "rm", "-q", "--cached", "untracked.ts");
  const project = await resolveProject(dir);
  const survey = await surveyFiles(project, ["."]);
  assert.deepEqual(survey.files, ["a.ts", "src/combat/fx/beam.ts", "src/combat/weapons.test.ts", "src/combat/weapons.ts", "src/ui/menu.ts"]);
  assert.deepEqual([survey.tracked, survey.leftOut, survey.empty], [true, { excluded: 1, ignored: 0, notSource: 1 }, []]);
  assert.deepEqual((await surveyFiles(project, ["src/ui/", "docs"])).empty, ["docs"]);

  const none = buildSpecSet([]);
  const plan = planDocuments(none, survey.files, survey.roots);
  assert.deepEqual(plan.map((p) => [p.key, p.files.length, p.existing]), [["*", 1, null], ["src/combat/fx/**", 1, null], ["src/combat/*", 2, null], ["src/ui/**", 1, null]]);
  // Files named one by one are what the document covers, not their whole directory.
  assert.deepEqual(planDocuments(none, ["src/combat/weapons.ts"], ["src/combat/weapons.ts"]).map((p) => p.paths), [["src/combat/weapons.ts"]]);

  // A document that covers the code owns it, whatever it is called and wherever it is.
  const owner = parseDocument(utf8(text("document/expected.md")), "specs/anywhere.md");
  const owned = planDocuments(buildSpecSet([owner]), survey.files, survey.roots);
  assert.deepEqual(owned.map((p) => [p.key, p.existing?.id ?? null, p.files]), [
    ["*", null, ["a.ts"]],
    ["specs/anywhere.md", "combat.weapons", ["src/combat/fx/beam.ts", "src/combat/weapons.test.ts", "src/combat/weapons.ts"]],
    ["src/ui/**", null, ["src/ui/menu.ts"]],
  ]);
});

test("tests and exported interfaces are sent first, and what does not fit one request goes in another", async () => {
  assert.equal(classifyFile("src/combat/weapons.test.ts", ""), "test");
  assert.equal(classifyFile("tests/weapons.py", ""), "test");
  assert.equal(classifyFile("src/weapons.ts", "export const A = 1;\n"), "interface");
  assert.equal(classifyFile("src/types.d.ts", ""), "interface");
  assert.equal(classifyFile("src/helper.ts", "const a = 1;\n"), "implementation");
  const file = (path: string, bytes: number, content = ""): { path: string; text: string; bytes: number } => ({ path, text: content, bytes });
  const { sent, leftOut } = selectFiles([file("src/z-internal.ts", 40), file("src/a-internal.ts", 70), file("src/api.ts", 30, "export const a = 1;"), file("src/x.test.ts", 20)], 100);
  assert.deepEqual(sent.map((f) => f.path), ["src/x.test.ts", "src/api.ts", "src/z-internal.ts"]);
  assert.deepEqual(leftOut.map((f) => f.path), ["src/a-internal.ts"]);
  assert.ok(DEFAULT_BUDGET_BYTES > 50_000);

  const dir = fixtureRepository({ "src/combat/internal.ts": `const table = [${"1, ".repeat(400)}];\n` });
  await run(dir, "init");
  const report = await documentCode(await resolveProject(dir), { paths: ["src/combat"], yes: true, budgetBytes: 2000, env: { [REPLAY_VARIABLE]: answers({ documents: [] }, recorded) } });
  assert.equal(report.outcome, "written");
  assert.deepEqual(report.plan!.documents.map((d) => [d.files, d.filesLeftOut, d.requests]), [[["src/combat/internal.ts", "src/combat/weapons.test.ts", "src/combat/weapons.ts"], 0, 2]]);
  assert.deepEqual(report.notAnalyzed, []);
  assert.equal(readText(dir, SPEC), text("document/expected.md"));
});

test("a proposal in other words is the same rule when it has the same prefix and citation, and new when it has not", () => {
  const document = parseDocument(utf8(text("document/expected.md")), SPEC);
  const [doc] = recorded.documents as unknown as { rules: { prefix: string; text: string; evidence: VerifiedRule["sources"] }[] }[];
  const file: EvidenceFile = {
    schema: 1,
    document: "combat.weapons",
    rules: Object.fromEntries(doc!.rules.map((r) => [`${r.prefix}-01`, { origin: "document" as const, commit: "unknown", time: null, model: "m", digest: `sha256:${"0".repeat(64)}`, sources: r.evidence, tests: [] }])),
    rejected: [],
  };
  const proposal = (prefix: string, sentence: string, lines: [number, number], quote: string): VerifiedRule => ({ prefix, text: sentence, example: "x", confirm_hint: null, sources: [{ path: "src/combat/weapons.ts", lines, quote }], tests: [] });
  const sorted = sortProposals(
    [
      proposal("LASER", "Lasers deal their damage at once.", [16, 16], "target.health -= LASER_DAMAGE;"),
      proposal("LASER", "A laser hit takes 10 health.", [10, 10], "export const LASER_DAMAGE = 10;"),
      proposal("HIT", "a shot that misses deals no damage", [1, 1], "x"),
      proposal("DAMAGE", "Laser damage is immediate.", [16, 16], "target.health -= LASER_DAMAGE;"),
    ],
    document,
    file,
    () => null,
  );
  assert.deepEqual(sorted.matched.map((m) => [m.rule, m.by]), [["LASER-01", "citation"], ["HIT-01", "text"]]);
  // The known weakness: the same behavior under another prefix is taken for new.
  assert.deepEqual(sorted.fresh.map((r) => r.text), ["A laser hit takes 10 health.", "Laser damage is immediate."]);
});

// ---------------------------------------------------------------------------
// By feature (NEW-12 to NEW-15, NEW-18)

const CART: MappedFeature = { name: "Cart", scope: "What is in the cart and its total.", paths: ["src/cart/**"] };
const CHECKOUT: MappedFeature = { name: "Checkout", scope: "Paying for a cart.", paths: ["src/checkout/**", "src/payment/**", "test/checkout/**"] };
const SHOP = {
  "src/cart/cart.ts": "export function total(prices: number[]): number {\n  return Math.round(prices.reduce((a, b) => a + b, 0));\n}\n",
  "src/checkout/pay.ts": "export function pay(amount: number): string {\n  return amount > 0 ? \"paid\" : \"nothing to pay\";\n}\n",
  "src/payment/server.ts": "export const port = Number(process.env.PAY_PORT ?? 7001);\n",
  "test/checkout/pay.test.ts": "test(\"an empty cart has nothing to pay\", () => {});\n",
  "tools/build.ts": "export const build = 1;\n",
  "vendor/lib/decoder.js": "module.exports = 1;\n",
};
function shop(more: Record<string, string> = {}): string {
  const dir = folder({ ...SHOP, ...more });
  git(dir, "init", "-q");
  commitAll(dir);
  return dir;
}

type Answered = Record<string, unknown>;
const ruleOf = (prefix: string, sentence: string, path: string, quote: string, level: "behavior" | "implementation" = "behavior", lines: [number, number] = [1, 3], tests: unknown[] = []): Answered => ({
  prefix, text: sentence, example: `Example: ${sentence}`, evidence: [{ path, lines, quote }], tests, confirm_hint: null, level,
});
/** What a reading request answers for these rules to come of it: findings with their text. How each is worded as a rule is remembered for `ScriptedClaude`. */
const foundIn = (rules: Answered[], left_out: unknown[] = []): Answered => ({
  findings: rules.map(({ prefix, text: statement, example, ...finding }) => (WORDED.set(statement as string, { prefix, example }), { statement, ...finding })),
  left_out,
});
const WORDED = new Map<string, Answered>();
const TOTAL = ruleOf("TOTAL", "A cart's total is rounded to a whole number.", "src/cart/cart.ts", "Math.round(");
const EMPTY = ruleOf("EMPTY", "An empty cart cannot be paid for.", "src/checkout/pay.ts", "nothing to pay", "behavior", [1, 3], [{ path: "test/checkout/pay.test.ts", name: "an empty cart has nothing to pay" }]);
const PORT = ruleOf("PORT", "Payment listens on port 7001 unless PAY_PORT is set.", "src/payment/server.ts", "PAY_PORT ?? 7001", "implementation", [1, 1]);

const decision = (title: string, more: Answered = {}): Answered => ({ title, choice: `${title} as it is.`, why: null, depends_on: "How it works.", change_in: [], rules: [], ...more });
const OVERVIEW = {
  product: { title: "Shop", purpose: "Lets a visitor buy things.", not_done: ["It does not ship anything."], questions: [{ document: "app.cart", question: "What does a cart cost?" }], rebuild_complete: "When every example holds." },
  decisions: [decision("Payment provider")],
};
const NOTHING_WRONG = { documents: [], corrections: [] };
const FAILS = { stdout: "", stderr: "no more answers", code: 1 };

/**
 * A stand-in that goes by what it is asked, because requests can overlap. The
 * answers are by `read:<feature>:<part>`, `write:<feature>`, `write:values`,
 * `document:<n>`, `pick`, `overview` and `audit`; one that is missing fails.
 * Only a writing request without one is answered with a rule for each finding.
 */
class ScriptedClaude extends FakeClaude {
  constructor(answers: Record<string, unknown> = {}) {
    super({});
    const executable = join(this.dir, "bin/claude");
    writeFileSync(executable, readFileSync(executable, "utf8").replace('const stdin = fs.readFileSync(0, "utf8");', `const stdin = fs.readFileSync(0, "utf8");
  const plan = JSON.parse(fs.readFileSync(path.join(home, "plan.json"), "utf8"));
  const log = (what) => fs.appendFileSync(path.join(home, "order.log"), what + "\\n");
  const feature = /<feature-\\w+>\\n- ([^:\\n]+)/.exec(stdin)?.[1];
  const calls = path.join(home, "calls.log");
  const key = /^Task: list what/m.test(stdin) ? "read:" + feature + ":" + (/this is number (\\d+)/.exec(stdin)?.[1] ?? 1)
    : /^Task: write the rules of the project's/m.test(stdin) ? "write:values"
    : /^Task: write the rules of the spec/m.test(stdin) ? "write:" + feature
    : /^Task: write the rules of one/m.test(stdin) ? "document:" + (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").split("\\n").length : 1)
    : /^Task: describe the domain/m.test(stdin) ? "domain"
    : /^Task: (?:say what|name the few)/m.test(stdin) ? "overview" : stdin.includes("<folders-") ? "pick" : "audit";
  log("start " + key);
  const findings = [...stdin.matchAll(/<finding-\\w+ number="(\\d+)"[^>]*>\\n(.*)\\n/g)];
  const echo = { output: { intent: "What it does.", asked_for: [], rules: findings.map(([, n, text]) => ({ prefix: "X", example: "x", confirm_hint: null, ...plan.worded[text], text, findings: [Number(n)] })) } };
  Object.assign(answer, plan.answers[key] ?? (key.startsWith("write:") ? echo : key === "domain" ? { output: { concepts: [], actors: [], transitions: [] } } : ${JSON.stringify(FAILS)}));
  if (plan.slow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, plan.slow);
  log("end " + key);`));
    chmodSync(executable, 0o755);
    this.script(answers);
  }
  /** Undefined is a request that fails, `HANGS` one that is never answered. */
  script(answers: Record<string, unknown>, slow = 0): void {
    const given = Object.entries(answers).map(([key, output]) => [key, output === undefined ? FAILS : output === HANGS ? { hang: true } : { output }]);
    writeFileSync(join(this.dir, "bin/plan.json"), JSON.stringify({ answers: Object.fromEntries(given), worded: Object.fromEntries(WORDED), slow }));
  }
  /** `start` and `end` of each request, as they happened. */
  get order(): string[] {
    const file = join(this.dir, "bin/order.log");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  }
}
const HANGS = Symbol("hangs");

/** What the last steps of an import are answered; undefined for no answer. */
interface Last { readonly overview?: unknown; readonly audit?: unknown; /** The domain request's answer; without one it is an empty model. */ readonly domain?: unknown; readonly hooks?: DocumentHooks; readonly onStep?: (step: string, fake: ScriptedClaude) => void; readonly slow?: number }

/**
 * A run whose reading requests, or without features its requests, are answered
 * in the order of the plan. `write` holds answers to writing requests by
 * feature or `values`. The import's last steps have answers of their own, and
 * the audit is left out unless a test is about it.
 */
async function mapped(dir: string, responses: unknown[], options: DocumentOptions, write: Record<string, unknown> = {}, last: Last = {}): Promise<{ report: DocumentReport; prompts: string[]; writes: string[]; lastPrompts: string[]; domainPrompts: string[]; order: string[] }> {
  const fake = new ScriptedClaude();
  let keys: string[] = [];
  const report = await documentCode(await resolveProject(dir), { yes: true, env: fake.env, audit: false, ...options }, {
    ...last.hooks,
    progress: (event) => {
      last.hooks?.progress?.(event);
      if (event.type === "plan") {
        keys = event.plan.documents.flatMap((d) => Array.from({ length: d.requests }, (_, i) => (d.feature === null ? "" : `read:${d.feature}:${i + 1}`))).map((k, i) => k || `document:${i + 1}`);
        fake.script({
          ...Object.fromEntries(keys.flatMap((key, i) => (i < responses.length ? [[key, responses[i]]] : []))),
          ...Object.fromEntries(Object.entries(write).map(([name, answer]) => [`write:${name}`, answer])),
          overview: "overview" in last ? last.overview : OVERVIEW,
          audit: "audit" in last ? last.audit : NOTHING_WRONG,
          ...("domain" in last ? { domain: last.domain } : {}),
        }, last.slow);
      }
      if (event.type === "step") last.onStep?.(event.step, fake);
    },
  });
  const all = fake.calls.map((c) => c.stdin);
  const about = (p: string): string => `read:${/<feature-\w+>\n- ([^:\n]+)/.exec(p)?.[1]}:${/this is number (\d+)/.exec(p)?.[1] ?? 1}`;
  const is = (task: RegExp) => (p: string): boolean => task.test(p);
  return {
    report,
    prompts: all.filter(is(/^Task: (?:list what|write the rules of one)/m)).sort((a, b) => keys.indexOf(about(a)) - keys.indexOf(about(b))),
    writes: all.filter(is(/^Task: write the rules of the/m)),
    lastPrompts: all.filter(is(/^Task: (?:say what the product|name the few choices|read the )/m)),
    domainPrompts: all.filter(is(/^Task: describe the domain/m)),
    order: fake.order,
  };
}
const allSpecs = (dir: string): string[] => Object.keys(kept(dir)).filter((p) => p.startsWith("specs/")).sort();
/** Without the two documents every import ends with. */
const specFiles = (dir: string): string[] => allSpecs(dir).filter((p) => !/\/(?:product|decisions)\.md$/.test(p));
const rulesIn = (dir: string, path: string): string[] => parseDocument(utf8(readText(dir, path)), path).rules.map((r) => `${r.id} ${r.text}`);

test("NEW-12, NEW-14: a feature of several folders is one document, and exact values go to the one implementation document", async () => {
  const dir = shop();
  await run(dir, "init", "--no-connect");
  const { report } = await mapped(dir, [foundIn([TOTAL]), foundIn([EMPTY, PORT])], { features: [CHECKOUT, CART] });
  assert.equal(report.outcome, "written", JSON.stringify([report.errors, report.reason]));
  assert.deepEqual(specFiles(dir), ["specs/app/cart.md", "specs/app/checkout.md", "specs/implementation.md"]);

  const checkout = parseDocument(utf8(readText(dir, "specs/app/checkout.md")), "specs/app/checkout.md");
  // The plan names a feature's document and says what it covers, and a feature is never the product.
  assert.deepEqual([checkout.id, checkout.meta!.kind, checkout.meta!.title, checkout.meta!.paths], ["app.checkout", "behavior", "Checkout", CHECKOUT.paths]);
  assert.deepEqual(rulesIn(dir, "specs/app/checkout.md"), ["EMPTY-01 An empty cart cannot be paid for."]);
  assert.deepEqual(evidence(dir, "app.checkout").rules["EMPTY-01"]!.tests, [{ path: "test/checkout/pay.test.ts", name: "an empty cart has nothing to pay" }]);

  const values = parseDocument(utf8(readText(dir, "specs/implementation.md")), "specs/implementation.md");
  assert.deepEqual([values.id, values.meta!.kind, values.meta!.paths], ["app.implementation", "implementation", ["src/payment/**"]]);
  assert.deepEqual(rulesIn(dir, "specs/implementation.md"), ["PORT-01 Payment listens on port 7001 unless PAY_PORT is set."]);
  assert.deepEqual(evidence(dir, "app.implementation").rules["PORT-01"]!.sources, [{ path: "src/payment/server.ts", lines: [1, 1], quote: "PAY_PORT ?? 7001" }]);
  assert.deepEqual(report.documents.map((d) => [d.id, d.state, d.created, d.added]), [
    ["app.cart", "written", true, ["app.cart#TOTAL-01"]],
    ["app.checkout", "written", true, ["app.checkout#EMPTY-01"]],
    ["app.implementation", "written", true, ["app.implementation#PORT-01"]],
  ]);
  assert.equal((await run(dir, "check")).code, 0);
});

test("NEW-13: each request names all features, the one it is about and what each kind of document is for", async () => {
  const dir = shop({ "specs/old.md": text("patch/before.md") });
  await run(dir, "init", "--no-connect");
  const old = parseDocument(utf8(text("patch/before.md")), "specs/old.md");
  const { report, prompts, writes } = await mapped(dir, [foundIn([TOTAL]), foundIn([EMPTY])], { features: [CART, CHECKOUT] });
  assert.deepEqual([prompts.length, writes.length], [2, 2]);
  const [cart, checkout] = ["- Cart: What is in the cart and its total.", "- Checkout: Paying for a cart."];
  for (const [prompt, name] of [[prompts[0]!, cart], [prompts[1]!, checkout], [writes[0]!, cart], [writes[1]!, checkout]] as const) {
    assert.match(prompt, new RegExp(`<feature-\\w+>\\n${name.replaceAll(".", "\\.")}\\n</feature-`));
    assert.match(prompt, /<features-\w+>\n- Cart: What is in the cart and its total\.\n- Checkout: Paying for a cart\.\n/);
    assert.ok(prompt.includes(`- ${old.meta!.title}`), "a feature documented before is one too");
    assert.match(prompt, /Leave behavior that belongs to another feature to that feature/);
    for (const kind of ["product", "behavior", "architecture", "implementation", "decision"]) assert.match(prompt, new RegExp(`\\n  ${kind}: \\w`));
  }
  assert.match(prompts[0]!, /left_out/);
  // What the documents before it say is told to the next one, so that nothing is written twice.
  assert.doesNotMatch(writes[0]!, /<other-rule/);
  assert.match(writes[1]!, /<other-rule-\w+ doc="combat\.cart" id="TOTAL">\nA cart's total is rounded/);
  assert.ok(report.preview!.items.some((i) => i.path === "list of features"), "the list is in the preview");
});

test("NEW-03: the model is given no number of rules to aim for, unless the developer set a limit", async () => {
  const dir = fixtureRepository();
  await run(dir, "init", "--no-connect");
  const fake = new FakeClaude({ output: recorded });
  const options = { paths: ["src/combat"], yes: true, env: fake.env, dryRun: true };
  await documentCode(await resolveProject(dir), options);
  await documentCode(await resolveProject(dir), { ...options, maxRules: 2 });
  const [free, limited] = fake.calls.map((c) => c.stdin);
  assert.match(free!, /Each rule is one whole capability or mechanic with the conditions that matter, not one detail of it/);
  assert.match(free!, /Give as many rules as there are requirements/);
  assert.doesNotMatch(free!, /at most \d|\d+ rules|\d+ to \d+/i);
  assert.match(limited!, /At most 2 rules/);
});

test("NEW-05, NEW-12: documenting the same features again changes no bytes, whatever level a rule is given the second time", async () => {
  const dir = shop();
  await run(dir, "init", "--no-connect");
  const features = [CART, CHECKOUT];
  await mapped(dir, [foundIn([TOTAL]), foundIn([EMPTY, PORT])], { features });
  commitAll(dir);
  const before = kept(dir);
  // The second time the port comes back as behavior in other words, and the behavior as a value.
  const swapped = foundIn([{ ...EMPTY, level: "implementation" }, { ...PORT, level: "behavior", text: "The payment port is 7001." }]);
  const { report, writes } = await mapped(dir, [foundIn([TOTAL]), swapped], { features });
  assert.deepEqual(kept(dir), before);
  assert.equal(report.outcome, "unchanged");
  assert.deepEqual(report.plan!.documents.map((d) => [d.existing?.id, d.feature, d.files.length]), [["app.cart", "Cart", 1], ["app.checkout", "Checkout", 3]]);
  const matched = (id: string) => report.documents.find((d) => d.id === id)!.matched.map((m) => [m.doc ?? null, m.rule, m.by]);
  assert.deepEqual([matched("app.checkout"), matched("app.implementation")], [[["app.implementation", "PORT-01", "citation"]], [["app.checkout", "EMPTY-01", "text"]]]);
  assert.ok(writes.every((p) => /<(?:other|existing)-rule-\w+ doc="app\.implementation" id="PORT-01"/.test(p)), "every document is told the values there are");
  assert.match(writes[1]!, /<existing-rule-\w+ doc="app\.checkout" id="EMPTY-01">/);

  // A value a person rejected does not come back, as neither level.
  assert.equal((await run(dir, "reject", "app.implementation#PORT-01")).code, 0);
  commitAll(dir);
  const after = kept(dir);
  const { report: third } = await mapped(dir, [foundIn([PORT]), swapped], { features: [{ ...CHECKOUT, name: "Checkout" }, { ...CART, name: "Cart" }] });
  assert.deepEqual(kept(dir), after);
  assert.equal(third.documents.find((d) => d.id === "app.checkout")!.suppressed.length, 1);
});

test("NEW-12: the rest of a feature joins the document that covers part of it, and an existing implementation document is used", async () => {
  const dir = shop();
  await run(dir, "init", "--no-connect");
  await mapped(dir, [foundIn([EMPTY])], { features: [{ ...CHECKOUT, paths: ["src/checkout/**"] }] });
  put(dir, { "specs/values.md": "---\nschema: 1\nid: shop.values\nkind: implementation\nstatus: draft\ntitle: Values\n---\n\n## Intent\nValues.\n\n## Requirements\n\n## Examples\n" });
  commitAll(dir);
  const { report } = await mapped(dir, [foundIn([PORT])], { features: [CHECKOUT] });
  assert.equal(report.outcome, "written", JSON.stringify(report.errors));
  assert.deepEqual(specFiles(dir), ["specs/app/checkout.md", "specs/values.md"]);
  assert.deepEqual(parseDocument(utf8(readText(dir, "specs/app/checkout.md")), "x.md").meta!.paths, CHECKOUT.paths);
  assert.deepEqual(rulesIn(dir, "specs/values.md"), ["PORT-01 Payment listens on port 7001 unless PAY_PORT is set."]);
  assert.deepEqual(parseDocument(utf8(readText(dir, "specs/values.md")), "x.md").meta!.paths, ["src/payment/**"]);
});

test("a feature map groups what the survey found, adds nothing to it, and is refused when it is not one", async () => {
  const dir = shop({ "src/cart/.env": "KEY=1\n", "src/cart/key.pem": "x\n", ".gitignore": "src/cart/local.ts\n" });
  put(dir, { "src/cart/local.ts": "export const local = 1;\n" });
  git(dir, "add", "-f", "src/cart/local.ts");
  commitAll(dir);
  await run(dir, "init", "--no-connect");
  const project = await resolveProject(dir);
  const seen = await documentCode(project, { offline: true, features: [{ name: "All of it", scope: "", paths: ["src/cart/**", "src/cart/local.ts", "src/cart/.env", "src/cart/key.pem"] }, { name: "Gone", scope: "", paths: ["src/gone/**"] }] });
  assert.deepEqual(seen.plan!.documents.map((d) => d.files), [["src/cart/cart.ts"]]);
  assert.ok(seen.notAnalyzed.some((n) => n.what === "Gone" && /no tracked files/.test(n.reason)));

  const runs = (await listRuns(project)).runs.length;
  for (const [bad, why] of [
    [[{ ...CART, paths: ["../other/**"] }], /relative to the project root/],
    [[{ ...CART, paths: ["/etc/**"] }], /relative to the project root/],
    [[{ ...CART, name: "Two\nlines" }], /single line/],
    [[CART, { ...CART, name: "cart" }], /two features are named/],
    [[], /not valid/],
    ["src", /not valid/],
  ] as const) {
    assert.throws(() => checkFeatureMap(bad), why);
    await assert.rejects(documentCode(project, { features: bad as unknown as MappedFeature[] }), why);
  }
  assert.equal((await listRuns(project)).runs.length, runs, "a wrong map is no run");
});

test("NEW-18: vendored code, licenses, asset metadata and fixtures are left out and named, unless the developer names them", async () => {
  for (const path of ["vendor/a/b.go", "app/node_modules/x/i.js", "src/third_party/z.c", "LICENSE", "public/fonts/OFL.txt", "src/x/LICENSE-MIT", "Assets/gun.fbx.meta", "test/fixtures/a.ts", "src/__snapshots__/a.snap", "pkg/testdata/a.go"]) assert.ok(notOwnBehavior(path), path);
  // What may be a feature is not decided by its name.
  for (const path of ["src/vendor/list.ts", "src/fixtures/match.ts", "src/license.ts", "src/licenses/check.ts", "src/notice.ts", "src/meta.ts", "docs/license-server.md"]) assert.equal(notOwnBehavior(path), null, path);

  const dir = shop({ "src/cart/LICENSE": "Permission is granted\n", "src/cart/font.json": "{}\n" });
  await run(dir, "init", "--no-connect");
  const answer = foundIn([TOTAL], [{ path: "src/cart/font.json", reason: "metadata of a font" }, { path: "not/sent.ts", reason: "x" }]);
  const { report, prompts } = await mapped(dir, [answer], { features: [CART] });
  assert.doesNotMatch(prompts[0]!, /Permission is granted/);
  assert.match(prompts[0]!, /Give no findings about code the project did not write, licenses, asset metadata or test fixtures/);
  const said = new Map(report.notAnalyzed.map((n) => [n.what, n.reason]));
  assert.match(said.get("vendor")!, /code the project did not write; name it to document it/);
  assert.match(said.get("src/cart/LICENSE")!, /a license/);
  assert.match(said.get("tools/")!, /in none of the features/);
  assert.match(said.get("src/cart/font.json")!, /read and left out: metadata of a font/);
  assert.equal(said.has("not/sent.ts"), false);
  assert.deepEqual(report.plan!.setAside.map((a) => a.path).filter((p) => !p.startsWith("src/checkout") && !p.startsWith("src/payment") && !p.startsWith("test/")), ["src/cart/LICENSE", "vendor", "tools/"]);

  // Without a map the same holds, and naming it is enough.
  const project = await resolveProject(dir);
  const files = async (...paths: string[]): Promise<string[]> => (await documentCode(project, { paths, offline: true })).plan!.documents.flatMap((d) => d.files);
  assert.equal((await files()).some((f) => /vendor|LICENSE/.test(f)), false);
  assert.deepEqual(await files("vendor/lib"), ["vendor/lib/decoder.js"]);
  assert.deepEqual(await files("src/cart/LICENSE"), ["src/cart/LICENSE"]);
  const { prompts: named } = await mapped(dir, [{ documents: [] }], { paths: ["vendor/lib"], dryRun: true });
  assert.match(named[0]!, /The developer named \["vendor\/lib"\]/);
});

const item = (path: string, content: string): OutboundItem => ({ path, kind: "file", lines: null, text: content, bytes: Buffer.byteLength(content), redactions: 0 });
const lines = (count: number, width: number, name = "line"): string => Array.from({ length: count }, (_, i) => `${name} ${i + 1} `.padEnd(width - 1, "x") + "\n").join("");

test("NEW-15: batches keep a test with its code, split large files by lines and leave nothing out", () => {
  const size = (batch: readonly OutboundItem[]): number => batch.reduce((n, f) => n + f.bytes, 0);
  const files = [
    item("src/a.ts", lines(5, 100)), item("test/a.test.ts", lines(3, 100)),
    item("src/b.ts", lines(6, 100)), item("src/b.test.ts", lines(2, 100)),
    item("test/flow.test.ts", 'import { c } from "../src/deep/c.ts";\n'), item("src/deep/c.ts", lines(4, 100)),
    item("src/big.ts", lines(25, 100)), item("src/big.test.ts", lines(2, 100, "test")),
    item("src/both.ts", lines(14, 100)), item("src/both.test.ts", lines(13, 100)),
  ];
  const batches = batchFiles(files, 1000);
  for (const batch of batches) assert.ok(size(batch) <= 1000, String(size(batch)));
  const withFile = (path: string) => batches.filter((b) => b.some((f) => f.path === path));
  for (const [test, code] of [["test/a.test.ts", "src/a.ts"], ["src/b.test.ts", "src/b.ts"], ["test/flow.test.ts", "src/deep/c.ts"], ["src/big.test.ts", "src/big.ts"], ["src/both.test.ts", "src/both.ts"]] as const) {
    for (const batch of withFile(test)) assert.ok(batch.some((f) => f.path === code), `${test} goes with ${code}`);
    assert.ok(withFile(test).length > 0);
  }
  assert.equal(withFile("src/big.test.ts").length, withFile("src/big.ts").length, "a small test is with every part of its code");
  // Put together, the parts are the file, each under its own line numbers.
  for (const file of files) {
    const parts = [...new Map(batches.flat().filter((f) => f.path === file.path).map((f) => [f.lines?.[0] ?? 1, f])).values()].sort((a, b) => (a.lines?.[0] ?? 1) - (b.lines?.[0] ?? 1));
    assert.equal(parts.map((f) => f.text).join(""), file.text, file.path);
    for (const f of parts) if (f.lines) assert.ok(f.text.startsWith(`${file.path === "src/big.test.ts" ? "test" : "line"} ${f.lines[0]} `));
  }

  assert.equal(batchFiles([item("README.md", lines(1400, 100))]).length, 2, "a README of 140 KB is two requests");
  assert.equal(batchFiles([1, 2, 3, 4].map((n) => item(`src/${n}.ts`, lines(1100, 100)))).length, 4, "440 KB are four");
  assert.deepEqual(batchFiles([item("a.ts", "")], 10).length, 1);
  assert.deepEqual(batchFiles([]), []);
  const endless = batchFiles([item("a.json", "x".repeat(50)), item("b.ts", "y\n")], 10);
  assert.deepEqual(endless.flat().map((f) => f.path).sort(), ["a.json", "b.ts"], "even a line longer than a request is sent");
});

/** A feature of two files that take two requests, and a file of 300 lines that is read in parts. */
function large(): { dir: string; options: DocumentOptions } {
  const dir = shop({ "src/cart/cart.ts": `${lines(150, 40)}export const LIMIT = 99;\n${lines(149, 40)}` });
  return { dir, options: { features: [CART], budgetBytes: 6000 } };
}
const FIRST = ruleOf("LINE", "The first line counts.", "src/cart/cart.ts", "line 1 ", "behavior", [1, 1]);
const LIMIT = ruleOf("LIMIT", "A cart holds up to 99 things.", "src/cart/cart.ts", "LIMIT = 99", "behavior", [151, 151]);

test("NEW-15: a feature too large for one request is read over several, and one last request sees all findings and writes the document", async () => {
  const { dir, options } = large();
  await run(dir, "init", "--no-connect");
  const cited = ruleOf("OTHER", "Line 1 is there.", "src/cart/cart.ts", "line 1 ", "behavior", [1, 1]);
  // The second request cites a line only the first was sent.
  const { report, prompts, writes, order } = await mapped(dir, [foundIn([FIRST, PORT_IN_CART]), foundIn([LIMIT, cited])], options);
  assert.equal(report.outcome, "written", JSON.stringify([report.errors, report.notAnalyzed]));
  assert.deepEqual([prompts.length, writes.length], [2, 2]);
  assert.deepEqual(specFiles(dir), ["specs/app/cart.md", "specs/implementation.md"]);
  assert.deepEqual(rulesIn(dir, "specs/app/cart.md"), ["LINE-01 The first line counts.", "LIMIT-01 A cart holds up to 99 things."]);
  assert.deepEqual(evidence(dir, "app.cart").rules["LIMIT-01"]!.sources, [{ path: "src/cart/cart.ts", lines: [151, 151], quote: "LIMIT = 99" }]);
  assert.deepEqual(report.write.evidenceRejected.map((e) => e.reason), ["the quote is not in src/cart/cart.ts:1-1"], "only what a request was sent can be cited in its answer");

  assert.ok(order.indexOf("start write:Cart") > order.indexOf("end read:Cart:1") && order.indexOf("start write:Cart") > order.indexOf("end read:Cart:2"));
  assert.match(writes[0]!, /<finding-\w+ number="1" files="src\/cart\/cart\.ts">\nThe first line counts\.\nCode: line 1\n/);
  assert.match(writes[0]!, /number="2" files="src\/cart\/cart\.ts">\nA cart holds up to 99 things\./);
  assert.doesNotMatch(writes[0]!, /Line 1 is there|The limit is a constant/, "neither a finding with a wrong citation nor an exact value");
  for (const [i, prompt] of prompts.entries()) {
    assert.doesNotMatch(prompt, /<(?:existing-rule|other-rule|finding)-/, "a reading request does not depend on another");
    assert.match(prompt, new RegExp(`read over 2 requests and this is number ${i + 1}`));
  }
  assert.match(prompts[1]!, /<file-\w+ path="src\/cart\/cart\.ts" lines="\d+-300">\n\d+\| /);
  assert.match(prompts[1]!, /151\| export const LIMIT = 99;/);

  const parts = report.preview!.items.filter((i) => i.path === "src/cart/cart.ts").map((i) => i.lines!);
  assert.deepEqual([parts[0]![0], parts[0]![1] + 1, parts[1]![1]], [1, parts[1]![0], 300], "the preview shows which lines go");
  assert.ok(!report.preview!.items.some((i) => i.path === FOUND_ITEM));
  assert.deepEqual(report.plan!.documents.map((d) => [d.files, d.requests, d.filesLeftOut]), [[["src/cart/cart.ts"], 2, 0]]);
  assert.equal(report.documents[0]!.files, 1);

  // How many findings became how many rules is in the report, the run record and what the command prints.
  assert.deepEqual(report.documents.map((d) => [d.id, d.findings, d.added.length, d.message]), [["app.cart", 2, 2, "2 rules from 2 findings"], ["app.implementation", 1, 1, "1 rule from 1 finding"]]);
  assert.equal((await recordOf(dir, report)).documents.find((d) => d.id === "app.cart")!.message, "2 rules from 2 findings");
  const { formatDocumentReport } = await import("../src/cli/document.ts");
  assert.match(formatDocumentReport(report), /app\.cart: written, 2 rules from 2 findings/);

  // Again, after a commit: nothing new.
  commitAll(dir);
  const before = kept(dir);
  assert.equal((await mapped(dir, [foundIn([FIRST]), foundIn([LIMIT])], options)).report.outcome, "unchanged");
  assert.deepEqual(kept(dir), before);
});
const PORT_IN_CART = ruleOf("SPOT", "The limit is a constant in the cart file.", "src/cart/cart.ts", "line 2 ", "implementation", [2, 2]);

test("NEW-15: a dry run over several requests shows one document and one implementation document, and writes neither", async () => {
  const { dir, options } = large();
  await run(dir, "init", "--no-connect");
  const before = kept(dir);
  const { report } = await mapped(dir, [foundIn([FIRST, PORT_IN_CART]), foundIn([FIRST, LIMIT])], { ...options, dryRun: true });
  assert.equal(report.outcome, "dry-run", JSON.stringify(report.errors));
  assert.deepEqual(kept(dir), before);
  assert.deepEqual(report.write.diff.match(/^\+\+\+ b\/specs\/.*/gm)?.map((l) => l.slice(6)), ["specs/app/cart.md", "specs/implementation.md", "specs/app/product.md", "specs/app/decisions.md"]);
  assert.deepEqual(report.write.rules.added, ["app.cart#LINE-01", "app.cart#LIMIT-01", "app.implementation#SPOT-01"]);
  assert.deepEqual(report.documents.map((d) => [d.id, d.created, d.message]), [["app.cart", true, "dry run: 2 rules would be added from 2 findings"], ["app.implementation", true, "dry run: 1 rule would be added from 1 finding"]]);
});

test("NEW-15: when a reading request fails the document is written from the others, and the report says what was not read", async () => {
  const { dir, options } = large();
  await run(dir, "init", "--no-connect");
  for (const failing of [{ nonsense: true }, undefined]) {
    const { report } = await mapped(dir, [failing, foundIn([LIMIT])], { ...options, dryRun: failing === undefined });
    assert.deepEqual([report.outcome, report.ok, report.documents[0]!.state, report.documents[0]!.added], ["not-analyzed", false, failing ? "written" : "not-analyzed", failing ? ["app.cart#LIMIT-01"] : []]);
    assert.match(report.reason!, /Cart: 1 of the 2 requests that read its files got no usable answer/);
    assert.match(report.documents[0]!.message!, /1 of the 2 requests that read its files/);
    assert.ok(report.notAnalyzed.some((n) => n.what === "src/cart/cart.ts" && /request 1 of 2/.test(n.reason)));
  }
  assert.deepEqual(rulesIn(dir, "specs/app/cart.md"), ["LIMIT-01 A cart holds up to 99 things."]);
  assert.equal((await run(dir, "check")).code, 0);
});

test("NEW-15, UI-06: stopping while a feature is read or before it is written leaves whole documents of the features before it", async () => {
  for (const at of ["Reading the code", "Writing the document"]) {
    const dir = shop();
    await run(dir, "init", "--no-connect");
    const stop = new AbortController();
    const { report, order } = await mapped(dir, [foundIn([TOTAL]), foundIn([EMPTY, PORT])], { features: [CART, CHECKOUT], signal: stop.signal }, {}, { onStep: (step) => {
      if (step === at && existsSync(join(dir, "specs/app/cart.md"))) stop.abort();
    } });
    assert.deepEqual([report.outcome, report.documents.map((d) => [d.key, d.state])], ["cancelled", [["src/cart/**", "written"], ["src/checkout/**", "cancelled"]]], at);
    assert.deepEqual(specFiles(dir), ["specs/app/cart.md"]);
    assert.ok(!order.includes("start write:Checkout"));
    assert.equal((await run(dir, "check")).code, 0);
  }
});

test("NEW-20: when writing fails or is unusable the findings are not written as rules, and nothing is asked twice", async () => {
  for (const [answer, why] of [
    [undefined, /Claude Code failed with exit code 1/],
    [{ nonsense: true }, /the response is not valid/],
    [{ intent: "x", asked_for: [], rules: [{ prefix: "A", text: "A cart is nice.", example: "x", confirm_hint: null, findings: [] }] }, /none of the 1 rule it gave can be used; the first was dropped because it names no finding/],
  ] as const) {
    const dir = shop();
    await run(dir, "init", "--no-connect");
    const { report, writes } = await mapped(dir, [foundIn([TOTAL]), foundIn([EMPTY, PORT])], { features: [CART, CHECKOUT] }, { Cart: answer });
    assert.deepEqual([report.outcome, report.documents.map((d) => [d.key, d.state])], ["not-analyzed", [["src/cart/**", "not-analyzed"], ["src/checkout/**", "written"], ["specs/implementation.md", "written"]]]);
    assert.match(report.documents[0]!.message!, /its 1 finding were not written as rules/);
    assert.match(report.documents[0]!.message!, why);
    assert.ok(report.notAnalyzed.some((n) => n.what === "src/cart/**" && why.test(n.reason)));
    assert.match(report.reason!, /no usable answer for 1 of 3 documents/);
    assert.deepEqual(specFiles(dir), ["specs/app/checkout.md", "specs/implementation.md"]);
    assert.equal(writes.length, 3);
  }

  // The same for the implementation document: the features stay.
  const dir = shop();
  await run(dir, "init", "--no-connect");
  const { report } = await mapped(dir, [foundIn([TOTAL]), foundIn([EMPTY, PORT])], { features: [CART, CHECKOUT] }, { values: undefined });
  assert.deepEqual([report.outcome, report.documents.at(-1)!.id, report.documents.at(-1)!.state], ["not-analyzed", "app.implementation", "not-analyzed"]);
  assert.deepEqual(specFiles(dir), ["specs/app/cart.md", "specs/app/checkout.md"]);
});

test("NEW-15: independent reading requests overlap, never more than four, and usage, answers and failures stay right", async () => {
  const dir = shop({ "src/cart/cart.ts": lines(1000, 40) });
  await run(dir, "init", "--no-connect");
  const responses = Array.from({ length: 7 }, (_, i) => foundIn([ruleOf(`P${"ABCDEFG"[i]}`, `Part ${"abcdefg"[i]} counts.`, "src/cart/cart.ts", "line 1", "behavior", [1, 1])]));
  const options = { features: [CART], budgetBytes: 6000 };
  const { report, prompts, order } = await mapped(dir, responses, options, {}, { slow: 300 });
  assert.equal(prompts.length, 7);
  let [now, most] = [0, 0];
  for (const line of order) {
    now += line.startsWith("start") ? 1 : -1;
    most = Math.max(most, now);
  }
  assert.ok(most > 1 && most <= 4, `${most} at once`);
  // Seven to read, one to write, one for the domain model, one for the product document: each counted once.
  assert.equal(report.usage!.requests, 10);
  assert.equal(report.usage!.inputTokens, 100);
  // Only the first request was sent line 1, so every other finding is dropped, each under its own statement.
  assert.deepEqual(report.write.evidenceRejected.map((e) => e.rule), ["b", "c", "d", "e", "f", "g"].map((p) => `app.cart, finding: Part ${p} counts.`));

  // Stopped while several are under way: all of them end, and the run is recorded as cancelled.
  const other = shop({ "src/cart/cart.ts": lines(1000, 40) });
  await run(other, "init", "--no-connect");
  const stop = new AbortController();
  const fake = new ScriptedClaude(Object.fromEntries(responses.map((_, i) => [`read:Cart:${i + 1}`, HANGS])));
  const going = documentCode(await resolveProject(other), { ...options, yes: true, env: fake.env, signal: stop.signal });
  for (let i = 0; i < 400 && fake.calls.length < 4; i += 1) await new Promise((done) => setTimeout(done, 25));
  stop.abort();
  const cancelled = await going;
  assert.deepEqual([cancelled.outcome, fake.calls.length, specFiles(other)], ["cancelled", 4, []]);
  assert.equal((await recordOf(other, cancelled)).outcome, "cancelled");
  for (const { pid } of fake.calls) assert.throws(() => process.kill(pid, 0), "no request is left behind");
});

test("--max-rules limits what the writing request adds to a document, and names the rest", async () => {
  const { dir, options } = large();
  await run(dir, "init", "--no-connect");
  const { report, prompts, writes } = await mapped(dir, [foundIn([FIRST]), foundIn([LIMIT])], { ...options, maxRules: 1 });
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0]!, /At most/);
  assert.match(writes[0]!, /At most 1 rules/);
  assert.deepEqual(rulesIn(dir, "specs/app/cart.md"), ["LINE-01 The first line counts."]);
  assert.deepEqual(report.documents[0]!.overLimit.map((r) => r.prefix), ["LIMIT"]);
  assert.ok(report.notAnalyzed.some((n) => /1 more new rule was proposed than the 1 one run adds/.test(n.reason)));
});

const written = (prefix: string, sentence: string, findings: number[], more: Answered = {}): Answered => ({ prefix, text: sentence, example: "In 1999, 77 of them.", confirm_hint: null, findings, ...more });

test("NEW-20: the writing request asks for product decisions and leaves engineering decisions out, with no number of rules to aim for", async () => {
  const dir = shop();
  await run(dir, "init", "--no-connect");
  const { prompts, writes } = await mapped(dir, [foundIn([TOTAL]), foundIn([EMPTY, PORT])], { features: [CART, CHECKOUT] });
  const { readingRequest, writingRequest } = await import("../src/model/index.ts");
  const feature = { name: "Cart", scope: "" };
  const system = [
    writingRequest.render({ feature, features: [feature], findings: [], own: [], others: [] }, "m").system,
    readingRequest.render({ feature, features: [feature], files: [] }, "m").system,
  ];
  for (const s of system) {
    assert.match(s, /A product decision is what the person who wanted the product would tell the builder without being asked/);
    assert.match(s, /A design detail is something a person using the product notices, but the person who wanted it would leave to the builder/);
    assert.match(s, /An engineering decision is .*: timeouts, retries, .*error handling in general/);
    assert.match(s, /A program or developer that calls the product is a user of it/);
    assert.match(s, /a product decision is volunteered/);
  }
  assert.match(system[0]!, /neither as a rule here nor in another document instead/);
  assert.match(system[0]!, /Give as many rules as there are requirements, few or many/);
  assert.match(system[0]!, /A detail that only illustrates a rule goes into its example/);
  // What was wanted comes before the rules, and the answer has no low limit that the model would write up to.
  const { WritingResponseSchema } = await import("../src/model/schema.ts");
  assert.deepEqual(Object.keys(WritingResponseSchema.shape), ["intent", "asked_for", "rules", "groups"]);
  assert.match(writes[1]!, /not a list to convert/);
  // Each wish is weighed, and only a core one gets a rule.
  assert.match(writes[1]!, /write one rule for each core wish and none for an extra one/);
  assert.equal(WritingResponseSchema.safeParse({ intent: "x", asked_for: [{ want: "A total", weight: "core" }, { want: "A badge", weight: "extra" }], rules: [] }).success, true);
  assert.equal(WritingResponseSchema.safeParse({ intent: "x", asked_for: ["A total"], rules: [] }).success, false);
  for (const p of [...system, ...prompts, ...writes]) assert.doesNotMatch(p, /\d+ (?:to \d+ )?rules|(?:usually|seldom|about|at most) \d/i);
  assert.match(writes[1]!, /Controls stay here/);
});

test("NEW-20: few rules can come of many findings, and an import says how many", async () => {
  const dir = shop();
  await run(dir, "init", "--no-connect");
  const many = Array.from({ length: 30 }, (_, i) => ruleOf("N", `Detail ${i} of a total.`, "src/cart/cart.ts", "Math.round("));
  const { report } = await mapped(dir, [foundIn(many)], { features: [CART] }, { Cart: { intent: "Adding up.", asked_for: [], rules: [written("TOTAL", "A cart shows what it costs.", [1, 2, 30])] } });
  assert.deepEqual(rulesIn(dir, "specs/app/cart.md"), ["TOTAL-01 A cart shows what it costs."]);
  assert.match(readText(dir, "specs/app/cart.md"), /## Intent\nAdding up\./);
  assert.deepEqual([report.documents[0]!.findings, report.documents[0]!.message], [30, "1 rule from 30 findings"]);
});

test("NEW-21: a rule carries the citations and tests of the findings it names; one that names none, or states a number none of them has, is dropped and reported", async () => {
  const dir = shop();
  await run(dir, "init", "--no-connect");
  const pays = ruleOf("PAY", "Something is paid for.", "src/checkout/pay.ts", "\"paid\"", "behavior", [2, 2]);
  const rules = [
    written("PAY", "A cart is paid for unless it is empty.", [2, 1, 1, 99]),
    written("NONE", "Paying is pleasant.", []),
    written("GONE", "Paying is quick.", [7]),
    written("LATE", "Paying takes up to 45 seconds.", [1, 2]),
    written("WORD", "Paying takes up to forty-five seconds.", [1]),
    written("ZERO", "An amount of 0 is not paid.", [3]),
  ];
  const nothing = ruleOf("ZERO", "Nothing is paid when nothing is due.", "src/checkout/pay.ts", "amount > 0 ?", "behavior", [2, 2]);
  const { report } = await mapped(dir, [foundIn([EMPTY, pays, nothing])], { features: [CHECKOUT] }, { Checkout: { intent: "Paying.", asked_for: [], rules } });
  assert.deepEqual(rulesIn(dir, "specs/app/checkout.md"), ["PAY-01 A cart is paid for unless it is empty.", "ZERO-01 An amount of 0 is not paid."]);
  const { sources, tests } = evidence(dir, "app.checkout").rules["PAY-01"]!;
  assert.deepEqual(sources, [{ path: "src/checkout/pay.ts", lines: [2, 2], quote: "\"paid\"" }, { path: "src/checkout/pay.ts", lines: [1, 3], quote: "nothing to pay" }]);
  assert.deepEqual(tests, [{ path: "test/checkout/pay.test.ts", name: "an empty cart has nothing to pay" }]);
  const said = [
    ["app.checkout [NONE] Paying is pleasant.", "it names no finding it rests on"],
    ["app.checkout [GONE] Paying is quick.", "it names no finding there is, only 7"],
    ["app.checkout [LATE] Paying takes up to 45 seconds.", "it states 45, which none of the findings it names has"],
    ["app.checkout [WORD] Paying takes up to forty-five seconds.", "it states 45, which none of the findings it names has"],
  ];
  assert.deepEqual(report.documents[0]!.rejected.map((r) => [r.rule, r.reason]), said);
  assert.deepEqual((await recordOf(dir, report)).write.evidenceRejected.map((r) => [r.rule, r.reason]), said);
});

test("NEW-27: a feature with distinct parts is written under sub-sections with a description each, and one with a few rules as a flat list", async () => {
  const dir = shop();
  await run(dir, "init", "--no-connect");
  // Ten findings in the cart's one file, each with a quote of its own.
  const quotes = ["export function total", "prices: number[]", "number {", "return", "Math.round(", "prices.reduce(", "(a, b)", "a + b", ", 0)", "=> a"];
  const found = quotes.map((quote, i) => ruleOf("X", `The cart does thing ${"ABCDEFGHIJK"[i]}.`, "src/cart/cart.ts", quote));
  const [FILLING, SUM] = ["Filling the cart", "The total"];
  const rules = [
    written("OWNER", "A cart belongs to one visitor.", [1]),
    written("ADD", "A line can be added to the cart.", [2], { group: FILLING }),
    written("SUM", "The cart shows what its lines cost together.", [3], { group: SUM }),
    written("DROP", "A line can be taken out again.", [4], { group: FILLING }),
    written("MAX", "A cart cannot grow without end.", [5], { group: "Limits" }),
    written("ROUND", "The total is a whole number.", [6], { group: "the  total" }),
    written("MIN", "An empty cart is still a cart.", [7], { group: "Limits" }),
    written("SAVE", "A cart is kept between visits.", [8], { group: "Keeping" }),
    written("CLEAR", "A cart can be emptied in one go.", [9], { group: FILLING }),
    written("TAX", "The total includes tax.", [10], { group: SUM, confirm_hint: null }),
  ];
  const groups = [
    { name: FILLING, description: "How lines get into the cart and out of it." },
    { name: "Nobody", description: "No rule names this one." },
    { name: SUM, description: "What the cart costs. The total follows the lines at once." },
    { name: "Limits", description: "A cart holds up to 50 lines." },
    { name: "Keeping", description: "What stays of a cart." },
  ];
  const pays = ruleOf("PAY", "Something is paid for.", "src/checkout/pay.ts", "\"paid\"", "behavior", [2, 2]);
  const nothing = ruleOf("ZERO", "Nothing is paid when nothing is due.", "src/checkout/pay.ts", "amount > 0 ?", "behavior", [2, 2]);
  const checkout = {
    intent: "Paying.", asked_for: [],
    rules: [written("PAY", "A cart is paid for.", [2], { group: "Paying" }), written("ZERO", "Nothing is paid when nothing is due.", [3], { group: "Paying" }), written("EMPTY", "An empty cart cannot be paid for.", [1], { group: "Refusing" })],
    groups: [{ name: "Paying", description: "How a cart is paid for." }, { name: "Refusing", description: "When paying is refused." }],
  };
  const features = [CART, CHECKOUT];
  const answers = { Cart: { intent: "Holding what a visitor wants.", asked_for: [], rules, groups }, Checkout: checkout };
  const { report, writes } = await mapped(dir, [foundIn(found), foundIn([EMPTY, pays, nothing])], { features }, answers);

  // Rules that name no group that holds come first, then each sub-section with its description above its rules.
  const requirements = (path: string): string => /## Requirements\n([^]*?)\n## Examples/.exec(readText(dir, path))![1]!;
  assert.equal(requirements("specs/app/cart.md"), [
    "- [OWNER-01] {observed} A cart belongs to one visitor.",
    "- [MAX-01] {observed} A cart cannot grow without end.",
    "- [MIN-01] {observed} An empty cart is still a cart.",
    "- [SAVE-01] {observed} A cart is kept between visits.",
    "",
    "### Filling the cart",
    "",
    "How lines get into the cart and out of it.",
    "",
    "- [ADD-01] {observed} A line can be added to the cart.",
    "- [DROP-01] {observed} A line can be taken out again.",
    "- [CLEAR-01] {observed} A cart can be emptied in one go.",
    "",
    "### The total",
    "",
    "What the cart costs. The total follows the lines at once.",
    "",
    "- [SUM-01] {observed} The cart shows what its lines cost together.",
    "- [ROUND-01] {observed} The total is a whole number.",
    "- [TAX-01] {observed} The total includes tax.",
    "",
  ].join("\n"));
  const cart = parseDocument(utf8(readText(dir, "specs/app/cart.md")), "specs/app/cart.md");
  assert.deepEqual(cart.rules.map((r) => [r.id, r.subsection]).filter(([, sub]) => sub !== null), [["ADD-01", FILLING], ["DROP-01", FILLING], ["CLEAR-01", FILLING], ["SUM-01", SUM], ["ROUND-01", SUM], ["TAX-01", SUM]]);
  assert.equal(Object.keys(evidence(dir, "app.cart").rules).length, 10, "every rule keeps its citations, grouped or not");
  // A feature of three rules is a flat list, whatever groups came with them.
  assert.equal(requirements("specs/app/checkout.md"), "- [PAY-01] {observed} A cart is paid for.\n- [ZERO-01] {observed} Nothing is paid when nothing is due.\n- [EMPTY-01] {observed} An empty cart cannot be paid for.\n");
  // What was not written as a sub-section is reported with the reason, and costs no rule.
  const said = (id: string): string[][] => report.documents.find((d) => d.id === id)!.rejected.map((r) => [r.rule, r.reason]);
  assert.deepEqual(said("app.cart"), [
    ['app.cart, sub-section "Limits"', "its description states 50, which no finding of its rules has; its rules are written without it"],
    ['app.cart, sub-section "Keeping"', "only 1 rule names it, and a sub-section is for what several rules have in common; its rules are written without it"],
  ]);
  assert.deepEqual(said("app.checkout"), [["app.checkout, sub-sections", "the document comes to 3 rules, and fewer than 8 are written as a flat list"]]);
  assert.deepEqual([report.documents[0]!.added.length, report.documents[1]!.added.length], [10, 3]);
  assert.equal((await run(dir, "check")).code, 0);
  assert.match(writes[0]!, /- groups: do this last/);
  assert.doesNotMatch(writes[0]!, /sub-sections already/);

  // The same again changes no byte, and the request names the sub-sections there are.
  commitAll(dir);
  const before = kept(dir);
  const again = await mapped(dir, [foundIn(found), foundIn([EMPTY, pays, nothing])], { features }, answers);
  assert.deepEqual(kept(dir), before);
  assert.match(again.writes[0]!, /divided into these sub-sections already: "Filling the cart", "The total"\./);
  assert.doesNotMatch(again.writes[1]!, /sub-sections already/);

  // A new rule that names a sub-section that is there goes to its end; heading and description stay as they are.
  const more = [...found, ruleOf("X", "The cart does thing K.", "src/cart/cart.ts", "a, b")];
  const one = { intent: "x", asked_for: [], rules: [written("GIFT", "A gift costs nothing.", [11], { group: "the total" })], groups: [{ name: "The total", description: "Another description, which is not used." }] };
  const third = await mapped(dir, [foundIn(more), foundIn([EMPTY, pays, nothing])], { features }, { ...answers, Cart: one });
  assert.deepEqual(third.report.documents[0]!.rejected, []);
  assert.ok(requirements("specs/app/cart.md").endsWith("- [GIFT-01] {observed} A gift costs nothing.\n"));
  assert.equal(requirements("specs/app/cart.md").replace("- [GIFT-01] {observed} A gift costs nothing.\n", ""), /## Requirements\n([^]*?)\n## Examples/.exec(before["specs/app/cart.md"]!)![1]!);
});

test("NEW-14: exact values from all features are written after the last one, by topic, and without any there is no implementation document", async () => {
  const dir = shop();
  await run(dir, "init", "--no-connect");
  const place = ruleOf("PLACE", "Prices are rounded in src/cart/cart.ts.", "src/cart/cart.ts", "Math.round(", "implementation");
  const topic = { intent: "Values.", asked_for: [], rules: [written("SETUP", "Payment listens on port 7001, which PAY_PORT changes.", [2, 1])] };
  const { report, writes, order } = await mapped(dir, [foundIn([TOTAL, place]), foundIn([EMPTY, PORT])], { features: [CART, CHECKOUT] }, { values: topic });
  assert.equal(order.filter((l) => l.startsWith("start write")).at(-1), "start write:values");
  assert.match(writes[2]!, /one rule is one topic, such as the ports of all services/);
  assert.match(writes[2]!, /number="1"[^>]*>\nPrices are rounded[^]*number="2"[^>]*>\nPayment listens on port 7001/);
  assert.match(writes[2]!, /<other-rule-\w+ doc="app\.checkout" id="EMPTY">/);
  assert.deepEqual(rulesIn(dir, "specs/implementation.md"), ["SETUP-01 Payment listens on port 7001, which PAY_PORT changes."]);
  assert.deepEqual(parseDocument(utf8(readText(dir, "specs/implementation.md")), "x.md").meta!.paths, ["src/cart/**", "src/payment/**"]);
  assert.equal(report.documents.at(-1)!.message, "1 rule from 2 findings");
  assert.doesNotMatch(readText(dir, "specs/app/checkout.md"), /7001/);

  // No value was found, or none that anybody needs: there is no such document and nothing went wrong.
  for (const [found, asked] of [[[EMPTY], 2], [[EMPTY, PORT], 3]] as const) {
    const without = shop();
    await run(without, "init", "--no-connect");
    const { report: none, writes: sent } = await mapped(without, [foundIn([TOTAL]), foundIn([...found])], { features: [CART, CHECKOUT] }, { values: { intent: "x", asked_for: [], rules: [] } });
    assert.deepEqual([none.outcome, sent.length, specFiles(without)], ["written", asked, ["specs/app/cart.md", "specs/app/checkout.md"]]);
    assert.deepEqual(none.documents.map((d) => d.id), ["app.cart", "app.checkout"]);
  }
});

// ---------------------------------------------------------------------------
// The last steps of an import (NEW-17, NEW-19)

const PAID = ruleOf("PAID", "A cart with a total is paid.", "src/checkout/pay.ts", "\"paid\"");
const FEATURES = { features: [CART, CHECKOUT] };
const ANSWERS = [foundIn([TOTAL]), foundIn([EMPTY, PAID, PORT])];
/** The cart's rule goes where the audit says it belongs. */
const MOVE = { documents: [], corrections: [{ kind: "move", rule: "app.checkout#PAID-01", to: "app.cart", reason: "It is about the cart." }] };
const READ_ME = "# Shop\n\nWe use Stripe because the bank\nrequires it. The key is sk-ant-api03-" + "c4n4ry".repeat(8) + ".\n";
async function shopProject(more: Record<string, string> = {}): Promise<string> {
  const dir = shop(more);
  await run(dir, "init", "--no-connect");
  return dir;
}
const recordOf = async (dir: string, report: DocumentReport) => (await getRun(await resolveProject(dir), report.runId))!;

test("NEW-17: an import leaves one product document that says what it is for, what it does not do, how the specification is organized and when a rebuild is complete", async () => {
  const dir = await shopProject();
  const { report, lastPrompts } = await mapped(dir, ANSWERS, { ...FEATURES, about: "A shop that runs in the browser." });
  assert.equal(report.outcome, "written", JSON.stringify([report.errors, report.reason]));
  const path = "specs/app/product.md";
  const product = parseDocument(utf8(readText(dir, path)), path);
  assert.deepEqual([product.id, product.meta!.kind, product.meta!.title, product.rules.length], ["app.product", "product", "Shop", 0]);
  const written = readText(dir, path);
  assert.match(written, /## Intent\nLets a visitor buy things\./);
  assert.match(written, /## Boundaries\n+- It does not ship anything\./);
  assert.match(written, /## When a rebuild is complete\n+When every example holds\./);
  // Every document is in the table, also one the model gave no question for.
  assert.match(written, /\| app\.cart \| What does a cart cost\? \| Yes \|\n\| app\.checkout \| What does "Checkout" cover\? \| Yes \|/);
  assert.match(written, /\| app\.implementation \| .* \| Only to match it exactly \|/);
  assert.match(written, /\| app\.decisions \| .* \| Read first \|/);
  assert.deepEqual(allSpecs(dir), ["specs/app/cart.md", "specs/app/checkout.md", "specs/app/decisions.md", path, "specs/implementation.md"]);
  assert.equal((await run(dir, "check")).code, 0);

  assert.equal(lastPrompts.length, 1);
  assert.match(lastPrompts[0]!, /<about-\w+>\nA shop that runs in the browser\./);
  assert.match(lastPrompts[0]!, /<features-\w+>\n- Cart: What is in the cart and its total\.\n- Checkout: /);
  assert.match(lastPrompts[0]!, /<rule-\w+ address="app\.checkout#EMPTY-01" files="src\/checkout\/pay\.ts">\nAn empty cart cannot be paid for\./);

  // It is one run, whose record holds everything that was written.
  const { runs } = await listRuns(await resolveProject(dir));
  assert.deepEqual(runs.map((r) => r.command), ["document"]);
  const record = await recordOf(dir, report);
  assert.ok(record.write.filesWritten.includes(path) && record.write.filesWritten.includes("specs/app/decisions.md"));
  assert.ok(record.diff.includes(`+++ b/${path}`) && report.write.diff.includes("+++ b/specs/app/decisions.md"));
  assert.deepEqual(record.closing, report.closing);
  assert.deepEqual([record.closing!.overview.outcome, record.closing!.product!.state, record.documents.find((d) => d.path === path)!.state], ["written", "written", "written"]);
});

test("NEW-17: a decision has a reason only where the README states it, and names only rules and files there are", async () => {
  const dir = await shopProject({ "README.md": READ_ME });
  const decisions = [
    decision("Payment provider", { why: { text: "The bank requires it.", quote: "We use Stripe because the bank requires it" }, change_in: ["src/checkout/pay.ts", "src/made/up.ts"], rules: ["app.checkout#EMPTY-01", "app.checkout#NOPE-09"] }),
    decision("Rounding", { why: { text: "Customers like it.", quote: "because customers like whole numbers" } }),
    decision("Port", { why: { text: "It is short.", quote: "Shop" } }),
    decision("Rule as reason", { why: { text: "Said by a rule.", quote: "An empty cart cannot be paid for." } }),
    decision("Storage"),
  ];
  const { report, lastPrompts } = await mapped(dir, ANSWERS, FEATURES, undefined, { overview: { ...OVERVIEW, decisions } });
  const { decisionsOf } = await import("../src/authoring/index.ts");
  const { loadSpecSet } = await import("../src/documents/index.ts");
  const recorded = decisionsOf(await loadSpecSet(await resolveProject(dir))).decisions;
  assert.deepEqual(recorded.map((d) => [d.title, d.why]), [
    ["Payment provider", 'The bank requires it. (README.md: "We use Stripe because the bank requires it")'],
    ["Rounding", "Not recorded"], ["Port", "Not recorded"], ["Rule as reason", "Not recorded"], ["Storage", "Not recorded"],
  ]);
  assert.deepEqual([recorded[0]!.rules, recorded[0]!.change_in, recorded[4]!.change_in], [["app.checkout#EMPTY-01"], "src/checkout/pay.ts", "Not recorded"]);
  assert.deepEqual(report.closing!.decisions.map((d) => d.state), Array(5).fill("written"));
  // The README goes out as every file does: listed, tagged and redacted.
  assert.match(lastPrompts[0]!, /<readme-\w+ path="README\.md">\n# Shop/);
  assert.ok(lastPrompts[0]!.includes("[redacted]") && !lastPrompts[0]!.includes("c4n4ry"));
  assert.equal(report.preview!.items.find((i) => i.path === "README.md")!.redactions, 1);
});

test("NEW-17: a README that is excluded is not read, and of a very large one only what fits", async () => {
  const dir = await shopProject({ "README.md": READ_ME });
  const settings = readText(dir, ".speckeeper/project.toml");
  writeFileSync(join(dir, ".speckeeper/project.toml"), /^exclude = \[/m.test(settings) ? settings.replace(/^exclude = \[/m, 'exclude = ["README.md", ') : settings.replace(/^id = .*$/m, '$&\nexclude = ["README.md"]'));
  const { report, lastPrompts } = await mapped(dir, ANSWERS, FEATURES, undefined, { overview: { ...OVERVIEW, decisions: [decision("Provider", { why: { text: "The bank.", quote: "because the bank requires it" } })] } });
  assert.doesNotMatch(lastPrompts[0]!, /Stripe/);
  assert.match(lastPrompts[0]!, /There is no README to read/);
  assert.equal(report.closing!.decisions[0]!.why, "Not recorded");

  const large = await shopProject({ "README.md": lines(300, 40, "about") });
  const { report: partly, lastPrompts: sent } = await mapped(large, ANSWERS, { ...FEATURES, budgetBytes: 6000 });
  assert.match(sent[0]!, /The README is longer than what is given here/);
  assert.ok(sent[0]!.includes("about 1 ") && !sent[0]!.includes("about 300 "));
  assert.ok(partly.notAnalyzed.some((n) => n.what === "README.md" && /only lines 1 to \d+ are read/.test(n.reason)));
});

test("NEW-17: a product document and decisions that exist are left as they are, and no second one is made", async () => {
  const own = "---\nschema: 1\nid: shop.about\nkind: product\nstatus: draft\ntitle: Mine\n---\n\n## Intent\nMy words.\n";
  const dir = await shopProject({ "specs/about.md": own });
  const { recordDecisions } = await import("../src/authoring/index.ts");
  await recordDecisions(await resolveProject(dir), { questions: [{ title: "Q", question: "Which?", today: "This." }] });
  commitAll(dir);
  // The product document exists, so only decisions are asked for, whatever the model answers.
  const first = await mapped(dir, ANSWERS, FEATURES);
  assert.equal(readText(dir, "specs/about.md"), own);
  assert.equal(allSpecs(dir).filter((p) => p.endsWith("product.md")).length, 0);
  assert.match(first.lastPrompts[0]!, /Its product document exists and stays as it is/);
  assert.deepEqual([first.report.closing!.product!.state, first.report.closing!.decisions.map((d) => d.state)], ["existing", ["written"]]);

  // Decisions but no product document: an entry of the same title keeps its words.
  const other = await shopProject();
  await recordDecisions(await resolveProject(other), { decisions: [{ title: "payment provider", choice: "Mine.", why: "I said so.", depends_on: "All.", change_in: "Here." }] });
  commitAll(other);
  const { report } = await mapped(other, ANSWERS, FEATURES, undefined, { overview: { ...OVERVIEW, decisions: [decision("Payment Provider"), decision("Storage")] } });
  assert.deepEqual(report.closing!.decisions.map((d) => [d.title, d.state, d.why]), [["payment provider", "existing", "I said so."], ["Storage", "written", "Not recorded"]]);
  const decisionsPath = allSpecs(other).filter((p) => p.endsWith("decisions.md"));
  assert.equal(decisionsPath.length, 1);
  assert.match(readText(other, decisionsPath[0]!), /\*\*Choice today:\*\* Mine\./);
  assert.equal(report.closing!.product!.state, "written");
});

test("NEW-17, NEW-19: a second import over the same project asks for no product document again, changes nothing and still audits", async () => {
  const dir = await shopProject();
  await mapped(dir, ANSWERS, FEATURES);
  commitAll(dir);
  const before = kept(dir);
  const { report, lastPrompts } = await mapped(dir, ANSWERS, { ...FEATURES, audit: true });
  assert.deepEqual(kept(dir), before);
  assert.deepEqual([report.outcome, report.closing!.overview.outcome, report.closing!.audit.outcome], ["unchanged", "unchanged", "unchanged"]);
  assert.equal(lastPrompts.length, 1, "only the audit was sent");
  assert.match(report.plan!.closing!.overviewLeftOut!, /stay as they are/);
  assert.deepEqual(report.preview!.steps!.map((s) => s.name), ["writing", "audit"]);
});

test("NEW-17: a decisions document with a person's uncommitted edits is left alone and named, and the import succeeds", async () => {
  const dir = await shopProject();
  const { recordDecisions } = await import("../src/authoring/index.ts");
  const made = await recordDecisions(await resolveProject(dir), { questions: [{ title: "Q", question: "Which?", today: "This." }] });
  commitAll(dir);
  put(dir, { [made.path!]: `${readText(dir, made.path!)}\n## Notes\n\nMine.\n` });
  const mine = readText(dir, made.path!);
  const { report } = await mapped(dir, ANSWERS, { ...FEATURES, audit: true });
  assert.equal(readText(dir, made.path!), mine);
  assert.deepEqual([report.outcome, report.ok, report.closing!.product!.state, report.closing!.decisions[0]!.state, report.closing!.audit.outcome], ["written", true, "written", "skipped", "unchanged"]);
  assert.match(report.closing!.decisions[0]!.message!, /uncommitted changes/);
  assert.equal((await mapped(dir, ANSWERS, { ...FEATURES, allowDirty: true })).report.closing!.decisions[0]!.state, "written");
});

test("NEW-19: the preview lists the audit last with its share of the estimate, one approval covers it, and the audit is part of the import's record", async () => {
  const dir = await shopProject();
  let asked = 0;
  let shown: DocumentReport["preview"] = null;
  const hooks: DocumentHooks = { approve: async ({ preview, plan }) => {
    asked += 1;
    shown = preview;
    assert.equal(plan.closing!.auditLeftOut, null);
    return true;
  } };
  const { report, lastPrompts } = await mapped(dir, ANSWERS, { ...FEATURES, audit: true, yes: false }, undefined, { audit: MOVE, hooks });
  assert.equal(asked, 1);
  assert.equal(report.outcome, "written", JSON.stringify([report.errors, report.reason]));
  const { items, steps, estimatedTokens, estimatedCostUsd } = shown!;
  assert.deepEqual(items.map((i) => i.path).filter((p) => [WRITING_ITEM, DOMAIN_ITEM, OVERVIEW_ITEM, AUDIT_ITEM].includes(p)), [WRITING_ITEM, DOMAIN_ITEM, OVERVIEW_ITEM, AUDIT_ITEM]);
  assert.ok(items.at(-1)!.bytes! > 0);
  assert.deepEqual(steps!.map((s) => [s.name, s.requests, s.actual]), [["writing", 4, null], ["overview", 1, null], ["audit", 1, null]]);
  for (const s of steps!) {
    assert.ok(s.estimatedTokens > 0 && s.estimatedCostUsd! > 0);
    assert.match(s.basis, s.name === "writing" ? /about \d+ findings from each request/ : /about 30 rules in 3 documents, a guess/);
  }
  assert.ok(estimatedTokens! > steps!.reduce((n, s) => n + s.estimatedTokens, 0) && estimatedCostUsd! > steps!.reduce((n, s) => n + s.estimatedCostUsd!, 0));

  // The specification it read is the one just written, product document and decisions included.
  assert.equal(lastPrompts.length, 2);
  for (const id of ["app.product", "app.decisions", "app.cart"]) assert.ok(lastPrompts[1]!.includes(`"id":"${id}"`), id);
  assert.deepEqual([report.closing!.audit.outcome, report.audit!.corrections.length, report.audit!.undo], ["corrected", 1, true]);
  assert.ok(rulesIn(dir, "specs/app/cart.md").includes("PAID-01 A cart with a total is paid."));
  const record = await recordOf(dir, report);
  assert.deepEqual([record.audit, record.closing], [report.audit, report.closing]);
  assert.deepEqual([record.outcome, record.preview!.approval], ["succeeded", "approved"]);
  assert.ok(record.touched.some((t) => t.change === "moved" && t.address === "app.cart#PAID-01"));
  assert.equal((await listRuns(await resolveProject(dir))).runs.length, 1);

  // Nothing is counted twice: once both requests are made their own figures stand in for the estimates.
  const after = record.preview!;
  assert.ok(!after.items.some((i) => [WRITING_ITEM, DOMAIN_ITEM, OVERVIEW_ITEM, AUDIT_ITEM].includes(i.path)));
  assert.ok(after.steps!.every((s) => s.actual !== null));
  const features = estimatedTokens! - steps!.reduce((n, s) => n + s.estimatedTokens, 0);
  assert.equal(after.estimatedTokens, features + after.steps!.reduce((n, s) => n + s.actual!.estimatedTokens!, 0));
  assert.deepEqual(after.steps!.map((s) => s.estimatedTokens), steps!.map((s) => s.estimatedTokens), "what was approved stays on record");

  // The audit alone can be undone, and the lock is free.
  assert.equal((await run(dir, "audit", "--undo")).code, 0);
  assert.ok(rulesIn(dir, "specs/app/checkout.md").includes("PAID-01 A cart with a total is paid."));
  assert.ok(existsSync(join(dir, "specs/app/product.md")));
});

test("NEW-19: the audit can be left out of preview, estimate and run, and an import without features has no last steps", async () => {
  const dir = await shopProject();
  const { report, lastPrompts } = await mapped(dir, ANSWERS, { ...FEATURES, audit: false });
  assert.deepEqual([report.outcome, report.closing!.audit.outcome, report.audit, lastPrompts.length], ["written", "not-run", null, 1]);
  assert.deepEqual(report.preview!.steps!.map((s) => s.name), ["writing", "overview"]);
  assert.ok(!report.preview!.items.some((i) => i.path === AUDIT_ITEM));
  assert.match(report.plan!.closing!.auditLeftOut!, /on request/);

  const plain = fixtureRepository();
  await run(plain, "init", "--no-connect");
  const { report: folders, lastPrompts: none } = await mapped(plain, [recorded], { paths: ["src/combat"], audit: true });
  assert.deepEqual([folders.outcome, folders.closing, folders.audit, folders.plan!.closing, folders.preview!.steps, none], ["written", null, null, null, undefined, []]);
  assert.deepEqual(allSpecs(plain), [SPEC]);
  assert.equal("closing" in (await recordOf(plain, folders)), false);
});

test("NEW-17, NEW-19: a dry run shows the product document and the decisions, writes nothing and says there is nothing to audit", async () => {
  const dir = await shopProject();
  const before = kept(dir);
  const { report, lastPrompts } = await mapped(dir, ANSWERS, { ...FEATURES, audit: true, dryRun: true });
  assert.deepEqual(kept(dir), before);
  assert.deepEqual([report.outcome, report.closing!.overview.outcome, report.closing!.product!.state, report.closing!.decisions[0]!.state], ["dry-run", "dry-run", "dry-run", "dry-run"]);
  assert.match(report.closing!.audit.reason!, /writes nothing, so there is nothing to audit/);
  assert.match(report.reason!, /nothing to audit/);
  assert.equal(lastPrompts.length, 1);
  assert.match(lastPrompts[0]!, /A cart's total is rounded/);
  assert.match(report.write.diff, /^\+\| app\.checkout \|/m);
  assert.deepEqual(report.preview!.steps!.map((s) => s.name), ["writing", "overview"]);
});

test("NEW-19: --offline and a refusal show the last steps and make none", async () => {
  const dir = await shopProject();
  const before = kept(dir);
  const offline = await mapped(dir, [], { ...FEATURES, audit: true, offline: true });
  const declined = await mapped(dir, [], { ...FEATURES, audit: true, yes: false }, undefined, { hooks: { approve: async () => false } });
  for (const [{ report, prompts, lastPrompts }, outcome] of [[offline, "offline"], [declined, "declined"]] as const) {
    assert.deepEqual([report.outcome, report.preview!.steps!.length, prompts, lastPrompts], [outcome, 3, [], []]);
    assert.deepEqual([report.closing!.overview.outcome, report.closing!.audit.outcome], ["not-run", "not-run"]);
    assert.ok(report.closing!.audit.reason);
  }
  assert.deepEqual(kept(dir), before);
});

test("NEW-19: an import stopped before or during its last steps keeps the documents and says which steps were not made", async () => {
  for (const [at, overview, audit, files] of [
    ["Reading the code", "not-run", "not-run", ["specs/app/cart.md"]],
    ["Writing the implementation", "not-run", "not-run", ["specs/app/cart.md", "specs/app/checkout.md"]],
    ["Writing the product", "cancelled", "not-run", ["specs/app/cart.md", "specs/app/checkout.md", "specs/implementation.md"]],
    ["Auditing", "written", "cancelled", ["specs/app/cart.md", "specs/app/checkout.md", "specs/app/decisions.md", "specs/app/product.md", "specs/implementation.md"]],
  ] as const) {
    const dir = await shopProject();
    const stop = new AbortController();
    const { report } = await mapped(dir, ANSWERS, { ...FEATURES, audit: true, signal: stop.signal }, undefined, { audit: MOVE, onStep: (step) => {
      // Of the features the second is stopped, once the first is written.
      if (step.startsWith(at) && (at !== "Reading the code" || existsSync(join(dir, "specs/app/cart.md")))) stop.abort();
    } });
    assert.deepEqual([report.outcome, report.ok, report.closing!.overview.outcome, report.closing!.audit.outcome], ["cancelled", false, overview, audit], at);
    assert.ok(report.closing!.audit.reason);
    assert.deepEqual(allSpecs(dir), files, at);
    assert.equal((await recordOf(dir, report)).outcome, "cancelled");
    assert.equal((await run(dir, "check")).code, 0);
    // The lock is free again.
    assert.equal((await mapped(dir, [], { ...FEATURES, offline: true })).report.outcome, "offline");
  }
});

test("NEW-17, NEW-19: when some features fail the last steps deal with the others, and when all fail there is nothing to do", async () => {
  const some = await shopProject();
  const { report } = await mapped(some, [foundIn([TOTAL]), { nonsense: true }], { ...FEATURES, audit: true });
  assert.deepEqual([report.outcome, report.closing!.overview.outcome, report.closing!.audit.outcome], ["not-analyzed", "written", "unchanged"]);
  assert.doesNotMatch(readText(some, "specs/app/product.md"), /app\.checkout/);

  const none = await shopProject();
  const before = kept(none);
  const all = await mapped(none, [{ nonsense: true }, { nonsense: true }], { ...FEATURES, audit: true });
  assert.deepEqual([all.report.outcome, all.report.closing!.overview.outcome, all.report.closing!.audit.outcome, all.lastPrompts], ["not-analyzed", "not-run", "empty", []]);
  assert.match(all.report.closing!.overview.reason!, /no rule is recorded/);
  assert.deepEqual(kept(none), before);

  const gone = await shopProject();
  const unavailable = await mapped(gone, [], { ...FEATURES, audit: true });
  assert.deepEqual([unavailable.report.outcome, unavailable.prompts.length, unavailable.lastPrompts], ["not-analyzed", 1, []]);
  assert.match(unavailable.report.closing!.audit.reason!, /could not be asked/);
});

test("NEW-17: when the overview fails or is no answer the features stay, the failure is reported and the audit still runs", async () => {
  for (const overview of [undefined, { nonsense: true }, { product: null, decisions: [] }]) {
    const dir = await shopProject();
    const { report } = await mapped(dir, ANSWERS, { ...FEATURES, audit: true }, undefined, { overview, audit: MOVE });
    assert.deepEqual([report.outcome, report.ok], ["not-analyzed", false]);
    assert.match(report.reason!, /product document.*what was written stays/);
    assert.ok(report.notAnalyzed.some((n) => /product document/.test(n.what)));
    assert.deepEqual([report.closing!.audit.outcome, report.documents.map((d) => d.state)], ["corrected", ["written", "written", "written"]]);
    assert.deepEqual(allSpecs(dir), ["specs/app/cart.md", "specs/app/checkout.md", "specs/implementation.md"]);
  }
});

test("NEW-19: when the audit fails the documents stay and the import says what it wrote and what went wrong", async () => {
  const dir = await shopProject();
  const { report } = await mapped(dir, ANSWERS, { ...FEATURES, audit: true }, undefined, { audit: undefined });
  assert.deepEqual([report.outcome, report.ok, report.closing!.audit.outcome], ["not-analyzed", false, "not-analyzed"]);
  assert.match(report.reason!, /the closing audit could not be carried out: .*; what was written stays/);
  assert.equal(allSpecs(dir).length, 5);
  assert.ok(report.write.rules.added.includes("app.cart#TOTAL-01"));

  // One that throws: something is in the place of the copy it keeps for undo.
  const broken = await shopProject();
  const { report: thrown } = await mapped(broken, ANSWERS, { ...FEATURES, audit: true }, undefined, { audit: MOVE, onStep: (step) => {
    if (step.startsWith("Auditing")) put(broken, { ".speckeeper/local/audit-undo.json/in-the-way": "" });
  } });
  assert.deepEqual([thrown.outcome, thrown.closing!.audit.outcome], ["failed", "failed"]);
  assert.ok(thrown.errors.some((e) => e.subject === "the closing audit"));
  assert.ok(thrown.write.filesWritten.includes("specs/app/product.md"));
  assert.equal(allSpecs(broken).length, 5);
});

test("NEW-19: an earlier audit that was interrupted is found before anything is sent", async () => {
  const dir = await shopProject();
  await mapped(dir, ANSWERS, { ...FEATURES, audit: true }, undefined, { audit: MOVE });
  const copy = ".speckeeper/local/audit-undo.json";
  writeFileSync(join(dir, copy), readText(dir, copy).replace('"state":"done"', '"state":"writing"'));
  const project = await resolveProject(dir);
  const runs = (await listRuns(project)).runs.length;
  const fake = new FakeClaude({ output: foundIn([]) });
  for (let i = 0; i < 2; i += 1) await assert.rejects(documentCode(project, { ...FEATURES, yes: true, env: fake.env }), /interrupted.*audit --undo/, "and the lock is given back");
  const cli = await replay(answers({}), dir, "document", "--pick", "--yes");
  assert.notEqual(cli.code, 0);
  assert.match(cli.err, /interrupted.*audit --undo/);
  assert.deepEqual([fake.calls.length, (await listRuns(project)).runs.length], [0, runs]);
  // Without an audit there is nothing in the way.
  assert.equal((await mapped(dir, ANSWERS, { ...FEATURES, audit: false })).report.closing!.audit.outcome, "not-run");
});

test("NEW-17, NEW-19: without Git each write of the last steps is confirmed, and one that is not leaves the rest", async () => {
  const dir = folder(SHOP);
  await run(dir, "init", "--no-connect");
  const asked: string[] = [];
  const hooks: DocumentHooks = { approve: async () => true, confirmWrite: async (diff) => {
    asked.push(diff);
    return !/b\/specs\/app\/decisions\.md/.test(diff) && !/^-- \[PAID-01\]/m.test(diff);
  } };
  const { report } = await mapped(dir, ANSWERS, { ...FEATURES, audit: true, yes: false }, undefined, { audit: MOVE, hooks });
  assert.deepEqual([report.outcome, report.closing!.product!.state, report.closing!.decisions[0]!.state, report.closing!.audit.outcome], ["written", "written", "skipped", "declined"], JSON.stringify([report.reason, report.errors]));
  assert.deepEqual(allSpecs(dir), ["specs/app/cart.md", "specs/app/checkout.md", "specs/app/product.md", "specs/implementation.md"]);
  assert.ok(asked.length >= 5);
  assert.equal((await recordOf(dir, report)).outcome, "succeeded");
});

test("NEW-17, NEW-19: the command shows the last steps before it asks and ends with the product document, the decisions and the audit", async () => {
  const pick = { about: "A shop.", leftOut: "The rest.", features: [] as unknown[] };
  const folders = ["src/cart/**", "src/checkout/**", "src/payment/**", "test/checkout/**"];
  const dir = await shopProject();
  // The numbers are the folders' places in the plan.
  const { planDocuments: planOf } = await import("../src/pipeline/index.ts");
  const survey = await surveyFiles(await resolveProject(dir), []);
  const number = (key: string): number => planOf(buildSpecSet([]), survey.files, survey.roots).findIndex((d) => d.key === key) + 1;
  pick.features = [{ name: "Cart", scope: "The cart.", folders: [number(folders[0]!)], reason: "x" }, { name: "Checkout", scope: "Paying.", folders: folders.slice(1).map(number), reason: "x" }];
  const fake = new ScriptedClaude();
  fake.script({ pick, "read:Cart:1": ANSWERS[0], "read:Checkout:1": ANSWERS[1], overview: OVERVIEW, audit: MOVE });
  const command = async (at: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> => {
    const saved = { HOME: process.env["HOME"], PATH: process.env["PATH"] };
    Object.assign(process.env, { HOME: fake.env["HOME"], PATH: fake.env["PATH"] });
    try {
      return await run(at, ...argv);
    } finally {
      Object.assign(process.env, saved);
    }
  };
  const { code, out, err } = await command(dir, "document", "--pick", "--yes");
  assert.equal(code, 0, err + out);
  assert.match(err, /Writing the documents once their files are read, part of the estimate below: 4 requests, about \d+ input tokens, .*\(an estimate: about 25 findings/);
  assert.match(out, /app\.checkout: written, 2 rules from 2 findings/);
  assert.match(err, /Last steps, part of the estimate below:\n  The product document app\.product \(specs\/app\/product\.md\) and the decisions: 1 request, about \d+ input tokens, .*\(an estimate: .*\n  Audit of the whole specification: 1 request, about \d+ input tokens, .*\(an estimate: about \d+ rules/);
  assert.match(out, /Product document: app\.product \(specs\/app\/product\.md\), written\nDecisions \(1, in app\.decisions\):\n  Payment provider: Why: Not recorded\nAudit: corrected\n  Before: 5 documents and 4 rules\n/);
  assert.match(out, /Rules moved \(1\):\n +app\.checkout#PAID-01 -> app\.cart#PAID-01/);
  assert.match(out, /speckeeper audit --undo/);
  assert.deepEqual([out.match(/^Model: /gm)!.length, out.match(/^Run: /gm)!.length], [1, 1]);

  const other = await shopProject();
  const json = await command(other, "document", "--pick", "--no-audit", "--yes", "--json");
  assert.equal(json.code, 0, json.err);
  const report = JSON.parse(json.out) as DocumentReport;
  assert.deepEqual([report.closing!.product!.id, report.closing!.decisions[0]!.why, report.closing!.audit.outcome, report.audit], ["app.product", "Not recorded", "not-run", null]);
  assert.ok((await recordOf(other, report)).args.includes("--no-audit"));
});

test("NEW-19: when the audit reads much more than was estimated, both figures are kept and shown, and nobody is asked again", async () => {
  // A specification with far more text than the usual rule holds.
  const long = "word ".repeat(180).trim();
  const values = Array.from({ length: 45 }, (_, i) => `- [BIG-${String(i + 1).padStart(2, "0")}] ${long} ${i}.`);
  const big = `---\nschema: 1\nid: app.big\nkind: behavior\nstatus: draft\ntitle: Big\npaths:\n  - big/**\n---\n\n## Intent\nBig.\n\n## Requirements\n${values.join("\n")}\n\n## Examples\n${values.join("\n")}\n`;
  const dir = await shopProject({ "specs/app/big.md": big });
  const { report } = await mapped(dir, ANSWERS, { ...FEATURES, audit: true });
  const step = report.preview!.steps!.find((s) => s.name === "audit")!;
  assert.ok(step.actual!.estimatedTokens! > step.estimatedTokens * 1.25, JSON.stringify(step));
  const { formatDocumentReport } = await import("../src/cli/document.ts");
  const shown = formatDocumentReport(report);
  assert.match(shown, /read more than was estimated for it when the import was approved/);
  assert.ok(shown.includes(`about ${step.actual!.estimatedTokens} input tokens`) && shown.includes(`about ${step.estimatedTokens} input tokens`));
});

// ---------------------------------------------------------------------------
// The domain model (ONT-02)

const SCHEMAS = {
  "src/cart/model.ts": "export interface Cart {\n  items: string[];\n  status: \"open\" | \"paid\";\n}\n",
  "src/checkout/order.ts": "export interface Order {\n  id: string;\n  cart: Cart;\n}\nexport interface Customer {\n  email: string;\n}\n",
};
const domainFinding = (statement: string, path: string, lines: [number, number], quote: string): Answered => ({ statement, level: "domain", evidence: [{ path, lines, quote }], tests: [], confirm_hint: null });
const BASKET = ruleOf("LOCK", "A basket that is paid for cannot be changed.", "src/checkout/pay.ts", "\"paid\"");
const withDomain = (rules: Answered[], more: Answered[]): Answered => {
  const found = foundIn(rules) as { findings: Answered[]; left_out: unknown[] };
  return { ...found, findings: [...found.findings, ...more] };
};
const SCHEMA_ANSWERS = [
  withDomain([TOTAL], [domainFinding("A cart holds items and is open or paid.", "src/cart/model.ts", [1, 4], "export interface Cart {\n  items: string[];\n  status: \"open\" | \"paid\";")]),
  withDomain([EMPTY, BASKET], [
    domainFinding("An order has an ID and is for one cart.", "src/checkout/order.ts", [1, 4], "export interface Order {"),
    domainFinding("A customer is known by an email address.", "src/checkout/order.ts", [5, 7], "export interface Customer {"),
  ]),
];
const cite = (path: string, quote: string, lines: [number, number] = [1, 1]): Answered => ({ path, lines, quote });
const MODEL = {
  concepts: [
    {
      slug: "cart", kind: "entity", name: "Cart", aliases: ["basket"], summary: "What a visitor has picked to buy.",
      state: [{ name: "status", values: ["open", "paid"] }],
      invariants: ["app.cart#TOTAL-01", "app.cart#NOPE-09"],
      evidence: [cite("src/cart/model.ts", "export interface Cart {")],
    },
    { slug: "order", kind: "entity", name: "Order", relations: [{ name: "cart", to: "cart" }, { name: "ship", to: "parcel" }], evidence: [cite("src/checkout/order.ts", "export interface Order {"), cite("src/checkout/order.ts", "export class Order {")] },
    { slug: "customer", kind: "value", name: "Customer", identity: "The email address.", evidence: [cite("src/checkout/order.ts", "export interface Customer {")] },
    { slug: "coupon", kind: "value", name: "Coupon", evidence: [cite("src/cart/model.ts", "export interface Coupon {")] },
  ],
  actors: [{ slug: "visitor", name: "Visitor", summary: "Whoever shops." }],
  transitions: [
    { slug: "pay-cart", concept: "cart", axis: "status", from: ["open"], to: "paid", actors: ["visitor", "robot"], rules: ["app.checkout#EMPTY-01"], summary: "Paying closes the cart." },
    { slug: "ship-cart", concept: "cart", axis: "status", from: ["paid"], to: "shipped", rules: ["app.checkout#EMPTY-01"] },
  ],
};

test("ONT-02: an import writes the domain Model from checked findings, links invariants and transitions to the rules where they are, and drops and names what does not hold", async () => {
  const dir = await shopProject(SCHEMAS);
  const { report, domainPrompts, order } = await mapped(dir, SCHEMA_ANSWERS, FEATURES, undefined, { domain: MODEL });
  assert.equal(report.outcome, "written", JSON.stringify([report.errors, report.reason]));

  // One request, after the features have their rules and before the product document. It carries rules with their
  // addresses and the lines already cited, and no source file a second time.
  assert.equal(domainPrompts.length, 1);
  const started = order.filter((o) => o.startsWith("start ")).map((o) => o.slice(6));
  assert.deepEqual(started.slice(-2), ["domain", "overview"]);
  assert.ok(started.indexOf("domain") > started.indexOf("write:Checkout"));
  const prompt = domainPrompts[0]!;
  assert.match(prompt, /<rule-\w+ address="app\.cart#TOTAL-01"[^>]*>\nA cart's total is rounded to a whole number\.\nCode src\/cart\/cart\.ts:1-3: Math\.round\(/);
  assert.match(prompt, /<domain-finding-\w+ number="1">\nA cart holds items and is open or paid\.\nCode src\/cart\/model\.ts:1-4: export interface Cart \{/);
  assert.ok(!/<file-/.test(prompt) && !prompt.includes("return amount > 0"));

  // The Model: Cart, Order and Customer cite their schemas; nobody approved anything.
  const path = "specs/app/domain.md";
  const written = readText(dir, path);
  const domain = parseDocument(utf8(written), path);
  assert.deepEqual([domain.id, domain.meta!.kind, domain.rules.length], ["app.domain", "domain", 0]);
  const model = domain.model!;
  assert.deepEqual(model.concepts.map((c) => [c.slug, c.name, c.kind]), [["cart", "Cart", "entity"], ["order", "Order", "entity"], ["customer", "Customer", "value"]]);
  assert.deepEqual(model.actors.map((a) => a.name), ["Visitor"]);
  const parsed = parseEvidence(readFileSync(join(dir, evidencePath("app.domain"))), "app.domain");
  assert.ok(parsed.ok);
  const cited = parsed.file.domain!.concepts;
  assert.deepEqual(Object.entries(cited).map(([slug, e]) => [slug, e.sources.map((s) => [s.path, s.quote])]), [
    ["cart", [["src/cart/model.ts", "export interface Cart {"]]],
    ["customer", [["src/checkout/order.ts", "export interface Customer {"]]],
    ["order", [["src/checkout/order.ts", "export interface Order {"]]],
  ]);

  // Pointers by address to the rules in the documents that own them; the rules did not move.
  const cart = model.concepts[0]!;
  assert.deepEqual(cart.invariants.map((v) => v.value), ["app.cart#TOTAL-01"]);
  assert.deepEqual(cart.state.map((s) => [s.name, s.values.map((v) => v.value)]), [["status", ["open", "paid"]]]);
  assert.deepEqual(model.transitions.map((t) => [t.slug, t.concept.value, t.from.map((v) => v.value), t.to?.value, t.actors.map((v) => v.value), t.rules.map((v) => v.value)]), [["pay-cart", "cart", ["open"], "paid", ["visitor"], ["app.checkout#EMPTY-01"]]]);
  assert.deepEqual(model.concepts[1]!.relations.map((r) => [r.name, r.to.value]), [["cart", "cart"]]);
  assert.deepEqual(rulesIn(dir, "specs/app/cart.md"), ["TOTAL-01 A cart's total is rounded to a whole number."]);
  // The feature documents use the canonical name: the rule this run wrote with the alias says Cart now, and is still the tool's.
  assert.deepEqual(rulesIn(dir, "specs/app/checkout.md"), ["EMPTY-01 An empty cart cannot be paid for.", "LOCK-01 A Cart that is paid for cannot be changed."]);
  const checkout = parseEvidence(readFileSync(join(dir, evidencePath("app.checkout"))), "app.checkout");
  assert.ok(checkout.ok && checkout.file.rules["LOCK-01"]!.digest === digestText("A Cart that is paid for cannot be changed."));

  // What did not hold is dropped and named, and the rest went ahead.
  const dropped = report.write.evidenceRejected.filter((e) => e.rule.startsWith("the domain model, ")).map((e) => `${e.rule.slice(18)}: ${e.reason}`);
  assert.deepEqual(dropped, [
    "concept cart, pointer to app.cart#NOPE-09: no rule in force has that address",
    "concept order, citation of src/checkout/order.ts:1-1: the quote is not in the lines of src/checkout/order.ts the material cites",
    "concept coupon, citation of src/cart/model.ts:1-1: the quote is not in the lines of src/cart/model.ts the material cites",
    "concept coupon: none of its citations and pointers holds",
    "concept order, relation ship: there is no concept parcel",
    "transition pay-cart, actor robot: there is no actor robot",
    "transition ship-cart: cart.status declares no value \"shipped\"",
  ]);
  assert.equal((await run(dir, "check")).code, 0);
  assert.ok(report.write.filesWritten.includes(path) && report.write.filesWritten.includes(evidencePath("app.domain")));

  // The request is in the preview and the estimate that were shown before anything was sent, and counted when it was made.
  const preview = report.preview!;
  assert.ok(preview.items.some((i) => i.path === DOMAIN_ITEM && i.bytes! > 0) || preview.items.some((i) => i.path.startsWith("rules of app.cart with the lines")));
  const writing = preview.steps!.find((s) => s.name === "writing")!;
  assert.deepEqual([writing.requests, writing.actual!.requests], [4, 3]);
  assert.match(writing.basis, /the last request writes the domain model/);

  // A second import keeps the slugs and adds nothing twice.
  const again = await mapped(dir, SCHEMA_ANSWERS, FEATURES, undefined, { domain: { ...MODEL, concepts: MODEL.concepts.slice(0, 1) } });
  assert.match(again.domainPrompts[0]!, /<domain-model-\w+>\nconcepts:\n  cart:/);
  assert.equal(readText(dir, path), written);
});

test("ONT-02: a domain request that fails is reported and costs no feature its document, and a dry run writes no Model", async () => {
  const dir = await shopProject(SCHEMAS);
  const failed = await mapped(dir, SCHEMA_ANSWERS, { ...FEATURES, dryRun: true }, undefined, { domain: MODEL });
  assert.equal(failed.report.outcome, "dry-run", JSON.stringify([failed.report.errors, failed.report.reason]));
  assert.deepEqual(allSpecs(dir), []);
  assert.equal(failed.domainPrompts.length, 1);

  const { report } = await mapped(dir, SCHEMA_ANSWERS, FEATURES, undefined, { domain: undefined });
  assert.deepEqual([report.outcome, report.ok], ["not-analyzed", false]);
  assert.match(report.reason!, /the domain model was not written: /);
  assert.ok(report.notAnalyzed.some((n) => n.what === "the domain model"));
  assert.deepEqual(specFiles(dir), ["specs/app/cart.md", "specs/app/checkout.md", "specs/implementation.md"].filter((p) => existsSync(join(dir, p))));
  assert.ok(existsSync(join(dir, "specs/app/cart.md")) && !existsSync(join(dir, "specs/app/domain.md")));
});

test("UI-20: an approved import puts the project on the workspace's list, as does copying it; the list is not touched otherwise", async () => {
  const home = folder();
  const dir = fixtureRepository();
  const saved = [process.env[REGISTRY_ENV], process.env[REPLAY_VARIABLE]] as const;
  process.env[REGISTRY_ENV] = home;
  process.env[REPLAY_VARIABLE] = RESPONSE;
  const listed = (): string[] => openRegistry(home).list().map((p) => p.path);
  const person = async (...argv: string[]): Promise<{ code: number; err: string }> => {
    let err = "";
    const code = await main(argv, { cwd: dir, stdout: () => {}, stderr: (t) => (err += t), track: noteProject });
    return { code, err };
  };
  try {
    await person("document", "src/combat");
    await person("document", "src/combat", "--yes", "--dry-run");
    assert.deepEqual(listed(), [], "neither declined nor a dry run");
    const imported = await person("document", "src/combat", "--yes");
    assert.equal(imported.code, 0, imported.err);
    assert.match(imported.err, /Added to the workspace's projects as /);
    assert.deepEqual(listed(), [realpathSync(dir)]);
    assert.doesNotMatch((await person("document", "src/combat", "--yes")).err, /Added to the workspace/);

    const to = join(realpathSync(folder()), "again");
    assert.equal((await person("copy", "--to", to, "--yes")).code, 0);
    assert.deepEqual(listed(), [realpathSync(dir), to]);
  } finally {
    for (const [name, value] of [[REGISTRY_ENV, saved[0]], [REPLAY_VARIABLE, saved[1]]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
