/**
 * Activity (UI-05, UI-06, SEE-01): every run of a writing command, and for
 * each one what it read, what it changed and what it cost. The records are
 * the ones `speckeeper runs` prints.
 *
 * A run at work is shown live: the server pushes each step, and the page
 * lays that over what it fetched. Cancel asks the run to stop at its next
 * check; it is the run that stops itself.
 *
 * A run started from the Start page waits here, before anything is sent, with
 * every file it would send: `Approval` asks, and `API.approveRun` answers
 * (UI-08, PRV-02). A run started in a terminal is answered there. When a
 * `document` run ends, `Ended` leads on to the Inbox and to the change; when
 * a `sync` ends, `SyncEnded` says what it did and, where it could not look,
 * what was not analyzed and the way on. Not analyzed is never drawn as clean.
 * An import of mapped features shows its steps with their share of the
 * estimate before it is approved, and at its end how much of the chosen
 * source was read (NEW-16). The page of an audit, and of an import that ended
 * with one, shows the specification before and after, every correction, and
 * the button that undoes it (UI-16, runs/Audit.tsx).
 *
 * Above the list is where sync stands, with the button that starts one and
 * automatic sync's controls (sync/SyncPanel.tsx, UI-09).
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { RunDetail, RunSummary } from "../../../runs/schema.ts";
import { DOCUMENT_STATES, RUN_OUTCOMES } from "../../../runs/schema.ts";
import { API, DEFAULT_RUN_PAGE, MAX_RUN_PAGE } from "../../../server/shared/api.ts";
import { ApproveRunResponseSchema, CancelRunResponseSchema, RunListResponseSchema, RunResponseSchema, StartRunResponseSchema } from "../../../server/shared/model.ts";
import type { Capabilities, RunResponse, RunRuleLink } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { LabelChip } from "../components/Label.tsx";
import { CopyButton } from "../components/RuleCard.tsx";
import { DANGER, DANGER_SOLID, PRIMARY, QUIET } from "../components/ui.ts";
import { useCopy, useDebounced, useResource, navigate } from "../hooks.ts";
import { ACTIVITY, INBOX, START, formatRoute, runRoute, targetRoute } from "../router.ts";
import type { ActivityRoute } from "../router.ts";
import { AuditPanel, Closing, Coverage, ImportSteps } from "../runs/Audit.tsx";
import { DiffView } from "../runs/Diff.tsx";
import { OUTCOMES, asked, changeText, commitRangeOf, costOf, countsOf, durationOf, money, tokensOf } from "../runs/format.ts";
import { useLiveRuns, useNow } from "../runs/live.ts";
import { Cost, Moment, OutcomeChip, ProgressBar, Tokens, stepText } from "../runs/parts.tsx";
import { SyncPanel } from "../sync/SyncPanel.tsx";


/** A recorded reason as a sentence of its own. */
const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
/** True when the recorded reason adds nothing to what the outcome's own words say: "stopped on request", or the store's sentence for an interrupted run. */
const said = (run: Pick<RunSummary, "outcome" | "outcomeReason">): boolean =>
  run.outcomeReason === null || run.outcome === "interrupted" || OUTCOMES[run.outcome].explain.toLowerCase().includes(run.outcomeReason.toLowerCase());
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const size = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} kB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// --- The list ---------------------------------------------------------------------

function Trigger({ trigger }: { trigger: RunSummary["trigger"] }): ReactNode {
  if (trigger === "manual") return <span title="Started by a person, here or in a terminal">manual</span>;
  return (
    <span title="Started by automatic sync, not by a person" className="inline-flex items-center gap-1 rounded border border-line-strong px-1.5 font-medium text-ink">
      <Icon name="clock" className="size-3" />
      automatic
    </span>
  );
}

const Dot = (): ReactNode => <span aria-hidden="true">·</span>;

/** One run in the list: the whole row is the link to its page. */
function RunRow({ run, now }: { run: RunSummary; now: number }): ReactNode {
  const running = run.outcome === "running";
  const took = durationOf(run, now);
  const range = commitRangeOf(run.commitRange);
  const counts = countsOf(run.counts).filter((c) => c.n > 0);
  return (
    <li>
      <a
        href={formatRoute(runRoute(run.id))}
        data-run={run.id}
        className={`block rounded-lg border bg-surface px-4 py-3 no-underline outline-none hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent ${running ? "border-accent" : "border-line"}`}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <OutcomeChip outcome={run.outcome} />
          <span className="min-w-0 font-mono text-sm font-semibold [overflow-wrap:anywhere]">{asked(run)}</span>
          <span className="ml-auto flex flex-wrap items-center gap-x-2 text-xs text-muted">
            <Moment iso={run.startedAt} />
            <span aria-hidden="true">·</span>
            <span title={took.explain} className="tabular-nums">{took.kind === "running" ? `running for ${took.text}` : took.kind === "unknown" ? "duration unknown" : took.text}</span>
          </span>
        </div>

        {running ? (
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="[overflow-wrap:anywhere]">{stepText(run)}</span>
            <ProgressBar progress={run.progress} />
            {run.cancelRequestedAt !== null ? <span className="text-xs text-muted">asked to stop</span> : null}
          </p>
        ) : !said(run) ? (
          <p className="mt-1.5 text-sm text-muted [overflow-wrap:anywhere]">{sentence(run.outcomeReason!)}</p>
        ) : null}

        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <Trigger trigger={run.trigger} />
          <Dot />
          {range !== null ? <span title="The commits this run analyzed">commits <span className="font-mono text-ink">{range}</span></span> : <span className="text-faint" title="This command analyzes no commit range">no commit range</span>}
          <Dot />
          {run.model !== null ? <><span>model <span className="font-mono text-ink [overflow-wrap:anywhere]">{run.model}</span></span><Dot /></> : null}
          {run.usage !== null ? <><Tokens usage={run.usage} /><Dot /></> : null}
          <Cost usage={run.usage} />
        </p>

        <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[13px]">
          {counts.length === 0 ? (
            <span className="text-muted">{running ? "Nothing written yet" : "Nothing written"}</span>
          ) : (
            counts.map((c) => <span key={c.key} data-count={c.key} className={c.problem ? "font-semibold text-ink" : "text-ink"}>{c.text}</span>)
          )}
        </p>
      </a>
    </li>
  );
}

/** Where a `document` run is started. Sync has its own panel above. */
function Starting({ capabilities }: { capabilities: Capabilities }): ReactNode {
  return (
    <aside aria-label="Starting runs" className="mb-5 rounded-lg border border-line bg-surface px-4 py-3 text-[13px] leading-relaxed text-muted">
      {capabilities.startRuns ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <a href={formatRoute(START)} className={`${QUIET} no-underline`}><Icon name="send" />Document code…</a>
          <p className="min-w-0 flex-1 basis-64">
            Choose folders and see exactly what would be sent, and what it is estimated to cost, before anything is. Runs started in a terminal show here too.
          </p>
        </div>
      ) : (
        <p className="flex items-start gap-2">
          <Icon name="terminal" className="mt-0.5 size-4" />
          <span>Runs are started in a terminal, for example <code className="code">speckeeper document src</code>, and show here while they run.</span>
        </p>
      )}
    </aside>
  );
}

function Select({ label, value, options, onChange }: { label: string; value: string | null; options: readonly (readonly [string, string])[]; onChange: (value: string | null) => void }): ReactNode {
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted">
      {label}
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)} className="max-w-[12rem] rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-ink">
        {options.map(([v, word]) => <option key={v} value={v}>{word}</option>)}
      </select>
    </label>
  );
}

