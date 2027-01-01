import { useState } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { StartRunResponseSchema } from "../../../server/shared/model.ts";
import type { Diagnostic, ProjectSummary, RuleLabel, RuleRef, StartRunRequest } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { CountTrio } from "../components/Label.tsx";
import { StatusCounts } from "../components/Status.tsx";
import { DiagnosticLine, RefCard } from "../components/RuleCard.tsx";
import { QUIET, failure } from "../components/ui.ts";
import { navigate } from "../hooks.ts";
import { LABELS } from "../labels.ts";
import { ALL_REQUIREMENTS, BOARD, INBOX, REQUIREMENTS, START, formatRoute, runRoute, targetRoute } from "../router.ts";
import { asked } from "../runs/format.ts";
import { useLiveRuns } from "../runs/live.ts";
import { SizeTable } from "./Size.tsx";
import { sizeLine } from "./sizes.ts";
import { orderStatuses, statusStyle } from "../status.ts";

const TILES: readonly { label: RuleLabel; lead: string; body: string }[] = [
  { label: "confirmed", lead: "Intent", body: "Decided by a person. Only a person changes these." },
  { label: "observed", lead: "Behavior", body: "What the code does, as read by the tool. Not a decision." },
  { label: "disputed", lead: "Needs a decision", body: "Code contradicts a confirmed rule." },
];

export function diagnosticHref(d: Diagnostic): string | null {
  return d.docKey !== null ? formatRoute(targetRoute(false, d.docKey, d.ruleKey)) : null;
}

/** Disputes first, then the other lists of `status`, then validation errors and notes (REV-01). */
export function AttentionLists({ summary, limit }: { summary: ProjectSummary; limit?: number }): ReactNode {
  const { disputes, errors, notes } = summary.attention;
  const decisions: readonly [string, string, readonly RuleRef[]][] = [
    ["Known regressions", "Rules a person kept over the code.", summary.attention.regressions ?? []],
    ["Worth confirming", "Observed rules with a reason to decide on them.", summary.attention.worthConfirming ?? []],
    ["Edited by hand", "Observed rules a person reworded. No run rewrites them.", summary.attention.handEdited ?? []],
  ];
  const waiting = decisions.reduce((n, [, , list]) => n + list.length, 0);
  const cut = <T,>(list: readonly T[]): readonly T[] => (limit === undefined ? list : list.slice(0, limit));
  const more = (n: number): ReactNode =>
    limit !== undefined && n > limit ? (
      <p className="text-sm"><a className="ref" href={formatRoute({ page: "reader", view: "attention" })}>{n - limit} more</a></p>
    ) : null;
  if (disputes.length + waiting + errors.length + notes.length === 0) {
    return (
      <p className="flex items-center gap-2 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-muted [--icon-cut:var(--surface)]">
        <Icon name="check" className="size-4 text-confirmed" />
        Nothing needs attention: no disputed rules, nothing waiting for a decision, no validation errors and no notes.
      </p>
    );
  }
  return (
    <div className="space-y-6">
      <section aria-labelledby="attention-disputes">
        <h3 id="attention-disputes" className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <Icon name="alert" className="size-4 text-disputed" />
          Disputed rules
          <span className="font-normal text-muted">{disputes.length}</span>
        </h3>
        {disputes.length > 0 ? (
          <div className="space-y-2">
            {cut(disputes).map((rule) => <RefCard key={`${rule.docKey}#${rule.ruleKey}`} rule={rule} combined={false} />)}
            {more(disputes.length)}
          </div>
        ) : (
          <p className="text-sm text-muted">No rule is disputed.</p>
        )}
      </section>
      {decisions.map(([title, lead, list]) =>
        list.length > 0 ? (
          <section key={title}>
            <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
              <Icon name="eye" className="size-4 text-observed" />
              {title}
              <span className="font-normal text-muted">{list.length}</span>
            </h3>
            <p className="mb-2 text-[13px] text-muted">{lead} Decide on them in the <a className="ref" href={formatRoute(INBOX)}>Inbox</a>.</p>
            <div className="space-y-2">
              {cut(list).map((rule) => <RefCard key={`${rule.docKey}#${rule.ruleKey}`} rule={rule} combined={false} />)}
              {more(list.length)}
            </div>
          </section>
        ) : null,
      )}
      {([["Validation errors", errors, "error"], ["Notes", notes, "note"]] as const).map(([title, list, icon]) =>
        list.length > 0 ? (
          <section key={title}>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <Icon name={icon} className={`size-4 ${icon === "error" ? "text-error" : "text-muted"}`} />
              {title}
              <span className="font-normal text-muted">{list.length}</span>
            </h3>
            <div className="space-y-2 rounded-lg border border-line bg-surface p-3">
              {cut(list).map((d, i) => <DiagnosticLine key={i} diagnostic={d} href={diagnosticHref(d)} />)}
              {more(list.length)}
            </div>
          </section>
        ) : null,
      )}
    </div>
  );
}

