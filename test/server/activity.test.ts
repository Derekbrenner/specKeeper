import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { resolveProject } from "../../src/cli/project.ts";
import { RUNS_DIR, RunCancelledError, withRun } from "../../src/runs/index.ts";
import type { RunRecord, RunUsage } from "../../src/runs/index.ts";
import { startServer } from "../../src/server/index.ts";
import { MAX_DIFF_BYTES } from "../../src/server/runs.ts";
import { sessionCookieName } from "../../src/server/security.ts";
import { API, CSRF_HEADER, projectApi } from "../../src/server/shared/api.ts";
import {
  ApiErrorSchema,
  CancelRunResponseSchema,
  ConfirmResponseSchema,
  DocumentResponseSchema,
  InboxResponseSchema,
  RuleRunsResponseSchema,
  RunListResponseSchema,
  RunResponseSchema,
  SearchResponseSchema,
  ServerEventSchema,
} from "../../src/server/shared/model.ts";
import type { Rule, RunListResponse, RunResponse, ServerEvent } from "../../src/server/shared/model.ts";
import { AUTOCANNON, HIT, LASER, SPEC, documented } from "../documented.ts";
import { PROJECT_ROOT } from "../helpers.ts";
import { documentRun, putRuns } from "../run-records.ts";
import { run as cli } from "../temp.ts";
import { onCleanup, registryDir, testApp, secretOf } from "./helpers.ts";
import type { TestApp } from "./helpers.ts";

const RUN = documentRun();
/** A run ID `n` seconds after the fixture's; a later one lists first. */
const idAt = (n: number): string => `20260102T0304${String(5 + n).padStart(2, "0")}000Z-0000${String(n).padStart(2, "0")}`;
const USAGE: RunUsage = { requests: 2, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.42, costAtLeastUsd: 0.42, costBasis: "billed" };

const list = async (t: TestApp, query = ""): Promise<RunListResponse> => {
  const { status, body } = await t.get(`${API.runs}${query}`);
  assert.equal(status, 200, JSON.stringify(body));
  return RunListResponseSchema.parse(body);
};
const one = async (t: TestApp, id: string): Promise<RunResponse> => {
  const { status, body } = await t.get(`${API.run}?id=${id}`);
  assert.equal(status, 200, JSON.stringify(body));
  return RunResponseSchema.parse(body);
};
const post = (t: TestApp, url: string, body: unknown, headers: Record<string, string | undefined> = {}): Promise<{ status: number; body: unknown }> => t.post(url, body, headers);
const rule = async (t: TestApp, id: string): Promise<Rule> => {
  const { document } = DocumentResponseSchema.parse((await t.get(`${API.document}?key=combat.weapons`)).body);
  return document.rules.find((r) => r.id === id)!;
};

test("gate 1 step 6, UI-05: the activity view lists the document run with three rules added, one evidence rejection, unknown cost and its exact diff", async () => {
  const dir = documented();
  putRuns(dir, RUN);
  const t = testApp(dir);

  const page = await list(t);
  assert.deepEqual([page.runs.length, page.next, page.unreadable, page.automatic?.state], [1, null, [], "off"]);
  const [listed] = page.runs;
  assert.deepEqual([listed!.id, listed!.command, listed!.args, listed!.trigger, listed!.outcome], [RUN.id, "document", ["src/combat", "--yes"], "manual", "succeeded"]);
  assert.deepEqual([listed!.startedAt, listed!.durationMs, listed!.commitRange, listed!.model], ["2026-01-02T03:04:05.000Z", 12_500, null, "replay"]);
  assert.deepEqual(
    [listed!.counts.filesWritten, listed!.counts.rulesAdded, listed!.counts.rulesRewritten, listed!.counts.rulesRetired, listed!.counts.disputesRaised, listed!.counts.evidenceRejected, listed!.counts.errors],
    [1, 3, 0, 0, 0, 1, 0],
  );
  // A replayed run: cost and tokens are unknown, which is not zero.
  assert.deepEqual([listed!.usage!.costUsd, listed!.usage!.costAtLeastUsd, listed!.usage!.inputTokens, listed!.usage!.requests], [null, null, null, 0]);
  assert.equal(listed!.hasDiff, true);
  assert.equal("diff" in listed!, false, "a list carries no diff");

  const opened = await one(t, RUN.id);
  assert.equal(opened.run.diff, RUN.diff, "the exact diff");
  assert.deepEqual([opened.diffCut, opened.diffBytes], [false, Buffer.byteLength(RUN.diff)]);
  assert.match(opened.run.diff, /^--- \/dev\/null\n\+\+\+ b\/specs\/combat\/weapons\.md\n@@ /);
  // What it read, what it rejected and why, and where its rules are now.
  assert.deepEqual(opened.run.preview!.items.map((i) => [i.path, i.kind, i.redactions]), [["src/combat/weapons.ts", "file", 0], ["src/combat/weapons.test.ts", "file", 0]]);
  assert.deepEqual(opened.run.write.evidenceRejected, [{ rule: "A beam pierces every target in its path.", reason: "the quote is not in src/combat/weapons.ts" }]);
  assert.deepEqual(opened.rules.map((r) => [r.address, r.docKey, r.ruleKey, r.label]), [HIT, LASER, AUTOCANNON].map((a) => [a, "combat.weapons", a.split("#")[1], "observed"]));
  assert.equal(opened.inboxItems, 2);
});

