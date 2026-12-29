/**
 * Upkeep in the workspace (UPKEEP-01, UPKEEP-09, UPKEEP-10): the spec follows
 * a branch of the Git remote while the workspace runs. Turning it on is a
 * dialog that shows the server's own terms, the same the command prints, and
 * sends back their digest, so nobody agrees to something they did not see.
 *
 * What is still due is always said to be due, with the reason. "Nothing due"
 * says as of when: nobody knows what reached the branch since.
 *
 * The server sends no event for upkeep, so this asks again by itself, often
 * while a run is under way.
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { MAX_UPKEEP_LIMIT_USD, MIN_UPKEEP_LIMIT_USD, UPKEEP_API, UpkeepChangeSchema, UpkeepStatusSchema, UpkeepTermsSchema } from "../../../server/shared/upkeep.ts";
import type { UpkeepRequest, UpkeepStatus } from "../../../server/shared/upkeep.ts";
import { postJson, scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { DANGER, PRIMARY, QUIET, failure, plural } from "../components/ui.ts";
import { useResource } from "../hooks.ts";
import { formatRoute, runRoute } from "../router.ts";
import { money } from "../runs/format.ts";
import { useNow } from "../runs/live.ts";
import { Moment } from "../runs/parts.tsx";
import { Commit, Words, sentence, until } from "./parts.tsx";

const STEPS: Record<NonNullable<UpkeepStatus["step"]>, string> = {
  fetch: "fetching the branch",
  audit: "comparing the new commits with the spec",
  recheck: "comparing tests with their rules",
  renew: "renewing stale citations",
  push: "pushing the spec updates",
  "fast-forward": "moving your copy of the branch forward",
};

const OUTCOMES: Record<string, string> = {
  busy: "another upkeep was at work",
  "nothing-due": "nothing was due",
  pushed: "audited, and pushed the spec updates",
  verified: "audited; the spec already said what the code does",
  unchanged: "audited; nothing had to change, but some of it could not be looked at",
  paused: "stopped before it was done",
  cancelled: "stopped",
  "not-analyzed": "not analyzed",
  refused: "the push was refused",
  gap: "not audited: the branch was rewritten",
  failed: "failed",
};

/** The amount in a field, or null when it is not one the server takes. */
function amount(text: string): number | null {
  const value = Number(text);
  return /^\d+(\.\d{1,2})?$/.test(text.trim()) && value >= MIN_UPKEEP_LIMIT_USD && value <= MAX_UPKEEP_LIMIT_USD ? value : null;
}

function LimitField({ value, onChange, focus = false }: { value: string; onChange: (value: string) => void; focus?: boolean }): ReactNode {
  return (
    <label className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <span className="font-semibold">Daily limit</span>
      <span className="inline-flex items-center rounded-md border border-line-strong bg-surface pl-2 focus-within:border-accent">
        <span className="text-muted">$</span>
        <input data-upkeep-limit="" autoFocus={focus} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={amount(value) === null} className="w-20 bg-transparent px-1.5 py-1 tabular-nums focus:outline-none" />
      </span>
      <span className="text-muted">per day, for upkeep only</span>
      {amount(value) === null ? <span className="text-[13px] text-error">Between $0.01 and $10,000.</span> : null}
    </label>
  );
}