function RunList({ route, capabilities, revision, project }: { route: ActivityRoute; capabilities: Capabilities; revision: string; project: string }): ReactNode {
  const live = useLiveRuns();
  const [limit, setLimit] = useState(DEFAULT_RUN_PAGE);
  useEffect(() => setLimit(DEFAULT_RUN_PAGE), [route.command, route.outcome, route.trigger, route.before]);

  const query = new URLSearchParams({ limit: String(limit) });
  for (const key of ["command", "outcome", "trigger", "before"] as const) if (route[key] !== null) query.set(key, route[key]);
  // A run that appears, ends or is purged changes the list; a step forward only changes its row.
  const changes = useDebounced(live.changes, 120);
  const page = useResource(scoped(`${API.runs}?${query.toString()}`), RunListResponseSchema, String(changes));
  const data = page.data;

  const rows = (data?.runs ?? []).filter((r) => !live.removed.has(r.id)).map((r) => live.runs.get(r.id) ?? r);
  const anyRunning = rows.some((r) => r.outcome === "running");
  const now = useNow(anyRunning);
  const filtered = route.command !== null || route.outcome !== null || route.trigger !== null;
  const set = (change: Partial<ActivityRoute>): void => navigate({ ...route, before: null, ...change }, { replace: true });
  // The commands that have a run on record, whatever the filter: a new command shows up here by being used.
  const commands = [...new Set([...(data?.commands ?? []), ...rows.map((r) => r.command), ...(route.command !== null ? [route.command] : [])])].sort();

  return (
    <div>
      <div className="z-20 border-b border-line bg-bg/95 backdrop-blur sm:sticky sm:top-12">
        <div className="mx-auto flex max-w-[64rem] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-6">
          <h1 className="text-lg font-semibold tracking-tight">Activity</h1>
          <Select label="Command" value={route.command} onChange={(command) => set({ command })} options={[["", "All commands"], ...commands.map((c) => [c, c] as const)]} />
          <Select label="Outcome" value={route.outcome} onChange={(outcome) => set({ outcome })} options={[["", "All outcomes"], ...RUN_OUTCOMES.map((o) => [o, OUTCOMES[o].word] as const)]} />
          <Select label="Trigger" value={route.trigger} onChange={(trigger) => set({ trigger })} options={[["", "Manual and automatic"], ["manual", "Manual"], ["automatic", "Automatic"]]} />
          {filtered ? <a className="text-xs text-accent underline" href={formatRoute(ACTIVITY)}>Show all</a> : null}
        </div>
      </div>

      <main className="mx-auto max-w-[64rem] px-4 pb-24 pt-5 sm:px-6">
        {capabilities.startRuns && !filtered && route.before === null ? <SyncPanel revision={revision} project={project} /> : null}
        <Starting capabilities={capabilities} />

        {page.error !== null ? (
          <p role="alert" className="mb-5 rounded-md border border-error bg-error-soft px-3 py-2.5 text-sm leading-relaxed">
            <span className="font-semibold">The runs cannot be read.</span> {page.error}
          </p>
        ) : null}

        {data && data.unreadable.length > 0 ? (
          <div className="mb-5 flex items-start gap-2 rounded-md border border-line-strong bg-surface px-4 py-3 text-sm leading-relaxed">
            <Icon name="error" className="mt-0.5 size-4 text-error" />
            <div className="min-w-0">
              <p className="font-semibold">{plural(data.unreadable.length, "run record")} cannot be shown.</p>
              <ul className="mt-1 space-y-0.5 text-[13px] text-muted">
                {data.unreadable.map((u) => <li key={u.id} className="[overflow-wrap:anywhere]"><span className="font-mono">{u.id}</span>: {u.message}</li>)}
              </ul>
              <p className="mt-1 text-[13px] text-muted">The files are in <code className="code">.speckeeper/local/runs/</code>. The spec is not affected.</p>
            </div>
          </div>
        ) : null}

        {route.before !== null ? (
          <p className="mb-3 text-sm text-muted">
            Showing runs older than <span className="font-mono">{route.before}</span>. <a className="ref" href={formatRoute({ ...route, before: null })}>Back to the newest</a>
          </p>
        ) : null}

        {!data ? (
          page.error === null ? <p className="py-10 text-center text-sm text-muted">Reading the runs…</p> : null
        ) : rows.length === 0 ? (
          <div className="mx-auto mt-10 max-w-xl text-center">
            <p className="text-base font-semibold">{filtered || route.before !== null ? "No run matches." : "No run is recorded yet."}</p>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              {filtered || route.before !== null
                ? "Nothing recorded has this command, outcome and trigger."
                : "Every command that writes to the spec leaves a record here: document, sync, confirm, reject, resolve, add, implement, tag, copy, session, check --fix and new. A decision made in the Inbox is one too, and so is what an agent does through the project's MCP tools. Records are local to this machine and are deleted by speckeeper purge."}
            </p>
          </div>
        ) : (
          <>
            <ul className="space-y-2.5" aria-label="Runs, newest first">
              {rows.map((run) => <RunRow key={run.id} run={run} now={now} />)}
            </ul>
            <p className="mt-4 flex flex-wrap items-center gap-3 text-sm text-muted">
              <span>{plural(rows.length, "run")} shown{data.next === null ? (route.before === null ? ", which is all of them" : ", the oldest") : ""}.</span>
              {data.next !== null && limit < MAX_RUN_PAGE ? (
                <button type="button" className={QUIET} disabled={page.loading} onClick={() => setLimit((n) => Math.min(MAX_RUN_PAGE, n + DEFAULT_RUN_PAGE))}>Show older runs</button>
              ) : data.next !== null ? (
                <a className={`${QUIET} no-underline`} href={formatRoute({ ...route, before: data.next })}>Older runs</a>
              ) : null}
            </p>
          </>
        )}
      </main>
    </div>
  );
}

// --- One run -----------------------------------------------------------------------

/**
 * What a `domain` run wrote to the domain model and what it dropped (ONT-05).
 * A record of what happened: nothing here waits for an answer.
 */
function DomainPanel({ domain }: { domain: NonNullable<RunResponse["run"]["domain"]> }): ReactNode {
  const changed = domain.entries.filter((e) => e.outcome !== "unchanged");
  const same = domain.entries.length - changed.length;
  return (
    <div className="space-y-3 text-sm leading-relaxed" data-domain-result="">
      <p className="text-muted">
        {domain.document === null ? "No domain document was written." : <>{domain.dryRun ? "Would be written to" : "Written to"} <span className="font-mono text-[13px] text-ink">{domain.document}</span>{domain.created ? (domain.dryRun ? ", which would be created" : ", which this run created") : ""}.</>}
        {domain.parts > 1 ? ` The specification was too large for one request and was read in ${domain.parts} parts, so a concept two parts describe can have been proposed twice.` : ""}
        {same > 0 ? ` ${plural(same, "entry was", "entries were")} proposed as ${same === 1 ? "it is" : "they are"} already.` : ""}
      </p>
      <div data-domain-entries="">
        <h3 className="text-xs font-semibold text-muted">{domain.dryRun ? "Entries that would be written" : "Entries written"} ({changed.length})</h3>
        {changed.length === 0 ? <p className="mt-1 text-muted">None.</p> : (
          <ul className="mt-1 space-y-0.5">
            {changed.map((e) => <li key={`${e.type} ${e.slug}`}><span className="text-muted">{e.type}</span> <span className="font-mono text-[13px]">{e.slug}</span> <span className="text-muted">{e.outcome}</span></li>)}
          </ul>
        )}
      </div>
      <div data-domain-dropped="">
        <h3 className="text-xs font-semibold text-muted">Dropped ({domain.dropped.length})</h3>
        {domain.dropped.length === 0 ? <p className="mt-1 text-muted">Nothing: everything the model proposed held.</p> : (
          <ul className="mt-1 space-y-0.5">
            {domain.dropped.map((d, i) => <li key={i} className="[overflow-wrap:anywhere]"><span className="font-mono text-[13px]">{d.what}</span><span className="text-muted">: {d.reason}</span></li>)}
          </ul>
        )}
      </div>
      {domain.notes.length > 0 ? <ul className="space-y-0.5 text-muted">{domain.notes.map((n, i) => <li key={i} className="[overflow-wrap:anywhere]">{n}</li>)}</ul> : null}
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }): ReactNode {
  return (
    <section className="mt-8">
      <h2 className="mb-3 flex flex-wrap items-baseline gap-x-3 border-b border-line pb-1.5 text-[13px] font-semibold uppercase tracking-wider text-muted">
        {title}
        {hint !== undefined ? <span className="font-normal normal-case tracking-normal text-faint">{hint}</span> : null}
      </h2>
      {children}
    </section>
  );
}