test("UI-07, UI-02: searching LASER-01 opens the rule, which lists the run that added it; the inbox says which run produced an item", async () => {
  const dir = documented();
  putRuns(dir, RUN);
  const t = testApp(dir);
  const found = SearchResponseSchema.parse((await t.get(`${API.search}?q=LASER-01`)).body);
  assert.deepEqual([found.hits[0]!.address, found.hits[0]!.docKey, found.hits[0]!.ruleKey], [LASER, "combat.weapons", "LASER-01"]);
  const laser = await rule(t, "LASER-01");
  assert.deepEqual(laser.runs, [{ runId: RUN.id, command: "document", trigger: "manual", startedAt: RUN.startedAt, outcome: "succeeded", change: "added", other: null, uncertain: false }]);
  assert.equal(laser.evidence!.runId, RUN.id);
  assert.deepEqual(RuleRunsResponseSchema.parse((await t.get(`${API.ruleRuns}?address=${encodeURIComponent(LASER)}`)).body), { address: LASER, runs: laser.runs });
  assert.deepEqual(RuleRunsResponseSchema.parse((await t.get(`${API.ruleRuns}?address=nothing%23X-01`)).body).runs, []);
  assert.equal((await t.get(API.ruleRuns)).status, 400);

  const inbox = InboxResponseSchema.parse((await t.get(API.inbox)).body);
  assert.deepEqual(inbox.items.map((i) => [i.address, i.runId]), [[LASER, RUN.id], [AUTOCANNON, RUN.id]]);
  // The store's filters by rule and by document find the same run.
  assert.deepEqual((await list(t, `?rule=${encodeURIComponent(LASER)}`)).runs.map((r) => r.id), [RUN.id]);
  assert.deepEqual((await list(t, "?document=combat.weapons")).runs.map((r) => r.id), [RUN.id]);
  assert.deepEqual((await list(t, "?rule=combat.weapons%23NONE-01")).runs, []);
});

test("SEE-01: a confirm request is recorded, appears in the activity view and is linked from the rule", async () => {
  const dir = documented();
  putRuns(dir, RUN);
  const t = testApp(dir);
  const before = (await t.get(API.project)).body as { revision: string };
  const result = ConfirmResponseSchema.parse((await post(t, API.confirm, { targets: [{ address: LASER }] })).body);
  assert.equal(result.ok, true);

  const page = await list(t);
  assert.deepEqual(page.runs.map((r) => r.command), ["confirm", "document"]);
  const [confirm] = page.runs;
  assert.deepEqual([confirm!.outcome, confirm!.trigger, confirm!.usage, confirm!.model, confirm!.counts.rulesConfirmed, confirm!.counts.filesWritten], ["succeeded", "manual", null, null, 1, 2]);
  assert.deepEqual(confirm!.touched, [{ address: LASER, change: "confirmed", other: null }]);
  const opened = await one(t, confirm!.id);
  assert.match(opened.run.diff, /^-- \[LASER-01\] \{observed\} A laser hit/m);
  assert.match(opened.run.diff, /^\+- \[LASER-01\] A laser hit/m);
  assert.deepEqual(opened.rules, [{ address: LASER, docKey: "combat.weapons", ruleKey: "LASER-01", label: "confirmed" }]);

  // Newest first on the rule, and the page's revision moved with it.
  const laser = await rule(t, "LASER-01");
  assert.deepEqual(laser.runs!.map((r) => [r.runId, r.change]), [[confirm!.id, "confirmed"], [RUN.id, "added"]]);
  assert.equal(laser.evidence!.runId, RUN.id, "the run that wrote the rule, not the one that confirmed it");
  assert.notEqual(result.revision, before.revision);
  assert.equal(((await t.get(API.project)).body as { revision: string }).revision, result.revision);
  assert.deepEqual((await list(t, "?command=confirm")).runs.map((r) => r.id), [confirm!.id]);
});

