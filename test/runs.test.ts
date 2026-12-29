import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli/main.ts";
import { resolveProject } from "../src/cli/project.ts";
import { digestText, serializeEvidence } from "../src/evidence/index.ts";
import type { Project } from "../src/project/index.ts";
import { confirmRules } from "../src/review/index.ts";
import { RUNS_DIR, Run, RunCancelledError, RunDetailSchema, RunRecordSchema, RunSummarySchema, getRun, listRuns, requestCancel, ruleHistory, watchRuns, withRun } from "../src/runs/index.ts";
import type { RunDetail, RunEvent, RunPage, RunRecord } from "../src/runs/index.ts";
import { LockHeldError, acquireLock } from "../src/write/index.ts";
import type { WriteRequest } from "../src/write/index.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { documentRun, putRuns } from "./run-records.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const SPEC = "specs/combat/weapons.md";
const EVIDENCE = ".speckeeper/evidence/combat.weapons.json";
const LASER = "combat.weapons#LASER-01";
const EXPECTED = readFileSync(join(PROJECT_ROOT, "fixtures/document/expected.md"), "utf8");

const json = async <T>(dir: string, ...argv: string[]): Promise<T> => {
  const { code, out, err } = await run(dir, ...argv, "--json");
  assert.equal(code, 0, out + err);
  return JSON.parse(out) as T;
};
async function newest(dir: string): Promise<RunDetail> {
  const project = await resolveProject(dir);
  return (await getRun(project, (await listRuns(project, { limit: 1 })).runs[0]!.id))!;
}
const withoutLocal = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([p]) => !p.startsWith(".speckeeper/local/")));
const project = async (files = {}): Promise<{ dir: string; at: Project }> => {
  const dir = repository({ [SPEC]: EXPECTED, ...files });
  return { dir, at: await resolveProject(dir) };
};
/** A new document `d<n>` with one rule, as `document` would write it. */
const addition = (n: number): WriteRequest => ({
  documents: [{
    path: `specs/d${n}.md`,
    create: { id: `d${n}`, kind: "behavior", title: `D${n}`, paths: [] },
    steps: [{ operation: { op: "add", prefix: "RULE", label: "observed", text: `Rule of ${n}.` } }],
  }],
});

test("REV-07: runs shows a document run with three rules added and its diff, and purge removes only the record", async () => {
  const { dir } = await project();
  const record = documentRun();
  putRuns(dir, record);
  const page = await json<RunPage>(dir, "runs");
  assert.equal(page.runs.length, 1);
  assert.equal(page.runs[0]!.counts.rulesAdded, 3);
  assert.equal("diff" in page.runs[0]!, false, "lists carry no diffs");
  const text = (await run(dir, "runs")).out;
  assert.match(text, /document src\/combat --yes\n  succeeded; 3 rules added, 1 evidence rejection, 1 file written/);
  const one = await json<{ run: RunDetail }>(dir, "runs", record.id);
  assert.deepEqual(one.run, { ...record, durationMs: 12_500, counts: page.runs[0]!.counts });
  const shown = (await run(dir, "runs", record.id)).out;
  assert.ok(shown.includes(record.diff.trimEnd()));
  assert.match(shown, /Cost: unknown\n/);

  const before = withoutLocal(dir);
  assert.equal((await run(dir, "purge", "--yes")).code, 0);
  assert.deepEqual((await json<RunPage>(dir, "runs")).runs, []);
  assert.deepEqual(tree(dir), before);
});

test("a record survives a round trip, and its derived forms match their schemas", () => {
  const record = documentRun();
  assert.deepEqual(RunRecordSchema.parse(JSON.parse(JSON.stringify(record))), record);
  assert.throws(() => documentRun({ id: "../../etc/passwd" }));
  assert.throws(() => documentRun({ outcome: "fine" as never }));
});

