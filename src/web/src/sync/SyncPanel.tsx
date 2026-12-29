/**
 * Where sync stands, and the way on from there (UI-08, UI-09, GIT-07): the
 * last synced commit, how far HEAD is ahead, code no document covers, what
 * waits in the Inbox, each with its next action. Shown on Activity and on the
 * Start page.
 *
 * Starting a sync sends nothing: the run prepares what it would send and
 * waits on its own page for approval, as a document run does. Automatic sync
 * is the one thing here that sends without asking each time, so turning it on
 * is a dialog of its own that says exactly what that means.
 *
 * A range that was not analyzed is never shown as clean: a held checkpoint,
 * a gap and skipped spec files each say what was not looked at and why.
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { AutomaticSyncChangeSchema, AutomaticSyncResponseSchema, StartRunResponseSchema, SyncStatusSchema } from "../../../server/shared/model.ts";
import type { AutomaticDisclosure, AutomaticSync, AutomaticSyncRequest, StartRunRequest, SyncStatus } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { DANGER, PRIMARY, QUIET, failure, plural } from "../components/ui.ts";
import { navigate, useResource } from "../hooks.ts";
import { ACTIVITY, INBOX, formatRoute, runRoute } from "../router.ts";
import { OUTCOMES, money } from "../runs/format.ts";
import { useLiveRuns, useNow } from "../runs/live.ts";
import { Moment } from "../runs/parts.tsx";
import { applyAutomatic, useAutomatic } from "./store.ts";

const short = (commit: string): string => (/^[0-9a-f]{40}$/.test(commit) ? commit.slice(0, 10) : commit);
const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
const Commit = ({ commit }: { commit: string }): ReactNode => <span className="font-mono text-[13px]" title={commit}>{short(commit)}</span>;

const MODELS: readonly (readonly [string, string])[] = [
  ["opus", "opus: most careful, the default and the usual choice"],
  ["sonnet", "sonnet: faster and cheaper, a little less careful"],
  ["haiku", "haiku: fastest and cheapest, misses more"],
];

const ATTEMPTS: Record<NonNullable<AutomaticSync["lastAttempt"]>["outcome"], string> = {
  baseline: "recorded the baseline; nothing was analyzed",
  "up-to-date": "nothing new to sync",
  written: "synced, and wrote to the spec",
  unchanged: "synced; the spec already matched",
  "dry-run": "dry run",
  declined: "not sent",
  offline: "offline",
  paused: "paused before sending",
  gap: "not analyzed: history was rewritten",
  "not-analyzed": "not analyzed",
  failed: "failed",
  cancelled: "cancelled",
};
/** Attempts after which the commits are still not analyzed. */
const UNFINISHED = new Set(["declined", "paused", "gap", "not-analyzed", "failed", "cancelled"]);

// --- Automatic sync ------------------------------------------------------------------

/** How long until `iso`, in words; ticks with `now`. */
function until(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((new Date(iso).getTime() - now) / 1000));
  return seconds <= 1 ? "now" : seconds < 90 ? `in ${seconds} s` : `in ${Math.round(seconds / 60)} min`;
}

function spend(status: AutomaticSync): string {
  const spent = `${status.spendUnknown ? "at least " : ""}${money(status.spentTodayUsd)}`;
  return status.dailyLimitUsd === null ? spent : `${spent} of ${money(status.dailyLimitUsd)}`;
}

/** What automatic sync is doing, in a few words: for the shell. */
export function automaticWord(status: AutomaticSync): string {
  return status.state === "running" ? "Auto sync running" : status.state === "paused" ? "Auto sync paused" : "Auto sync on";
}

/**
 * The dialog that turns automatic sync on. It is the only question asked:
 * afterwards runs send without one. So it says what is sent, what never is,
 * on whose account, what happens first, and takes the daily limit.
 */