function Fact({ term, children, wide = false }: { term: string; children: ReactNode; wide?: boolean }): ReactNode {
  return (
    <div className={wide ? "sm:col-span-2" : ""}>
      <dt className="text-xs font-semibold text-muted">{term}</dt>
      <dd className="mt-0.5 text-sm [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

const DOCUMENT_WORDS: Record<(typeof DOCUMENT_STATES)[number], string> = {
  pending: "waiting",
  running: "being worked on",
  written: "written",
  unchanged: "unchanged",
  skipped: "skipped",
  failed: "failed",
  "not-analyzed": "not analyzed",
  cancelled: "not reached: cancelled",
};

function Documents({ documents }: { documents: RunDetail["documents"] }): ReactNode {
  return (
    <ul className="divide-y divide-line rounded-md border border-line bg-surface text-sm">
      {documents.map((d) => (
        <li key={d.path} data-document-state={d.state} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-1.5">
          <span className="min-w-0 font-mono text-[13px] [overflow-wrap:anywhere]">{d.path}</span>
          <span className={`ml-auto whitespace-nowrap text-xs ${d.state === "running" ? "font-semibold text-accent" : d.state === "failed" ? "font-semibold text-error" : d.state === "written" ? "font-semibold text-ink" : "text-muted"}`}>
            {DOCUMENT_WORDS[d.state]}
          </span>
          {d.message !== null ? <span className="w-full text-xs text-muted [overflow-wrap:anywhere]">{d.message}</span> : null}
        </li>
      ))}
    </ul>
  );
}

type CancelState = { at: "idle" } | { at: "asking" } | { at: "sending" } | { at: "requested" } | { at: "failed"; message: string };

/**
 * The run at work: its step, its documents, how long it has run, and cancel.
 * Cancel says what it does before it does it.
 */
function LivePanel({ run, approveHere }: { run: RunDetail; approveHere: boolean }): ReactNode {
  const now = useNow(true);
  const [cancel, setCancel] = useState<CancelState>({ at: "idle" });
  const written = run.counts.filesWritten;
  const asked = run.cancelRequestedAt !== null || cancel.at === "requested";
  const waitingHere = run.preview?.approval === "pending" && approveHere;
  const send = (): void => {
    setCancel({ at: "sending" });
    postJson(scoped(API.cancelRun), { id: run.id }, CancelRunResponseSchema).then(
      () => setCancel({ at: "requested" }),
      (e: unknown) => setCancel({ at: "failed", message: e instanceof Error ? e.message : String(e) }),
    );
  };
  return (
    <section aria-label="Live progress" className={`mt-5 rounded-lg border bg-surface px-4 py-3.5 ${waitingHere ? "border-line" : "border-accent"}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" aria-live="polite">
        <p className="min-w-0 text-base font-semibold [overflow-wrap:anywhere]" data-live-step="">{stepText(run)}</p>
        <ProgressBar progress={run.progress} />
        <span className="ml-auto whitespace-nowrap text-sm tabular-nums text-muted" title="Time since the run started">running for {durationOf(run, now).text}</span>
      </div>
      {run.preview?.approval === "pending" && !approveHere ? (
        <p className="mt-2 text-[13px] leading-relaxed text-muted">Nothing has been sent to the model. The run is waiting for a person to approve what is listed under “What it read”, in the terminal that started it.</p>
      ) : null}
      {!waitingHere ? (
        <p className="mt-2 text-[13px] leading-relaxed text-muted">
          This run holds the project's lock: until it ends, decisions in the Inbox and other writing commands are refused. This page updates by itself.
        </p>
      ) : null}

      {run.documents.length > 0 ? <div className="mt-3"><Documents documents={run.documents} /></div> : null}

      <div className="mt-3.5 border-t border-line pt-3">
        {asked ? (
          <p className="flex items-start gap-2 text-sm leading-relaxed" role="status">
            <Icon name="stop" className="mt-0.5 size-4 text-muted" />
            <span>
              <span className="font-semibold">Asked to stop.</span>{" "}
              {run.cancelRequestedAt !== null ? "The run has seen the request and is stopping." : "The run stops at its next check: between documents, or before its next request to the model."} It writes nothing further. A
              request to the model that is already under way may still complete, and may be billed.
            </span>
          </p>
        ) : cancel.at === "asking" || cancel.at === "sending" ? (
          <div role="group" aria-label="Cancel this run">
            <p className="text-sm leading-relaxed">
              <span className="font-semibold">Cancel this run?</span> It stops at its next check, between documents or before its next request to the model, and writes nothing further.{" "}
              {written > 0 ? `The ${plural(written, "file")} it has already written ${written === 1 ? "stays" : "stay"} written, and ${written === 1 ? "is" : "are"} listed below.` : "It has written nothing so far."} A request to the
              model that is already under way may still complete, and may be billed. The run is recorded as cancelled.
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button type="button" className={DANGER_SOLID} disabled={cancel.at === "sending"} onClick={send}><Icon name="stop" />Cancel the run</button>
              <button type="button" className={QUIET} disabled={cancel.at === "sending"} onClick={() => setCancel({ at: "idle" })}>Keep it running</button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <button type="button" className={DANGER} onClick={() => setCancel({ at: "asking" })}><Icon name="stop" />Cancel run…</button>
            <span className="text-xs text-muted">Stops the run at its next check. Nothing already written is undone.</span>
            {cancel.at === "failed" ? <p role="alert" className="w-full text-sm text-error">The run was not asked to stop. {cancel.message}</p> : null}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * The question a run started here waits on (UI-08, PRV-02): these files, this
 * much, about this cost; send them? Nothing has left the machine, and
 * declining ends the run with nothing sent and nothing written.
 */
function Approval({ run }: { run: RunDetail }): ReactNode {
  const [state, setState] = useState<{ sending: "approve" | "decline" | null; error: string | null }>({ sending: null, error: null });
  const preview = run.preview!;
  const bytes = preview.items.reduce((n, i) => n + (i.bytes ?? 0), 0);
  const redactions = preview.items.reduce((n, i) => n + i.redactions, 0);
  const documents = run.documents.length;
  const answer = (approve: boolean): void => {
    setState({ sending: approve ? "approve" : "decline", error: null });
    postJson(scoped(API.approveRun), { id: run.id, approve }, ApproveRunResponseSchema).then(
      // The run's own events redraw the page.
      () => undefined,
      (e: unknown) => setState({ sending: null, error: e instanceof Error ? e.message : String(e) }),
    );
  };
  const dry = run.args.includes("--dry-run");
  const sync = run.command === "sync";
  const audit = run.command === "audit";
  const domain = run.command === "domain";
  // An import of mapped features: reading is the first of several steps, and all of them are in the estimate.
  const steps = preview.steps ?? [];
  const importing = steps.length > 0;
  const sourceFiles = new Set(preview.items.filter((i) => i.kind === "file").map((i) => i.path)).size;
  const range = commitRangeOf(run.commitRange);
  return (
    <section aria-label="Approve what is sent" data-approval-panel="" className="mt-5 rounded-lg border-2 border-accent bg-surface px-4 py-4 sm:px-5">
      <h2 className="text-lg font-semibold tracking-tight">
        {sync ? `Send the changes${range !== null ? ` of ${range}` : ""} to the model?` : audit ? "Send the specification to the model?" : domain ? "Send the rules and the lines they cite to the model?" : importing ? `Send ${plural(sourceFiles, "file")} to the model, to import ${plural(documents, "feature")}?` : `Send ${plural(preview.items.length, "file")} to the model?`}
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-muted">
        {sync
          ? `Nothing has left this computer. To compare these commits with ${plural(documents, "document")}, this sync would send the changed lines, the changed files whole, the rules of ${documents === 1 ? "that document" : "those documents"} and the commit messages. Read the list; it is everything.`
          : audit
            ? "Nothing has left this computer. To audit the specification, this run would send every document with its rules, and the lines of code those rules cite. Read the list; it is everything. Once you approve, it runs by itself and asks nothing further: you can close this page and come back."
            : domain
              ? "Nothing has left this computer. To write the domain model, this run would send the rules of every document, the lines of code those rules cite, and the domain model there is. No other code is read and no import runs. Read the list; it is everything. Once you approve, it runs by itself and asks nothing further: you can close this page and come back."
            : importing
              ? `Nothing has left this computer. These are the files this import would send to read ${plural(documents, "feature")}, one document each. What is found in them is then sent again to write the documents${steps.some((s) => s.name === "overview") ? ", the product document and the decisions" : ""}${steps.some((s) => s.name === "audit") ? ", and at the end the whole specification is sent for its audit" : ""}. The estimate covers all of these steps; once you approve, none of them asks again.`
              : `Nothing has left this computer. These are the files this run would send, whole, to write ${plural(documents, "document")}. Read the list; it is everything.`}
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2.5 text-sm sm:grid-cols-4">
        <div><dt className="text-xs text-muted">{sync || audit || domain || importing ? "Pieces" : "Files"}</dt><dd className="font-semibold tabular-nums">{preview.items.length.toLocaleString()} <span className="font-normal text-muted">({size(bytes)})</span></dd></div>
        <div><dt className="text-xs text-muted">Estimated size</dt><dd className="font-semibold tabular-nums">{preview.estimatedTokens === null ? "unknown" : `about ${preview.estimatedTokens.toLocaleString()} tokens`}</dd></div>
        <div><dt className="text-xs text-muted">Estimated cost</dt><dd className="font-semibold tabular-nums">{preview.estimatedCostUsd === null ? "unknown" : `about ${money(preview.estimatedCostUsd)}`}</dd></div>
        {run.model !== null ? <div><dt className="text-xs text-muted">Model</dt><dd className="font-mono text-[13px] font-semibold [overflow-wrap:anywhere]">{run.model}</dd></div> : null}
      </dl>
      <p className="mt-2.5 text-xs leading-relaxed text-muted">
        {preview.estimatedCostUsd !== null ? "The cost is an estimate at list price, made before sending; with a Claude subscription the work counts against your plan's usage instead of being billed. " : ""}
        {redactions === 0 ? "No secret was found in these files." : `${plural(redactions, "secret was", "secrets were")} found and will be replaced before sending; the table says in which files.`}{" "}
        {dry ? "This is a dry run: whatever comes back, nothing is written." : domain ? "What comes back is checked entry by entry and written to the domain document and its evidence file only: no rule is reworded, moved or removed, and nothing is committed. What does not hold is dropped and listed here." : audit ? "What comes back is checked and then corrects only the spec folder and .speckeeper/: rules a person confirmed are never changed. Nothing is committed, and this page then offers a button that undoes the audit." : sync ? "What comes back changes only the spec folder and .speckeeper/: an observed rule is rewritten to match the code, a rule a person decided on is marked disputed and left as it reads. Nothing is committed." : "What comes back is written only under the spec folder and .speckeeper/, and never committed."}
      </p>
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <button type="button" className={PRIMARY} disabled={state.sending !== null} onClick={() => answer(true)} data-approve=""><Icon name="send" />{state.sending === "approve" ? "Sending…" : "Approve and send"}</button>
        <button type="button" className={QUIET} disabled={state.sending !== null} onClick={() => answer(false)} data-decline="">{state.sending === "decline" ? "Declining…" : "Decline: send nothing"}</button>
      </div>
      {state.error !== null ? <p role="alert" className="mt-2.5 text-sm text-error [overflow-wrap:anywhere]">The answer was not taken. {state.error}</p> : null}
      {importing ? <div className="mt-4"><h3 className="mb-1.5 text-sm font-semibold">The steps, and each one's share of the estimate</h3><ImportSteps preview={preview} /></div> : null}
      <div className="mt-4"><OutboundTable preview={preview} /></div>
    </section>
  );
}

/** What a model that could not be asked needs from the person, by what it said. */
function remedy(reasons: string): string {
  if (/not installed/i.test(reasons)) return "SpecKeeper asks the model through Claude Code. Install it, log in with your Claude subscription, then start the run again. Nothing was sent and nothing was written.";
  if (/not logged in|auth login/i.test(reasons)) return "Claude Code is installed but not logged in. In a terminal run claude auth login, then start the run again. Nothing was written.";
  if (/connection|network|offline|ENOTFOUND|ECONN|timed? ?out/i.test(reasons)) return "That looks like the network. Check the connection, then start the run again. Nothing was written for these documents.";
  return "Nothing was written for these documents. Start the run again when the cause is dealt with.";
}

/** Where a finished `document` run leads: to the rules worth a look, and to the change it made. */
function Ended({ run, inboxItems }: { run: RunDetail; inboxItems: number }): ReactNode {
  if (run.command !== "document" || run.outcome === "running") return null;
  const again = <a className={`${QUIET} no-underline`} href={formatRoute(START)}>Document more code…</a>;
  // A run that wrote its rules and could not read a file or two has succeeded: it leads on as one, and says what it left unread.
  const partly = run.outcome === "succeeded" && run.notAnalyzed.length > 0 && run.counts.filesWritten > 0 && !run.args.includes("--dry-run");
  if ((run.outcome === "not-analyzed" || run.notAnalyzed.length > 0) && !partly) {
    const reasons = [...new Set(run.notAnalyzed.map((n) => n.reason))];
    return (
      <section aria-label="Not analyzed" data-ended="not-analyzed" className="mt-5 rounded-lg border border-error bg-error-soft px-4 py-3.5 text-sm leading-relaxed">
        <p className="font-semibold">{run.notAnalyzed.length > 0 ? `${plural(run.notAnalyzed.length, "document was", "documents were")} not analyzed.` : "The code was not analyzed."} That is not the same as finding nothing: nobody looked.</p>
        {reasons.length > 0 ? <ul className="mt-1.5 space-y-1">{reasons.map((r) => <li key={r} className="[overflow-wrap:anywhere]">{sentence(r)}</li>)}</ul> : null}
        <p className="mt-1.5">{remedy(reasons.join(" "))}</p>
        <div className="mt-3"><a className={`${PRIMARY} no-underline`} href={formatRoute(START)}>Start again…</a></div>
      </section>
    );
  }
  if (run.preview?.approval === "declined") {
    return (
      <section aria-label="Declined" data-ended="declined" className="mt-5 rounded-lg border border-line bg-surface px-4 py-3.5 text-sm leading-relaxed">
        <p><span className="font-semibold">You declined, so nothing was sent and nothing was written.</span> The files listed under “What it read” never left this computer.</p>
        <div className="mt-3">{again}</div>
      </section>
    );
  }
  if (run.outcome !== "succeeded") return null;
  const added = run.counts.rulesAdded;
  if (run.args.includes("--dry-run")) {
    return (
      <section aria-label="Dry run" data-ended="dry-run" className="mt-5 rounded-lg border border-line bg-surface px-4 py-3.5 text-sm leading-relaxed">
        <p><span className="font-semibold">Dry run: nothing was written.</span> The change it would have made is under <a className="ref" href="#run-change" onClick={jump}>What it changed</a>.</p>
        <div className="mt-3"><a className={`${PRIMARY} no-underline`} href={formatRoute(START)}>Run it for real…</a></div>
      </section>
    );
  }
  if (added === 0 && run.counts.filesWritten === 0) {
    return (
      <section aria-label="Nothing new" data-ended="nothing" className="mt-5 rounded-lg border border-line bg-surface px-4 py-3.5 text-sm leading-relaxed">
        <p><span className="font-semibold">Nothing new was found.</span> The code that was read is already described by the rules there are, so no file was changed.</p>
        <div className="mt-3">{again}</div>
      </section>
    );
  }
  return (
    <section aria-label="What next" data-ended="written" className="mt-5 rounded-lg border border-confirmed bg-surface px-4 py-4 sm:px-5">
      <h2 className="text-lg font-semibold tracking-tight">{plural(added, "rule")} written to {plural(run.counts.filesWritten, "file")}</h2>
      <p className="mt-1 text-sm leading-relaxed text-muted">
        They are <span className="font-medium text-ink">observed</span>: what the code does, with the lines each came from. None is a promise until you confirm it.{" "}
        {inboxItems > 0
          ? `${inboxItems === 1 ? "One is" : `${inboxItems} are`} worth confirming first, because other code depends on ${inboxItems === 1 ? "it" : "them"}.`
          : "None stands out as worth confirming first; read them in the spec and confirm the ones you rely on."}{" "}
        Nothing was committed: the files are yours to review and commit.
      </p>
      {partly ? (
        <p className="mt-2 rounded-md border border-dashed border-disputed bg-disputed-soft px-3 py-2 text-sm leading-relaxed" data-partly="">
          <span className="font-semibold">Part of it was not analyzed.</span> {plural(run.notAnalyzed.length, "thing")} could not be looked at; {run.notAnalyzed.length === 1 ? "it is" : "they are"} listed under <a className="ref" href="#run-not-analyzed" onClick={jumpTo("run-not-analyzed")}>Not analyzed</a>. For {run.notAnalyzed.length === 1 ? "that" : "those"}, nothing is claimed either way.
        </p>
      ) : null}
      <div className="mt-3.5 flex flex-wrap gap-2">
        {inboxItems > 0 ? <a className={`${PRIMARY} no-underline`} href={formatRoute({ page: "inbox", run: run.id })} data-to-inbox=""><Icon name="inbox" />Review {plural(inboxItems, "rule")} in the Inbox</a> : null}
        <a className={`${inboxItems > 0 ? QUIET : PRIMARY} no-underline`} href={formatRoute({ page: "reader", view: "overview" })}><Icon name="book" />Read the spec</a>
        <a className={`${QUIET} no-underline`} href="#run-change" onClick={jump}>See the exact change</a>
        {again}
      </div>
    </section>
  );
}

type SyncAgain = { sending: boolean; error: string | null; nothing: string | null };

/**
 * Where a finished `sync` leaves things: a baseline recorded, the spec
 * changed, disputes for the Inbox, or commits nobody looked at and why. The
 * buttons start the sync that is the way on; like any other it shows what it
 * would send first.
 */
function SyncEnded({ data, run }: { data: RunResponse; run: RunDetail }): ReactNode {
  const [again, setAgain] = useState<SyncAgain>({ sending: false, error: null, nothing: null });
  const [from, setFrom] = useState("");
  if (run.command !== "sync" || run.outcome === "running" || data.sync === null) return null;
  const { kind, uncommitted, wouldWrite } = data.sync;
  const start = (more: { from?: string; baseline?: boolean; allowDirty?: boolean } = {}): void => {
    setAgain({ sending: true, error: null, nothing: null });
    postJson(scoped(API.startRun), { command: "sync", ...more }, StartRunResponseSchema).then(
      (started) => (started.run !== null ? navigate(runRoute(started.run.id)) : setAgain({ sending: false, error: null, nothing: started.nothing ?? "There is nothing new to sync." })),
      (e: unknown) => setAgain({ sending: false, error: e instanceof Error ? e.message : String(e), nothing: null }),
    );
  };
  const feedback = (
    <>
      {again.error !== null ? <p role="alert" className="mt-2.5 text-sm text-error [overflow-wrap:anywhere]">The sync was not started. {sentence(again.error)}</p> : null}
      {again.nothing !== null ? <p role="status" className="mt-2.5 text-sm [overflow-wrap:anywhere]">Nothing to do. {sentence(again.nothing)}</p> : null}
    </>
  );
  const box = "mt-5 rounded-lg border px-4 py-3.5 text-sm leading-relaxed";
  const plain = `${box} border-line bg-surface`;
  const warn = `${box} border-dashed border-disputed bg-disputed-soft`;
  const automatic = run.trigger === "automatic";
  const range = commitRangeOf(run.commitRange);
  const dry = run.args.includes("--dry-run");

  if (kind === "gap") {
    return (
      <section aria-label="Not analyzed" data-ended="gap" className={warn}>
        <p><span className="font-semibold">Nothing was analyzed: history was rewritten.</span> The last synced commit is no longer an ancestor of HEAD (a rebase, an amend or a reset), so sync cannot tell what changed since. That is not the same as finding nothing: nobody looked. There are two ways out.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="rounded-md border border-line-strong bg-surface px-3 py-2.5">
            <p><span className="font-semibold">Start again from HEAD.</span> Records HEAD as the new baseline. Commits since the last sync are never analyzed.</p>
            <button type="button" className={`${QUIET} mt-2`} disabled={again.sending} onClick={() => start({ baseline: true })} data-gap-baseline="">Set the baseline at HEAD</button>
          </div>
          <div className="rounded-md border border-line-strong bg-surface px-3 py-2.5">
            <p><span className="font-semibold">Analyze from a commit you name</span>, up to HEAD. You see what would be sent first.</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input aria-label="Commit to analyze from" value={from} onChange={(e) => setFrom(e.target.value.trim())} placeholder="a commit, tag or HEAD~3" spellCheck={false} autoComplete="off" className="w-44 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-2 py-1.5 font-mono text-[13px] focus:border-accent focus:outline-none" />
              <button type="button" className={QUIET} disabled={again.sending || from === ""} onClick={() => start({ from })} data-gap-from="">Sync from there…</button>
            </div>
          </div>
        </div>
        {feedback}
      </section>
    );
  }
  if (run.outcome === "paused") {
    return (
      <section aria-label="Paused" data-ended="paused" className={warn}>
        <p><span className="font-semibold">Paused before anything was sent{run.outcomeReason !== null ? ":" : "."}</span> {run.outcomeReason !== null ? sentence(run.outcomeReason) : null} {range !== null ? `Commits ${range} are not analyzed. ` : ""}Automatic sync tries again tomorrow, or when its limit is raised; a sync you start yourself is not held by the limit.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={PRIMARY} disabled={again.sending} onClick={() => start()} data-sync-again="">Sync these commits now…</button>
          <a className={`${QUIET} no-underline`} href={formatRoute(ACTIVITY)}>Change the limit</a>
        </div>
        {feedback}
      </section>
    );
  }
  if (run.preview?.approval === "declined" && run.outcome === "declined") {
    return (
      <section aria-label="Declined" data-ended="declined" className={plain}>
        <p><span className="font-semibold">You declined, so nothing was sent and nothing was written.</span> {range !== null ? `Commits ${range} are still not analyzed; ` : ""}the last synced commit stays where it was.</p>
        <div className="mt-3"><a className={`${QUIET} no-underline`} href={formatRoute(ACTIVITY)}>Back to Activity</a></div>
      </section>
    );
  }
  if (run.outcome === "not-analyzed" || run.outcome === "failed" || run.outcome === "cancelled" || run.outcome === "interrupted") {
    const reasons = [...new Set(run.notAnalyzed.map((n) => n.reason))].filter((r) => !/uncommitted changes/.test(r));
    const onlyDirty = uncommitted.length > 0 && reasons.length === 0 && run.outcome === "not-analyzed";
    return (
      <section aria-label="Not analyzed" data-ended={onlyDirty ? "uncommitted" : "not-analyzed"} className={warn}>
        <p>
          <span className="font-semibold">{range !== null ? `Commits ${range} were not analyzed` : "The commits were not analyzed"}{run.outcome === "cancelled" ? ": the run was cancelled." : run.outcome === "failed" ? ": the run failed." : "."}</span> That is not the same as finding nothing:
          nobody looked, and the last synced commit stays where it was so that a later sync covers them.
        </p>
        {uncommitted.length > 0 ? (
          <p className="mt-2">
            <span className="font-semibold">{plural(uncommitted.length, "spec file has", "spec files have")} uncommitted changes</span> (<span className="font-mono text-[13px] [overflow-wrap:anywhere]">{uncommitted.join(", ")}</span>), so {uncommitted.length === 1 ? "its document was" : "their documents were"} skipped
            {run.usage === null ? " before anything was sent" : ""}. Sync does not mix its changes into yours, and SpecKeeper never commits for you. Commit {uncommitted.length === 1 ? "it" : "them"} in Git{automatic ? "; automatic sync takes these commits up again when HEAD moves" : " and sync again"}, or start a sync that writes to {uncommitted.length === 1 ? "it" : "them"} as {uncommitted.length === 1 ? "it is" : "they are"}.
          </p>
        ) : null}
        {reasons.length > 0 ? <ul className="mt-2 space-y-1">{reasons.map((r) => <li key={r} className="[overflow-wrap:anywhere]">{sentence(r)}</li>)}</ul> : null}
        {reasons.length > 0 ? <p className="mt-1.5">{remedy(reasons.join(" ")).replace("for these documents", "for the documents concerned")}</p> : null}
        {automatic && uncommitted.length === 0 ? <p className="mt-1.5">Automatic sync does not try the same commit twice. Start a sync here when the cause is dealt with, or commit again.</p> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={PRIMARY} disabled={again.sending} onClick={() => start()} data-sync-again="">Sync again…</button>
          {uncommitted.length > 0 ? <button type="button" className={QUIET} disabled={again.sending} onClick={() => start({ allowDirty: true })} data-sync-allow-dirty="">Sync again, writing to uncommitted spec files…</button> : null}
        </div>
        {feedback}
      </section>
    );
  }
  if (run.outcome !== "succeeded") return null;
  if (kind === "baseline") {
    return (
      <section aria-label="Baseline" data-ended="baseline" className={plain}>
        <p><span className="font-semibold">{dry ? "Dry run: the baseline would be recorded here." : "Baseline recorded."}</span> Nothing was analyzed and nothing was sent: this sync only noted where the code is. Commits made from here on are compared with the spec, by a sync you start or by automatic sync.</p>
        <div className="mt-3"><a className={`${QUIET} no-underline`} href={formatRoute(ACTIVITY)}>Back to Activity</a></div>
      </section>
    );
  }
  const partly = run.notAnalyzed.length > 0;
  const partlyNote = partly ? (
    <p className="mt-2 rounded-md border border-dashed border-disputed bg-disputed-soft px-3 py-2">
      <span className="font-semibold">Part of it was not analyzed.</span> {plural(run.notAnalyzed.length, "thing")} could not be looked at; {run.notAnalyzed.length === 1 ? "it is" : "they are"} listed under <a className="ref" href="#run-not-analyzed" onClick={jumpTo("run-not-analyzed")}>Not analyzed</a>. For {run.notAnalyzed.length === 1 ? "that" : "those"}, nothing is claimed either way.
    </p>
  ) : null;
  if (dry) {
    return (
      <section aria-label="Dry run" data-ended="dry-run" className={plain}>
        <p><span className="font-semibold">Dry run: nothing was written, and the last synced commit did not move.</span> {wouldWrite !== null ? "This is the change it would have made:" : run.counts.filesWritten === 0 && wouldWrite === null ? "The change it would have made is not kept in the run's record; it was shown while this workspace was running. It may also have found nothing to change." : ""}</p>
        {wouldWrite !== null ? <div className="mt-3"><DiffView diff={wouldWrite} label="The change the dry run would have written" /></div> : null}
        {partlyNote}
        <div className="mt-3"><button type="button" className={PRIMARY} disabled={again.sending} onClick={() => start()} data-sync-again="">Run it for real…</button></div>
        {feedback}
      </section>
    );
  }
  const disputes = run.counts.disputesRaised;
  const rewritten = run.counts.rulesRewritten;
  if (disputes > 0) {
    return (
      <section aria-label="What next" data-ended="disputes" className="mt-5 rounded-lg border-2 border-disputed bg-surface px-4 py-4 sm:px-5">
        <h2 className="text-lg font-semibold tracking-tight">{plural(disputes, "dispute")} raised</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted">
          The code now contradicts {disputes === 1 ? "a rule" : `${disputes} rules`} a person decided on. {disputes === 1 ? "The rule was" : "The rules were"} marked <span className="font-medium text-ink">disputed</span> and left as {disputes === 1 ? "it reads" : "they read"}: you say
          whether the code is wrong, the rule should change, or the finding is noise.{rewritten > 0 ? ` ${plural(rewritten, "observed rule was", "observed rules were")} rewritten to match the code.` : ""} Nothing was committed.
        </p>
        {partlyNote}
        <div className="mt-3.5 flex flex-wrap gap-2">
          <a className={`${PRIMARY} no-underline`} href={formatRoute(data.inboxItems > 0 ? { page: "inbox", run: run.id } : INBOX)} data-to-inbox=""><Icon name="inbox" />Resolve {disputes === 1 ? "it" : "them"} in the Inbox</a>
          <a className={`${QUIET} no-underline`} href="#run-change" onClick={jump}>See the exact change</a>
        </div>
      </section>
    );
  }
  const wrote = run.counts.filesWritten > 0;
  return (
    <section aria-label="Synced" data-ended={wrote ? "written" : "nothing"} className={plain}>
      <p>
        <span className="font-semibold">{wrote ? "Synced, and the spec was brought up to date." : run.usage === null ? "Synced: nothing in these commits touches code a document covers." : "Synced: the spec already matches these commits."}</span>{" "}
        {wrote
          ? `${rewritten > 0 ? `${plural(rewritten, "observed rule was", "observed rules were")} rewritten to match the code. ` : ""}No rule a person decided on is contradicted. Nothing was committed: the change is yours to review and commit.`
          : run.usage === null ? "Nothing was sent, and no dispute was raised." : "No rule is contradicted, and no file was changed."}
      </p>
      {partlyNote}
      <div className="mt-3 flex flex-wrap gap-2">
        {wrote ? <a className={`${QUIET} no-underline`} href="#run-change" onClick={jump}>See the exact change</a> : null}
        {data.inboxItems > 0 ? <a className={`${QUIET} no-underline`} href={formatRoute({ page: "inbox", run: run.id })}><Icon name="inbox" />{plural(data.inboxItems, "item")} in the Inbox from this run</a> : null}
        <a className={`${QUIET} no-underline`} href={formatRoute(ACTIVITY)}>Back to Activity</a>
      </div>
    </section>
  );
}

const jumpTo = (id: string) => (e: { preventDefault: () => void }): void => {
  e.preventDefault();
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
};

/** Scrolls to the change on this page. The fragment is the route, so a plain anchor cannot. */
function jump(e: { preventDefault: () => void }): void {
  e.preventDefault();
  document.getElementById("run-change")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

const APPROVAL: Record<NonNullable<RunDetail["preview"]>["approval"], string> = {
  pending: "Waiting for approval. Nothing has been sent.",
  approved: "Approved by a person before anything was sent.",
  declined: "Declined. Nothing was sent.",
  "not-required": "Sent without asking: the command was told not to ask, or nothing needed approval.",
};

/** What left the machine, or would: the outbound preview the run recorded before its first request (PRV-02). Never the content itself. */
function Outbound({ run }: { run: RunDetail }): ReactNode {
  const { preview, usage } = run;
  if (preview === null) {
    return (
      <p className="text-sm leading-relaxed text-muted">
        {usage === null && run.model === null
          ? "This command calls no model. It read the spec files and their evidence, and nothing left this machine."
          : "The run recorded no list of what it sent. That happens when it stopped before preparing a request."}
      </p>
    );
  }
  if (preview.items.length === 0) {
    return <p className="text-sm leading-relaxed" data-approval={preview.approval}><span className="font-semibold">Nothing was sent to the model.</span> This run found nothing it had to send: no changed code that a document covers and may be written to.</p>;
  }
  const redactions = preview.items.reduce((n, i) => n + i.redactions, 0);
  const files = preview.items.filter((i) => i.kind === "file").length;
  const hunks = preview.items.length - files;
  const sentWord = preview.approval === "pending" ? "would be sent" : preview.approval === "declined" ? "were not sent" : "sent to the model";
  return (
    <div>
      <p className="text-sm leading-relaxed" data-approval={preview.approval}>
        <span className="font-semibold">
          {[files > 0 ? plural(files, "whole file") : null, hunks > 0 ? plural(hunks, "other piece") : null].filter((x) => x !== null).join(" and ") || "Nothing"} {sentWord}.
        </span>{" "}
        {run.trigger === "automatic" && preview.approval === "approved"
          ? `Sent by ${run.command === "upkeep" ? "upkeep" : "automatic sync"} under the consent given when it was turned on; nobody was asked about this run.`
          : run.trigger === "automatic" && preview.approval === "declined"
            ? `Held back by ${run.command === "upkeep" ? "upkeep" : "automatic sync"}. Nothing was sent.`
            : APPROVAL[preview.approval]}{" "}
        {redactions === 0 ? "No secret was found in them to redact." : `${plural(redactions, "secret was", "secrets were")} replaced before sending.`}
      </p>
      <p className="mt-1 text-[13px] text-muted">
        Estimated before sending: {preview.estimatedTokens === null ? "tokens unknown" : `about ${preview.estimatedTokens.toLocaleString()} tokens`},{" "}
        {preview.estimatedCostUsd === null ? "cost unknown" : `about ${money(preview.estimatedCostUsd)}`}. Only paths and sizes are recorded here, never the content.
      </p>
      {(preview.steps ?? []).length > 0 ? <div className="mt-2.5"><ImportSteps preview={preview} /></div> : null}
      {preview.items.length > 0 ? <div className="mt-2.5"><OutboundTable preview={preview} /></div> : null}
    </div>
  );
}

export function OutboundTable({ preview }: { preview: NonNullable<RunDetail["preview"]> }): ReactNode {
  return (
        <div className="overflow-x-auto rounded-md border border-line bg-surface">
          <table className="w-full min-w-[28rem] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-line text-xs text-muted">
                <th scope="col" className="px-3 py-1.5 font-semibold">Path</th>
                <th scope="col" className="px-3 py-1.5 font-semibold">Sent</th>
                <th scope="col" className="px-3 py-1.5 text-right font-semibold">Size</th>
                <th scope="col" className="px-3 py-1.5 text-right font-semibold">Redactions</th>
              </tr>
            </thead>
            <tbody>
              {preview.items.map((item, i) => (
                <tr key={`${item.path}:${i}`} className="border-b border-line last:border-b-0">
                  <td className="px-3 py-1.5 font-mono [overflow-wrap:anywhere]">{item.path}</td>
                  <td className="whitespace-nowrap px-3 py-1.5">{item.lines === null ? (item.kind === "file" ? "whole file" : item.path.includes(" ") ? "text" : "changed lines") : `${item.kind === "hunk" ? "hunk, " : ""}lines ${item.lines[0]} to ${item.lines[1]}`}</td>
                  <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{item.bytes === null ? <span className="text-muted">unknown</span> : size(item.bytes)}</td>
                  <td className={`whitespace-nowrap px-3 py-1.5 text-right tabular-nums ${item.redactions > 0 ? "font-semibold" : "text-muted"}`}>{item.redactions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
  );
}

function RuleLine({ address, link }: { address: string; link: RunRuleLink | undefined }): ReactNode {
  if (!link) return <span className="font-mono text-[13px] [overflow-wrap:anywhere]" title="This rule is not in the spec now">{address}</span>;
  return <a className="ref font-mono text-[13px]" href={formatRoute(targetRoute(false, link.docKey, link.ruleKey))} title="Open in the Reader">{address}</a>;
}

/** The rules a run changed, in the order it changed them, each a link to the rule as it is now. */
function Touched({ touched, links, uncertain = false }: { touched: RunDetail["touched"]; links: ReadonlyMap<string, RunRuleLink>; uncertain?: boolean }): ReactNode {
  return (
    <ul className="divide-y divide-line rounded-md border border-line bg-surface">
      {touched.map((t, i) => {
        const link = links.get(t.address);
        return (
          <li key={`${t.address}:${t.change}:${i}`} data-touched={t.change} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-sm">
            <span className="w-44 shrink-0 font-medium">{changeText(t.change, t.other)}{uncertain ? <span className="font-normal text-muted"> (perhaps)</span> : null}</span>
            <RuleLine address={t.address} link={link} />
            <span className="ml-auto">{link ? <LabelChip label={link.label} showMeaning={false} /> : <span className="text-xs text-muted">not in the spec now</span>}</span>
          </li>
        );
      })}
    </ul>
  );
}

function RunPage({ id, revision }: { id: string; revision: string }): ReactNode {
  const live = useLiveRuns();
  const { copied, copy } = useCopy();
  const heard = live.runs.get(id);
  const removed = live.removed.has(id);
  // The record is read again when the run has written, failed or ended: that is when its diff changes.
  const key = `${revision}#${removed}#${heard ? `${heard.outcome}:${heard.counts.filesWritten}:${heard.touched.length}:${heard.errors.length}:${heard.hasDiff}:${heard.progress?.step ?? ""}` : ""}`;
  const resource = useResource(scoped(`${API.run}?id=${encodeURIComponent(id)}`), RunResponseSchema, key);
  const data: RunResponse | null = resource.data;
  const now = useNow(false);

  const back = <a className="inline-flex items-center gap-1 text-sm text-muted no-underline hover:text-ink" href={formatRoute(ACTIVITY)}><Icon name="chevron" className="size-3.5 rotate-180" />Activity</a>;
  if (!data || removed) {
    return (
      <main className="mx-auto max-w-[64rem] px-4 py-6 sm:px-6">
        {back}
        <h1 className="mt-3 font-mono text-lg font-semibold [overflow-wrap:anywhere]">{id}</h1>
        {removed ? (
          <p className="mt-3 text-sm leading-relaxed text-muted">This run's record has been purged. The spec files it wrote are not affected.</p>
        ) : resource.error !== null ? (
          <p role="alert" className="mt-3 rounded-md border border-error bg-error-soft px-3 py-2.5 text-sm leading-relaxed"><span className="font-semibold">This run cannot be shown.</span> {resource.error}</p>
        ) : (
          <p className="mt-3 text-sm text-muted">Reading the run…</p>
        )}
      </main>
    );
  }

  // What an event said is newer than what was fetched, except that an end, once seen, stands.
  let run: RunDetail = data.run;
  if (heard && !(data.run.outcome !== "running" && heard.outcome === "running")) {
    const { hasDiff: _, ...fields } = heard;
    run = { ...data.run, ...fields };
  }
  const running = run.outcome === "running";
  const links = new Map(data.rules.map((r) => [r.address, r]));
  const range = commitRangeOf(run.commitRange);
  const cost = costOf(run.usage);
  const tokens = tokensOf(run.usage);
  const took = durationOf(run, now);
  const { write } = run;
  const nothing = run.counts.filesWritten === 0 && run.diff === "";
  const command = `speckeeper runs ${run.id}`;

  return (
    <main className="mx-auto max-w-[64rem] px-4 pb-24 pt-5 sm:px-6" data-run-page={run.id}>
      {back}
      <header className="mt-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <OutcomeChip outcome={run.outcome} large />
          <h1 className="min-w-0 font-mono text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{asked(run)}</h1>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-muted [overflow-wrap:anywhere]">
          {OUTCOMES[run.outcome].explain}
          {said(run) ? null : <> <span className="text-ink">{sentence(run.outcomeReason!)}</span></>}
          {!running && run.cancelRequestedAt !== null && run.outcome !== "cancelled" ? " It was asked to stop, and its work was already done." : null}
        </p>
      </header>

      {running && data.awaitsApprovalHere && run.preview?.approval === "pending" ? <Approval run={run} /> : null}
      {running ? <LivePanel run={run} approveHere={data.awaitsApprovalHere} /> : null}
      <Ended run={run} inboxItems={data.inboxItems} />
      <SyncEnded data={data} run={run} />

      {run.outcome === "interrupted" ? (
        <div className="mt-5 flex items-start gap-2.5 rounded-lg border border-dashed border-error bg-error-soft px-4 py-3 text-sm leading-relaxed">
          <Icon name="alert" className="mt-0.5 size-4 text-error" />
          <p>
            <span className="font-semibold">The process running this stopped without recording an end</span>: it was killed, or the machine went down. What it had finished writing is listed below as written.{" "}
            {run.pendingWrite !== null ? "It was in the middle of a write, shown under “Stopped while writing”: some of those files may have been changed and others not." : "It was not in the middle of a write."}{" "}
            <code className="code">git status</code> and <code className="code">speckeeper check</code> show what is on disk now.
          </p>
        </div>
      ) : null}

      {run.errors.length > 0 ? (
        <div className="mt-5 rounded-lg border border-error bg-error-soft px-4 py-3" role="group" aria-label="Errors">
          <p className="flex items-center gap-2 text-sm font-semibold"><Icon name="error" className="size-4 text-error" />{plural(run.errors.length, "error")}</p>
          <ul className="mt-1.5 space-y-1 text-sm leading-relaxed">
            {run.errors.map((e, i) => (
              <li key={i} className="[overflow-wrap:anywhere]">{e.subject !== null ? <span className="font-mono text-[13px]">{e.subject}: </span> : null}{e.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <dl className="mt-5 grid gap-x-6 gap-y-3 rounded-lg border border-line bg-surface px-4 py-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <Fact term="Started"><Moment iso={run.startedAt} /></Fact>
        <Fact term={running ? "Running for" : "Duration"}><span title={took.explain} className={took.kind === "unknown" ? "text-muted" : "tabular-nums"}>{took.kind === "running" ? <Elapsed run={run} /> : took.text}</span></Fact>
        <Fact term="Trigger">{run.trigger === "automatic" ? "Automatic: started by automatic sync, not by a person" : "Manual: started by a person"}</Fact>
        <Fact term="Run">
          <span className="font-mono text-[13px]">{run.id}</span>{" "}
          <CopyButton text={command} copied={copied === command} onCopy={copy} label="Copy the command that prints it" compact />
        </Fact>
        <Fact term="Commits analyzed">{data.sync?.kind === "baseline" ? <span className="text-muted">None: this sync recorded <span className="font-mono text-[13px] text-ink">{run.commitRange?.to.slice(0, 10)}</span> as the baseline</span> : range !== null ? <span className="font-mono text-[13px]">{range}</span> : <span className="text-muted">None: this command analyzes no commit range</span>}</Fact>
        <Fact term="HEAD when it started"><span className="font-mono text-[13px]">{/^[0-9a-f]{40}$/.test(run.revision) ? run.revision.slice(0, 10) : run.revision}</span></Fact>
        <Fact term="Model">
          {run.model !== null ? <><span className="font-mono text-[13px]">{run.model}</span>{run.provider !== null && run.provider !== run.model ? <span className="text-muted"> through {run.provider}</span> : null}</> : <span className="text-muted">None: this command calls no model</span>}
        </Fact>
        <Fact term="Tokens">
          {tokens.kind === "none" ? <span className="text-muted">None</span> : tokens.kind === "unknown" ? <Tokens usage={run.usage} /> : <span className="tabular-nums">{tokens.text}</span>}
          {tokens.kind !== "none" ? <span className="mt-0.5 block text-xs text-muted">{tokens.explain}</span> : null}
        </Fact>
        <Fact term="Cost" wide>
          <span data-cost-detail={cost.kind}>{cost.kind === "none" ? <span className="text-muted">None</span> : <Cost usage={run.usage} />}</span>
          <span className="mt-0.5 block text-xs text-muted">{cost.explain}</span>
        </Fact>
      </dl>

      {run.audit !== undefined ? (
        <Section title={run.command === "audit" ? "What the audit found" : "The closing audit"} hint={run.audit.dryRun ? "dry run" : undefined}>
          <AuditPanel runId={run.id} audit={run.audit} undo={data.auditUndo} />
        </Section>
      ) : null}

      {run.domain !== undefined ? (
        <Section title="The domain model" hint={run.domain.dryRun ? "dry run" : undefined}>
          <DomainPanel domain={run.domain} />
        </Section>
      ) : null}

      {run.closing !== undefined && !running ? (
        <Section title="The last steps of the import">
          <Closing closing={run.closing} />
        </Section>
      ) : null}

      {data.coverage !== null && !running ? (
        <Section title="How much was read" hint={`${data.coverage.read.toLocaleString()} of ${data.coverage.files.toLocaleString()} files`}>
          <Coverage coverage={data.coverage} />
        </Section>
      ) : null}

      <div id="run-change" className="scroll-mt-16" />
      <Section title="What it changed" hint={nothing ? "nothing" : undefined}>
        <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3" aria-label="Counts">
          {countsOf(run.counts).map((c) => (
            <li key={c.key} data-count={c.key} className={c.n === 0 ? "text-faint" : c.problem ? "font-semibold text-ink" : "text-ink"}>{c.text}</li>
          ))}
        </ul>

        {data.inboxItems > 0 ? (
          <p className="mt-3 text-sm">
            <a className="ref" href={formatRoute({ page: "inbox", run: run.id })}>{plural(data.inboxItems, "item")} in the Inbox</a> {data.inboxItems === 1 ? "comes" : "come"} from this run.
          </p>
        ) : null}

        {run.touched.length > 0 ? (
          <div className="mt-4">
            <h3 className="mb-1.5 text-sm font-semibold">Rules it touched</h3>
            <Touched touched={run.touched} links={links} />
          </div>
        ) : null}

        {write.filesWritten.length > 0 ? (
          <div className="mt-4">
            <h3 className="mb-1.5 text-sm font-semibold">Files written</h3>
            <ul className="space-y-0.5 font-mono text-[13px]">{write.filesWritten.map((f) => <li key={f} className="[overflow-wrap:anywhere]">{f}</li>)}</ul>
          </div>
        ) : null}

        {write.filesSkipped.length > 0 ? (
          <div className="mt-4">
            <h3 className="mb-1.5 text-sm font-semibold">Files it did not write</h3>
            <ul className="space-y-1 text-sm">{write.filesSkipped.map((f, i) => <li key={`${f.path}:${i}`} className="[overflow-wrap:anywhere]"><span className="font-mono text-[13px]">{f.path}</span>: <span className="text-muted">{f.message}</span></li>)}</ul>
          </div>
        ) : null}

        {write.rules.skipped.length > 0 ? (
          <div className="mt-4">
            <h3 className="mb-1.5 text-sm font-semibold">Rules it left alone</h3>
            <ul className="space-y-1 text-sm">
              {write.rules.skipped.map((s, i) => <li key={i} className="[overflow-wrap:anywhere]"><RuleLine address={`${s.documentId}#${s.ruleId}`} link={links.get(`${s.documentId}#${s.ruleId}`)} />: <span className="text-muted">{s.message}</span></li>)}
            </ul>
          </div>
        ) : null}

        {write.evidenceRepaired.length > 0 ? (
          <div className="mt-4">
            <h3 className="mb-1.5 text-sm font-semibold">Evidence repaired</h3>
            <ul className="space-y-1 text-sm text-muted">{write.evidenceRepaired.map((r, i) => <li key={i} className="[overflow-wrap:anywhere]">{r.message}</li>)}</ul>
          </div>
        ) : null}
      </Section>

      {run.pendingWrite !== null ? (
        <Section title={running ? "Being written now" : "Stopped while writing"}>
          <p className="mb-3 text-sm leading-relaxed">
            {running
              ? "The run recorded this change just before starting to write it."
              : "The run recorded this change just before starting to write it, and never recorded finishing. Some of these files may hold the change and others not; nothing here says which."}
          </p>
          <ul className="mb-3 space-y-0.5 font-mono text-[13px]">{run.pendingWrite.files.map((f) => <li key={f} className="[overflow-wrap:anywhere]">{f}</li>)}</ul>
          {run.pendingWrite.touched.length > 0 ? <div className="mb-3"><Touched touched={run.pendingWrite.touched} links={links} uncertain={!running} /></div> : null}
          {run.pendingWrite.diff !== "" ? <DiffView diff={run.pendingWrite.diff} label="The change it was writing" /> : null}
        </Section>
      ) : null}

      <Section title="The exact diff it wrote" hint={run.diff === "" ? undefined : size(data.diffBytes)}>
        {run.diff === "" ? (
          <p className="text-sm text-muted">{running ? "Nothing has been written yet." : "This run wrote no change to any file."}</p>
        ) : (
          <>
            {data.diffCut ? (
              <p className="mb-3 rounded-md border border-line-strong bg-surface px-3 py-2 text-sm leading-relaxed">
                <span className="font-semibold">Only the beginning is shown.</span> The diff is {size(data.diffBytes)}, more than this page loads. <code className="code">{command}</code> prints all of it.{" "}
                <CopyButton text={command} copied={copied === command} onCopy={copy} label="Copy command" />
              </p>
            ) : null}
            <DiffView diff={run.diff} label="The diff this run wrote" />
          </>
        )}
      </Section>

      <Section title="What it read" hint="what left this machine">
        <Outbound run={run} />
      </Section>

      {run.notAnalyzed.length > 0 ? (
        <Section title="Not analyzed" hint={String(run.notAnalyzed.length)}>
          <div id="run-not-analyzed" className="scroll-mt-16" />
          <p className="mb-2 text-sm leading-relaxed text-muted">The run could not look at these, so it says nothing about them. That is not the same as finding nothing.</p>
          <ul className="space-y-1 text-sm">
            {run.notAnalyzed.map((n, i) => <li key={i} className="[overflow-wrap:anywhere]"><span className="font-mono text-[13px]">{n.what}</span>: <span className="text-muted">{n.reason}</span></li>)}
          </ul>
        </Section>
      ) : null}

      {write.evidenceRejected.length > 0 ? (
        <Section title="Evidence rejected" hint={String(write.evidenceRejected.length)}>
          <p className="mb-2 text-sm leading-relaxed text-muted">Rules the model proposed that were dropped before anything was written, because what they cited did not check out.</p>
          <ul className="space-y-2 text-sm">
            {write.evidenceRejected.map((r, i) => (
              <li key={i} className="rounded-md border border-line bg-surface px-3 py-2 [overflow-wrap:anywhere]">
                <p>{r.rule}</p>
                <p className="mt-0.5 text-[13px] text-muted"><span className="font-semibold">Rejected because</span> {r.reason}</p>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {!running && run.documents.length > 0 ? (
        <Section title="Documents" hint={String(run.documents.length)}>
          <Documents documents={run.documents} />
        </Section>
      ) : null}
    </main>
  );
}

/** Ticks by itself, so the rest of the page does not draw again each second. */
function Elapsed({ run }: { run: RunDetail }): ReactNode {
  const now = useNow(true);
  return <>{durationOf(run, now).text}</>;
}

export function Activity({ route, revision, capabilities, project }: { route: ActivityRoute; revision: string; capabilities: Capabilities; project: string }): ReactNode {
  return route.runId !== null ? <RunPage key={route.runId} id={route.runId} revision={revision} /> : <RunList route={route} capabilities={capabilities} revision={revision} project={project} />;
}
