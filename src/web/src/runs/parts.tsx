/**
 * Small pieces every view of a run uses: its outcome, its cost, its times.
 * No figure is told apart by color alone: each has its own word, and unknown,
 * estimated and billed costs differ in word, sign and border (UI-05).
 *
 * Everything from a run record is untrusted text and reaches the page only
 * as React text children (PRV-05).
 */
import type { ReactNode } from "react";
import type { RunOutcome, RunSummary, RunUsage } from "../../../runs/schema.ts";
import { Icon } from "../components/Icons.tsx";
import type { IconName } from "../components/Icons.tsx";
import { OUTCOMES, costOf, tokensOf } from "./format.ts";

const OUTCOME_STYLE: Record<RunOutcome, { icon: IconName; chip: string }> = {
  running: { icon: "activity", chip: "border-accent bg-accent-soft text-accent" },
  succeeded: { icon: "check", chip: "border-line-strong bg-surface text-confirmed [--icon-cut:var(--surface)]" },
  failed: { icon: "error", chip: "border-error bg-error-soft text-error" },
  cancelled: { icon: "stop", chip: "border-line-strong bg-sunken text-ink" },
  declined: { icon: "remove", chip: "border-line-strong bg-sunken text-ink" },
  "not-analyzed": { icon: "question", chip: "border-dashed border-disputed bg-disputed-soft text-disputed" },
  paused: { icon: "pause", chip: "border-dashed border-line-strong bg-surface text-muted" },
  interrupted: { icon: "alert", chip: "border-dashed border-error bg-error-soft text-error" },
};

export function OutcomeChip({ outcome, large = false }: { outcome: RunOutcome; large?: boolean }): ReactNode {
  const style = OUTCOME_STYLE[outcome];
  return (
    <span
      data-outcome={outcome}
      title={OUTCOMES[outcome].explain}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border font-semibold ${large ? "px-2.5 py-0.5 text-sm" : "px-2 py-px text-xs"} ${style.chip}`}
    >
      <Icon name={style.icon} className={`${large ? "size-4" : "size-3.5"} ${outcome === "running" ? "motion-safe:animate-pulse" : ""}`} />
      {OUTCOMES[outcome].word}
    </span>
  );
}

/**
 * The cost of a run. Billed is a plain figure; an estimate carries `≈` and the
 * word; unknown is a dashed chip with a question mark and never a number;
 * "no model" is quiet text.
 */
export function Cost({ usage }: { usage: RunUsage | null }): ReactNode {
  const cost = costOf(usage);
  if (cost.kind === "none") return <span data-cost="none" className="text-faint" title={cost.explain}>no model</span>;
  if (cost.kind === "unknown" || cost.kind === "at-least") {
    return (
      <span data-cost={cost.kind} title={cost.explain} className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-dashed border-line-strong px-1.5 text-muted">
        <Icon name="question" className="size-3" />
        {cost.kind === "unknown" ? "cost unknown" : <>{cost.text.toLowerCase()}, total unknown</>}
      </span>
    );
  }
  return (
    <span data-cost={cost.kind} title={cost.explain} className="whitespace-nowrap">
      <span className="font-medium tabular-nums text-ink">{cost.text}</span> <span className={cost.kind === "estimated" ? "italic" : ""}>{cost.kind === "estimated" ? "estimate" : "billed"}</span>
    </span>
  );
}

export function Tokens({ usage }: { usage: RunUsage | null }): ReactNode {
  const tokens = tokensOf(usage);
  if (tokens.kind === "none") return null;
  if (tokens.kind === "unknown") {
    return (
      <span data-tokens="unknown" title={tokens.explain} className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-dashed border-line-strong px-1.5 text-muted">
        <Icon name="question" className="size-3" />
        tokens unknown
      </span>
    );
  }
  return <span data-tokens="known" title={tokens.explain} className="whitespace-nowrap"><span className="font-medium tabular-nums text-ink">{tokens.text}</span> tokens</span>;
}

/** A moment in the reader's own time zone, to the second: runs can be seconds apart. */
export function clock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function Moment({ iso }: { iso: string }): ReactNode {
  return <time dateTime={iso} title={iso}>{clock(iso)}</time>;
}

/** `2 of 4` as a bar with the figures beside it; just the step's words when nothing can be counted. */
export function ProgressBar({ progress }: { progress: RunSummary["progress"] }): ReactNode {
  if (progress === null || progress.done === null) return null;
  const { done, total } = progress;
  if (total === null || total === 0) return <span className="text-xs tabular-nums text-muted">{done} done</span>;
  return (
    <span className="inline-flex items-center gap-2">
      <span role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(done, total)} aria-label="Progress" className="block h-1.5 w-28 overflow-hidden rounded-full bg-line">
        <span className="block h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.min(100, (done / total) * 100)}%` }} />
      </span>
      <span className="text-xs tabular-nums text-muted">{done} of {total}</span>
    </span>
  );
}

/** What a running run is doing, in one line. */
export function stepText(run: Pick<RunSummary, "progress" | "preview">): string {
  if (run.preview?.approval === "pending") return "Waiting for approval of what would be sent";
  if (run.progress === null) return "Starting";
  return `${run.progress.step}${run.progress.detail === null ? "" : `: ${run.progress.detail}`}`;
}