function Consent({ project, onClose, onDone }: { project: string; onClose: () => void; onDone: (status: AutomaticSync) => void }): ReactNode {
  const resource = useResource(scoped(API.automaticSync), AutomaticSyncResponseSchema, "");
  const [limit, setLimit] = useState("1.00");
  const [allowDirty, setAllowDirty] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [state, setState] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });
  useEffect(() => {
    const escape = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [onClose]);

  const shown: AutomaticDisclosure | null = resource.data?.disclosure ?? null;
  const amount = Number(limit);
  const limitOk = /^\d+(\.\d{1,2})?$/.test(limit.trim()) && amount >= 0.01 && amount <= 10000;
  const turnOn = (): void => {
    if (shown === null) return;
    setState({ sending: true, error: null });
    const body: AutomaticSyncRequest = { action: "enable", consent: shown.digest, dailyLimitUsd: amount, ...(allowDirty ? { allowDirty: true } : {}) };
    postJson(scoped(API.automaticSync), body, AutomaticSyncChangeSchema).then(
      (r) => onDone(r.status),
      (e: unknown) => setState({ sending: false, error: failure(e) }),
    );
  };
  const h = "mt-4 text-xs font-semibold uppercase tracking-wider text-muted";
  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-3 sm:p-6" role="dialog" aria-modal="true" aria-labelledby="consent-title" data-consent="">
      <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close without turning it on" onClick={onClose} />
      <div className="relative flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-pop">
        <div className="overflow-y-auto px-5 pb-4 pt-5 text-sm leading-relaxed">
          <h2 id="consent-title" className="text-lg font-semibold tracking-tight">Turn on automatic sync for {project}?</h2>
          <p className="mt-1.5 text-muted">
            Until now, nothing has been sent to a model without your approving that exact request. With automatic sync on, <span className="font-medium text-ink">code you commit is sent without asking you each time</span>. This is what
            you are agreeing to.
          </p>
          {resource.error !== null ? <p role="alert" className="mt-3 rounded-md border border-error bg-error-soft px-3 py-2">What it would send cannot be shown, so it cannot be turned on. {resource.error}</p> : null}
          {shown === null ? (
            resource.error === null ? <p className="py-8 text-center text-muted">Reading the project's settings…</p> : null
          ) : (
            <>
              <h3 className={h}>When it runs</h3>
              <ul className="mt-1.5 list-disc space-y-1 pl-5">
                <li>Only while this workspace is running (<code className="code">speckeeper serve</code>). It looks at this project's HEAD every few seconds, and runs <code className="code">sync</code> when you have committed or switched branch.</li>
                <li>
                  {shown.pendingCommits === null
                    ? "Its first run records where the branch is, or says that it cannot tell what changed; either way nothing is sent by that one."
                    : shown.pendingCommits === 0
                      ? "Nothing is waiting now: its first run is your next commit."
                      : `It starts at once: HEAD is ${plural(shown.pendingCommits, "commit")} ahead of the last synced one, and ${shown.pendingCommits === 1 ? "that commit is" : "those commits are"} sent without a further question.`}
                </li>
                <li>It never commits, stages, fetches or pushes. What it writes waits in your working tree, under the spec folder and <code className="code">.speckeeper/</code>, for you to review and commit.</li>
                <li>Every automatic run is recorded in Activity, marked automatic, with the list of what it sent. Disputes it raises wait in the Inbox.</li>
              </ul>

              <h3 className={h}>What is sent</h3>
              <ul className="mt-1.5 list-disc space-y-1 pl-5">{shown.sends.map((s) => <li key={s}>{s}</li>)}</ul>

              <h3 className={h}>On whose account</h3>
              <p className="mt-1.5">{shown.account} Model: <span className="font-mono text-[13px]">{shown.model}</span>.</p>
              {shown.provider === "replay" ? null : shown.notices.map((n) => <p key={n} className="mt-1 text-muted">{sentence(n)}</p>)}

              <h3 className={h}>Never read or sent</h3>
              <p className="mt-1.5">
                Files <code className="code">.gitignore</code> matches, and files matching {shown.configured ? "the exclusions in" : "the default exclusions (this project has no"} <code className="code">.speckeeper/project.toml</code>{shown.configured ? "" : ")"}:
              </p>
              <ul className="mt-1 flex flex-wrap gap-1.5" data-consent-exclude="">
                {shown.exclude.map((g) => <li key={g} className="rounded border border-line bg-sunken px-1.5 font-mono text-xs">{g}</li>)}
                {shown.exclude.length === 0 ? <li className="text-muted">No exclusion is set.</li> : null}
              </ul>

              <h3 className={h}>Replaced before sending</h3>
              <p className="mt-1.5">Keys and tokens in the well-known formats SpecKeeper recognizes, always. Each run's record says how many it replaced, and in which files.</p>
              {shown.redactEnv.length === 0 && shown.redactPatterns.length === 0 ? (
                <p className="mt-1">Nothing more: project.toml names no environment variable and no pattern to redact. A secret in a format of your own, committed in a file that is not excluded, would be sent as it is.</p>
              ) : (
                <p className="mt-1 [overflow-wrap:anywhere]">
                  {shown.redactEnv.length > 0 ? <>The values of the environment {shown.redactEnv.length === 1 ? "variable" : "variables"} <span className="font-mono text-[13px]">{shown.redactEnv.join(", ")}</span>. </> : null}
                  {shown.redactPatterns.length > 0 ? <>Text matching {shown.redactPatterns.length === 1 ? "the pattern" : "the patterns"} <span className="font-mono text-[13px]">{shown.redactPatterns.join("  ")}</span>.</> : null}
                </p>
              )}
              <p className="mt-2 text-muted">If any of this changes later (the exclusions, the redactions, the model), automatic sync stops and asks you to read it again.</p>

              {shown.blocked !== null ? (
                <p role="alert" className="mt-4 rounded-md border border-error bg-error-soft px-3 py-2"><span className="font-semibold">It cannot be turned on here.</span> {sentence(shown.blocked)}</p>
              ) : (
                <>
                  <h3 className={h}>Your limits</h3>
                  <label className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="font-semibold">Daily limit</span>
                    <span className="inline-flex items-center rounded-md border border-line-strong bg-surface pl-2 focus-within:border-accent">
                      <span className="text-muted">$</span>
                      <input data-consent-limit="" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} aria-invalid={!limitOk} className="w-20 bg-transparent px-1.5 py-1 tabular-nums focus:outline-none" />
                    </span>
                    <span className="text-muted">per day, for automatic runs only</span>
                  </label>
                  <p className="mt-1 text-[13px] text-muted">
                    Before each automatic run sends, what today's automatic runs have cost is added up. If the limit is reached, or this run's estimate would pass it, the run sends nothing and is recorded as paused; it is tried again
                    tomorrow, or when you raise the limit. Estimates at list price count like billed costs, so with a subscription this is a cap on work, not on money. A run whose cost nobody knows counts as its estimate.
                  </p>
                  {!limitOk ? <p className="mt-1 text-[13px] text-error">Give an amount between $0.01 and $10,000.</p> : null}
                  <label className="mt-3 flex items-start gap-2.5">
                    <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={allowDirty} onChange={(e) => setAllowDirty(e.target.checked)} />
                    <span>
                      <span className="font-semibold">Also write to spec files that have uncommitted changes.</span> Off, a document whose spec file you have not committed is skipped, and its commits wait, said to be not analyzed, until
                      you commit. That includes what a sync itself wrote: after a dispute, commit the spec before the next commit is looked at. On, automatic runs write into those files beside your own uncommitted edits.
                    </span>
                  </label>
                  <label className="mt-4 flex items-start gap-2.5 rounded-md border border-line-strong bg-sunken px-3 py-2.5">
                    <input data-consent-agree="" type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                    <span className="font-medium">I have read what is sent and on whose account, and I want sync to run on my commits without asking me each time.</span>
                  </label>
                </>
              )}
            </>
          )}
          {state.error !== null ? <p role="alert" className="mt-3 rounded-md border border-error bg-error-soft px-3 py-2 [overflow-wrap:anywhere]"><span className="font-semibold">It was not turned on.</span> {sentence(state.error)}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-surface px-5 py-3">
          <button type="button" className={PRIMARY} data-consent-enable="" disabled={shown === null || shown.blocked !== null || !agreed || !limitOk || state.sending} onClick={turnOn}>
            <Icon name="clock" />{state.sending ? "Turning it on…" : "Turn on automatic sync"}
          </button>
          <button type="button" className={QUIET} onClick={onClose}>Leave it off</button>
          <span className="ml-auto text-xs text-muted">You can pause it or turn it off at any time.</span>
        </div>
      </div>
    </div>
  );
}

