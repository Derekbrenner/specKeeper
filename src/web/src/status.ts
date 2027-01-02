import type { IconName } from "./components/Icons.tsx";

/**
 * How an implementation status is shown. Status is not the trust label: a
 * label says who decided a rule, a status says what the project holds for it.
 * The two are drawn differently on purpose (REV-05): a label is a filled pill,
 * a status is a squared outline with its own icon and word.
 *
 * The set of statuses is open: one this page does not know is shown by its
 * tag, with the words the server gives for it.
 */
export interface StatusStyle {
  /** Short word for chips and counts. */
  readonly word: string;
  readonly icon: IconName;
  /** Text color class. */
  readonly text: string;
  /** Border style class: each status has its own line as well as its own icon. */
  readonly border: string;
  /** The bar segment on the board. */
  readonly fill: string;
}

const KNOWN: Record<string, StatusStyle> = {
  unimplemented: { word: "Not implemented", icon: "todo", text: "text-muted", border: "border-dashed border-line-strong", fill: "bg-line-strong" },
  implemented: { word: "Implemented", icon: "code", text: "text-accent", border: "border-solid border-accent", fill: "bg-accent" },
  "test-named": { word: "Test-named", icon: "tested", text: "text-confirmed", border: "border-solid border-confirmed", fill: "bg-confirmed" },
  stale: { word: "Stale", icon: "alert", text: "text-disputed", border: "border-double border-[3px] border-disputed", fill: "bg-disputed" },
};

export function statusStyle(tag: string): StatusStyle {
  return KNOWN[tag] ?? { word: tag, icon: "question", text: "text-muted", border: "border-dotted border-line-strong", fill: "bg-faint" };
}

/** What a status means when the server's words are not at hand. Never a claim that a test passes. */
export const STATUS_PHRASES: Record<string, string> = {
  unimplemented: "not implemented",
  implemented: "implemented, no test recorded",
  "test-named": "implemented, test created (not run)",
  stale: "citation stale",
};

/** The order statuses are listed in: what is left to do first. */
export const STATUS_ORDER = ["unimplemented", "stale", "implemented", "test-named"];
export function orderStatuses(tags: readonly string[]): string[] {
  return [...STATUS_ORDER.filter((t) => tags.includes(t)), ...tags.filter((t) => !STATUS_ORDER.includes(t))];
}

/** Where a rule came from, in a person's words. An open set: an origin not listed is shown as it is. */
export const ORIGINS: Record<string, string> = {
  hand: "Written by a person",
  document: "Read from code by a document run",
  sync: "Written by a sync run",
  session: "Taken from a session",
  agent: "Added by an agent",
  import: "Copied from another project",
};
export const originWord = (origin: string): string => ORIGINS[origin] ?? origin;