test("UI-05: unknown cost, zero cost, an estimate and no model at all stay four different things", async () => {
  const dir = documented();
  putRuns(
    dir,
    documentRun({ id: idAt(0) }),
    documentRun({ id: idAt(1), provider: "anthropic", model: "claude-sonnet-5-6", usage: { ...USAGE, costUsd: 0, costAtLeastUsd: 0 } }),
    documentRun({ id: idAt(2), provider: "claude-code", model: "claude-sonnet-5-6", usage: { ...USAGE, costBasis: "estimated" } }),
    documentRun({ id: idAt(3), command: "confirm", provider: null, model: null, usage: null, preview: null }),
    documentRun({ id: idAt(4), provider: "anthropic", model: "claude-sonnet-5-6", usage: { ...USAGE, requests: 3, inputTokens: null, costUsd: null, costAtLeastUsd: 0.1 } }),
  );
  const { runs } = await list(testApp(dir));
  assert.deepEqual(
    runs.map((r) => (r.usage === null ? "no model" : [r.usage.costUsd, r.usage.costAtLeastUsd, r.usage.costBasis, r.usage.inputTokens])),
    [[null, 0.1, "billed", null], "no model", [0.42, 0.42, "estimated", 1000], [0, 0, "billed", 1000], [null, null, null, null]],
  );
});

test("ONT-05: a domain run is in the activity list, and its page carries the entries it wrote and the ones it dropped with the reason", async () => {
  const dir = documented();
  const domain = {
    document: "game.domain", path: "specs/game/domain.md", created: true, refresh: false, dryRun: false, parts: 1,
    entries: [{ type: "concept" as const, slug: "bomb", outcome: "added" }, { type: "actor" as const, slug: "timer", outcome: "added" }],
    dropped: [{ what: "concept bomb, pointer to game.bombs#FUSE-09", reason: "no rule in force has that address" }],
    notes: [],
  };
  putRuns(dir, documentRun({ id: idAt(0) }), documentRun({ id: idAt(1), command: "domain", args: [], domain }));
  const t = testApp(dir);
  const listed = (await list(t, "?command=domain")).runs;
  assert.deepEqual(listed.map((r) => [r.id, r.command, r.domain?.entries.length, r.domain?.dropped.length]), [[idAt(1), "domain", 2, 1]]);
  assert.deepEqual((await one(t, idAt(1))).run.domain, domain);
  assert.equal((await one(t, idAt(0))).run.domain, undefined, "no other run has one");
});