type Auditing = { at: "idle" } | { at: "sending" } | { at: "nothing"; message: string } | { at: "failed"; message: string; noGit: boolean };

/**
 * Starts `speckeeper audit` (UI-15). Pressing sends nothing: the run prepares
 * its request and waits on its own page with everything it would send and the
 * estimated cost. Once that is approved it runs in the background, in the
 * server, and asks nothing further; the page can be closed.
 */
export function AuditButton(): ReactNode {
  const { running } = useLiveRuns();
  const atWork = running[0];
  const [state, setState] = useState<Auditing>({ at: "idle" });
  const start = (acceptNoUndo: boolean): void => {
    const request: StartRunRequest = { command: "audit", ...(acceptNoUndo ? { acceptNoUndo: true } : {}) };
    setState({ at: "sending" });
    postJson(scoped(API.startRun), request, StartRunResponseSchema).then(
      (started) => (started.run !== null ? navigate(runRoute(started.run.id)) : setState({ at: "nothing", message: started.nothing ?? "there is nothing to audit" })),
      (e: unknown) => setState({ at: "failed", message: failure(e), noGit: /not in a Git repository/.test(failure(e)) }),
    );
  };
  return (
    <section className="mt-6 rounded-lg border border-line bg-surface px-4 py-3.5" aria-label="Audit the spec" data-audit-start="">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-72">
          <h3 className="text-[13px] font-semibold uppercase tracking-wider text-muted">Audit</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            A model reads the whole specification at once and corrects overlap, misplaced rules, rules about nothing in the product and contradictions it can settle. Rules a person confirmed are never changed. You see what would be sent and
            the estimated cost first; once you approve, it runs in the background and asks nothing further, and it can be undone from its page.
          </p>
        </div>
        <button type="button" className={QUIET} disabled={state.at === "sending" || atWork !== undefined} onClick={() => start(false)} data-audit-button="">{state.at === "sending" ? "Preparing…" : "Audit the spec…"}</button>
      </div>
      {atWork ? <p className="mt-2 text-xs text-muted">A run is at work here, <a className="ref" href={formatRoute(runRoute(atWork.id))}><span className="font-mono">{asked(atWork)}</span></a>, so an audit cannot start until it ends.</p> : null}
      {state.at === "nothing" ? <p role="status" className="mt-2 text-sm text-muted [overflow-wrap:anywhere]">No audit was started: {state.message}.</p> : null}
      {state.at === "failed" ? (
        <div role="alert" className="mt-2 text-sm leading-relaxed [overflow-wrap:anywhere]">
          <p className="text-error"><span className="font-semibold">The audit was not started.</span> {state.message}</p>
          {state.noGit ? <button type="button" className={`${QUIET} mt-2`} onClick={() => start(true)} data-audit-no-git="">Audit all the same: I accept that Git cannot undo it</button> : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Starts `speckeeper domain` (ONT-04): the domain model is written, or
 * refreshed, from the rules there are and the lines they cite. No import
 * runs and no rule changes. Like the audit button, pressing sends nothing:
 * the run waits on its own page with what it would send and the estimated
 * cost, and once that is approved it runs in the background and asks
 * nothing further. Nothing it writes is put before anybody for approval.
 * `bare` is the button alone, for the World view.
 */
export function DomainButton({ has, bare = false }: { has: boolean; bare?: boolean }): ReactNode {
  const { running } = useLiveRuns();
  const atWork = running[0];
  const [state, setState] = useState<Auditing>({ at: "idle" });
  const start = (acceptNoUndo: boolean): void => {
    const request: StartRunRequest = { command: "domain", ...(acceptNoUndo ? { acceptNoUndo: true } : {}) };
    setState({ at: "sending" });
    postJson(scoped(API.startRun), request, StartRunResponseSchema).then(
      (started) => (started.run !== null ? navigate(runRoute(started.run.id)) : setState({ at: "nothing", message: started.nothing ?? "there are no rules to make it from" })),
      (e: unknown) => setState({ at: "failed", message: failure(e), noGit: /not in a Git repository/.test(failure(e)) }),
    );
  };
  const label = has ? "Refresh the domain model…" : "Build the domain model…";
  const button = <button type="button" className={QUIET} disabled={state.at === "sending" || atWork !== undefined} onClick={() => start(false)} data-domain-button={has ? "refresh" : "build"}>{state.at === "sending" ? "Preparing…" : label}</button>;
  const said = (
    <>
      {atWork ? <p className="mt-2 text-xs text-muted">A run is at work here, <a className="ref" href={formatRoute(runRoute(atWork.id))}><span className="font-mono">{asked(atWork)}</span></a>, so this cannot start until it ends.</p> : null}
      {state.at === "nothing" ? <p role="status" className="mt-2 text-sm text-muted [overflow-wrap:anywhere]">Nothing was started: {state.message}.</p> : null}
      {state.at === "failed" ? (
        <div role="alert" className="mt-2 text-sm leading-relaxed [overflow-wrap:anywhere]">
          <p className="text-error"><span className="font-semibold">The run was not started.</span> {state.message}</p>
          {state.noGit ? <button type="button" className={`${QUIET} mt-2`} onClick={() => start(true)} data-domain-no-git="">{has ? "Refresh" : "Build"} it all the same: I accept that Git cannot undo it</button> : null}
        </div>
      ) : null}
    </>
  );
  if (bare) return <div data-domain-start="bare">{button}{said}</div>;
  return (
    <section className="mt-6 rounded-lg border border-line bg-surface px-4 py-3.5" aria-label={has ? "Refresh the domain model" : "Build the domain model"} data-domain-start="">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-72">
          <h3 className="text-[13px] font-semibold uppercase tracking-wider text-muted">Domain model</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            {has
              ? "A model reads the rules and the lines of code they cite, with the domain model there is, and adds what is missing: concepts, their states, actors and transitions. Entries keep their names."
              : "A model reads the rules and the lines of code they cite and writes the domain model from them: the concepts, their states, the actors and the transitions the World view draws."}{" "}
            No import runs and no rule is reworded, moved or removed. You see what would be sent and the estimated cost first; after that it runs in the background and asks nothing further. Every entry is checked mechanically, and what does not hold is dropped and listed on the run's page.
          </p>
        </div>
        {button}
      </div>
      {said}
    </section>
  );
}

export function Overview({ summary, onFilter }: { summary: ProjectSummary; onFilter: (label: RuleLabel) => void }): ReactNode {
  const { totals, project, groups, attention } = summary;
  const attentionCount =
    attention.disputes.length + (attention.regressions?.length ?? 0) + (attention.worthConfirming?.length ?? 0) + (attention.handEdited?.length ?? 0) + attention.errors.length + attention.notes.length;
  return (
    <div>
      <header>
        <p className="text-xs font-semibold uppercase tracking-wider text-muted">Project</p>
        <h2 className="mt-1 text-[26px] font-semibold leading-tight tracking-tight">{project.name}</h2>
        <p className="mt-1 font-mono text-[13px] text-muted [overflow-wrap:anywhere]">{project.root}/{project.specRoot}/</p>
      </header>

      {totals.documents === 0 ? (
        <div data-first-run="" className="mt-5 rounded-lg border border-line bg-surface px-5 py-5">
          <h3 className="text-lg font-semibold tracking-tight">This project has no spec yet</h3>
          <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-muted">
            Choose a folder or two of its code, and SpecKeeper writes down what that code does as rules you can check, each with the lines it came from. You see every file and the estimated cost before anything is sent.
          </p>
          <a href={formatRoute(START)} className="mt-3.5 inline-flex items-center gap-1.5 rounded-md border border-ink bg-ink px-3 py-1.5 text-sm font-medium text-bg no-underline hover:opacity-90">Document its code…</a>
        </div>
      ) : null}

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        {TILES.map(({ label, lead, body }) => {
          const style = LABELS[label];
          return (
            <button
              key={label}
              type="button"
              onClick={() => onFilter(label)}
              className={`flex flex-col items-start rounded-r-lg border-y border-r border-line bg-surface px-4 py-3 text-left hover:border-r-line-strong ${style.edge}`}
              title={`Show every ${style.word.toLowerCase()} rule`}
            >
              <span className={`flex items-center gap-1.5 text-xs font-semibold ${style.text} [--icon-cut:var(--surface)]`}>
                <Icon name={style.icon} />
                {style.word}
              </span>
              <span className="mt-1 block text-3xl font-semibold tabular-nums tracking-tight">{totals.rules[label]}</span>
              <span className="mt-1 block text-[13px] leading-snug text-muted">
                <span className="font-semibold text-ink">{lead}.</span> {body}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-muted">
        {totals.documents} {totals.documents === 1 ? "document" : "documents"}
        {totals.rules.superseded + totals.rules.retired > 0 ? ` · ${totals.rules.superseded + totals.rules.retired} archived rules under History` : ""}
      </p>

      {totals.documents > 0 ? (
        <section className="mt-6 rounded-lg border border-line bg-surface px-4 py-3.5" aria-label="Implementation status" data-status-totals="">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h3 className="text-[13px] font-semibold uppercase tracking-wider text-muted">Implementation</h3>
            <span className="flex flex-wrap gap-x-4 text-sm">
              <a className="ref" href={formatRoute(REQUIREMENTS)}>Work list</a>
              <a className="ref" href={formatRoute(BOARD)}>Board</a>
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted">What is recorded for the rules in force: whether code is cited and a test is named. Separate from the labels above, and never a claim that a test passes.</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {orderStatuses([...new Set([...summary.statuses.map((s) => s.tag), ...Object.keys(totals.status)])]).map((tag) => {
              const style = statusStyle(tag);
              const n = totals.status[tag] ?? 0;
              return (
                <a key={tag} href={formatRoute({ ...ALL_REQUIREMENTS, status: [tag] })} data-status-total={tag} title={summary.statuses.find((s) => s.tag === tag)?.phrase ?? tag} className={`inline-flex items-center gap-1.5 rounded-md border bg-surface px-2.5 py-1 text-sm no-underline hover:bg-sunken ${n === 0 ? "border-line text-faint" : `${style.border} ${style.text}`}`}>
                  <Icon name={style.icon} />
                  <span className="font-semibold tabular-nums">{n}</span>
                  <span className={n === 0 ? "" : "text-ink"}>{style.word.toLowerCase()}</span>
                </a>
              );
            })}
          </div>
        </section>
      ) : null}

      {totals.documents > 0 ? (
        <section className="mt-6 rounded-lg border border-line bg-surface px-4 py-3.5" aria-label="Size of the specification" data-size-totals="">
          <h3 className="text-[13px] font-semibold uppercase tracking-wider text-muted">Size</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted">{sizeLine(totals.size)}. Tokens are estimated from characters: good for comparing two imports, not a measurement.</p>
          <SizeTable size={totals.size} />
        </section>
      ) : null}

      {totals.rules.confirmed + totals.rules.observed + totals.rules.disputed > 0 ? <AuditButton /> : null}
      {totals.rules.confirmed + totals.rules.observed + totals.rules.disputed > 0 ? <DomainButton has={summary.domain.docKey !== null} /> : null}

      <section className="mt-9">
        <h3 className="mb-3 flex items-baseline gap-3 border-b border-line pb-1.5 text-[13px] font-semibold uppercase tracking-wider text-muted">
          Needs attention
          <span className="font-normal normal-case tracking-normal text-faint">{attentionCount}</span>
        </h3>
        <AttentionLists summary={summary} limit={5} />
      </section>

      <section className="mt-9">
        <h3 className="mb-3 flex items-baseline gap-3 border-b border-line pb-1.5 text-[13px] font-semibold uppercase tracking-wider text-muted">
          Documents
          <a className="ref ml-auto text-xs font-normal normal-case tracking-normal" href={formatRoute({ page: "reader", view: "all", docKey: null, ruleKey: null })}>Read the whole project</a>
        </h3>
        {groups.length === 0 ? <p className="text-sm text-muted">No spec files under {project.specRoot}/ yet. <a className="ref" href={formatRoute(START)}>Document some code</a> to write the first.</p> : null}
        {groups.map((group) => (
          <div key={group.folder} className="mb-5">
            <p className="mb-1.5 font-mono text-xs text-muted">{group.folder}/</p>
            <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
              {group.documents.map((doc) => (
                <li key={doc.key}>
                  <a href={formatRoute(targetRoute(false, doc.key, null))} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 no-underline hover:bg-sunken">
                    <span className="min-w-0 flex-1 basis-56">
                      <span className="block font-medium">{doc.title}</span>
                      <span className="block font-mono text-xs text-muted [overflow-wrap:anywhere]">{doc.id ?? doc.path}</span>
                    </span>
                    {doc.errors > 0 ? (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-error">
                        <Icon name="error" className="size-3.5" />
                        {doc.errors} {doc.errors === 1 ? "error" : "errors"}
                      </span>
                    ) : null}
                    <CountTrio counts={doc.counts} compact />
                    <span className="hidden border-l border-line pl-3 sm:inline-flex"><StatusCounts counts={doc.statusCounts} compact /></span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      <section className="mt-9">
        <h3 className="mb-3 border-b border-line pb-1.5 text-[13px] font-semibold uppercase tracking-wider text-muted">Uncovered paths</h3>
        {summary.uncoveredPaths === null ? (
          <p className="rounded-md border border-dashed border-line-strong px-3 py-2.5 text-[13px] text-muted">
            Code paths that no document covers are listed here once a sync has looked at a commit. Start one from Activity.
          </p>
        ) : summary.uncoveredPaths.length === 0 ? (
          <p className="text-sm text-muted">Every path is covered by a document.</p>
        ) : (
          <ul className="space-y-0.5 font-mono text-[13px]">{summary.uncoveredPaths.map((p) => <li key={p}>{p}</li>)}</ul>
        )}
      </section>
    </div>
  );
}