test("SEE-01: confirm, reject, new and check --fix each leave one record that says what they did", async () => {
  const entry = { origin: "document" as const, commit: "unknown", time: null, model: "m", digest: digestText("other words"), sources: [], tests: [] };
  const { dir, at } = await project({ [EVIDENCE]: serializeEvidence({ schema: 1, document: "combat.weapons", rules: { "GONE-01": entry }, rejected: [] }) });
  const head = git(dir, "rev-parse", "HEAD").trim();
  const step = async (...argv: string[]): Promise<RunDetail> => {
    commitAll(dir);
    const { code, out } = await run(dir, ...argv);
    assert.equal(code, 0, out);
    const made = await newest(dir);
    RunDetailSchema.parse(made);
    // What is recorded is exactly what Git sees.
    git(dir, "add", "-AN");
    assert.deepEqual(git(dir, "diff", "--name-only").trim().split("\n").sort(), [...made.write.filesWritten].sort());
    const clean = repository();
    git(clean, "fetch", "-q", dir, "HEAD");
    git(clean, "checkout", "-q", "FETCH_HEAD");
    writeFileSync(join(clean, ".git/run.diff"), made.diff);
    git(clean, "apply", ".git/run.diff");
    assert.deepEqual(tree(clean), withoutLocal(dir));
    assert.deepEqual([made.outcome, made.trigger, made.model, made.usage, made.commitRange, made.errors, made.pendingWrite], ["succeeded", "manual", null, null, null, [], null]);
    return made;
  };

  const confirmed = await step("confirm", LASER);
  assert.deepEqual([confirmed.command, confirmed.args], ["confirm", [LASER]]);
  assert.deepEqual(confirmed.touched, [{ address: LASER, change: "confirmed", other: null }]);
  assert.deepEqual([confirmed.counts.rulesConfirmed, confirmed.counts.filesWritten], [1, 1]);
  assert.deepEqual(confirmed.documents, [{ path: SPEC, id: "combat.weapons", state: "written", message: null }]);
  assert.equal(git(dir, "cat-file", "-t", confirmed.revision).trim(), "commit");
  assert.equal(git(dir, "merge-base", head, confirmed.revision).trim(), head);

  const rejected = await step("reject", "combat.weapons#HIT-01", "--reason", "Not a decision");
  assert.deepEqual(rejected.args, ["combat.weapons#HIT-01", "--reason", "Not a decision"]);
  assert.deepEqual(rejected.touched, [{ address: "combat.weapons#HIT-01", change: "removed", other: null }]);
  assert.deepEqual(rejected.write.filesWritten, [SPEC, EVIDENCE]);

  const made = await step("new", "combat.shields", "--json");
  assert.deepEqual([made.args, made.touched, made.documents[0]!.id], [["combat.shields"], [], "combat.shields"]);

  put(dir, { [SPEC]: readText(dir, SPEC).replace("\n## Examples", "- [SHIELD] Shields absorb damage.\n\n## Examples") });
  const fixed = await step("check", "--fix");
  assert.deepEqual([fixed.command, fixed.args], ["check", ["--fix"]]);
  assert.deepEqual(fixed.touched, [
    { address: "combat.weapons#SHIELD-01", change: "allocated", other: "combat.weapons#SHIELD" },
    { address: "combat.weapons#GONE-01", change: "evidence-repaired", other: null },
    { address: "combat.weapons#AUTOCANNON-01", change: "evidence-repaired", other: null }, // It had none.
  ]);

  // Newest first, and by command, outcome, document, rule and page.
  const commands = async (query = {}): Promise<string[]> => (await listRuns(at, query)).runs.map((r) => r.command);
  assert.deepEqual(await commands(), ["check", "new", "reject", "confirm"]);
  assert.deepEqual(await commands({ rule: LASER }), ["confirm"]);
  assert.deepEqual(await commands({ document: "combat.weapons" }), ["check", "reject", "confirm"]);
  assert.deepEqual(await commands({ document: "specs/combat/shields.md" }), ["new"]);
  assert.deepEqual(await commands({ command: "reject" }), ["reject"]);
  assert.deepEqual(await commands({ outcomes: ["failed", "paused"] }), []);
  assert.deepEqual(await commands({ trigger: "automatic" }), []);
  const first = await listRuns(at, { limit: 3 });
  assert.equal(first.next, first.runs[2]!.id);
  const rest = await listRuns(at, { limit: 3, before: first.next! });
  assert.deepEqual([rest.runs.map((r) => r.command), rest.next], [["confirm"], null]);
  assert.deepEqual(ruleHistory((await listRuns(at)).runs).get(LASER)!.map((h) => [h.command, h.change]), [["confirm", "confirmed"]]);

  // Nothing of the runs is in a committed file, nor any local path in a record.
  const ids = (await listRuns(at)).runs.map((r) => r.id);
  for (const [path, content] of Object.entries(tree(dir))) {
    if (path.startsWith(".speckeeper/local/")) assert.equal(content.includes(dir) || content.includes(homedir()), false, path);
    else assert.equal(ids.some((id) => content.includes(id)), false, path);
  }
  assert.equal(git(dir, "status", "--porcelain", "--untracked-files=all").includes("local/"), false, "ignored by Git though init was never run");
});

