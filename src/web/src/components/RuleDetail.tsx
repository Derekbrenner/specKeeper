import type { ReactNode } from "react";
import type { Capabilities, Mention, Rule } from "../../../server/shared/model.ts";
import { LABELS } from "../labels.ts";
import { INBOX, formatRoute, requirementRoute, runRoute, targetRoute } from "../router.ts";
import { OUTCOMES, changeText } from "../runs/format.ts";
import { Moment } from "../runs/parts.tsx";
import { Icon } from "./Icons.tsx";
import { LabelChip } from "./Label.tsx";
import { DisputeView, EvidenceView } from "./Evidence.tsx";
import { Address, CopyButton, DiagnosticLine } from "./RuleCard.tsx";
import { StatusChip, TagChips } from "./Status.tsx";
import { useTestChecks } from "./TestChecks.tsx";

function Panel({ title, children, hint }: { title: string; children: ReactNode; hint?: string }): ReactNode {
  return (
    <section className="border-t border-line px-4 py-3.5">
      <h3 className="flex items-baseline justify-between text-[11px] font-semibold uppercase tracking-wider text-faint">
        {title}
        {hint ? <span className="font-normal normal-case tracking-normal">{hint}</span> : null}
      </h3>
      <div className="mt-2 text-sm">{children}</div>
    </section>
  );
}

/** An empty place that says what will be there and why it is not there yet. */
function Empty({ children }: { children: ReactNode }): ReactNode {
  return <p className="rounded-md border border-dashed border-line-strong px-3 py-2.5 text-[13px] leading-relaxed text-muted">{children}</p>;
}

function Mentions({ mentions, combined }: { mentions: readonly Mention[]; combined: boolean }): ReactNode {
  return (
    <ul className="space-y-1">
      {mentions.map((m) => (
        <li key={`${m.docKey}#${m.ruleKey ?? ""}:${m.text}`} className="flex flex-wrap items-baseline gap-x-2">
          <a className="ref font-mono text-[13px]" href={formatRoute(targetRoute(combined, m.docKey, m.ruleKey))}>{m.text}</a>
          <span className="text-xs text-muted">{m.title}</span>
        </li>
      ))}
    </ul>
  );
}

export interface RuleDetailProps {
  readonly docKey: string;
  readonly docTitle: string;
  readonly rule: Rule;
  readonly combined: boolean;
  readonly capabilities: Capabilities;
  readonly copied: string | null;
  readonly onCopy: (text: string) => void;
  readonly onClose: (() => void) | null;
}

/**
 * Everything about one rule: what its label means, where it is written, what
 * it is linked to, its evidence, and the runs that touched it (UI-07).
 */
