/**
 * How a run's figures are put into words, and how its diff is read. Pure: no
 * DOM, no React, so Node can test it. Erasable TypeScript.
 *
 * The rule throughout (UI-05): unknown is never shown as zero, an estimate is
 * never shown as a bill, and "no model was called" is neither.
 */
import type { RunCounts, RunOutcome, RunSummary, RunUsage, TouchedRule } from "../../../runs/schema.ts";

// --- Cost and tokens -----------------------------------------------------------

/**
 * - `none`: the command calls no model.
 * - `unknown`: a model was involved and nothing says what it cost.
 * - `at-least`: part of the cost is known; the total is not.
 * - `billed`: charged per request, as the provider reported it. May be zero.
 * - `estimated`: list price of work a subscription covers, or a guess.
 */
export type CostKind = "none" | "unknown" | "at-least" | "billed" | "estimated";

export interface Figure<K extends string = string> {
  readonly kind: K;
  /** Short, for a row. */
  readonly text: string;
  /** A sentence saying what the figure is and is not. */
  readonly explain: string;
}

/** `$0.00` for nothing; to the cent from ten cents up, and to a hundredth of a cent below, where cents would say nothing. */
export function money(usd: number): string {
  if (usd === 0) return "$0.00";
  return usd < 0.1 ? `$${usd.toFixed(4).replace(/0{1,2}$/, "")}` : `$${usd.toFixed(2)}`;
}

export function costOf(usage: RunUsage | null): Figure<CostKind> {
  if (usage === null) return { kind: "none", text: "No model", explain: "This command calls no model, so there is no cost." };
  if (usage.costUsd === null) {
    const why =
      usage.requests === 0
        ? "No request went to a provider (a recorded response was replayed), so no cost was reported."
        : "The provider did not report what this run cost.";
    if (usage.costAtLeastUsd === null) return { kind: "unknown", text: "Unknown", explain: `${why} Unknown is not zero.` };
    return {
      kind: "at-least",
      text: `At least ${money(usage.costAtLeastUsd)}`,
      explain: `${money(usage.costAtLeastUsd)} is the part that was reported. Some requests reported no cost, so the total is unknown.`,
    };
  }
  if (usage.costBasis === "estimated") {
    return {
      kind: "estimated",
      text: `≈ ${money(usage.costUsd)}`,
      explain: "An estimate at list price, not a charge: the work was covered by a subscription, or the provider reported no price.",
    };
  }
  return { kind: "billed", text: money(usage.costUsd), explain: "Billed per request, as the provider reported it." };
}

const grouped = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** `12.4k`, `1.2M`. */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function tokensOf(usage: RunUsage | null): Figure<"none" | "unknown" | "known"> {
  if (usage === null) return { kind: "none", text: "No model", explain: "This command calls no model." };
  const { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite } = usage;
  const requests = `${usage.requests} ${usage.requests === 1 ? "request" : "requests"}`;
  if (input === null || output === null) {
    return { kind: "unknown", text: "Unknown", explain: `${requests}. ${usage.requests === 0 ? "A recorded response was replayed, so no token count was reported." : "The provider did not report token counts."} Unknown is not zero.` };
  }
  const parts = [`${grouped(input)} in`, `${grouped(output)} out`];
  if (cacheRead !== null && cacheRead > 0) parts.push(`${grouped(cacheRead)} read from cache`);
  if (cacheWrite !== null && cacheWrite > 0) parts.push(`${grouped(cacheWrite)} written to cache`);
  return { kind: "known", text: compact(input + output + (cacheRead ?? 0) + (cacheWrite ?? 0)), explain: `${requests}: ${parts.join(", ")}.` };
}

// --- Time ---------------------------------------------------------------------

export function duration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
  return `${Math.floor(ms / 3_600_000)} h ${Math.round((ms % 3_600_000) / 60_000)} min`;
}

