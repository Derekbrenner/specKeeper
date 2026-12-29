/**
 * `speckeeper document` (NEW-02 to NEW-06) and gate 1 acceptance steps 1 to 4,
 * in temporary repositories built from fixtures/repo. Every answer is
 * recorded or comes from a stand-in executable: no model is ever called.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli/main.ts";
import { resolveProject } from "../src/cli/project.ts";
import { parseDocument } from "../src/documents/index.ts";
import { evidencePath, parseEvidence } from "../src/evidence/index.ts";
import type { EvidenceFile } from "../src/evidence/index.ts";
import { REPLAY_VARIABLE } from "../src/model/index.ts";
import type { VerifiedRule } from "../src/model/index.ts";
import { DEFAULT_BUDGET_BYTES, classifyFile, documentCode, planDocuments, selectFiles, sortProposals, surveyFiles } from "../src/pipeline/index.ts";
import type { DocumentEvent, DocumentReport } from "../src/pipeline/index.ts";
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
      assert.deepEqual(report.write.rules.added, ["alpha#ONE-01", "beta#ONE-01"]);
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

test("tests and exported interfaces are sent first, and what does not fit the budget is reported as not analyzed", async () => {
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
  const report = await documentCode(await resolveProject(dir), { paths: ["src/combat"], yes: true, budgetBytes: 2000, env: { [REPLAY_VARIABLE]: RESPONSE } });
  assert.equal(report.outcome, "written");
  assert.deepEqual(report.plan!.documents.map((d) => [d.files, d.filesLeftOut]), [[["src/combat/weapons.test.ts", "src/combat/weapons.ts"], 1]]);
  assert.deepEqual(report.notAnalyzed.map((n) => n.what), ["src/combat/internal.ts"]);
  assert.match(report.notAnalyzed[0]!.reason, /left out to keep the request for src\/combat\/\*\* within 2000 bytes/);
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