/** Automatic sync as it is: on, paused and why, the last attempt, the next check, today's spend; and its controls. */
function Automatic({ status, project, git }: { status: AutomaticSync; project: string; git: boolean }): ReactNode {
  const [consent, setConsent] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [state, setState] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });
  const now = useNow(status.nextCheckAt !== null);
  const act = (body: AutomaticSyncRequest): void => {
    setState({ sending: true, error: null });
    postJson(scoped(API.automaticSync), body, AutomaticSyncChangeSchema).then(
      (r) => {
        applyAutomatic(r.status);
        setState({ sending: false, error: null });
        setEditing(null);
      },
      (e: unknown) => setState({ sending: false, error: failure(e) }),
    );
  };
  const dialog = consent ? (
    <Consent
      project={project}
      onClose={() => setConsent(false)}
      onDone={(next) => {
        applyAutomatic(next);
        setConsent(false);
      }}
    />
  ) : null;

  if (!status.enabled) {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-automatic="off">
        <p className="min-w-0 flex-1 basis-72 text-[13px] leading-relaxed text-muted">
          <span className="font-semibold text-ink">Automatic sync is off.</span> Nothing is sent unless you start a sync and approve it. Turned on, the workspace runs sync by itself when you commit, and you find here either nothing to do
          or a short list of disputes.
        </p>
        <button type="button" className={QUIET} disabled={!git} title={git ? undefined : "Sync reads commits, and this folder is not a Git repository"} onClick={() => setConsent(true)} data-automatic-enable=""><Icon name="clock" />Turn on automatic sync…</button>
        {dialog}
      </div>
    );
  }

  const last = status.lastAttempt;
  const limitValue = Number(editing ?? "");
  const limitOk = editing !== null && /^\d+(\.\d{1,2})?$/.test(editing.trim()) && limitValue >= 0.01 && limitValue <= 10000;
  return (
    <div data-automatic={status.state}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-72 text-[13px] leading-relaxed">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <Icon name={status.state === "paused" ? "pause" : status.state === "running" ? "activity" : "clock"} className={`size-4 ${status.state === "running" ? "text-accent motion-safe:animate-pulse" : "text-muted"}`} />
            {status.state === "running" ? "Automatic sync is running a sync now" : status.state === "paused" ? "Automatic sync is paused" : "Automatic sync is on"}
          </p>
          {status.state === "paused" && status.reason !== null ? <p className="mt-1 [overflow-wrap:anywhere]" data-automatic-reason={status.pausedBy ?? ""}>{sentence(status.reason)}</p> : null}
          {status.state === "watching" ? (
            <p className="mt-1 text-muted">
              It runs sync when you commit{status.intervalSeconds !== null ? `, looking every ${status.intervalSeconds >= 1 ? Math.round(status.intervalSeconds) : status.intervalSeconds} s` : ""}, without asking first, and never commits.
              {status.nextCheckAt !== null ? <> Next look {until(status.nextCheckAt, now)}.</> : status.intervalSeconds === null ? " This server has no timer, so it looks only when told to." : null}
            </p>
          ) : null}
          {status.deferred !== null ? <p className="mt-1 [overflow-wrap:anywhere]" data-automatic-deferred=""><span className="font-semibold">Waiting.</span> {sentence(status.deferred)}</p> : null}
          <dl className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
            <div>
              <dt className="inline text-muted">Last attempt: </dt>
              <dd className="inline" data-automatic-last={last?.outcome ?? "none"}>
                {last === null ? (
                  <span className="text-muted">none yet</span>
                ) : (
                  <>
                    <Moment iso={last.at} /> at <Commit commit={last.head} />, {ATTEMPTS[last.outcome]}
                    {last.runId !== null ? <> · <a className="ref" href={formatRoute(runRoute(last.runId))}>open the run</a></> : null}
                  </>
                )}
              </dd>
              {last !== null && UNFINISHED.has(last.outcome) && last.reason !== null && status.pausedBy !== "limit" ? <dd className="text-muted [overflow-wrap:anywhere]">{sentence(last.reason)} It is not tried again until HEAD moves; a sync you start yourself can.</dd> : null}
            </div>
            <div>
              <dt className="inline text-muted">Spent today by automatic runs: </dt>
              <dd className="inline tabular-nums" data-automatic-spend="">{spend(status)}</dd>
              {status.spendUnknown ? <dd className="text-muted">Some run's cost is not known, so this is a lower bound.</dd> : null}
            </div>
          </dl>
          {status.allowDirty ? <p className="mt-1 text-muted">It also writes to spec files that have uncommitted changes.</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {status.pausedBy === "consent" ? (
            <button type="button" className={PRIMARY} onClick={() => setConsent(true)}>Read it and turn on again…</button>
          ) : status.pausedBy === "person" ? (
            <button type="button" className={PRIMARY} disabled={state.sending} onClick={() => act({ action: "resume" })} data-automatic-resume="">Resume</button>
          ) : (
            <button type="button" className={QUIET} disabled={state.sending} onClick={() => act({ action: "pause" })} data-automatic-pause=""><Icon name="pause" />Pause</button>
          )}
          {editing === null ? (
            <button type="button" className={QUIET} onClick={() => setEditing(status.dailyLimitUsd === null ? "1.00" : status.dailyLimitUsd.toFixed(2))}>Change limit…</button>
          ) : null}
          <button type="button" className={DANGER} disabled={state.sending} onClick={() => act({ action: "disable" })} data-automatic-disable="" title="Turns it off and forgets the consent; turning it on again asks again">Turn off</button>
        </div>
      </div>
      {editing !== null ? (
        <form
          className="mt-2.5 flex flex-wrap items-center gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (limitOk) act({ action: "limit", dailyLimitUsd: limitValue });
          }}
        >
          <label className="flex items-center gap-2">
            <span className="font-semibold">Daily limit</span>
            <span className="inline-flex items-center rounded-md border border-line-strong bg-surface pl-2 focus-within:border-accent">
              <span className="text-muted">$</span>
              <input autoFocus inputMode="decimal" value={editing} onChange={(e) => setEditing(e.target.value)} aria-invalid={!limitOk} className="w-20 bg-transparent px-1.5 py-1 tabular-nums focus:outline-none" />
            </span>
          </label>
          <button type="submit" className={PRIMARY} disabled={!limitOk || state.sending}>Set limit</button>
          <button type="button" className={QUIET} onClick={() => setEditing(null)}>Cancel</button>
          {!limitOk ? <span className="text-[13px] text-error">Between $0.01 and $10,000.</span> : null}
        </form>
      ) : null}
      {state.error !== null ? <p role="alert" className="mt-2 text-sm text-error [overflow-wrap:anywhere]">That did not happen. {sentence(state.error)}</p> : null}
      {dialog}
    </div>
  );
}