/** Time since a running run started, to the second: it is watched, not measured. */
export function elapsed(startedAt: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

/** How long a run took; for one nobody saw end, that it is not known. */
export function durationOf(run: Pick<RunSummary, "outcome" | "durationMs" | "startedAt">, now: number): Figure<"running" | "unknown" | "known"> {
  if (run.outcome === "running") return { kind: "running", text: elapsed(run.startedAt, now), explain: "Time since the run started." };
  if (run.durationMs === null) return { kind: "unknown", text: "Unknown", explain: "The run's process stopped before it recorded an end, so nobody knows how long it ran." };
  return { kind: "known", text: duration(run.durationMs), explain: "From start to end." };
}

// --- Words ---------------------------------------------------------------------

/** The command as it would be typed. */
export function asked(run: Pick<RunSummary, "command" | "args">): string {
  return [run.command, ...run.args.map((a) => (/\s/.test(a) || a === "" ? JSON.stringify(a) : a))].join(" ");
}

export function commitRangeOf(range: RunSummary["commitRange"]): string | null {
  if (range === null) return null;
  return range.from === null ? `up to ${range.to.slice(0, 10)}` : `${range.from.slice(0, 10)}..${range.to.slice(0, 10)}`;
}

export const OUTCOMES: Record<RunOutcome, { readonly word: string; readonly explain: string }> = {
  running: { word: "Running", explain: "At work now. It holds the project's lock, so no other command can write until it ends." },
  succeeded: { word: "Succeeded", explain: "It finished what it was asked to do." },
  failed: { word: "Failed", explain: "Some or all of it was not done. What it did write is listed all the same." },
  cancelled: { word: "Cancelled", explain: "Stopped on request. It wrote nothing after that." },
  declined: { word: "Declined", explain: "A person was asked and did not agree to the write, or to what would be sent." },
  "not-analyzed": { word: "Not analyzed", explain: "The code or commits could not be looked at. This is not a clean result." },
  paused: { word: "Paused", explain: "An automatic run that did not start its work." },
  interrupted: { word: "Interrupted", explain: "Its process stopped before the run finished. Nobody recorded an end." },
};

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export interface CountItem {
  readonly key: keyof RunCounts;
  readonly n: number;
  readonly text: string;
  /** Something a person should look at. */
  readonly problem: boolean;
}

/** Every count of UI-05, in a fixed order, zero or not. */
export function countsOf(c: RunCounts): CountItem[] {
  const item = (key: keyof RunCounts, text: string, problem = false): CountItem => ({ key, n: c[key], text, problem: problem && c[key] > 0 });
  return [
    item("filesWritten", `${plural(c.filesWritten, "file")} written`),
    item("rulesAdded", `${plural(c.rulesAdded, "rule")} added`),
    item("rulesRewritten", `${plural(c.rulesRewritten, "rule")} rewritten`),
    item("rulesRetired", `${plural(c.rulesRetired, "rule")} retired`),
    item("rulesSuperseded", `${plural(c.rulesSuperseded, "rule")} superseded`),
    item("rulesRemoved", `${plural(c.rulesRemoved, "rule")} removed`),
    item("rulesConfirmed", `${plural(c.rulesConfirmed, "rule")} confirmed`),
    item("idsAllocated", `${plural(c.idsAllocated, "ID")} allocated`),
    item("disputesRaised", `${plural(c.disputesRaised, "dispute")} raised`, true),
    item("evidenceRejected", `${plural(c.evidenceRejected, "evidence rejection")}`, true),
    item("evidenceRepaired", `${plural(c.evidenceRepaired, "evidence repair")}`),
    item("filesSkipped", `${plural(c.filesSkipped, "file")} skipped`, true),
    item("errors", plural(c.errors, "error"), true),
  ];
}

export const CHANGES: Record<TouchedRule["change"], string> = {
  added: "Added",
  rewritten: "Rewritten",
  retired: "Retired",
  removed: "Rejected and removed",
  superseded: "Superseded",
  replacement: "Added as a replacement",
  confirmed: "Confirmed",
  disputed: "Disputed",
  observed: "Set back to observed",
  allocated: "Given its ID",
  "evidence-repaired": "Evidence repaired",
  moved: "Moved from another document",
};

/** `Superseded by X`, `Added as a replacement of X`, `Given its ID (was X)`. */
export function changeText(change: TouchedRule["change"], other: string | null): string {
  if (other === null) return CHANGES[change];
  if (change === "superseded") return `Superseded by ${other}`;
  if (change === "moved") return `Moved here from ${other}`;
  if (change === "replacement") return `Added as a replacement of ${other}`;
  if (change === "allocated") return `Given its ID (was ${other})`;
  return `${CHANGES[change]} (${other})`;
}

// --- Diff -----------------------------------------------------------------------

export interface DiffLine {
  /** `+` added, `-` removed, ` ` unchanged, `@` a hunk header, `\` a note such as "No newline at end of file". */
  readonly kind: "+" | "-" | " " | "@" | "\\";
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
}

export interface DiffFile {
  /** The file's path: the new one, or the old one of a deleted file. */
  readonly path: string;
  readonly change: "created" | "deleted" | "changed";
  readonly lines: readonly DiffLine[];
  readonly added: number;
  readonly removed: number;
}

function pathOf(label: string): string | null {
  // `a/path`, `b/path`, a tab after a path with spaces, or /dev/null.
  const text = label.replace(/\t.*$/, "");
  if (text === "/dev/null") return null;
  return text.replace(/^[ab]\//, "");
}

/**
 * Reads a unified diff of one or more files into lines with their numbers.
 * Hunk lengths decide where a hunk ends, so a removed line that begins `-- `
 * is never taken for a file header. Text that is not a diff comes back as one
 * file of unchanged lines: nothing is dropped.
 */
export function parseDiff(diff: string): DiffFile[] {
  const files: { path: string; change: DiffFile["change"]; lines: DiffLine[]; added: number; removed: number }[] = [];
  const raw = diff.split("\n");
  if (raw.at(-1) === "") raw.pop();
  let file: (typeof files)[number] | null = null;
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  const open = (path: string, change: DiffFile["change"]): (typeof files)[number] => {
    const next = { path, change, lines: [], added: 0, removed: 0 };
    files.push(next);
    return next;
  };
  for (let i = 0; i < raw.length; i += 1) {
    const line = raw[i]!;
    const inHunk = oldLeft > 0 || newLeft > 0;
    if (!inHunk && line.startsWith("--- ") && raw[i + 1]?.startsWith("+++ ")) {
      const before = pathOf(line.slice(4));
      const after = pathOf(raw[i + 1]!.slice(4));
      file = open(after ?? before ?? "(unnamed)", before === null ? "created" : after === null ? "deleted" : "changed");
      i += 1;
      continue;
    }
    if (!inHunk && (line.startsWith("diff ") || line.startsWith("index "))) continue;
    file ??= open("", "changed");
    const header = inHunk ? null : /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      oldLeft = header[2] === undefined ? 1 : Number(header[2]);
      newLeft = header[4] === undefined ? 1 : Number(header[4]);
      oldLine = Number(header[1]) + (oldLeft === 0 ? 1 : 0);
      newLine = Number(header[3]) + (newLeft === 0 ? 1 : 0);
      file.lines.push({ kind: "@", text: line, oldLine: null, newLine: null });
    } else if (line.startsWith("\\")) {
      file.lines.push({ kind: "\\", text: line.slice(1).trim(), oldLine: null, newLine: null });
    } else if (inHunk && line.startsWith("+")) {
      file.lines.push({ kind: "+", text: line.slice(1), oldLine: null, newLine });
      file.added += 1;
      newLine += 1;
      newLeft -= 1;
    } else if (inHunk && line.startsWith("-")) {
      file.lines.push({ kind: "-", text: line.slice(1), oldLine, newLine: null });
      file.removed += 1;
      oldLine += 1;
      oldLeft -= 1;
    } else if (inHunk) {
      file.lines.push({ kind: " ", text: line.startsWith(" ") ? line.slice(1) : line, oldLine, newLine });
      oldLine += 1;
      newLine += 1;
      oldLeft -= 1;
      newLeft -= 1;
    } else {
      file.lines.push({ kind: " ", text: line, oldLine: null, newLine: null });
    }
  }
  return files;
}
