/**
 * What a run's page shows of an audit and of an import (UI-16, NEW-16,
 * NEW-19): the specification before and after, every correction with the old
 * and new wording and its reason, the suggestions and open questions, the
 * button that undoes the audit while that is possible, the steps of an import
 * with their share of the estimate, and how much of the chosen source was
 * read. Everything but the undo comes from the run's record; all text in it
 * is a model's or a file's, and is only ever drawn as text.
 */
import { useState } from "react";
import type { ReactNode } from "react";
import type { AuditCorrectionRecord, AuditRecord, ImportClosing, OutboundPreview } from "../../../runs/schema.ts";
import { API } from "../../../server/shared/api.ts";
import { UndoAuditResponseSchema } from "../../../server/shared/model.ts";
import type { RunResponse, UndoAuditResponse } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { DANGER, DANGER_SOLID, QUIET, failure, plural } from "../components/ui.ts";
import { formatRoute, runRoute } from "../router.ts";
import { money } from "./format.ts";
import { correctionGroups, specSize, stepLines } from "./import.ts";

/** The steps of an import, each with its share of the estimate, as `speckeeper document --pick` prints them with its plan. */
export function ImportSteps({ preview }: { preview: OutboundPreview }): ReactNode {
  const lines = stepLines(preview);
  if (lines.length === 0) return null;
  return (
    <div className="overflow-x-auto rounded-md border border-line bg-surface" data-import-steps="">
      <table className="w-full min-w-[28rem] border-collapse text-left text-[13px]">
        <thead>
          <tr className="border-b border-line text-xs text-muted">
            <th scope="col" className="px-3 py-1.5 font-semibold">Step</th>
            <th scope="col" className="px-3 py-1.5 text-right font-semibold">Requests</th>
            <th scope="col" className="px-3 py-1.5 text-right font-semibold">Input tokens</th>
            <th scope="col" className="px-3 py-1.5 text-right font-semibold">Cost at list price</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key} data-step={l.key} className="border-b border-line align-top last:border-b-0">
              <td className="px-3 py-1.5">
                {l.what}
                {l.basis !== null ? <span className="block text-xs text-muted [overflow-wrap:anywhere]">An estimate: {l.basis}</span> : null}
              </td>
              <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{l.requests === null ? <span className="text-muted">one or more per feature</span> : l.requests.toLocaleString()}</td>
              <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{l.tokens === null ? <span className="text-muted">unknown</span> : `about ${l.tokens.toLocaleString()}`}</td>
              <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{l.costUsd === null ? <span className="text-muted">unknown</span> : `about ${money(l.costUsd)}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** How much of the chosen source an import read, and every file it did not read, with the reason (NEW-16). */
export function Coverage({ coverage }: { coverage: NonNullable<RunResponse["coverage"]> }): ReactNode {
  const { files, read, unread } = coverage;
  return (
    <div data-coverage={`${read}/${files}`}>
      <p className="text-sm leading-relaxed">
        <span className="font-semibold">{unread.length === 0 ? `All ${plural(files, "file")} chosen were read.` : `${read.toLocaleString()} of ${plural(files, "file")} chosen were read.`}</span>{" "}
        {unread.length === 0 ? "None was left unread." : `${plural(unread.length, "file was", "files were")} not read, or not whole; nothing is claimed about ${unread.length === 1 ? "it" : "them"}:`}
      </p>
      {unread.length > 0 ? (
        <ul className="mt-2 space-y-1 text-sm">
          {unread.map((u) => <li key={u.path} data-unread={u.path} className="[overflow-wrap:anywhere]"><span className="font-mono text-[13px]">{u.path}</span>: <span className="text-muted">{u.reason}</span></li>)}
        </ul>
      ) : null}
    </div>
  );
}

const SAID: Record<NonNullable<ImportClosing["product"]>["state"], string> = { written: "written", existing: "was there and stays as it is", "dry-run": "would be written", skipped: "not written", failed: "not written" };

/** How the last steps of an import ended: the product document, the decisions, and whether the audit ran. */
export function Closing({ closing }: { closing: ImportClosing }): ReactNode {
  const { product, decisions, overview, audit } = closing;
  const why = (text: string | null): string => (text === null ? "" : `: ${text}`);
  // The audit's own reason may begin with its outcome, which is said already.
  const auditWhy = audit.reason?.startsWith(`${audit.outcome}: `) ? audit.reason.slice(audit.outcome.length + 2) : audit.reason;
  return (
    <ul className="space-y-1 text-sm leading-relaxed" data-closing="">
      <li className="[overflow-wrap:anywhere]">
        <span className="font-semibold">Product document:</span>{" "}
        {product !== null ? <><span className="font-mono text-[13px]">{product.id ?? product.path}</span> {SAID[product.state]}{why(product.message)}</> : <span className="text-muted">{overview.outcome}{why(overview.reason)}</span>}
      </li>
      <li className="[overflow-wrap:anywhere]">
        <span className="font-semibold">Decisions:</span>{" "}
        {decisions.length === 0 ? <span className="text-muted">none recorded{product === null ? "" : why(overview.reason)}</span> : `${decisions.length}${closing.decisionsDocument === null ? "" : ` in ${closing.decisionsDocument}`}`}
        {decisions.length > 0 ? (
          <ul className="mt-1 space-y-0.5 pl-4 text-[13px]">
            {decisions.map((d, i) => <li key={i} className="[overflow-wrap:anywhere]">{d.title} <span className="text-muted">({SAID[d.state]}{why(d.message)})</span></li>)}
          </ul>
        ) : null}
      </li>
      <li className="[overflow-wrap:anywhere]" data-closing-audit={audit.outcome}>
        <span className="font-semibold">Audit:</span> {audit.outcome === "not-run" ? "not run" : audit.outcome}<span className="text-muted">{why(auditWhy ?? null)}</span>
      </li>
    </ul>
  );
}

function Wording({ label, address, text }: { label: string; address: string; text: string }): ReactNode {
  return (
    <p className="[overflow-wrap:anywhere]">
      <span className="mr-1.5 text-xs font-semibold uppercase tracking-wide text-muted">{label}</span>
      <span className="font-mono text-[13px]">{address}</span>
      {text !== "" ? <span className="block">{text}</span> : null}
    </p>
  );
}

/** One correction: where it was, its reason, the wording before and after, and what was lost on the way. */
function Correction({ correction: c }: { correction: AuditCorrectionRecord }): ReactNode {
  return (
    <li data-correction={c.kind} className="space-y-1.5 px-3 py-2.5 text-sm leading-relaxed">
      <p className="[overflow-wrap:anywhere]"><span className="font-semibold">Why:</span> {c.reason}{c.category !== null ? <span className="text-muted"> ({c.category})</span> : null}</p>
      <div className="space-y-1 rounded-md border border-line bg-sunken px-2.5 py-2" data-before="">
        {c.before.map((b) => <Wording key={b.address} label="Was" address={b.address} text={b.text} />)}
      </div>
      <div className="space-y-1 rounded-md border border-line bg-surface px-2.5 py-2" data-after="">
        {c.after.length === 0 ? <p className="text-muted">Now: removed. Nothing stands in its place.</p> : c.after.map((a) => <Wording key={a.address} label="Now" address={a.address} text={a.text} />)}
      </div>
      {c.kind === "combine" && c.moved.length > 0 ? (
        <ul className="text-[13px] text-muted">{c.moved.map((m) => <li key={m.from} className="font-mono [overflow-wrap:anywhere]">{m.from} → {m.to}</li>)}</ul>
      ) : null}
      {c.lost.map((l, i) => <p key={i} className="text-disputed [overflow-wrap:anywhere]"><span className="font-semibold">No longer stated:</span> {l.value} <span className="font-mono text-[13px]">({l.rules.join(", ")})</span></p>)}
      {c.citationsLeftOut.length > 0 ? <p className="text-[13px] text-muted [overflow-wrap:anywhere]">Citations left out, because the rule is a person's: <span className="font-mono">{c.citationsLeftOut.join(", ")}</span></p> : null}
      {c.notes.map((n, i) => <p key={i} className="text-[13px] text-muted [overflow-wrap:anywhere]">Note: {n}</p>)}
    </li>
  );
}

type Undoing = { at: "idle" } | { at: "asking" } | { at: "sending" } | { at: "done"; result: UndoAuditResponse } | { at: "failed"; message: string };

/** Puts every file back as it was before the audit. Offered only while the copy is this audit's and no file has changed since. */
function Undo({ runId, undo }: { runId: string; undo: RunResponse["auditUndo"] }): ReactNode {
  const [state, setState] = useState<Undoing>({ at: "idle" });
  if (state.at === "done") {
    const n = state.result.filesRestored.length + state.result.filesDeleted.length;
    return (
      <p role="status" data-undone="" className="rounded-md border border-line bg-surface px-3 py-2 text-sm leading-relaxed">
        <span className="font-semibold">The audit was undone.</span> {plural(n, "file is", "files are")} as before it. <a className="ref" href={formatRoute(runRoute(state.result.runId))}>The run that put them back</a>
      </p>
    );
  }
  if (undo === null) return null;
  if (!undo.possible) {
    return (
      <p data-undo="changed" className="rounded-md border border-dashed border-line-strong px-3 py-2 text-sm leading-relaxed text-muted [overflow-wrap:anywhere]">
        <span className="font-semibold text-ink">This audit can no longer be undone here.</span> {plural(undo.changed.length, "file has", "files have")} changed since: <span className="font-mono text-[13px]">{undo.changed.join(", ")}</span>. Take those
        changes out to undo it, or use Git.
      </p>
    );
  }
  const send = (): void => {
    setState({ at: "sending" });
    // The question was asked here, which is the confirmation a folder without Git needs (APP-04).
    postJson(scoped(API.undoAudit), { id: runId, acceptNoUndo: true }, UndoAuditResponseSchema).then(
      (result) => setState({ at: "done", result }),
      (e: unknown) => setState({ at: "failed", message: failure(e) }),
    );
  };
  if (state.at === "asking" || state.at === "sending") {
    return (
      <div role="group" aria-label="Undo this audit" className="rounded-md border border-error bg-surface px-3 py-2.5">
        <p className="text-sm leading-relaxed"><span className="font-semibold">Undo this audit?</span> Every file it changed is put back as it was before, and a document it created is deleted. Nothing else is touched and nothing is committed. The undo is recorded as a run of its own.</p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <button type="button" className={DANGER_SOLID} disabled={state.at === "sending"} onClick={send} data-undo-confirm="">{state.at === "sending" ? "Putting the files back…" : "Put the files back"}</button>
          <button type="button" className={QUIET} disabled={state.at === "sending"} onClick={() => setState({ at: "idle" })}>Keep the audit</button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <button type="button" className={DANGER} onClick={() => setState({ at: "asking" })} data-undo="possible">Undo this audit…</button>
      <span className="text-xs text-muted">Puts every file back as it was before the audit. Possible until a file changes or another audit runs.</span>
      {state.at === "failed" ? <p role="alert" className="w-full text-sm text-error [overflow-wrap:anywhere]">Nothing was put back. {state.message}</p> : null}
    </div>
  );
}

/** What an audit found and did (UI-16). */
export function AuditPanel({ runId, audit, undo }: { runId: string; audit: AuditRecord; undo: RunResponse["auditUndo"] }): ReactNode {
  const groups = correctionGroups(audit);
  const would = audit.dryRun;
  return (
    <div data-audit-panel="" className="space-y-5">
      <dl className="grid gap-x-6 gap-y-3 rounded-lg border border-line bg-surface px-4 py-3.5 sm:grid-cols-3">
        <div data-audit-before=""><dt className="text-xs font-semibold text-muted">Before</dt><dd className="mt-0.5 text-sm font-semibold tabular-nums">{specSize(audit.before)}</dd></div>
        <div data-audit-after=""><dt className="text-xs font-semibold text-muted">{would ? "Would be" : "After"}</dt><dd className="mt-0.5 text-sm font-semibold tabular-nums">{specSize(audit.after)}</dd></div>
        <div><dt className="text-xs font-semibold text-muted">Corrections</dt><dd className="mt-0.5 text-sm font-semibold tabular-nums">{audit.corrections.length === 0 ? "none" : audit.corrections.length.toLocaleString()}{would && audit.corrections.length > 0 ? <span className="font-normal text-muted"> (dry run: none was written)</span> : null}</dd></div>
      </dl>
      {audit.parts > 1 ? <p className="text-sm leading-relaxed text-muted">The specification was too large for one request and was read in {audit.parts} parts, so overlap between two parts can have been missed.</p> : null}

      <Undo runId={runId} undo={undo} />

      {groups.length === 0 ? <p className="text-sm text-muted">Nothing needed correcting.</p> : null}
      {groups.map((g) => (
        <div key={g.kind} data-corrections={g.kind}>
          <h3 className="mb-1.5 text-sm font-semibold">{g.title} <span className="font-normal text-muted">{g.corrections.length}</span></h3>
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">{g.corrections.map((c, i) => <Correction key={i} correction={c} />)}</ul>
        </div>
      ))}

      {audit.questions.length > 0 ? (
        <div data-audit-questions="">
          <h3 className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold"><Icon name="alert" className="size-4 text-disputed" />Open questions <span className="font-normal text-muted">{audit.questions.length}</span></h3>
          <p className="mb-1.5 text-[13px] text-muted">Rules that contradict each other. The audit decides none of them: each is yours.</p>
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">
            {audit.questions.map((q, i) => (
              <li key={i} className="space-y-1 px-3 py-2.5 text-sm leading-relaxed [overflow-wrap:anywhere]">
                <p><span className="font-semibold">{q.title}:</span> {q.question}</p>
                <p className="text-muted">{q.today}</p>
                <p className="text-[13px] text-muted"><span className="font-mono">{q.rules.join(", ")}</span>{q.recorded ? `, ${would ? "would be recorded" : "recorded"} in ${q.document}` : ", recorded before"}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {audit.suggestions.length > 0 ? (
        <div data-audit-suggestions="">
          <h3 className="mb-1.5 text-sm font-semibold">Suggestions, left to you <span className="font-normal text-muted">{audit.suggestions.length}</span></h3>
          <p className="mb-1.5 text-[13px] text-muted">About rules an audit never changes, such as those a person confirmed.</p>
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">
            {audit.suggestions.map((s, i) => (
              <li key={i} className="space-y-0.5 px-3 py-2.5 text-sm leading-relaxed [overflow-wrap:anywhere]">
                <p>{s.suggestion}</p>
                <p className="text-muted"><span className="font-semibold">Why:</span> {s.reason}</p>
                <p className="font-mono text-[13px] text-muted">{s.addresses.join(", ")}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {audit.dropped.length > 0 ? (
        <div data-audit-dropped="">
          <h3 className="mb-1.5 text-sm font-semibold">Proposed and not carried out <span className="font-normal text-muted">{audit.dropped.length}</span></h3>
          <ul className="space-y-1 text-sm">
            {audit.dropped.map((d, i) => <li key={i} className="[overflow-wrap:anywhere]"><span className="font-mono text-[13px]">{d.kind} {d.addresses.join(", ")}</span>: <span className="text-muted">{d.why}</span></li>)}
          </ul>
        </div>
      ) : null}

      {audit.notes.length > 0 ? (
        <div>
          <h3 className="mb-1.5 text-sm font-semibold">Notes</h3>
          <ul className="space-y-1 text-sm text-muted">{audit.notes.map((n, i) => <li key={i} className="[overflow-wrap:anywhere]">{n}</li>)}</ul>
        </div>
      ) : null}
    </div>
  );
}