// --- Where sync stands -----------------------------------------------------------------

function Row({ icon, tone = "plain", children, action }: { icon: "check" | "alert" | "question" | "file" | "inbox" | "note"; tone?: "plain" | "warn" | "ok"; children: ReactNode; action?: ReactNode }): ReactNode {
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3">
      <Icon name={icon} className={`mt-0.5 size-4 shrink-0 ${tone === "warn" ? "text-disputed" : tone === "ok" ? "text-confirmed" : "text-muted"} [--icon-cut:var(--surface)]`} />
      <div className="min-w-0 flex-1 basis-64 text-sm leading-relaxed [overflow-wrap:anywhere]">{children}</div>
      {action !== undefined ? <div className="flex flex-wrap items-center gap-2">{action}</div> : null}
    </li>
  );
}

/** `secondary`: on a page that asks for something else first, its buttons are quiet and it leaves out what that page already says. */
export function SyncPanel({ revision, project, secondary = false }: { revision: string; project: string; secondary?: boolean }): ReactNode {
  const live = useLiveRuns();
  const automatic = useAutomatic();
  const [bump, setBump] = useState(0);
  const resource = useResource(scoped(API.syncStatus), SyncStatusSchema, `${revision}#${live.changes}#${automatic.changes}#${bump}`);
  const status: SyncStatus | null = resource.data;
  const atWork = live.running[0] ?? null;

  const [options, setOptions] = useState(false);
  const [from, setFrom] = useState("");
  const [dryRun, setDryRun] = useState(false);
  const [allowDirty, setAllowDirty] = useState(false);
  const [model, setModel] = useState<string | null>(null);
  const [state, setState] = useState<{ sending: string | null; error: string | null; nothing: string | null }>({ sending: null, error: null, nothing: null });

  // HEAD moves without any file of the spec changing: look again now and then while the page is open.
  useEffect(() => {
    const timer = window.setInterval(() => (document.visibilityState === "visible" ? setBump((n) => n + 1) : undefined), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  if (status === null) {
    return (
      <section aria-label="Sync" className="mb-5 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-muted">
        {resource.error !== null ? <p role="alert"><span className="font-semibold text-ink">Where sync stands cannot be read.</span> {resource.error}</p> : "Reading where sync stands…"}
      </section>
    );
  }

  const begin = (what: string, request: StartRunRequest): void => {
    setState({ sending: what, error: null, nothing: null });
    postJson(scoped(API.startRun), request, StartRunResponseSchema).then(
      (started) => {
        if (started.run !== null) return navigate(runRoute(started.run.id));
        setState({ sending: null, error: null, nothing: started.nothing ?? "There is nothing new to sync." });
        setBump((n) => n + 1);
      },
      (e: unknown) => {
        setState({ sending: null, error: failure(e), nothing: null });
        setBump((n) => n + 1);
      },
    );
  };
  const projectModel = status.model;
  const chosenModel = model ?? projectModel;
  const extras = { ...(dryRun ? { dryRun: true } : {}), ...(allowDirty ? { allowDirty: true } : {}), ...(chosenModel !== projectModel ? { model: chosenModel } : {}) };
  const sync = (more: Partial<Extract<StartRunRequest, { command: "sync" }>> = {}): void => begin("sync", { command: "sync", ...extras, ...more });
  const busy = state.sending !== null || atWork !== null;
  const models = MODELS.some(([name]) => name === projectModel) ? MODELS : [[projectModel, `${projectModel}: this project's setting`] as const, ...MODELS];
  const branch = status.branch === null ? "this detached HEAD" : `branch ${status.branch}`;
  const last = status.lastRun;
  const dirty = status.uncommittedSpecs;
  const pending = status.state === "ahead" || status.state === "gap";

  const optionsBox = options ? (
    <div className="space-y-3 border-t border-line bg-sunken px-4 py-3.5 text-sm" data-sync-options="">
      {status.state !== "never" ? (
        <label className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="font-semibold">From commit</span>
          <input value={from} onChange={(e) => setFrom(e.target.value.trim())} placeholder="a commit, tag or HEAD~3" spellCheck={false} autoComplete="off" className="w-56 rounded-md border border-line-strong bg-surface px-2 py-1 font-mono text-[13px] focus:border-accent focus:outline-none" />
          <span className="min-w-0 flex-1 basis-56 text-xs text-muted">Analyze from this commit up to HEAD instead of from the last synced one: to look again at commits already synced, or to get past a rewritten history.</span>
        </label>
      ) : null}
      <label className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="font-semibold">Model</span>
        <select value={chosenModel} onChange={(e) => setModel(e.target.value)} className="rounded-md border border-line-strong bg-surface px-2 py-1 text-sm">
          {models.map(([name, label]) => <option key={name} value={name}>{label}</option>)}
        </select>
        <span className="text-xs text-muted">For this sync only.</span>
      </label>
      <label className="flex items-start gap-2.5 leading-relaxed">
        <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
        <span><span className="font-semibold">Dry run.</span> Show what it would change and write nothing; the last synced commit stays where it is. The model is still asked.</span>
      </label>
      <label className="flex items-start gap-2.5 leading-relaxed">
        <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={allowDirty} onChange={(e) => setAllowDirty(e.target.checked)} />
        <span><span className="font-semibold">Write to spec files that have uncommitted changes.</span> Without this their documents are skipped and their commits stay not analyzed, so that your own edits and the run's are never mixed in one uncommitted change.</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {status.state !== "never" ? (
          <button type="button" className={QUIET} disabled={busy || from === ""} onClick={() => sync({ from })} data-sync-from="">Sync from {from === "" ? "that commit" : from}…</button>
        ) : null}
        <button type="button" className={QUIET} disabled={busy} onClick={() => begin("baseline", { command: "sync", baseline: true, ...(dryRun ? { dryRun: true } : {}) })} data-sync-baseline="" title="Records HEAD as the last synced commit and analyzes nothing">
          Set the baseline at HEAD
        </button>
        <span className="min-w-0 flex-1 basis-56 text-xs text-muted">Setting the baseline records HEAD as synced and analyzes nothing: commits before it are never compared with the spec.</span>
      </div>
    </div>
  ) : null;

  return (
    <section aria-label="Sync" data-sync-state={status.state} className="mb-5 overflow-hidden rounded-lg border border-line bg-surface">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2.5 px-4 py-3.5">
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Sync with the code</h2>
          {status.state === "no-git" ? (
            <p className="mt-1 text-sm leading-relaxed"><span className="font-semibold">This folder is not a Git repository.</span> Sync compares commits with the spec, so there is nothing for it to do here.</p>
          ) : status.state === "no-commits" ? (
            <p className="mt-1 text-sm leading-relaxed"><span className="font-semibold">This repository has no commit yet.</span> Sync starts with the first one.</p>
          ) : status.state === "never" ? (
            <p className="mt-1 text-sm leading-relaxed">
              <span className="font-semibold">Not synced yet on {branch}.</span> The first sync only records where the code is now, <Commit commit={status.head!} />, as the baseline. It analyzes nothing and sends nothing: from then on, each commit
              you make is compared with the spec.
            </p>
          ) : status.state === "up-to-date" ? (
            <p className="mt-1 text-sm leading-relaxed">
              <span className="inline-flex items-center gap-1.5 font-semibold [--icon-cut:var(--surface)]"><Icon name="check" className="size-4 text-confirmed" />Up to date.</span> HEAD <Commit commit={status.head!} /> is the last synced commit of {branch}
              {status.inheritedFrom !== null ? <>, carried over from branch {status.inheritedFrom}</> : null}. There is nothing new to compare with the spec.
            </p>
          ) : status.state === "ahead" ? (
            <p className="mt-1 text-sm leading-relaxed">
              <span className="font-semibold">HEAD is {plural(status.ahead ?? 0, "commit")} ahead of the last synced one.</span> Last synced: <Commit commit={status.lastSyncedCommit!} />
              {status.inheritedFrom !== null ? <> (on branch {status.inheritedFrom})</> : null}; HEAD: <Commit commit={status.head!} /> on {branch}. {status.ahead === 1 ? "That commit has" : "Those commits have"} not been compared with the spec.
            </p>
          ) : (
            <p className="mt-1 text-sm leading-relaxed">
              <span className="font-semibold">History was rewritten, so sync cannot tell what changed.</span> The last synced commit, <Commit commit={status.lastSyncedCommit!} />, is no longer an ancestor of HEAD <Commit commit={status.head!} />{" "}
              (a rebase, an amend or a reset). Nothing since has been analyzed, and nothing will be until you choose one of the two ways out.
            </p>
          )}
        </div>
        {status.git && status.head !== null ? (
          <div className="flex flex-wrap items-center gap-2">
            {status.state === "never" ? (
              <button type="button" className={secondary ? QUIET : PRIMARY} disabled={busy} onClick={() => sync()} data-sync-start="">{state.sending === "sync" ? "Recording…" : "Record the baseline"}</button>
            ) : status.state === "ahead" ? (
              <button type="button" className={secondary ? QUIET : PRIMARY} disabled={busy} onClick={() => sync()} data-sync-start="">{state.sending === "sync" ? "Preparing…" : `Sync ${plural(status.ahead ?? 0, "commit")}…`}</button>
            ) : null}
            <button type="button" className={QUIET} aria-expanded={options} onClick={() => setOptions(!options)} data-sync-options-toggle="">Options</button>
          </div>
        ) : null}
      </div>

      {status.state === "ahead" && !options ? <p className="-mt-1.5 px-4 pb-3 text-xs text-muted">Starting sends nothing: next you see the changed lines and files it would send, with the estimated cost, and approve or decline.{dryRun || allowDirty || chosenModel !== projectModel ? " Options are set." : ""}</p> : null}

      {status.state === "gap" ? (
        <div className="grid gap-3 border-t border-line px-4 py-3.5 sm:grid-cols-2" data-sync-gap="">
          <div className="rounded-md border border-line-strong px-3 py-2.5 text-sm leading-relaxed">
            <p><span className="font-semibold">Start again from HEAD.</span> Records HEAD as the new baseline. Whatever was committed since the last sync is never analyzed; use this when those commits changed no behavior, or you have checked the spec yourself.</p>
            <button type="button" className={`${QUIET} mt-2`} disabled={busy} onClick={() => begin("baseline", { command: "sync", baseline: true })} data-gap-baseline="">{state.sending === "baseline" ? "Recording…" : "Set the baseline at HEAD"}</button>
          </div>
          <div className="rounded-md border border-line-strong px-3 py-2.5 text-sm leading-relaxed">
            <p><span className="font-semibold">Analyze from a commit you name.</span> Give the commit on the rewritten history that matches what was last synced, and everything from there to HEAD is compared with the spec. You see what would be sent first.</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input aria-label="Commit to analyze from" value={from} onChange={(e) => setFrom(e.target.value.trim())} placeholder="a commit, tag or HEAD~3" spellCheck={false} autoComplete="off" className="min-w-[11rem] flex-1 rounded-md border border-line-strong bg-surface px-2 py-1.5 font-mono text-[13px] focus:border-accent focus:outline-none" />
              <button type="button" className={QUIET} disabled={busy || from === ""} onClick={() => sync({ from })} data-gap-from="">Sync from there…</button>
            </div>
          </div>
        </div>
      ) : null}

      {state.error !== null ? <p role="alert" className="mx-4 mb-3 rounded-md border border-error bg-error-soft px-3 py-2 text-sm leading-relaxed [overflow-wrap:anywhere]"><span className="font-semibold">The sync was not started.</span> {sentence(state.error)}</p> : null}
      {state.nothing !== null ? <p role="status" className="mx-4 mb-3 rounded-md border border-line-strong px-3 py-2 text-sm leading-relaxed [overflow-wrap:anywhere]"><span className="font-semibold">Nothing to do.</span> {sentence(state.nothing)} No run was recorded.</p> : null}
      {atWork !== null ? <p className="mx-4 mb-3 text-xs text-muted">A run is at work in this project, so another cannot start until it ends. <a className="ref" href={formatRoute(runRoute(atWork.id))}>Open the run</a></p> : null}
      {optionsBox}

      {status.git && status.head !== null ? (
        <ul className="divide-y divide-line border-t border-line" data-sync-rows="">
          {status.held && last !== null ? (
            <Row
              icon="question"
              tone="warn"
              action={<a className={`${QUIET} no-underline`} href={formatRoute(runRoute(last.id))}>Open that run</a>}
            >
              <span className="font-semibold" data-sync-held={last.outcome}>The last sync of this commit left it not analyzed.</span> It ended as “{OUTCOMES[last.outcome].word.toLowerCase()}”{last.outcomeReason !== null ? `: ${last.outcomeReason}` : ""}. Not
              analyzed is not the same as clean: nobody has looked at {status.state === "gap" ? "the commits since the last sync" : status.ahead === 1 ? "that commit" : "those commits"}. {last.trigger === "automatic" ? "Automatic sync does not try the same commit twice; start a sync here when the cause is dealt with." : "Start a sync again when the cause is dealt with."}
            </Row>
          ) : null}

          {dirty.length > 0 && (pending || status.held) ? (
            <Row
              icon="alert"
              tone="warn"
              action={status.state === "ahead" ? <button type="button" className={QUIET} disabled={busy} onClick={() => sync({ allowDirty: true })} data-sync-allow-dirty="">Sync and write to them anyway…</button> : undefined}
            >
              <span className="font-semibold" data-sync-uncommitted="">{plural(dirty.length, "spec file has", "spec files have")} uncommitted changes, so sync skips {dirty.length === 1 ? "its document" : "their documents"}.</span> It does not mix its own
              changes into yours, and it never commits for you. Commit {dirty.length === 1 ? "it" : "them"} in Git and sync again, or let this one sync write to {dirty.length === 1 ? "it" : "them"} as {dirty.length === 1 ? "it is" : "they are"}.
              <span className="mt-1 block font-mono text-xs text-muted">{dirty.slice(0, 6).join("  ")}{dirty.length > 6 ? `  and ${dirty.length - 6} more` : ""}</span>
            </Row>
          ) : null}

          {status.uncoveredPaths.length > 0 ? (
            <Row
              icon="file"
              tone="warn"
              action={
                <button type="button" className={QUIET} disabled={busy || !status.configured} onClick={() => begin("document", { command: "document", paths: status.uncoveredFolders })} data-sync-document="">
                  {state.sending === "document" ? "Preparing…" : "Document them…"}
                </button>
              }
            >
              <span className="font-semibold" data-sync-uncovered="">{plural(status.uncoveredPaths.length, "changed file is", "changed files are")} covered by no document.</span> Sync compares code only with the documents whose paths cover it, so nobody is
              watching {status.uncoveredPaths.length === 1 ? "this one" : "these"}. Documenting {status.uncoveredFolders.length === 1 ? "the folder" : `the ${status.uncoveredFolders.length} folders`} writes rules for {status.uncoveredPaths.length === 1 ? "it" : "them"}; you see what would be sent first.
              <span className="mt-1 block font-mono text-xs text-muted">{status.uncoveredPaths.slice(0, 6).join("  ")}{status.uncoveredPaths.length > 6 ? `  and ${status.uncoveredPaths.length - 6} more` : ""}</span>
            </Row>
          ) : null}

          {status.disputes > 0 ? (
            <Row icon="inbox" tone="warn" action={<a className={`${secondary ? QUIET : PRIMARY} no-underline`} href={formatRoute(INBOX)} data-sync-to-inbox=""><Icon name="inbox" />Resolve in the Inbox</a>}>
              <span className="font-semibold" data-sync-disputes={status.disputes}>{plural(status.disputes, "dispute is", "disputes are")} open.</span> The code contradicts {status.disputes === 1 ? "a rule" : "rules"} a person decided on. Each is settled in one step: the code is
              wrong, the rule changes, or the finding is noise.
            </Row>
          ) : null}

          {status.regressions > 0 ? (
            <Row icon="alert" action={<a className={`${QUIET} no-underline`} href={formatRoute(INBOX)}>See {status.regressions === 1 ? "it" : "them"}</a>}>
              <span className="font-semibold" data-sync-regressions={status.regressions}>{plural(status.regressions, "known regression")}.</span> {status.regressions === 1 ? "A rule" : "Rules"} kept over the code. {status.regressions === 1 ? "It clears" : "Each clears"} when a commit makes the code
              follow the rule again and a sync sees it.
            </Row>
          ) : null}

          {status.disputes === 0 && status.regressions === 0 && status.uncoveredPaths.length === 0 && !status.held && status.state === "up-to-date" ? (
            <Row icon="check" tone="ok"><span className="font-semibold" data-sync-clear="">Nothing to do.</span> Every commit up to HEAD has been compared with the spec, and no dispute is open.</Row>
          ) : null}
        </ul>
      ) : null}

      {status.notices.length > 0 && !secondary ? (
        <div className="border-t border-line px-4 py-2.5 text-xs leading-relaxed text-muted">{status.notices.map((n) => <p key={n} className="[overflow-wrap:anywhere]">{sentence(n)}</p>)}</div>
      ) : null}

      <div className="border-t border-line px-4 py-3.5">
        <Automatic status={automatic.status ?? status.automatic} project={project} git={status.git && status.head !== null} />
      </div>
      <p className="border-t border-line px-4 py-2 text-xs text-faint">
        Sync never commits. <a className="hover:text-ink" href={formatRoute({ ...ACTIVITY, command: "sync" })}>Earlier syncs</a>
      </p>
    </section>
  );
}

/** In the shell, wherever the person is: that automatic sync is on, and whether it is held up. Nothing when it is off. */
export function AutomaticIndicator(): ReactNode {
  const { status } = useAutomatic();
  if (status === null || !status.enabled) return null;
  const paused = status.state === "paused";
  const title =
    status.state === "running"
      ? "Automatic sync is running a sync now"
      : paused
        ? `Automatic sync is paused: ${status.reason ?? "no reason recorded"}`
        : `Automatic sync is on: it runs sync when you commit. Spent today: ${spend(status)}.${status.deferred !== null ? ` Waiting: ${status.deferred}.` : ""}`;
  return (
    <a
      href={formatRoute(ACTIVITY)}
      data-automatic-indicator={status.state}
      title={`${title} Open Activity to change it.`}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium no-underline hover:underline ${paused ? "border-dashed border-disputed bg-disputed-soft text-disputed" : "border-line-strong text-muted"}`}
    >
      <Icon name={paused ? "pause" : "clock"} className="size-3.5" />
      <span className="hidden md:inline">{automaticWord(status)}</span>
      <span className="md:hidden">{paused ? "Paused" : "Auto"}</span>
    </a>
  );
}
