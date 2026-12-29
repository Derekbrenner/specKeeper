/**
 * Importing a session: an export of a conversation with a coding agent, read
 * from a file on this computer. What a person said in it can confirm observed
 * rules. The page shows which commit the session belongs to and why, lists
 * what would be sent to the model, and waits for approval. The result quotes
 * the session, so it is shown once, here: it is in no run record, no log and
 * no other page (PRV-04). The same function as `speckeeper session`.
 *
 * Session text is untrusted and reaches the page as React text only.
 */
import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { ChooseFileResponseSchema, SessionAnswerResponseSchema, SessionImportResponseSchema } from "../../../server/shared/model.ts";
import type { SessionImportResponse, SessionResult } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { CopyButton } from "../components/RuleCard.tsx";
import { PRIMARY, QUIET, failure, plural } from "../components/ui.ts";
import { useCopy } from "../hooks.ts";
import { OutboundTable } from "../pages/Activity.tsx";
import { formatRoute, requirementRoute, runRoute } from "../router.ts";
import { Moment } from "../runs/parts.tsx";
import { Done, MONO_INPUT, Problem } from "./parts.tsx";

type Plan = NonNullable<SessionImportResponse["plan"]>;
type State =
  | { at: "idle" }
  | { at: "starting" }
  | { at: "waiting"; started: SessionImportResponse }
  | { at: "answering"; started: SessionImportResponse; approve: boolean }
  | { at: "done"; result: SessionResult; notices: readonly string[] }
  | { at: "failed"; message: string };

/** Kept while the page is open, so a look at Activity and back does not lose a result that is given only once. Memory only. */
let held: { project: string; state: State } | null = null;

const OUTCOME: Record<SessionResult["outcome"], string> = {
  "invalid-export": "The file is not a session export this version can read.",
  "no-match": "No commit of this project belongs to the session.",
  written: "The session was imported and the spec was updated.",
  unchanged: "The session was imported. Nothing in the spec needed changing.",
  "dry-run": "Dry run: this is what it would do. Nothing was written.",
  declined: "Declined. Nothing was sent, and nothing was written.",
  offline: "The model could not be reached. Nothing was written.",
  "not-analyzed": "The session could not be analyzed. Nothing was written.",
  failed: "The import failed.",
  cancelled: "The import was cancelled.",
};

function Head({ children }: { children: ReactNode }): ReactNode {
  return <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">{children}</h3>;
}

function Match({ match, imported }: { match: Plan["match"]; imported: Plan["import"] }): ReactNode {
  return (
    <div className="space-y-4">
      <div>
        <Head>The session</Head>
        <p className="mt-2 text-sm leading-relaxed">
          <span className="font-mono text-[13px]">{imported.session}</span> · {plural(imported.events, "event")}: {imported.byActor.user} from the person, {imported.byActor.assistant} from the assistant, {imported.byActor.tool} of tool output.
          {imported.redactions > 0 ? <> {plural(imported.redactions, "secret")} redacted before anything was stored.</> : null}
          {imported.stored !== null ? <> Stored on this computer only, under <code className="code">.speckeeper/local/</code>; never committed.</> : null}
        </p>
      </div>
      <div>
        <Head>{match.explicit ? "The commit you named" : "The commits it belongs to, and why"}</Head>
        {match.commits.length === 0 ? <p className="mt-2 text-sm text-muted">None.</p> : null}
        <ul className="mt-2 space-y-2">
          {match.commits.map((c) => (
            <li key={c.id} data-matched-commit={c.id} className="rounded-md border border-line bg-surface px-3 py-2 text-sm leading-relaxed">
              <p><span className="font-mono text-[13px] font-semibold">{c.id.slice(0, 10)}</span> <span className="[overflow-wrap:anywhere]">{c.subject}</span> <span className="text-xs text-muted">· <Moment iso={c.time} /></span></p>
              <ul className="mt-1 space-y-0.5 text-[13px] text-muted" aria-label="Why it matches">
                {c.basis.map((b) => <li key={b} className="flex items-start gap-1.5 [overflow-wrap:anywhere]"><Icon name="check" className="mt-0.5 size-3.5 text-confirmed [--icon-cut:var(--surface)]" />{b}</li>)}
              </ul>
              {c.files.length > 0 ? <p className="mt-1 font-mono text-xs text-muted [overflow-wrap:anywhere]">{c.files.join("  ")}</p> : null}
            </li>
          ))}
        </ul>
        {match.branch !== null ? <p className="mt-1.5 text-xs text-muted">On branch <span className="font-mono">{match.branch}</span>{match.window !== null ? <>, in the time the session ran</> : null}.</p> : null}
      </div>
    </div>
  );
}