export function RuleDetail({ docKey, docTitle, rule, combined, capabilities, copied, onCopy, onClose }: RuleDetailProps): ReactNode {
  const style = LABELS[rule.label];
  const checks = useTestChecks(rule.section === "history" ? null : rule.address, rule.evidence);
  const link = `${window.location.origin}/${formatRoute(targetRoute(false, docKey, rule.key))}`;
  const lines = rule.endLine > rule.line ? `${rule.line}–${rule.endLine}` : String(rule.line);
  return (
    <div className="text-ink">
      <div className="px-4 pb-4 pt-3.5">
        <div className="flex items-start justify-between gap-2">
          <p className="text-xs text-muted">{docTitle}</p>
          {onClose ? (
            <button type="button" className="-mr-1 -mt-1 rounded p-1 text-muted hover:bg-sunken hover:text-ink" onClick={onClose} aria-label="Close rule details">
              <Icon name="close" />
            </button>
          ) : null}
        </div>
        <p className="mt-1 text-base"><Address address={rule.address} fallback={rule.id ?? `line ${rule.line}`} /></p>
        <div className="mt-2.5"><LabelChip label={rule.label} showMeaning={false} /></div>
        <p className="mt-2 text-[13px] leading-relaxed text-muted">{style.explain}</p>
        <div className="-ml-1.5 mt-2 flex flex-wrap gap-1">
          {rule.address ? <CopyButton text={rule.address} copied={copied === rule.address} onCopy={onCopy} label="Copy address" /> : null}
          <CopyButton text={link} copied={copied === link} onCopy={onCopy} label="Copy link" />
        </div>
      </div>

      {rule.label === "disputed" ? (
        <Panel title="Dispute" hint={rule.dispute?.status === "regression" ? "known regression" : undefined}>
          {rule.dispute ? (
            <>
              <DisputeView dispute={rule.dispute} />
              <p className="mt-3 text-[13px] leading-relaxed text-muted">
                Resolve it in the <a className="ref" href={formatRoute(INBOX)}>Inbox</a>: keep the rule, accept the change, or dismiss the finding.
              </p>
            </>
          ) : (
            <Empty>
              This rule is marked <code className="code">{"{disputed}"}</code> in the file, and nothing is recorded about what contradicts it: the marker was set by hand, or the evidence was lost.
            </Empty>
          )}
        </Panel>
      ) : null}

      {rule.implementation && rule.address ? (
        <Panel title="Status" hint="what is recorded, not the label">
          <StatusChip status={rule.implementation.status} phrase={rule.implementation.phrase} showPhrase />
          {rule.implementation.notes.length > 0 ? (
            <ul className="mt-1.5 space-y-0.5 text-[13px] leading-relaxed text-muted">{rule.implementation.notes.map((n) => <li key={n} className="[overflow-wrap:anywhere]">{n}</li>)}</ul>
          ) : null}
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
            {rule.implementation.code.length === 0 ? "No code is cited for it." : `${rule.implementation.code.length} cited in code`}
            {rule.implementation.code.length > 0 ? (rule.implementation.tests.length > 0 ? `, ${rule.implementation.tests.length} test${rule.implementation.tests.length === 1 ? "" : "s"} created (not run).` : ", no test named.") : ""}{" "}
            <a className="ref" href={formatRoute(requirementRoute(rule.address))}>Open in Requirements</a> to cite code, name a test or tag it.
          </p>
          {Object.keys(rule.implementation.tags).length > 0 ? <p className="mt-2"><TagChips tags={rule.implementation.tags} /></p> : null}
        </Panel>
      ) : null}

      <Panel title="Written in">
        <p className="font-mono text-[13px] [overflow-wrap:anywhere]">
          {rule.path}<span className="text-muted">:{lines}</span>
        </p>
        <p className="mt-1 text-xs text-muted">{rule.section === "history" ? "Under History" : "Under Requirements"}{rule.marker ? <> · marker <code className="code">{`{${rule.marker}}`}</code></> : rule.section === "requirements" ? " · no marker" : null}</p>
      </Panel>

      <Panel title="Evidence" hint={rule.evidence ? rule.evidence.origin : undefined}>
        {rule.evidence ? (
          <>
            {rule.evidence.confirmHint !== null && rule.label === "observed" ? (
              <p className="mb-3 text-[13px] leading-relaxed"><span className="font-semibold">Worth confirming.</span> {rule.evidence.confirmHint}</p>
            ) : null}
            <EvidenceView evidence={rule.evidence} checks={checks} />
          </>
        ) : (
          <Empty>
            {capabilities.evidence
              ? "No evidence is recorded for this rule, so it is treated as written by hand: no cited source lines and no covering tests."
              : "Nothing to show yet. The source lines this rule cites, its quote, the tests that point at it and the commit it was read from will appear here when the workspace reads evidence files. That part is not built yet."}
          </Empty>
        )}
      </Panel>

      <Panel title="Run history" hint={rule.runs && rule.runs.length > 0 ? String(rule.runs.length) : undefined}>
        {rule.runs && rule.runs.length > 0 ? (
          <ol className="space-y-2" aria-label="Runs that touched this rule, newest first">
            {rule.runs.map((run, i) => (
              <li key={`${run.runId}:${run.change}:${i}`} data-rule-run={run.change} className="leading-snug">
                <a className="ref font-medium" href={formatRoute(runRoute(run.runId))} title="Open the run in Activity">{changeText(run.change, run.other)}</a>{" "}
                <span className="text-muted">
                  by <span className="font-mono text-[13px]">{run.command}</span>
                  {run.trigger === "automatic" ? ", automatic" : ""}
                </span>
                <span className="block text-xs text-muted">
                  <Moment iso={run.startedAt} />
                  {run.uncertain ? <> · the run stopped while writing this, so it may not have happened</> : run.outcome !== "succeeded" ? <> · the run {OUTCOMES[run.outcome].word.toLowerCase()}</> : null}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <Empty>
            {!capabilities.activity
              ? "Nothing to show yet. The runs that added, rewrote or disputed this rule will be listed here when run records exist. That part is not built yet."
              : rule.runs === null
                ? "The run records could not be read, so the runs that touched this rule are not known."
                : rule.evidence !== null && rule.evidence.origin !== "hand"
                  ? "No record remains of a run that touched this rule. Run records are local to this machine: the rule was written on another one, or the records were purged."
                  : "No recorded run has touched this rule."}
          </Empty>
        )}
      </Panel>

      {rule.mentions.length > 0 ? (
        <Panel title="Mentions"><Mentions mentions={rule.mentions} combined={combined} /></Panel>
      ) : null}
      <Panel title="Mentioned by" hint={rule.mentionedBy.length > 0 ? String(rule.mentionedBy.length) : undefined}>
        {rule.mentionedBy.length > 0 ? <Mentions mentions={rule.mentionedBy} combined={combined} /> : <p className="text-[13px] text-muted">No other rule or section mentions this rule.</p>}
      </Panel>

      {rule.diagnostics.length > 0 ? (
        <Panel title="Problems">
          <div className="space-y-1.5">{rule.diagnostics.map((d, i) => <DiagnosticLine key={i} diagnostic={d} />)}</div>
        </Panel>
      ) : null}
    </div>
  );
}