test("the activity view filters by command, outcome and trigger, and pages from newest to oldest", async () => {
  const dir = documented();
  const made: RunRecord[] = [
    documentRun({ id: idAt(0) }),
    documentRun({ id: idAt(1), command: "sync", trigger: "automatic", commitRange: { from: "a".repeat(40), to: "b".repeat(40) } }),
    documentRun({ id: idAt(2), command: "sync", outcome: "failed", errors: [{ message: "the provider answered 529", subject: null }] }),
    documentRun({ id: idAt(3), command: "sync", trigger: "automatic", outcome: "paused", outcomeReason: "the daily limit of $5 is reached" }),
    documentRun({ id: idAt(4), outcome: "cancelled", outcomeReason: "stopped on request", cancelRequestedAt: "2026-01-02T03:04:10.000Z" }),
  ];
  putRuns(dir, ...made);
  const t = testApp(dir);
  const ids = async (query: string): Promise<string[]> => (await list(t, query)).runs.map((r) => r.id);

  const first = await list(t, "?limit=2");
  assert.deepEqual([first.runs.map((r) => r.id), first.next], [[idAt(4), idAt(3)], idAt(3)]);
  const second = await list(t, `?limit=2&before=${first.next}`);
  assert.deepEqual([second.runs.map((r) => r.id), second.next], [[idAt(2), idAt(1)], idAt(1)]);
  const third = await list(t, `?limit=2&before=${second.next}`);
  assert.deepEqual([third.runs.map((r) => r.id), third.next], [[idAt(0)], null]);

  assert.deepEqual(await ids("?command=sync"), [idAt(3), idAt(2), idAt(1)]);
  assert.deepEqual(await ids("?outcome=failed,cancelled"), [idAt(4), idAt(2)]);
  assert.deepEqual(await ids("?trigger=automatic"), [idAt(3), idAt(1)]);
  assert.deepEqual(await ids("?command=sync&trigger=automatic&outcome=paused"), [idAt(3)]);
  assert.deepEqual(await ids("?command=sync&limit=1"), [idAt(3)]);
  assert.deepEqual((await list(t, `?command=sync&limit=1&before=${idAt(3)}`)).next, idAt(2));
  const paused = (await list(t, "?outcome=paused")).runs[0]!;
  assert.deepEqual([paused.outcomeReason, paused.trigger], ["the daily limit of $5 is reached", "automatic"]);

  for (const bad of ["?limit=0", "?limit=abc", "?limit=9999", "?before=../../etc", "?outcome=done", "?trigger=cron"]) {
    const res = await t.get(`${API.runs}${bad}`);
    assert.equal(res.status, 400, bad);
    assert.equal(ApiErrorSchema.parse(res.body).error.kind, "invalid-request");
  }
  for (const bad of ["", "?id=nope", "?id=..%2F..%2Fproject", `?id=${idAt(9)}`]) assert.ok([400, 404].includes((await t.get(`${API.run}${bad}`)).status), bad);
});

test("UI-06: a running run shows as running with its step and documents, then as finished; an abandoned one shows as interrupted with what it was writing", async () => {
  const dir = documented();
  const t = testApp(dir);
  const at = await resolveProject(dir);
  const id = await withRun(at, { command: "document", args: ["src"] }, async (r) => {
    r.documents({ path: "specs/d1.md", id: "d1" }, { path: "specs/d2.md" });
    r.step("Documenting", { detail: "d1", done: 0, total: 2 });
    const [live] = (await list(t, "?outcome=running")).runs;
    assert.deepEqual([live!.id, live!.outcome, live!.endedAt, live!.durationMs, live!.progress], [r.id, "running", null, null, { step: "Documenting", detail: "d1", done: 0, total: 2 }]);
    assert.deepEqual(live!.documents.map((d) => [d.path, d.state]), [["specs/d1.md", "pending"], ["specs/d2.md", "pending"]]);
    // The run holds the project's lock: a decision is refused, in words, and nothing is written.
    const refused = await post(t, API.confirm, { targets: [{ address: LASER }] });
    assert.equal(refused.status, 409);
    assert.match(ApiErrorSchema.parse(refused.body).error.message, /another writing command is running in this project: document/);
    return r.id;
  });
  const done = await one(t, id);
  assert.deepEqual([done.run.outcome, done.run.endedAt !== null, done.run.documents.map((d) => d.state)], ["succeeded", true, ["not-analyzed", "not-analyzed"]]);
  assert.deepEqual((await list(t, "?outcome=running")).runs, []);

  // A record left as running by a process that is gone, killed between two files of a write.
  const pending = { files: [SPEC], touched: [{ address: LASER, change: "rewritten" as const, other: null }], diff: RUN.diff };
  putRuns(dir, documentRun({ id: idAt(50), outcome: "running", endedAt: null, write: (await one(t, id)).run.write, touched: [], diff: "", pendingWrite: pending }));
  const abandoned = (await list(t)).runs.find((r) => r.id === idAt(50));
  assert.deepEqual([abandoned!.id, abandoned!.outcome, abandoned!.endedAt, abandoned!.durationMs, abandoned!.hasDiff], [idAt(50), "interrupted", null, null, true]);
  assert.match(abandoned!.outcomeReason!, /process stopped before the run finished/);
  const opened = await one(t, idAt(50));
  assert.deepEqual([opened.run.outcome, opened.run.diff, opened.run.pendingWrite], ["interrupted", "", pending]);
  // The rule says so too: the change may or may not be on disk.
  assert.deepEqual((await rule(t, "LASER-01")).runs!.map((r) => [r.runId, r.outcome, r.change, r.uncertain]), [[idAt(50), "interrupted", "rewritten", true]]);
  assert.deepEqual((await list(t, "?outcome=interrupted")).runs.map((r) => r.id), [idAt(50)]);
  assert.equal(CancelRunResponseSchema.parse((await post(t, API.cancelRun, { id: idAt(50) })).body).result, "not-running");
});