/** The dialog that turns upkeep on: branch, limit, and the terms for exactly that branch. */
function TurnOn({ project, status, onClose, onDone }: { project: string; status: UpkeepStatus; onClose: () => void; onDone: (status: UpkeepStatus) => void }): ReactNode {
  const [remoteName, setRemoteName] = useState((status.remotes.find((r) => r.name === "origin") ?? status.remotes[0])?.name ?? "origin");
  const remote = status.remotes.find((r) => r.name === remoteName);
  const [typed, setTyped] = useState(remote?.suggested ?? "main");
  const [branch, setBranch] = useState(typed);
  const [limit, setLimit] = useState<string | null>(null);
  /** The digest of the terms that were agreed to. Other terms need another tick. */
  const [agreedTo, setAgreedTo] = useState<string | null>(null);
  const [bump, setBump] = useState(0);
  const [state, setState] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });

  // The remote is asked about a branch once its name has been typed.
  useEffect(() => {
    const timer = window.setTimeout(() => setBranch(typed.trim()), 500);
    return () => window.clearTimeout(timer);
  }, [typed]);
  useEffect(() => {
    const escape = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [onClose]);

  const url = branch === "" ? null : scoped(`${UPKEEP_API.terms}?${new URLSearchParams({ branch, remote: remoteName }).toString()}`);
  const resource = useResource(url, UpkeepTermsSchema, String(bump));
  const current = !resource.loading && branch === typed.trim();
  const shown = current && resource.error === null && resource.url === url ? resource.data : null;
  const limitText = limit ?? (resource.data?.dailyLimitUsd ?? 5).toFixed(2);
  const dollars = amount(limitText);
  const agreed = shown !== null && agreedTo === shown.digest;

  const turnOn = (): void => {
    if (shown === null || dollars === null) return;
    setState({ sending: true, error: null });
    const body: UpkeepRequest = { action: "enable", branch: shown.branch, remote: shown.remote, dailyLimitUsd: dollars, consent: shown.digest };
    postJson(scoped(UPKEEP_API.upkeep), body, UpkeepChangeSchema).then(
      (r) => onDone(r.status),
      (e: unknown) => {
        setState({ sending: false, error: failure(e) });
        // When the terms are other ones now, they are shown, and need to be agreed to.
        setBump((n) => n + 1);
      },
    );
  };
  const h = "mt-4 text-xs font-semibold uppercase tracking-wider text-muted";
  const field = "rounded-md border border-line-strong bg-surface px-2 py-1 font-mono text-[13px] focus:border-accent focus:outline-none";
  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-3 sm:p-6" role="dialog" aria-modal="true" aria-labelledby="upkeep-title" data-upkeep-terms="">
      <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close without turning it on" onClick={onClose} />
      <div className="relative flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-pop">
        <div className="overflow-y-auto px-5 pb-4 pt-5 text-sm leading-relaxed [overflow-wrap:anywhere]">
          <h2 id="upkeep-title" className="text-lg font-semibold tracking-tight">Turn on upkeep for {project}?</h2>
          <p className="mt-1.5 text-muted">
            Upkeep keeps the spec true to one branch of your Git remote, whoever pushes to it. It <span className="font-medium text-ink">sends code, commits and pushes without asking you each time</span>. This is what you are agreeing to.
          </p>

          <h3 className={h}>The branch it follows</h3>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-2">
              <span className="font-semibold">Branch</span>
              <input data-upkeep-branch="" list="upkeep-branches" value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoComplete="off" className={`${field} w-44`} />
              <datalist id="upkeep-branches">{(remote?.branches ?? []).map((b) => <option key={b} value={b} />)}</datalist>
            </label>
            <label className="flex items-center gap-2">
              <span className="font-semibold">on</span>
              {status.remotes.length > 1 ? (
                <select aria-label="Remote" value={remoteName} onChange={(e) => setRemoteName(e.target.value)} className={field}>{status.remotes.map((r) => <option key={r.name}>{r.name}</option>)}</select>
              ) : (
                <span className="font-mono text-[13px]">{remoteName}</span>
              )}
            </label>
          </div>

          {shown === null ? (
            current && resource.error !== null ? (
              <p role="alert" className="mt-3 rounded-md border border-error bg-error-soft px-3 py-2"><span className="font-semibold">It cannot be turned on for this branch.</span> <Words text={sentence(resource.error)} /></p>
            ) : (
              <p className="py-8 text-center text-muted">{typed.trim() === "" ? "Name a branch." : `Asking ${remoteName} about ${typed.trim()}…`}</p>
            )
          ) : (
            <>
              <h3 className={h}>What is sent</h3>
              <p className="mt-1.5">{shown.sends}</p>
              <h3 className={h}>Never read or sent</h3>
              <p className="mt-1.5">Files <code className="code">.gitignore</code> matches, and files matching:</p>
              <ul className="mt-1 flex flex-wrap gap-1.5" data-upkeep-exclude="">
                {shown.exclude.map((g) => <li key={g} className="rounded border border-line bg-sunken px-1.5 font-mono text-xs">{g}</li>)}
                {shown.exclude.length === 0 ? <li className="text-muted">No exclusion is set.</li> : null}
              </ul>
              <h3 className={h}>What it commits</h3>
              <p className="mt-1.5">{shown.commits}</p>
              <h3 className={h}>Where it pushes</h3>
              <p className="mt-1.5">{shown.pushes}</p>
              <h3 className={h}>When it runs</h3>
              <p className="mt-1.5"><Words text={shown.runs} /> It starts after <Commit commit={shown.start} />: what is on {shown.branch} already is not audited.</p>
              <h3 className={h}>Your limit</h3>
              <div className="mt-2"><LimitField value={limitText} onChange={setLimit} /></div>
              <p className="mt-1 text-[13px] text-muted">{shown.spends}</p>
              <label className="mt-4 flex items-start gap-2.5 rounded-md border border-line-strong bg-sunken px-3 py-2.5">
                <input data-upkeep-agree="" type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={agreed} onChange={(e) => setAgreedTo(e.target.checked ? shown.digest : null)} />
                <span className="font-medium">I have read this, and I want upkeep to send, commit and push to {shown.branch} on {shown.remote} without asking me each time.</span>
              </label>
            </>
          )}
          {state.error !== null ? <p role="alert" className="mt-3 rounded-md border border-error bg-error-soft px-3 py-2"><span className="font-semibold">It was not turned on.</span> {sentence(state.error)}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-surface px-5 py-3">
          <button type="button" className={PRIMARY} data-upkeep-enable="" disabled={!agreed || dollars === null || state.sending} onClick={turnOn}><Icon name="clock" />{state.sending ? "Turning it on…" : "Turn on upkeep"}</button>
          <button type="button" className={QUIET} onClick={onClose}>Leave it off</button>
          <span className="ml-auto text-xs text-muted">You can pause it or turn it off at any time.</span>
        </div>
      </div>
    </div>
  );
}