test("the workspace's confirm is recorded as the CLI's is, failures included", async () => {
  const { at } = await project();
  const report = await confirmRules(at, [{ address: LASER }, { address: "combat.weapons#NOPE-01" }, { address: "combat.weapons#HIT-01", expectText: "Other words." }]);
  assert.deepEqual(report.write.rules.confirmed, [LASER]);
  const { runs } = await listRuns(at);
  assert.equal(runs.length, 1);
  assert.deepEqual([runs[0]!.outcome, runs[0]!.counts.rulesConfirmed], ["failed", 1]);
  assert.deepEqual(runs[0]!.errors.map((e) => e.subject), ["combat.weapons#NOPE-01", "combat.weapons#HIT-01"]);
  RunSummarySchema.parse(runs[0]);
});

test("no record for reading commands, dry runs, init, usage errors and requests that ask for nothing", async () => {
  const { dir } = await project();
  const before = tree(dir);
  for (const argv of [["status"], ["check"], ["runs"], ["confirm", LASER, "--dry-run"], ["check", "--fix", "--dry-run"], ["new", "x", "--dry-run"], ["confirm", "combat.weapons#NOPE-01"], ["confirm"]]) {
    await run(dir, ...argv);
    assert.deepEqual(tree(dir), before, argv.join(" "));
  }
  assert.equal((await run(dir, "init")).code, 0);
  assert.equal(existsSync(join(dir, RUNS_DIR)), false);
  const empty = folder();
  await run(empty, "check", "--fix");
  assert.deepEqual(readdirSync(empty), []);
});

test("without Git a refused change is recorded as declined, with nothing written", async () => {
  const dir = folder({ [SPEC]: EXPECTED });
  assert.equal((await run(dir, "confirm", LASER)).code, 1);
  const made = await newest(dir);
  assert.deepEqual([made.outcome, made.write.filesWritten, made.touched, made.diff, made.revision], ["declined", [], [], "", "unknown"]);
});

