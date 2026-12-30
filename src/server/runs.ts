/**
 * Runs as the workspace shows them (UI-05 to UI-07): the activity view, one
 * run with its diff, the runs that touched a rule, and cancel. Thin on
 * purpose: the records are those `speckeeper runs` prints, read through the
 * same store (src/runs), and cancel is the store's `requestCancel`, which
 * reaches a run in any process. Nothing here starts a run or calls a model.
 *
 * Where the next steps plug in:
 * - UI-08, starting `document`, is in start.ts: `API.plan`, `API.startRun` and
 *   `API.approveRun`. A run started there shows by itself: its record is
 *   watched like any other. Starting `sync` is one more case there.
 * - UI-09, automatic sync, is in automatic.ts: its state travels in the
 *   answer of `API.runs` and as `automatic-sync` events.
 */
import type { FastifyInstance } from "fastify";
import { parseAddress } from "../documents/index.ts";
import type { SpecLocation } from "../documents/index.ts";
import { undoableAudit } from "../pipeline/index.ts";
import { RUN_ID_PATTERN, RUN_OUTCOMES, RUN_TRIGGERS, getRun, listRuns, requestCancel, runSummary } from "../runs/index.ts";
import type { RunDetail, RunOutcome, RunTrigger } from "../runs/index.ts";
import { HttpError, mutation, read, scoped } from "./app.ts";
import { inboxItems } from "./inbox.ts";
import { API, DEFAULT_RUN_PAGE, MAX_RUN_PAGE } from "./shared/api.ts";
import { CancelRunRequestSchema, CancelRunResponseSchema, RuleRunsResponseSchema, RunListResponseSchema, RunResponseSchema } from "./shared/model.ts";
import type { RunResponse, RunRuleLink } from "./shared/model.ts";
import type { Snapshot } from "./snapshot.ts";
import type { ProjectHost } from "./projects.ts";
import type { RunStarter } from "./start.ts";
import type { AutomaticController } from "./automatic.ts";

/** What kind of sync a run was, read from its record where `syncCommits` put it (see `RunResponseSchema.sync`). */
export function syncKind(run: RunDetail, wouldWrite: string | null): RunResponse["sync"] {
  if (run.command !== "sync") return null;
  const uncommitted = new Set([
    ...run.documents.filter((d) => d.state === "skipped" && /uncommitted changes/.test(d.message ?? "")).map((d) => d.path),
    ...run.write.filesSkipped.filter((f) => f.reason === "uncommitted-changes").map((f) => f.path),
  ]);
  const gap = run.outcome === "not-analyzed" && run.notAnalyzed.some((n) => n.reason === "the last synced commit is not an ancestor of HEAD");
  const baseline = run.commitRange !== null && run.commitRange.from === null;
  return { kind: gap ? "gap" : baseline ? "baseline" : "range", uncommitted: [...uncommitted].sort(), wouldWrite: wouldWrite === null ? null : firstLines(wouldWrite, MAX_DIFF_BYTES) };
}

/**
 * Whether the audit of this run can be undone now (UI-16): the copy that is
 * kept is of its files, and none of them has changed since. Null for a run
 * that is at work, that made no audit, or whose copy is gone.
 */
export function auditUndo(location: SpecLocation, run: RunDetail): RunResponse["auditUndo"] {
  if (run.outcome === "running" || run.audit === undefined || !run.audit.undo) return null;
  const kept = undoableAudit(location);
  return kept === null || kept.runId !== run.id ? null : { possible: kept.changed.length === 0, changed: [...kept.changed] };
}

/** The most of a run's diffs that is sent to the page. `speckeeper runs <id>` prints all of it. */
export const MAX_DIFF_BYTES = 2 * 1024 * 1024;

/** The first whole lines of `text` that fit in `limit` bytes. */
function firstLines(text: string, limit: number): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= limit) return text;
  const end = bytes.subarray(0, limit).lastIndexOf(0x0a);
  return bytes.subarray(0, end + 1).toString("utf8");
}

const one = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], name: string): T | undefined {
  if (value === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(value)) throw new HttpError(400, "invalid-request", `unknown ${name} "${value.slice(0, 40)}"`);
  return value as T;
}

/** Where the rules a run touched are in the reader now. */
function ruleLinks(run: RunDetail, snapshot: Snapshot): RunRuleLink[] {
  const addresses = new Set<string>();
  for (const t of [...run.touched, ...(run.pendingWrite?.touched ?? [])]) {
    addresses.add(t.address);
    if (t.other !== null) addresses.add(t.other);
  }
  const links: RunRuleLink[] = [];
  for (const address of addresses) {
    const documentId = parseAddress(address)?.documentId;
    const document = documentId === undefined ? undefined : snapshot.byKey.get(documentId);
    const rule = document && [...document.rules, ...document.history].find((r) => r.address === address);
    if (document && rule) links.push({ address, docKey: document.key, ruleKey: rule.key, label: rule.label });
  }
  return links;
}