function title(status: UpkeepStatus): string {
  const where = `${status.branch} on ${status.remote}`;
  switch (status.state) {
    case "running": return `Upkeep of ${where} is at work${status.step === null ? "" : `: ${STEPS[status.step]}`}`;
    case "paused": return `Upkeep of ${where} is paused`;
    case "limit": return `Upkeep of ${where} is stopped by its daily limit`;
    case "due": return `Upkeep of ${where} has work left`;
    case "unreadable": return "Upkeep does not run: its settings cannot be read";
    default: return `Upkeep of ${where} is on`;
  }
}

/** `revision` changes when files or runs of the project do. */
export function UpkeepPanel({ project, revision }: { project: string; revision: string }): ReactNode {
  const [bump, setBump] = useState(0);
  const resource = useResource(scoped(UPKEEP_API.upkeep), UpkeepStatusSchema, `${revision}#${bump}`);
  /** What a change made here was answered with, until the next look says something newer. */
  const [answered, setAnswered] = useState<{ status: UpkeepStatus; over: UpkeepStatus | null } | null>(null);
  const status = answered !== null && answered.over === resource.data ? answered.status : resource.data;
  const [dialog, setDialog] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [act, setAct] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });
  const now = useNow(status !== null && status.nextCheckAt !== null);
  const running = status?.state === "running";

  useEffect(() => {
    const timer = window.setInterval(() => (document.visibilityState === "visible" ? setBump((n) => n + 1) : undefined), running ? 3_000 : 15_000);
    return () => window.clearInterval(timer);
  }, [running]);

  if (status === null) {
    return <p className="text-[13px] text-muted">{resource.error !== null ? <span role="alert"><span className="font-semibold text-ink">Where upkeep stands cannot be read.</span> {sentence(resource.error)}</span> : "Reading where upkeep stands…"}</p>;
  }

  const take = (next: UpkeepStatus): void => {
    setAnswered({ status: next, over: resource.data });
    setEditing(null);
    setAct({ sending: false, error: null });
  };
  const send = (body: UpkeepRequest): void => {
    setAct({ sending: true, error: null });
    postJson(scoped(UPKEEP_API.upkeep), body, UpkeepChangeSchema).then((r) => take(r.status), (e: unknown) => setAct({ sending: false, error: failure(e) }));
  };
  const failed = act.error !== null ? <p role="alert" className="mt-2 text-sm text-error [overflow-wrap:anywhere]">That did not happen. {sentence(act.error)}</p> : null;

  if (status.state === "off") {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-upkeep="off">
        <p className="min-w-0 flex-1 basis-72 text-[13px] leading-relaxed text-muted [overflow-wrap:anywhere]">
          <span className="font-semibold text-ink">Upkeep is off.</span> Turned on, it follows one branch of your Git remote: it audits what anybody pushes there against the spec, and pushes the spec updates back to that branch.
          {status.blocked !== null ? <span className="mt-1 block text-ink" data-upkeep-blocked=""><span className="font-semibold">It cannot be turned on here.</span> <Words text={sentence(status.blocked)} /></span> : null}
        </p>
        <button type="button" className={QUIET} disabled={status.blocked !== null} onClick={() => setDialog(true)} data-upkeep-open=""><Icon name="clock" />Turn on upkeep…</button>
        {dialog ? (
          <TurnOn
            project={project}
            status={status}
            onClose={() => setDialog(false)}
            onDone={(next) => {
              take(next);
              setDialog(false);
            }}
          />
        ) : null}
      </div>
    );
  }

  const { due, lastAttempt: last } = status;
  const left = [...(due.commits > 0 ? [plural(due.commits, "commit")] : []), ...(due.renewal ? ["stale citations to renew"] : []), ...(due.rechecks ? ["tests to compare with their rules"] : [])];
  const held = status.state === "paused" || status.state === "limit";
  const dollars = editing === null ? null : amount(editing);
  return (
    <div data-upkeep={status.state}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-72 text-[13px] leading-relaxed [overflow-wrap:anywhere]">
          <p className="flex items-start gap-2 text-sm font-semibold [--icon-cut:var(--surface)]">
            <Icon name={held ? "pause" : running ? "activity" : status.state === "waiting" ? "clock" : "alert"} className={`mt-0.5 size-4 shrink-0 ${running ? "text-accent motion-safe:animate-pulse" : status.state === "waiting" || held ? "text-muted" : "text-disputed"}`} />
            {title(status)}
          </p>
          {status.reason !== null && !running ? <p className="mt-1" data-upkeep-reason=""><Words text={sentence(status.reason)} /></p> : null}
          {status.pausing ? <p className="mt-1" data-upkeep-pausing=""><span className="font-semibold">Pausing.</span> The request already sent is finished; after it nothing more is sent or pushed, and what is due stays due.</p> : null}
          {status.state === "limit" ? <p className="mt-1 text-muted">The first run tomorrow goes on with what is due, or the next one after you change the limit.</p> : null}
          {status.nextCheckAt !== null ? <p className="mt-1 text-muted">Looks at the branch again {until(status.nextCheckAt, now)}, while this workspace is running.</p> : null}
          {status.state === "unreadable" ? null : (
            <dl className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
              <div>
                <dt className="inline text-muted">Due: </dt>
                <dd className="inline" data-upkeep-due={due.commits}>
                  {left.length > 0 ? <span className="font-semibold">{left.join(", ")}</span> : running ? "being looked at now" : status.state === "due" ? "not known; the last run did not finish" : <>nothing as of the last fetch{status.tip !== null ? <>, <Commit commit={status.tip} /></> : null}</>}
                </dd>
              </div>
              <div>
                <dt className="inline text-muted">Audited up to: </dt>
                <dd className="inline">{status.audited !== null ? <Commit commit={status.audited} /> : "nothing yet"}{status.auditedAt !== null ? <>, <Moment iso={status.auditedAt} /></> : null}</dd>
              </div>
              <div>
                <dt className="inline text-muted">Last run: </dt>
                <dd className="inline" data-upkeep-last={last?.outcome ?? "none"}>
                  {last === null ? <span className="text-muted">none yet</span> : <><Moment iso={last.at} />, {OUTCOMES[last.outcome] ?? last.outcome}{last.runId !== null ? <> · <a className="ref" href={formatRoute(runRoute(last.runId))}>open the run</a></> : null}</>}
                </dd>
              </div>
              <div>
                <dt className="inline text-muted">Spent today by upkeep: </dt>
                <dd className="inline tabular-nums" data-upkeep-spend="">{status.spendUnknown ? "about " : ""}{money(status.spentTodayUsd)}{status.dailyLimitUsd !== null ? ` of ${money(status.dailyLimitUsd)}` : ""}</dd>
                {status.spendUnknown ? <dd className="text-muted">Some request did not say what it cost and counts as its estimate.</dd> : null}
              </div>
            </dl>
          )}
          {status.localBehind !== null ? (
            <p className="mt-2" data-upkeep-local=""><span className="font-semibold">Your {status.branch} was left alone:</span> {status.localBehind.reason}. To catch up, run <code className="code">{status.localBehind.suggest}</code>.</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {status.state === "paused" || status.pausing ? (
            <button type="button" className={PRIMARY} disabled={act.sending} onClick={() => send({ action: "resume" })} data-upkeep-resume="">Resume</button>
          ) : status.state !== "unreadable" ? (
            <>
              <button type="button" className={QUIET} disabled={act.sending || running} onClick={() => send({ action: "run" })} data-upkeep-run="">Run now</button>
              <button type="button" className={QUIET} disabled={act.sending} onClick={() => send({ action: "pause" })} data-upkeep-pause=""><Icon name="pause" />Pause</button>
            </>
          ) : null}
          {editing === null && status.dailyLimitUsd !== null ? <button type="button" className={QUIET} onClick={() => setEditing(status.dailyLimitUsd!.toFixed(2))} data-upkeep-edit-limit="">Change limit…</button> : null}
          <button type="button" className={DANGER} disabled={act.sending} onClick={() => send({ action: "disable" })} data-upkeep-disable="" title="Turns it off and forgets what was audited; turning it on again asks again and starts from the branch as it is then">Turn off</button>
        </div>
      </div>
      {editing !== null ? (
        <form
          className="mt-2.5 flex flex-wrap items-center gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (dollars !== null) send({ action: "limit", dailyLimitUsd: dollars });
          }}
        >
          <LimitField value={editing} onChange={setEditing} focus />
          <button type="submit" className={PRIMARY} disabled={dollars === null || act.sending}>Set limit</button>
          <button type="button" className={QUIET} onClick={() => setEditing(null)}>Cancel</button>
        </form>
      ) : null}
      {failed}
    </div>
  );
}