test("UI-06: a running run is visible with its step, then finalized, and a watcher hears of it", async () => {
  const { at } = await project();
  const events: RunEvent[] = [];
  const watching = watchRuns(at, (e) => events.push(e), { pollMs: 20 });
  await watching.ready;
  const until = async (test: (e: RunEvent) => boolean): Promise<void> => {
    for (let i = 0; i < 250 && !events.some(test); i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.ok(events.some(test), JSON.stringify(events));
  };
  try {
    const id = await withRun(at, { command: "document", args: ["src"] }, async (r) => {
      r.documents({ path: "specs/d1.md", id: "d1" }, { path: "specs/d2.md" });
      r.step("Documenting", { detail: "d1", done: 0, total: 2 });
      const live = (await getRun(at, r.id))!;
      assert.deepEqual([live.outcome, live.endedAt, live.durationMs, live.progress], ["running", null, null, { step: "Documenting", detail: "d1", done: 0, total: 2 }]);
      assert.deepEqual(live.documents.map((d) => d.state), ["pending", "pending"]);
      await until((e) => e.type === "run" && e.run.outcome === "running" && e.run.progress?.total === 2);
      await r.apply(addition(1));
      assert.equal((await getRun(at, r.id))!.documents[0]!.state, "written");
      r.documents({ path: "specs/d2.md", state: "unchanged" });
      return r.id;
    });
    await until((e) => e.type === "run" && e.run.id === id && e.run.outcome === "succeeded");
    const done = (await getRun(at, id))!;
    assert.deepEqual(done.documents.map((d) => [d.id, d.state]), [["d1", "written"], [null, "unchanged"]]);
    await run(at.projectRoot, "purge", "--yes");
    await until((e) => e.type === "removed" && e.id === id);
  } finally {
    watching.close();
  }
});

test("a record is whole whenever it is read, also from another process", async () => {
  const { at } = await project();
  await withRun(at, { command: "document" }, async (r) => {
    const path = join(at.projectRoot, RUNS_DIR, `${r.id}.json`);
    const reader = spawn(process.execPath, ["-e", `
      const { readFileSync } = require("node:fs"); let n = 0;
      process.on("SIGTERM", () => { console.log(n); process.exit(0); });
      console.log("ready");
      (function look() { JSON.parse(readFileSync(${JSON.stringify(path)}, "utf8")); n += 1; setImmediate(look); })();`], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    reader.stdout.on("data", (d) => (out += d));
    await once(reader.stdout, "data");
    for (let i = 0; i < 40; i += 1) {
      r.step(`Step ${"x".repeat(i * 500)}`);
      await new Promise((done) => setImmediate(done));
    }
    reader.kill("SIGTERM");
    assert.deepEqual(await once(reader, "close"), [0, null]);
    assert.ok(Number(out.trim().split("\n").at(-1)) > 5, out);
  });
});

test("UI-06: cancelling after the second of four documents leaves two written and the run cancelled", async () => {
  const { dir, at } = await project();
  const child = `
    import { requestCancel } from ${JSON.stringify(join(PROJECT_ROOT, "src/runs/index.ts"))};
    console.log(await requestCancel({ projectRoot: process.argv[1], specRoot: "specs" }, process.argv[2]));`;
  let id = "";
  const work = withRun(at, { command: "document" }, async (r) => {
    id = r.id;
    r.documents(...[1, 2, 3, 4].map((n) => ({ path: `specs/d${n}.md`, id: `d${n}` })));
    for (const n of [1, 2, 3, 4]) {
      r.throwIfCancelled();
      await r.apply(addition(n));
      // Another process, such as the workspace, asks.
      if (n === 2) assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", child, dir, id], { encoding: "utf8" }).stdout, "requested\n");
    }
  });
  await assert.rejects(work, RunCancelledError);
  assert.deepEqual([1, 2, 3, 4].map((n) => existsSync(join(dir, `specs/d${n}.md`))), [true, true, false, false]);
  const made = (await getRun(at, id))!;
  assert.equal(made.outcome, "cancelled");
  assert.notEqual(made.cancelRequestedAt, null);
  assert.deepEqual(made.documents.map((d) => d.state), ["written", "written", "cancelled", "cancelled"]);
  assert.equal(made.counts.rulesAdded, 2);
  assert.deepEqual(readdirSync(join(dir, RUNS_DIR)), [`${id}.json`]);
  assert.equal(await requestCancel(at, id), "not-running");
  assert.equal(await requestCancel(at, "20260101T000000000Z-ffffff"), "not-found");
});

test("UI-06: a request to stop that the run acts on before the asker looks again is still reported as requested", async () => {
  const { at } = await project();
  let id = "";
  let asked: Promise<string> | null = null;
  await assert.rejects(
    withRun(at, { command: "document" }, async (r) => {
      id = r.id;
      asked = requestCancel(at, r.id);
      // The run looks for the request without pause, sees it the moment it is on disk, and ends while the asker is reading the record again.
      for (;;) {
        r.throwIfCancelled();
        await new Promise((done) => setImmediate(done));
      }
    }),
    RunCancelledError,
  );
  assert.equal(await asked, "requested");
  assert.equal((await getRun(at, id))!.outcome, "cancelled");
  assert.equal(await requestCancel(at, id), "not-running", "asked again, there is nothing left to stop");
});

test("cancelling aborts a request under way, and one made while a person is asked stops the write", async () => {
  const { dir, at } = await project();
  await assert.rejects(
    withRun(at, { command: "document" }, async (r) => {
      setTimeout(() => void requestCancel(at, r.id), 10);
      // As fetch and execFile do when their signal aborts.
      await new Promise((_, reject) => r.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    }),
    /aborted/,
  );
  assert.equal((await newest(dir)).outcome, "cancelled");

  const plain = folder({ [SPEC]: EXPECTED });
  const there = await resolveProject(plain);
  await assert.rejects(withRun(there, { command: "document" }, (r) => r.apply(addition(1), {
    confirm: async () => {
      assert.match((await getRun(there, r.id))!.progress!.step, /Waiting for a person/);
      return (await requestCancel(there, r.id)) === "requested";
    },
  })), RunCancelledError);
  assert.equal(existsSync(join(plain, "specs/d1.md")), false);
  assert.deepEqual([(await newest(plain)).outcome, (await newest(plain)).pendingWrite], ["cancelled", null]);
});

test("a run killed in the middle of a write reads as interrupted and still accounts for the change", async () => {
  const { dir, at } = await project();
  const script = `
    import { withRun } from ${JSON.stringify(join(PROJECT_ROOT, "src/runs/index.ts"))};
    await withRun({ projectRoot: process.argv[1], specRoot: "specs" }, { command: "document" }, (r) =>
      r.apply(${JSON.stringify(addition(1))}, { observe: (s) => { if (s === "after-rename") process.kill(process.pid, "SIGKILL"); } }));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, dir], { encoding: "utf8" });
  assert.equal(child.signal, "SIGKILL", child.stderr);
  assert.equal(existsSync(join(dir, "specs/d1.md")), true);
  const made = await newest(dir);
  assert.deepEqual([made.outcome, made.endedAt, made.durationMs, made.write.filesWritten], ["interrupted", null, null, []]);
  assert.deepEqual(made.pendingWrite!.files, ["specs/d1.md"]);
  assert.equal(made.pendingWrite!.touched[0]!.address, "d1#RULE-01");
  assert.equal((await listRuns(at, { rule: "d1#RULE-01", outcomes: ["interrupted"] })).runs.length, 1);
  assert.match((await run(dir, "runs", made.id)).out, /Outcome: interrupted[\s\S]*It stopped while writing this[\s\S]*\+- \[RULE-01\]/);
  // The next command takes over the lock; the old run stays interrupted.
  assert.equal((await run(dir, "confirm", LASER)).code, 0);
  assert.deepEqual((await listRuns(at)).runs.map((r) => r.outcome), ["succeeded", "interrupted"]);
});

test("a command refused by the lock leaves no record: it never ran", async () => {
  const { dir, at } = await project();
  await withRun(at, { command: "document" }, async (r) => {
    const { code, err } = await run(dir, "confirm", LASER);
    assert.equal(code, 1);
    assert.match(err, /document, process/);
    await assert.rejects(Run.start(at, { command: "sync" }), LockHeldError);
    assert.deepEqual((await listRuns(at)).runs.map((x) => x.id), [r.id]);
  });
  assert.equal(readText(dir, SPEC), EXPECTED);
  // A lock the caller holds is used and left held.
  const lock = acquireLock(at, "sync");
  await withRun(at, { command: "sync", lock }, async () => {});
  assert.equal(lock.isHeld(), true);
  lock.release();
});

test("a failing run is recorded with its error, and errors carry no local paths or secrets", async () => {
  const { dir, at } = await project();
  const start = { command: "session", args: [join(dir, "src/x.ts"), "/somewhere/else/chat.jsonl", "--key=canary-1", "/health is not a path"], redact: (t: string) => t.replaceAll("canary-1", "[redacted]") };
  await assert.rejects(withRun(at, start, async (r) => {
    r.notAnalyzed(join(dir, "assets/logo.png"), "a binary file");
    throw new Error(`EACCES: open '${dir}/src/x.ts' and '/private/other/file.txt' with canary-1`);
  }), /EACCES/);
  const made = await newest(dir);
  assert.equal(made.outcome, "failed");
  assert.deepEqual(made.args, ["src/x.ts", "<outside the project>/chat.jsonl", "--key=[redacted]", "/health is not a path"]);
  assert.deepEqual(made.errors, [{ message: "EACCES: open 'src/x.ts' and '<outside the project>/file.txt' with [redacted]", subject: null }]);
  assert.deepEqual(made.notAnalyzed, [{ what: "assets/logo.png", reason: "a binary file" }]);
});

test("UI-05: unknown cost is not zero, and one unknown makes a total unknown", async () => {
  const { dir, at } = await project();
  const usage = async (work: (r: Run) => void): Promise<RunRecord["usage"]> => {
    await withRun(at, { command: "document" }, async (r) => work(r));
    return (await newest(dir)).usage;
  };
  const cost = async (work: (r: Run) => void): Promise<unknown[]> => {
    const u = (await usage(work))!;
    return [u.requests, u.inputTokens, u.costUsd, u.costAtLeastUsd, u.costBasis];
  };
  assert.equal(await usage(() => {}), null);
  assert.match((await run(dir, "runs", (await newest(dir)).id)).out, /Cost: none, no model was called/);
  assert.deepEqual(await cost((r) => r.model("replay", "replay")), [0, null, null, null, null]);
  assert.deepEqual(await cost((r) => (r.model("replay", "replay"), r.addUsage({ requests: 0 }))), [0, null, null, null, null]);
  assert.match((await run(dir, "runs", (await newest(dir)).id)).out, /Cost: unknown\n/);
  assert.deepEqual(await cost((r) => (r.model("p", "m"), r.addUsage({ inputTokens: 5, costUsd: 0 }))), [1, 5, 0, 0, "billed"]);
  assert.match((await run(dir, "runs", (await newest(dir)).id)).out, /Cost: \$0\.0000\n/);
  assert.deepEqual(await cost((r) => {
    r.model("claude-code", "m");
    r.addUsage({ inputTokens: 5, costUsd: 0.25, costBasis: "estimated" });
    r.addUsage({ inputTokens: 7, costUsd: 0.5 });
  }), [2, 12, 0.75, 0.75, "estimated"]);
  assert.deepEqual(await cost((r) => {
    r.model("p", "m");
    r.addUsage({ inputTokens: 5, costUsd: 0.25 });
    r.addUsage({});
    r.addUsage({ inputTokens: 5, costUsd: 0.25 });
  }), [3, null, null, 0.5, "billed"]);
  assert.match((await run(dir, "runs", (await newest(dir)).id)).out, /Cost: unknown, at least \$0\.5000/);
});

test("the outcomes, range and preview later commands need are recorded as given", async () => {
  const { at } = await project();
  const preview = { items: [{ path: "src/a.ts", kind: "hunk" as const, lines: [3, 9] as [number, number], bytes: 120, redactions: 1 }], estimatedTokens: 40, estimatedCostUsd: 0.01, approval: "declined" as const };
  await withRun(at, { command: "sync", trigger: "automatic" }, async (r) => r.finish("paused", "the daily limit of $5 is reached"));
  await withRun(at, { command: "sync" }, async (r) => {
    r.commitRange("a".repeat(40), "b".repeat(40));
    r.documents({ path: SPEC, id: "combat.weapons" });
    r.finish("not-analyzed", "the provider cannot be reached");
  });
  await withRun(at, { command: "sync" }, async (r) => (r.preview(preview), r.finish("declined", "sending was not approved")));
  const [declined, unread, paused] = (await listRuns(at)).runs;
  assert.deepEqual([paused!.outcome, paused!.outcomeReason, paused!.trigger], ["paused", "the daily limit of $5 is reached", "automatic"]);
  assert.deepEqual([unread!.outcome, unread!.commitRange, unread!.documents[0]!.state], ["not-analyzed", { from: "a".repeat(40), to: "b".repeat(40) }, "not-analyzed"]);
  assert.deepEqual([declined!.outcome, declined!.preview], ["declined", preview]);
  const { out } = await run(at.projectRoot, "runs", "--trigger", "automatic");
  assert.match(out, /sync \(automatic\)\n  paused: the daily limit/);
});

test("one run adds up several writes, and its diff applies as a whole", async () => {
  const { dir, at } = await project();
  await withRun(at, { command: "sync" }, async (r) => {
    await r.apply(addition(1));
    await r.apply({ documents: [{ path: "specs/d1.md", steps: [{ operation: { op: "add", prefix: "RULE", label: "observed", text: "Another." } }] }] }, { allowDirty: true, evidenceRejected: [{ rule: "x", reason: "no such line" }] });
  });
  const made = await newest(dir);
  assert.deepEqual([made.write.filesWritten, made.write.rules.added, made.counts.evidenceRejected], [["specs/d1.md"], ["d1#RULE-01", "d1#RULE-02"], 1]);
  const clean = repository({ [SPEC]: EXPECTED });
  writeFileSync(join(clean, ".git/run.diff"), made.diff);
  git(clean, "apply", ".git/run.diff");
  assert.equal(readText(clean, "specs/d1.md"), readText(dir, "specs/d1.md"));
});

test("runs: flags, exit codes and records that cannot be read", async () => {
  const { dir } = await project();
  const later = "20260103T000000000Z-000001";
  putRuns(dir, documentRun(), documentRun({ id: later, outcome: "failed", trigger: "automatic" }));
  put(dir, { [`${RUNS_DIR}/20260104T000000000Z-000001.json`]: "{", [`${RUNS_DIR}/20260104T000000000Z-000002.json`]: '{"schema":2}', [`${RUNS_DIR}/notes.txt`]: "" });
  const page = await json<RunPage>(dir, "runs", "--limit", "1");
  assert.deepEqual([page.runs.map((r) => r.id), page.next, page.unreadable.length], [[later], later, 2]);
  assert.deepEqual((await json<RunPage>(dir, "runs", "--before", later)).runs.map((r) => r.id), [documentRun().id]);
  assert.deepEqual((await json<RunPage>(dir, "runs", "--outcome", "failed", "--outcome", "paused")).runs.map((r) => r.id), [later]);
  assert.equal((await json<RunPage>(dir, "runs", "--rule", LASER, "--document", "combat.weapons", "--command", "document")).runs.length, 2);
  assert.equal((await run(dir, "runs", "20260104T000000000Z-000001")).code, 1);
  assert.equal((await run(dir, "runs", "20250101T000000000Z-000001")).code, 1);
  for (const argv of [["../x"], ["--limit", "0"], ["--limit", "x"], ["--outcome", "fine"], ["--rule", "combat.weapons"], [later, "--limit", "2"], [later, later]]) {
    assert.equal((await run(dir, "runs", ...argv)).code, 2, argv.join(" "));
  }
});

test("PRV-04: purge needs a yes, waits for nobody, follows no link and leaves specs and evidence alone", async () => {
  const { dir, at } = await project();
  assert.match((await run(dir, "purge")).out, /Nothing to delete/);
  assert.deepEqual(readdirSync(dir).sort(), [".git", "specs"]);
  await run(dir, "confirm", LASER);
  await run(dir, "reject", "combat.weapons#HIT-01");
  put(dir, { ".speckeeper/local/sessions/chat.jsonl": "secret\n", "keep/me.txt": "1" });
  symlinkSync(join(dir, "keep"), join(dir, ".speckeeper/local/link"));
  const before = tree(dir);
  const kept = withoutLocal(dir);
  assert.ok(EVIDENCE in kept);

  assert.equal((await run(dir, "purge")).code, 1);
  const dry = await json<{ outcome: string; runs: number }>(dir, "purge", "--dry-run");
  assert.deepEqual([dry.outcome, dry.runs], ["dry-run", 2]);
  const lock = acquireLock(at, "sync");
  const held = await run(dir, "purge", "--yes");
  assert.equal(held.code, 1);
  assert.match(held.err, /sync, process/);
  lock.release();
  assert.deepEqual(tree(dir), before);

  let asked = "";
  const io = { cwd: dir, stdout: () => {}, stderr: (t: string) => void (asked += t), ask: async () => true };
  assert.equal(await main(["purge"], io), 0);
  assert.match(asked, /2 run records/);
  assert.deepEqual(tree(dir), kept);
  assert.deepEqual(readdirSync(join(dir, ".speckeeper/local")), []);
  assert.equal((await json<{ outcome: string }>(dir, "purge", "--yes")).outcome, "nothing-to-purge");
  assert.equal((await run(dir, "check")).code, 0);
});

test("only runs call the write path, so no command can change a spec unrecorded", () => {
  const offenders: string[] = [];
  const walk = (relative: string): void => {
    for (const e of readdirSync(join(PROJECT_ROOT, relative), { withFileTypes: true })) {
      const path = `${relative}/${e.name}`;
      if (e.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(path) && !/^src\/(write|runs)\//.test(path) && /\bapplyChanges\(|import[^;]*\bapplyChanges\b[^;]*from/.test(readFileSync(join(PROJECT_ROOT, path), "utf8"))) offenders.push(path);
    }
  };
  walk("src");
  assert.deepEqual(offenders, []);
});