test("UI-06: cancel through the route reaches a live run, which writes nothing further and is recorded as cancelled", async () => {
  const dir = documented();
  const t = testApp(dir);
  const at = await resolveProject(dir);
  let id = "";
  const work = withRun(at, { command: "document", args: ["src"] }, async (r) => {
    id = r.id;
    r.documents({ path: "specs/d1.md" }, { path: "specs/d2.md" });
    r.step("Documenting", { done: 0, total: 2 });
    const { status, body } = await post(t, API.cancelRun, { id });
    assert.equal(status, 200, JSON.stringify(body));
    const asked = CancelRunResponseSchema.parse(body);
    assert.deepEqual([asked.result, asked.run.id, asked.run.outcome], ["requested", id, "running"]);
    // The run's next check.
    r.throwIfCancelled();
    writeFileSync(join(dir, "specs/never.md"), "not reached\n");
  });
  await assert.rejects(work, RunCancelledError);
  assert.equal(existsSync(join(dir, "specs/never.md")), false);
  const { run } = await one(t, id);
  assert.deepEqual([run.outcome, run.outcomeReason, run.counts.filesWritten, run.documents.map((d) => d.state)], ["cancelled", "stopped on request", 0, ["cancelled", "cancelled"]]);
  assert.notEqual(run.cancelRequestedAt, null);
  assert.deepEqual(readdirSync(join(dir, RUNS_DIR)), [`${id}.json`], "the request left nothing behind");

  const again = CancelRunResponseSchema.parse((await post(t, API.cancelRun, { id })).body);
  assert.deepEqual([again.result, again.run.outcome], ["not-running", "cancelled"]);
  assert.equal((await post(t, API.cancelRun, { id: idAt(9) })).status, 404);
  for (const bad of [{}, { id: "../../project" }, { id: 7 }]) assert.equal((await post(t, API.cancelRun, bad)).status, 400);
});

test("PRV-05: a cancel request from another origin, or without the session or the CSRF token, cancels nothing", async () => {
  const dir = documented();
  const t = testApp(dir);
  const at = await resolveProject(dir);
  await withRun(at, { command: "document" }, async (r) => {
    const body = { id: r.id };
    assert.equal((await post(t, API.cancelRun, body, { origin: "http://evil.example" })).status, 403);
    assert.equal((await post(t, API.cancelRun, body, { origin: undefined })).status, 403);
    assert.equal((await post(t, API.cancelRun, body, { [CSRF_HEADER]: undefined })).status, 403);
    assert.equal((await post(t, API.cancelRun, body, { [CSRF_HEADER]: "wrong" })).status, 403);
    assert.equal((await post(t, API.cancelRun, body, { cookie: undefined })).status, 401);
    assert.equal((await t.app.inject({ method: "GET", url: t.url(`${API.cancelRun}?id=${r.id}`), headers: t.page })).statusCode, 404, "cancel is not a GET");
    assert.deepEqual(readdirSync(join(dir, RUNS_DIR)), [`${r.id}.json`], "no request to stop was left");
    assert.equal(r.cancelRequested, false);
  });
  assert.equal((await list(t)).runs[0]!.outcome, "succeeded");
  // Reading runs needs the session like everything else.
  for (const url of [API.runs, `${API.run}?id=${RUN.id}`, `${API.ruleRuns}?address=a%23B-01`]) {
    assert.equal((await t.app.inject({ method: "GET", url: t.url(url), headers: { host: t.page["host"]! } })).statusCode, 401, url);
  }
});

