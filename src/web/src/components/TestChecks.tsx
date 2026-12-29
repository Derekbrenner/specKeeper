/**
 * How a test cited for a rule compares with it: one phrase beside the test,
 * and for a finding that waits for a person, why and the test before and now
 * (CHECK-02, CHECK-04, CHECK-05). Everything here comes from reading the
 * test. Nothing says that it passes. Test lines are untrusted text and reach
 * the page only as text (PRV-05).
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { TestChecksResponseSchema } from "../../../server/shared/model.ts";
import type { RuleEvidence, TestCheck, TestExcerpt, TestFinding } from "../../../server/shared/model.ts";
import { scoped } from "../api.ts";
import { useResource } from "../hooks.ts";
import { Icon } from "./Icons.tsx";

let asked = 0;

/** The comparisons of one rule's tests. Asked again whenever the rule is read again, which a change to one of its tests causes. */
export function useTestChecks(address: string | null, evidence: RuleEvidence | null): readonly TestCheck[] {
  const revision = useMemo(() => String((asked += 1)), [evidence]);
  const wanted = address !== null && evidence !== null && evidence.tests.length > 0;
  const { data } = useResource(wanted ? scoped(`${API.testChecks}?address=${encodeURIComponent(address)}`) : null, TestChecksResponseSchema, revision);
  return data !== null && data.address === address ? data.checks : [];
}

/** What stands beside a test. `never-checked` is quiet; only what needs someone is set in stronger type. */
export function TestCheckNote({ check }: { check: TestCheck }): ReactNode {
  const loud = check.state === "needs-recheck" || check.state === "no-longer" || check.state === "cannot-tell";
  return (
    <span className={`mt-0.5 block text-xs leading-relaxed [overflow-wrap:anywhere] ${loud ? "font-medium text-ink" : "text-muted"}`} data-test-check={check.state}>
      {check.phrase}
      {check.state === "still-checks" && check.checkedOn !== null ? `, compared ${check.checkedOn}` : null}
      {check.wholeFile ? ". Its whole file is compared, because the test could not be told apart in it." : null}
    </span>
  );
}

/** Which lines the other version does not have, each used once. */
function onlyHere(lines: readonly string[], other: readonly string[]): Set<number> {
  const left = new Map<string, number>();
  for (const l of other) left.set(l, (left.get(l) ?? 0) + 1);
  const only = new Set<number>();
  lines.forEach((l, i) => {
    const n = left.get(l) ?? 0;
    if (n > 0) left.set(l, n - 1);
    else if (l.trim() !== "") only.add(i);
  });
  return only;
}

function Lines({ excerpt, changed, sign, quoted, label }: { excerpt: TestExcerpt; changed: ReadonlySet<number>; sign: "-" | "+"; quoted: readonly number[]; label: string }): ReactNode {
  return (
    <div role="group" aria-label={label} className="mt-1 overflow-x-auto rounded-md border border-line bg-sunken py-1.5 font-mono text-xs leading-[1.55] [tab-size:2]">
      <div className="w-max min-w-full">
        {excerpt.lines.map((line, i) => {
          const n = excerpt.startLine + i;
          const mark = quoted.includes(n);
          return (
            <div key={n} data-changed={changed.has(i) ? sign : undefined} className={`flex border-l-[3px] ${mark ? "border-accent" : "border-transparent"} ${changed.has(i) ? (sign === "+" ? "bg-confirmed-soft" : "bg-error-soft") : ""}`}>
              <span className={`w-10 shrink-0 select-none pr-2 text-right tabular-nums ${mark ? "font-bold text-ink" : "text-faint"}`}>{n}</span>
              <span className="w-4 shrink-0 select-none text-ink">{changed.has(i) ? sign : " "}</span>
              {mark ? <span className="sr-only">quoted line: </span> : null}
              <span className="whitespace-pre pr-3 text-ink">{line === "" ? " " : line}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A finding about one test: what was found, by reading, and the test before and now. */
export function TestFindingView({ finding }: { finding: TestFinding }): ReactNode {
  const { before, now } = finding;
  const none = new Set<number>();
  const both = before !== null && !finding.testUnchanged;
  return (
    <div className="space-y-3 text-sm" data-test-finding={finding.result}>
      <div>
        <p className="flex items-start gap-2 font-medium leading-relaxed"><Icon name="alert" className="mt-0.5 size-4 shrink-0" /><span className="[overflow-wrap:anywhere]">{finding.phrase[0]!.toUpperCase() + finding.phrase.slice(1)}</span></p>
        <p className="mt-1 leading-relaxed [overflow-wrap:anywhere]">{finding.reason}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted">Read by <span className="font-mono">{finding.model}</span> on {finding.day}. The test was not run.</p>
      </div>
      <p className="text-[13px] leading-snug">
        <span className="mr-2 [overflow-wrap:anywhere]">{finding.name}</span>
        <span className="inline-block font-mono text-xs text-muted [overflow-wrap:anywhere]">{finding.path}</span>
      </p>
      {both ? (
        <div data-test-before="">
          <p className="text-xs font-semibold text-muted">Before, when it last checked the rule{before.commit !== null ? <span className="font-normal"> · from commit <span className="font-mono">{before.commit.slice(0, 10)}</span></span> : null}</p>
          <Lines excerpt={before} changed={onlyHere(before.lines, now.lines)} sign="-" quoted={[]} label="The test before" />
          {before.truncated ? <p className="mt-1 text-xs text-muted">Shortened.</p> : null}
        </div>
      ) : null}
      <div data-test-now="">
        <p className="text-xs font-semibold text-muted">Now{finding.wholeFile ? <span className="font-normal"> · the whole file, because the test could not be told apart in it</span> : null}</p>
        <Lines excerpt={now} changed={both ? onlyHere(now.lines, before.lines) : none} sign="+" quoted={finding.quotedLines} label="The test now" />
        {now.truncated ? <p className="mt-1 text-xs text-muted">Shortened.</p> : null}
      </div>
      {!both ? (
        <p className="text-xs leading-relaxed text-muted">
          {finding.testUnchanged
            ? "The test is as it was when it last checked the rule: the rule or its examples changed."
            : finding.beforeMissing === "first-comparison"
              ? "There is no earlier version to show: the test was never found to check this rule."
              : "The earlier version cannot be shown: it is not in this repository's history."}
        </p>
      ) : null}
    </div>
  );
}
