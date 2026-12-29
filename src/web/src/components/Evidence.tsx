/**
 * What is behind a rule: the source lines it cites, the tests that point at
 * it, where its wording came from, and for a disputed rule what contradicts
 * it. Used by the reader's rule details and by the inbox.
 *
 * Source lines, test names, hunks and hints are untrusted text. They reach
 * the page only as React text children, never as HTML (PRV-05).
 */
import type { ReactNode } from "react";
import type { RuleDispute, RuleEvidence, SourceCitation, TestCheck } from "../../../server/shared/model.ts";
import { Icon } from "./Icons.tsx";
import { TestCheckNote } from "./TestChecks.tsx";

const short = (commit: string): string => commit.slice(0, 10);

function day(time: string): string {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? time : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

const ORIGIN: Record<RuleEvidence["origin"], string> = {
  document: "Written by a document run",
  sync: "Written by a sync run",
  session: "Taken from a session",
  hand: "Written by a person",
};

/** Lines of code with their numbers. `marked` lines are the quote: a bar, a bold number and a tint, never the tint alone. */
export function CodeLines({ startLine, lines, marked, label }: { startLine: number; lines: readonly string[]; marked: readonly number[]; label: string }): ReactNode {
  return (
    <div role="group" aria-label={label} className="overflow-x-auto rounded-md border border-line bg-sunken py-1.5 font-mono text-xs leading-[1.55] [tab-size:2]">
      <div className="w-max min-w-full">
        {lines.map((line, i) => {
          const n = startLine + i;
          const quoted = marked.includes(n);
          return (
            <div key={n} data-line={n} data-quoted={quoted ? "" : undefined} className={`flex border-l-[3px] ${quoted ? "border-accent bg-mark" : "border-transparent"}`}>
              <span className={`w-10 shrink-0 select-none pr-2.5 text-right tabular-nums ${quoted ? "font-bold text-ink" : "text-faint"}`}>{n}</span>
              {quoted ? <span className="sr-only">quoted line: </span> : null}
              <span className="whitespace-pre pr-3 text-ink">{line === "" ? " " : line}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Citation({ source, commit }: { source: SourceCitation; commit: string | null }): ReactNode {
  const range = source.endLine > source.startLine ? `lines ${source.startLine} to ${source.endLine}` : `line ${source.startLine}`;
  const excerpt = source.excerpt;
  return (
    <li data-citation={`${source.path}:${source.startLine}-${source.endLine}`}>
      <p className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
        <span className="font-mono [overflow-wrap:anywhere]">{source.path}</span>
        <span className="text-muted">{range}</span>
        {excerpt ? (
          <span className="text-xs text-faint">
            {excerpt.readFrom === "commit" && commit !== null ? <>at commit <span className="font-mono">{short(commit)}</span></> : "as the file is now; the cited commit is not available"}
          </span>
        ) : null}
      </p>
      {excerpt ? (
        <div className="mt-1">
          <CodeLines startLine={excerpt.startLine} lines={excerpt.lines} marked={excerpt.quoteLines} label={`${source.path}, ${range}`} />
          {excerpt.truncated ? <p className="mt-1 text-xs text-muted">Shortened: the cited range is longer than what is shown.</p> : null}
          {source.quote !== null && excerpt.quoteLines.length === 0 ? (
            <p className="mt-1 text-xs text-muted">The recorded quote is not in these lines: <span className="font-mono text-ink [overflow-wrap:anywhere]">{source.quote}</span></p>
          ) : null}
        </div>
      ) : (
        <div className="mt-1 rounded-md border border-dashed border-line-strong px-3 py-2 text-[13px] leading-relaxed text-muted">
          <p><span className="font-semibold text-ink">Citation unavailable.</span> These lines cannot be read from the cited commit or from the file as it is now: it changed, is gone, or is excluded or ignored.</p>
          {source.quote !== null ? <p className="mt-1">Recorded quote: <span className="font-mono text-ink [overflow-wrap:anywhere]">{source.quote}</span></p> : null}
        </div>
      )}
    </li>
  );
}

/** Cited lines, covering tests and where the wording came from. `checks`: how each test compares with the rule, where that is known. */
export function EvidenceView({ evidence, tests: showTests = true, checks = [] }: { evidence: RuleEvidence; tests?: boolean; checks?: readonly TestCheck[] }): ReactNode {
  const { sources, tests } = evidence;
  return (
    <div className="space-y-3">
      {evidence.provenance === "hand-edited" ? (
        <p className="flex items-start gap-2 rounded-md border border-line-strong bg-sunken px-3 py-2 text-[13px] leading-relaxed">
          <Icon name="note" className="mt-0.5 size-4 text-muted" />
          <span><span className="font-semibold">Edited by hand.</span> The wording was changed after the tool wrote it, so the lines below are evidence for the earlier wording. No run rewrites this rule.</span>
        </p>
      ) : evidence.provenance === "stale" ? (
        <p className="text-[13px] leading-relaxed text-muted">The wording was changed after this evidence was recorded, so the lines below are evidence for the earlier wording.</p>
      ) : null}

      {sources.length > 0 ? (
        <div>
          <p className="text-xs font-semibold text-muted">Cited source</p>
          <ul className="mt-1 space-y-2.5">
            {sources.map((s, i) => <Citation key={`${s.path}:${s.startLine}:${i}`} source={s} commit={evidence.commit} />)}
          </ul>
        </div>
      ) : (
        <p className="text-[13px] text-muted">No source lines are cited.</p>
      )}

      {showTests ? <div>
        <p className="text-xs font-semibold text-muted">
          Tests that point at this rule <span className="font-normal">· pointers only: not run here, and no claim that they pass</span>
        </p>
        {tests.length > 0 ? (
          <ul className="mt-1 space-y-1">
            {tests.map((t, i) => {
              const check = checks.find((c) => c.path === t.path && c.name === t.name);
              return (
                <li key={`${t.path}:${t.name}:${i}`} className="text-[13px] leading-snug">
                  <span className="mr-2 [overflow-wrap:anywhere]">{t.name}</span>
                  {t.path !== null ? <span className="inline-block font-mono text-xs text-muted [overflow-wrap:anywhere]">{t.path}</span> : null}
                  {check ? <TestCheckNote check={check} /> : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-1 text-[13px] text-muted">No covering test is recorded.</p>
        )}
      </div> : null}

      <p className="text-xs leading-relaxed text-muted">
        {ORIGIN[evidence.origin]}
        {evidence.commit !== null ? <> · read at commit <span className="font-mono">{short(evidence.commit)}</span></> : " · commit unknown"}
        {evidence.model !== null ? <> · model <span className="font-mono">{evidence.model}</span></> : null}
        {evidence.time !== null ? <> · <time dateTime={evidence.time}>{day(evidence.time)}</time></> : null}
      </p>
    </div>
  );
}

/** A unified diff hunk. Added and removed lines keep their + and -, so color is not the only sign. */
function Hunk({ hunk }: { hunk: string }): ReactNode {
  const lines = hunk.replace(/\n$/, "").split("\n");
  return (
    <div role="group" aria-label="The change" className="overflow-x-auto rounded-md border border-line bg-sunken py-1.5 font-mono text-xs leading-[1.55] [tab-size:2]">
      <div className="w-max min-w-full">
        {lines.map((line, i) => {
          const tone = line.startsWith("@@") ? "text-muted" : line.startsWith("+") ? "bg-confirmed-soft text-ink" : line.startsWith("-") ? "bg-error-soft text-ink" : "text-ink";
          return <div key={i} className={`whitespace-pre px-3 ${tone}`}>{line === "" ? " " : line}</div>;
        })}
      </div>
    </div>
  );
}

/** Why a rule is disputed: what the code did, what it does now, the change, and what would replace the rule. */
export function DisputeView({ dispute }: { dispute: RuleDispute }): ReactNode {
  return (
    <div className="space-y-3 text-sm">
      {dispute.status === "regression" ? (
        <p className="text-[13px] leading-relaxed text-muted"><span className="font-semibold text-ink">Known regression.</span> A person kept this rule over the code. It stays disputed until the code follows it again.</p>
      ) : null}
      <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
        <div>
          <dt className="text-xs font-semibold text-muted">Before</dt>
          <dd className="mt-0.5 leading-relaxed [overflow-wrap:anywhere]">{dispute.before}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-muted">{dispute.kind === "removed" ? "After: the behavior was removed" : "After"}</dt>
          <dd className="mt-0.5 leading-relaxed [overflow-wrap:anywhere]">{dispute.after}</dd>
        </div>
      </dl>
      {dispute.commit !== null || dispute.path !== null ? (
        <p className="text-xs text-muted">
          Changed
          {dispute.commit !== null ? <> in commit <span className="font-mono">{short(dispute.commit)}</span></> : null}
          {dispute.path !== null ? <>, <span className="font-mono [overflow-wrap:anywhere]">{dispute.path}</span></> : null}
        </p>
      ) : null}
      {dispute.hunk !== null ? <Hunk hunk={dispute.hunk} /> : null}
      <div>
        <p className="text-xs font-semibold text-muted">Proposed replacement{dispute.proposed?.address ? <> as <span className="font-mono font-normal">{dispute.proposed.address}</span></> : null}</p>
        {dispute.proposed ? (
          <div className="mt-1 rounded-md border border-line bg-surface px-3 py-2">
            <p className="leading-relaxed [overflow-wrap:anywhere]">{dispute.proposed.text}</p>
            {dispute.proposed.example !== null ? (
              <p className="mt-1 text-[13px] leading-relaxed text-muted [overflow-wrap:anywhere]">
                <span className="mr-2 text-[11px] font-semibold uppercase tracking-wider text-faint">Example</span>
                {dispute.proposed.example}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="mt-1 text-[13px] text-muted">None: the behavior was removed, so there is nothing to replace the rule with.</p>
        )}
      </div>
    </div>
  );
}