test("PRV-04: purge removes the runs from the view and from the rules, and leaves the spec", async () => {
  const dir = documented();
  putRuns(dir, RUN);
  const t = testApp(dir);
  const before = DocumentResponseSchema.parse((await t.get(`${API.document}?key=combat.weapons`)).body);
  assert.equal(before.document.rules[1]!.runs!.length, 1);
  assert.equal((await cli(dir, "purge", "--yes")).code, 0);

  assert.deepEqual((await list(t)).runs, []);
  assert.equal((await t.get(`${API.run}?id=${RUN.id}`)).status, 404);
  const after = DocumentResponseSchema.parse((await t.get(`${API.document}?key=combat.weapons`)).body);
  assert.notEqual(after.revision, before.revision, "pages read again");
  assert.deepEqual(after.document.rules.map((r) => [r.id, r.runs, r.evidence!.runId]), [["HIT-01", [], null], ["LASER-01", [], null], ["AUTOCANNON-01", [], null]]);
  assert.deepEqual(InboxResponseSchema.parse((await t.get(API.inbox)).body).items.map((i) => i.runId), [null, null]);
});

test("PRV-05: markup in a run record travels as text, in JSON that no browser sniffs", async () => {
  const dir = documented();
  const script = `<script>alert(1)</script>`;
  const image = `"><img src=x onerror=alert(1)>`;
  const hostile = documentRun({
    id: idAt(1),
    command: "document",
    args: [script, "--model", image],
    outcome: "failed",
    outcomeReason: `</pre>${script}`,
    model: image,
    progress: { step: script, detail: image, done: 1, total: 1 },
    documents: [{ path: `specs/${script}.md`, id: image, state: "failed", message: script }],
    notAnalyzed: [{ what: `src/${image}.ts`, reason: script }],
    errors: [{ message: `${script} [x](javascript:alert(1))`, subject: image }],
    diff: `--- a/specs/${script}.md\n+++ b/specs/${script}.md\n@@ -1 +1 @@\n-${image}\n+${script}\n`,
    touched: [{ address: `combat.weapons#${script}`, change: "added", other: image }],
  });
  putRuns(dir, hostile);
  const t = testApp(dir);
  for (const url of [API.runs, `${API.run}?id=${hostile.id}`]) {
    const res = await t.app.inject({ method: "GET", url: t.url(url), headers: t.page });
    assert.equal(res.statusCode, 200, res.body);
    assert.match(String(res.headers["content-type"]), /^application\/json/);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.match(String(res.headers["content-security-policy"]), /default-src 'none'|script-src 'self'/);
  }
  const { run, rules } = await one(t, hostile.id);
  // Byte for byte what the record holds: nothing is interpreted, stripped or made into markup on the way.
  assert.deepEqual([run.args, run.outcomeReason, run.model, run.errors, run.notAnalyzed, run.diff, run.documents], [hostile.args, hostile.outcomeReason, hostile.model, hostile.errors, hostile.notAnalyzed, hostile.diff, hostile.documents]);
  assert.deepEqual(rules, [], "an address that is no rule gets no link");
  // The run ID is the only part of a record that reaches a URL or a file name, and it is checked.
  assert.equal((await t.get(`${API.run}?id=${encodeURIComponent(script)}`)).status, 404);
});

test("a damaged record is reported and the rest is shown", async () => {
  const dir = documented();
  putRuns(dir, RUN);
  writeFileSync(join(dir, RUNS_DIR, `${idAt(7)}.json`), "{ not json");
  writeFileSync(join(dir, RUNS_DIR, `${idAt(8)}.json`), JSON.stringify({ ...RUN, id: idAt(8), schema: 2 }));
  const t = testApp(dir);
  const page = await list(t);
  assert.deepEqual(page.runs.map((r) => r.id), [RUN.id]);
  assert.deepEqual(page.unreadable.map((u) => u.id), [idAt(8), idAt(7)]);
  assert.match(page.unreadable[1]!.message, /not JSON/);
  const res = await t.get(`${API.run}?id=${idAt(7)}`);
  assert.equal(res.status, 409);
  assert.match(ApiErrorSchema.parse(res.body).error.message, /not JSON/);
  // The reader and the inbox are not affected.
  assert.equal((await rule(t, "LASER-01")).runs!.length, 1);
  assert.equal((await t.get(API.inbox)).status, 200);
  assert.equal((await post(t, API.cancelRun, { id: idAt(7) })).status, 409);
});