function Quoted({ address, quote, event, extra }: { address: string | null; quote: string; event: string; extra?: ReactNode }): ReactNode {
  return (
    <li className="rounded-md border border-line bg-surface px-3 py-2 text-sm leading-relaxed" data-session-use={address ?? ""}>
      {address !== null ? <a className="ref font-mono text-[13px]" href={formatRoute(requirementRoute(address))}>{address}</a> : null}
      <blockquote className="mt-1 border-l-2 border-line-strong pl-2.5 text-[13px] text-ink [overflow-wrap:anywhere]">{quote}</blockquote>
      <p className="mt-1 text-xs text-muted">said in event <span className="font-mono">{event}</span>{extra}</p>
    </li>
  );
}

function Result({ result, notices, onAgain }: { result: SessionResult; notices: readonly string[]; onAgain: () => void }): ReactNode {
  const { copied, copy } = useCopy();
  const good = result.ok && result.outcome !== "declined";
  return (
    <section aria-label="What the import did" data-session-result={result.outcome} className="mt-5 space-y-5">
      {good ? <Done title={OUTCOME[result.outcome]} /> : <Problem title={OUTCOME[result.outcome]}>{result.reason ?? ""}</Problem>}
      {good && result.reason !== null ? <p className="text-sm text-muted [overflow-wrap:anywhere]">{result.reason}</p> : null}
      <p className="rounded-md border border-line-strong bg-sunken px-3 py-2 text-[13px] leading-relaxed">
        <span className="font-semibold">Shown once.</span> What is quoted below comes from the session. It is on this page only: the run's record, the logs and every other page hold IDs and offsets, never the words. Leaving the workspace discards it.
      </p>

      {result.diagnostics.length > 0 ? (
        <div>
          <Head>What is wrong with the file</Head>
          <ul className="mt-2 space-y-1 text-[13px]">{result.diagnostics.slice(0, 30).map((d, i) => <li key={i} className="[overflow-wrap:anywhere]"><span className="font-mono text-xs text-muted">line {d.line}</span> {d.message}</li>)}</ul>
        </div>
      ) : null}

      {result.confirmed.length > 0 ? (
        <div>
          <Head>{result.outcome === "dry-run" ? "Would be confirmed" : "Now confirmed"} · {result.confirmed.length}</Head>
          <p className="mt-1 text-xs leading-relaxed text-muted">Observed rules that the person stated in the session, in their own words. Each keeps a citation to where it was said.</p>
          <ul className="mt-2 space-y-2">{result.confirmed.map((c) => <Quoted key={`${c.address}:${c.event}:${c.bytes[0]}`} address={c.address} quote={c.quote} event={c.event} extra={<>, bytes {c.bytes[0]} to {c.bytes[1]}</>} />)}</ul>
        </div>
      ) : null}

      {result.rationale.length > 0 ? (
        <div>
          <Head>Proposed rationale · {result.rationale.length}</Head>
          <p className="mt-1 text-xs leading-relaxed text-muted">Why a rule is the way it is, as the person put it. Nothing writes these for you: copy a line under Rationale in the document if you want it kept.</p>
          <ul className="mt-2 space-y-2">
            {result.rationale.map((r) => (
              <li key={`${r.address}:${r.event}:${r.bytes[0]}`} className="rounded-md border border-line bg-surface px-3 py-2 text-sm leading-relaxed">
                <a className="ref font-mono text-[13px]" href={formatRoute(requirementRoute(r.address))}>{r.address}</a>
                <p className="mt-1 font-mono text-[13px] [overflow-wrap:anywhere]">{r.line}</p>
                <p className="-ml-1.5 mt-1"><CopyButton text={r.line} copied={copied === r.line} onCopy={copy} label="Copy the line" /></p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.context.length > 0 ? (
        <div>
          <Head>Attached to open disputes · {result.context.length}</Head>
          <ul className="mt-2 space-y-2">{result.context.map((c) => <Quoted key={`${c.address}:${c.event}:${c.bytes[0]}`} address={c.address} quote={c.quote} event={c.event} />)}</ul>
        </div>
      ) : null}

      {result.cancelled.length + result.ignored.length > 0 ? (
        <div>
          <Head>Not used · {result.cancelled.length + result.ignored.length}</Head>
          <ul className="mt-2 space-y-2">
            {[...result.cancelled, ...result.ignored].map((c) => <Quoted key={`${c.address}:${c.event}:${c.bytes[0]}:${c.kind}`} address={c.address} quote={c.quote} event={c.event} extra={<>. <span className="text-ink">{c.reason}</span></>} />)}
          </ul>
        </div>
      ) : null}

      {result.rejected.length + result.notAnalyzed.length + result.errors.length > 0 ? (
        <div>
          <Head>Left out</Head>
          <ul className="mt-2 space-y-1 text-[13px] leading-relaxed">
            {result.rejected.map((r, i) => <li key={`r${i}`} className="[overflow-wrap:anywhere]"><span className="font-semibold">A statement whose citation did not hold</span>{r.address !== null ? <> for <span className="font-mono">{r.address}</span></> : null}: {r.reason}</li>)}
            {result.notAnalyzed.map((n, i) => <li key={`n${i}`} className="[overflow-wrap:anywhere]"><span className="font-semibold">Not analyzed</span>, {n.what}: {n.reason}</li>)}
            {result.errors.map((e, i) => <li key={`e${i}`} className="text-error [overflow-wrap:anywhere]">{e.subject !== null ? `${e.subject}: ` : ""}{e.message}</li>)}
          </ul>
        </div>
      ) : null}

      {result.match !== null && result.import !== null && result.outcome !== "no-match" ? <Match match={result.match} imported={result.import} /> : null}

      {result.diff !== "" ? (
        <div>
          <Head>What it would write</Head>
          <pre className="mt-2 max-h-80 overflow-auto rounded-md border border-line bg-sunken px-3 py-2 font-mono text-xs leading-[1.55]">{result.diff}</pre>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4 text-sm">
        {result.filesWritten.length > 0 ? <span className="basis-full text-xs text-muted">Wrote {result.filesWritten.map((f, i) => <span key={f}>{i > 0 ? ", " : ""}<span className="font-mono text-ink">{f}</span></span>)}. Not committed.</span> : null}
        {result.runId !== null ? <a className={`${QUIET} no-underline`} href={formatRoute(runRoute(result.runId))}>Open the run in Activity</a> : null}
        <button type="button" className={QUIET} onClick={onAgain}>Import another session</button>
        {notices.map((n) => <span key={n} className="basis-full text-xs text-muted [overflow-wrap:anywhere]">{n}</span>)}
      </div>
    </section>
  );
}

export function SessionImport({ project, fileDialog }: { project: string; fileDialog: boolean }): ReactNode {
  const [state, setStateOnly] = useState<State>(() => (held !== null && held.project === project ? held.state : { at: "idle" }));
  const setState = (next: State): void => {
    held = next.at === "idle" || next.at === "starting" ? null : { project, state: next };
    setStateOnly(next);
  };
  const [file, setFile] = useState("");
  const [commit, setCommit] = useState("");
  const [dryRun, setDryRun] = useState(false);
  const [allowDirty, setAllowDirty] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const choose = (): void => {
    setChoosing(true);
    setNote(null);
    postJson(API.chooseFile, {}, ChooseFileResponseSchema)
      .then((answer) => {
        if (answer.result === "chosen" && answer.path !== null) setFile(answer.path);
        else if (answer.result !== "cancelled") setNote(answer.message ?? "The file dialog could not be opened. Type the path instead.");
      })
      .catch((e: unknown) => setNote(failure(e)))
      .finally(() => setChoosing(false));
  };
  const start = (e: FormEvent): void => {
    e.preventDefault();
    if (file.trim() === "") return;
    setState({ at: "starting" });
    postJson(scoped(API.importSession), { file: file.trim(), ...(commit.trim() !== "" ? { commit: commit.trim() } : {}), ...(dryRun ? { dryRun } : {}), ...(allowDirty ? { allowDirty } : {}) }, SessionImportResponseSchema).then(
      (started) => setState(started.waiting ? { at: "waiting", started } : started.result !== null ? { at: "done", result: started.result, notices: started.notices } : { at: "failed", message: "The import ended without a result." }),
      (err: unknown) => setState({ at: "failed", message: failure(err) }),
    );
  };
  const answer = (started: SessionImportResponse, approve: boolean): void => {
    if (started.run === null) return;
    setState({ at: "answering", started, approve });
    postJson(scoped(API.answerSession), { id: started.run.id, approve }, SessionAnswerResponseSchema).then(
      (done) => setState({ at: "done", result: done.result, notices: started.notices }),
      (err: unknown) => setState({ at: "failed", message: failure(err) }),
    );
  };

  const started = state.at === "waiting" || state.at === "answering" ? state.started : null;
  return (
    <main className="mx-auto max-w-[46rem] px-4 pb-24 pt-5 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight">Import a session</h1>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        A session is an export of a conversation with a coding agent. What you said in it, in your own words, can confirm rules that were only observed in the code. The file is read on this computer and is never uploaded; only the parts listed for your approval go to the model.
      </p>

      {state.at === "idle" || state.at === "starting" || state.at === "failed" ? (
        <form onSubmit={start} className="mt-5 space-y-4" data-session-form="">
          <div>
            <label htmlFor="session-file" className="text-sm font-semibold">Export file</label>
            <div className="mt-1.5 flex flex-wrap gap-2">
              <input id="session-file" value={file} onChange={(e) => setFile(e.target.value)} placeholder="/Users/you/exports/session.jsonl" autoComplete="off" autoCapitalize="off" spellCheck={false} className={`${MONO_INPUT} flex-1 basis-64`} />
              {fileDialog ? <button type="button" className={QUIET} disabled={choosing} onClick={choose}>{choosing ? "Waiting for the dialog…" : "Choose…"}</button> : null}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-muted">{choosing ? "The file dialog opens on this computer. If you do not see it, it is behind this window." : "A full path, one starting with ~/, or one relative to the project. A .jsonl file with one event per line."}</p>
            {note !== null ? <p role="alert" className="mt-2 text-sm text-error">{note}</p> : null}
          </div>
          <details className="rounded-md border border-line px-3 py-2 text-sm">
            <summary className="cursor-pointer text-muted">Options</summary>
            <div className="mt-3 space-y-3">
              <div>
                <label htmlFor="session-commit" className="text-sm font-semibold">Commit <span className="font-normal text-muted">optional</span></label>
                <input id="session-commit" value={commit} onChange={(e) => setCommit(e.target.value)} placeholder="found from the session when left empty" autoComplete="off" spellCheck={false} className={`${MONO_INPUT} mt-1.5`} />
                <p className="mt-1 text-xs text-muted">Attach the session to this commit instead of looking for the one it belongs to.</p>
              </div>
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} /><span><span className="font-medium">Dry run.</span> <span className="text-muted">Show what it would do; write nothing and store nothing.</span></span></label>
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={allowDirty} onChange={(e) => setAllowDirty(e.target.checked)} /><span><span className="font-medium">Write even if spec files have uncommitted changes.</span> <span className="text-muted">Otherwise it refuses, so that its changes can be told apart from yours.</span></span></label>
            </div>
          </details>
          {state.at === "failed" ? <Problem title="The import did not start.">{state.message}</Problem> : null}
          <button type="submit" className={PRIMARY} disabled={file.trim() === "" || state.at === "starting"}>{state.at === "starting" ? "Reading the file…" : "Read the file and find its commit"}</button>
          <p className="text-xs text-muted">Nothing is sent by this step.</p>
        </form>
      ) : null}

      {started !== null && started.plan !== null ? (
        <section aria-label="What the import would send" data-session-plan="" className="mt-5 space-y-5">
          <Match match={started.plan.match} imported={started.plan.import} />
          <div>
            <Head>Rules it asks about · {started.plan.rules.length}</Head>
            <p className="mt-1 text-xs leading-relaxed text-muted">Those that cite a file a matched commit changed.</p>
            <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5">{started.plan.rules.map((a) => <a key={a} className="ref font-mono text-[13px]" href={formatRoute(requirementRoute(a))}>{a}</a>)}</p>
          </div>
          <div className="rounded-lg border border-accent bg-accent-soft px-4 py-3.5">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold"><Icon name="send" />This would be sent to the model</h3>
            <p className="mt-1 text-[13px] leading-relaxed">
              {plural(started.plan.sent.length, "event")} of the session ({started.plan.sent.join(", ")}) and the text of the rules above.
              {started.plan.toolEventsLeftOut > 0 ? <> {plural(started.plan.toolEventsLeftOut, "tool event is", "tool events are")} left out: tool output is never sent.</> : " Tool output is never sent."}
              {started.plan.assistantEventsLeftOut > 0 ? <> {plural(started.plan.assistantEventsLeftOut, "assistant event is", "assistant events are")} left out as well.</> : null}
              {started.run !== null && started.run.model !== null ? <> To <span className="font-mono">{started.run.model}</span>{started.run.provider !== null && started.run.provider !== started.run.model ? <> through {started.run.provider}</> : null}.</> : null}
            </p>
            {started.preview !== null && started.preview.items.length > 0 ? <div className="mt-2.5"><OutboundTable preview={started.preview} /></div> : null}
            {started.notices.map((n) => <p key={n} className="mt-2 text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">{n}</p>)}
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className={PRIMARY} disabled={state.at === "answering"} onClick={() => answer(started, true)} data-approve=""><Icon name="send" />{state.at === "answering" && state.approve ? "Sent; waiting for the answer…" : "Approve and send"}</button>
              <button type="button" className={QUIET} disabled={state.at === "answering"} onClick={() => answer(started, false)} data-decline="">{state.at === "answering" && !state.approve ? "Declining…" : "Decline: send nothing"}</button>
            </div>
            <p className="mt-2 text-xs text-muted">Nothing has been sent. Stay on this page until the answer is back: the result is shown here once.</p>
          </div>
        </section>
      ) : null}

      {state.at === "done" ? <Result result={state.result} notices={state.notices} onAgain={() => setState({ at: "idle" })} /> : null}
    </main>
  );
}