export function registerRuns(app: FastifyInstance, host: ProjectHost, starter: Pick<RunStarter, "stop" | "waiting" | "wouldWrite">, automatic: Pick<AutomaticController, "status">): void {
  read(app, scoped(API.runs), RunListResponseSchema, async (request) => {
    const opened = await host.of(request);
    const { location } = opened.workspace;
    const query = request.query as Record<string, unknown>;
    const limitText = one(query["limit"]);
    if (limitText !== undefined && !/^\d{1,4}$/.test(limitText)) throw new HttpError(400, "invalid-request", "limit must be a number");
    const limit = limitText === undefined ? DEFAULT_RUN_PAGE : Number(limitText);
    if (limit < 1 || limit > MAX_RUN_PAGE) throw new HttpError(400, "invalid-request", `limit must be from 1 to ${MAX_RUN_PAGE}`);
    const before = one(query["before"]);
    if (before !== undefined && !RUN_ID_PATTERN.test(before)) throw new HttpError(400, "invalid-request", "before must be the ID of a run");
    const outcomes = one(query["outcome"])
      ?.split(",")
      .map((o): RunOutcome => oneOf(o, RUN_OUTCOMES, "outcome")!);
    const trigger: RunTrigger | undefined = oneOf(one(query["trigger"]), RUN_TRIGGERS, "trigger");
    const page = await listRuns(location, {
      limit,
      before,
      command: one(query["command"])?.slice(0, 100),
      outcomes,
      trigger,
      document: one(query["document"])?.slice(0, 1000),
      rule: one(query["rule"])?.slice(0, 1000),
    });
    return { runs: [...page.runs], next: page.next, unreadable: [...page.unreadable], automatic: await automatic.status(opened), commands: [...(await opened.workspace.runHistory()).commands] };
  });

  read(app, scoped(API.run), RunResponseSchema, async (request): Promise<RunResponse> => {
    const { workspace } = await host.of(request);
    const { location } = workspace;
    const id = one((request.query as Record<string, unknown>)["id"]);
    if (id === undefined) throw new HttpError(400, "invalid-request", "id is required");
    let run: RunDetail | null;
    try {
      run = await getRun(location, id);
    } catch (e) {
      // Damaged, or written by a newer version: said, not shown as something else.
      throw new HttpError(409, "failed", e instanceof Error ? e.message : String(e));
    }
    if (run === null) throw new HttpError(404, "not-found", "no record of such a run; it may have been purged");
    const snapshot = await workspace.snapshot();
    const diff = firstLines(run.diff, MAX_DIFF_BYTES);
    const pendingDiff = run.pendingWrite === null ? null : firstLines(run.pendingWrite.diff, MAX_DIFF_BYTES);
    return {
      run: { ...run, diff, pendingWrite: run.pendingWrite === null ? null : { ...run.pendingWrite, diff: pendingDiff! } },
      diffBytes: Buffer.byteLength(run.diff, "utf8") + Buffer.byteLength(run.pendingWrite?.diff ?? "", "utf8"),
      diffCut: diff !== run.diff || (run.pendingWrite !== null && pendingDiff !== run.pendingWrite.diff),
      rules: ruleLinks(run, snapshot),
      inboxItems: snapshot.review ? inboxItems(snapshot.review, snapshot).filter((i) => i.runId === run.id).length : 0,
      awaitsApprovalHere: run.outcome === "running" && run.preview?.approval === "pending" && starter.waiting(run.id),
      sync: syncKind(run, starter.wouldWrite(run.id)),
      auditUndo: auditUndo(location, run),
      coverage: run.outcome !== "running" ? (run.coverage ?? null) : null,
    };
  });

  read(app, scoped(API.ruleRuns), RuleRunsResponseSchema, async (request) => {
    const { workspace } = await host.of(request);
    const address = one((request.query as Record<string, unknown>)["address"]);
    if (address === undefined || address.length > 1000) throw new HttpError(400, "invalid-request", "address is required");
    return { address, runs: [...((await workspace.runHistory()).byRule.get(address) ?? [])] };
  });

  mutation(app, scoped(API.cancelRun), { body: CancelRunRequestSchema, response: CancelRunResponseSchema }, async (body, request) => {
    const { workspace } = await host.of(request);
    const { location } = workspace;
    try {
      const result = await requestCancel(location, body.id);
      // A run of this server stops at once; any other at its next look for the request.
      if (result === "requested") starter.stop(body.id);
      const run = result === "not-found" ? null : await getRun(location, body.id);
      if (run === null) throw new HttpError(404, "not-found", "no record of such a run; it may have been purged");
      return { ok: true as const, result: result === "requested" ? ("requested" as const) : ("not-running" as const), run: runSummary(run) };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(409, "failed", e instanceof Error ? e.message : String(e));
    } finally {
      workspace.refresh();
    }
  });
}