test("a diff too large to send whole is cut at a line, and says so", async () => {
  const dir = documented();
  const line = `+${"x".repeat(199)}\n`;
  const lines = Math.ceil((MAX_DIFF_BYTES + 100_000) / line.length);
  const diff = `--- /dev/null\n+++ b/specs/big.md\n@@ -0,0 +1,${lines} @@\n${line.repeat(lines)}`;
  putRuns(dir, documentRun({ diff }));
  const opened = await one(testApp(dir), RUN.id);
  assert.deepEqual([opened.diffCut, opened.diffBytes], [true, diff.length]);
  assert.ok(opened.run.diff.length <= MAX_DIFF_BYTES && opened.run.diff.length > MAX_DIFF_BYTES - line.length);
  assert.ok(opened.run.diff.endsWith("x\n") && diff.startsWith(opened.run.diff));
});

test("UI-06: an open page hears of a run starting, moving on and ending, of one in another process, and of a purge", async () => {
  const dir = documented();
  const server = await startServer({ projectRoot: dir, registryDir: registryDir(), port: 0, webRoot: null, pollMs: 40 });
  onCleanup(server.close);
  const cookie = `${sessionCookieName(server.port)}=${secretOf(server)}`;
  const events: ServerEvent[] = [];
  let hello: (() => void) | null = null;
  const connected = new Promise<void>((resolve) => (hello = resolve));
  const req = request({ host: "127.0.0.1", port: server.port, path: projectApi(server.projectId!, API.events), headers: { cookie } }, (res) => {
    res.setEncoding("utf8");
    let buffer = "";
    res.on("data", (chunk: string) => {
      buffer += chunk;
      for (let i = buffer.indexOf("\n\n"); i >= 0; i = buffer.indexOf("\n\n")) {
        const data = /^data: (.*)$/m.exec(buffer.slice(0, i))?.[1];
        buffer = buffer.slice(i + 2);
        if (!data) continue;
        events.push(ServerEventSchema.parse(JSON.parse(data)));
        if (events.at(-1)!.type === "hello") hello?.();
      }
    });
  });
  req.end();
  onCleanup(() => void req.destroy());
  await connected;
  const until = async (what: string, test: (e: ServerEvent) => boolean): Promise<void> => {
    for (let i = 0; i < 250 && !events.some(test); i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.ok(events.some(test), `${what}: ${JSON.stringify(events.map((e) => (e.type === "run" ? [e.run.id, e.run.outcome, e.run.progress?.step] : e.type)))}`);
  };

  const at = await resolveProject(dir);
  const id = await withRun(at, { command: "document", args: ["src"] }, async (r) => {
    await until("started", (e) => e.type === "run" && e.run.id === r.id && e.run.outcome === "running");
    r.step("Documenting", { done: 1, total: 2 });
    await until("moved on", (e) => e.type === "run" && e.run.id === r.id && e.run.progress?.done === 1);
    return r.id;
  });
  await until("ended", (e) => e.type === "run" && e.run.id === id && e.run.outcome === "succeeded");

  // The CLI, in a process of its own: its run reaches the page too, and with it the rule's new history.
  const child = spawnSync(process.execPath, [join(PROJECT_ROOT, "src/cli/main.ts"), "confirm", LASER], { cwd: dir, encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  await until("another process", (e) => e.type === "run" && e.run.command === "confirm" && e.run.outcome === "succeeded");
  await until("the specs changed with it", (e) => e.type === "specs-changed" && e.revision.includes("-"));

  assert.equal((await cli(dir, "purge", "--yes")).code, 0);
  await until("purged", (e) => e.type === "run-removed" && e.id === id);
  req.destroy();
});
