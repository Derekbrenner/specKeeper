import type { RuleLabel } from "../../server/shared/model.ts";
import type { IconName } from "./components/Icons.tsx";

/**
 * How each trust label is shown. A label is never told apart by color alone:
 * each has its own word, icon and edge (solid, dashed, double), and `means`
 * keeps intent, behavior and open decisions apart in words (REV-05).
 */
export interface LabelStyle {
  readonly word: string;
  /** One or two words on what kind of statement the rule is. */
  readonly means: string;
  /** A sentence for the detail panel and tooltips. */
  readonly explain: string;
  readonly icon: IconName;
  /** Classes of the chip. */
  readonly chip: string;
  /** Classes of the rule card's left edge. */
  readonly edge: string;
  readonly text: string;
}

export const LABELS: Record<RuleLabel, LabelStyle> = {
  confirmed: {
    word: "Confirmed",
    means: "intent",
    explain: "Intent. A person decided this rule; only a person can change it.",
    icon: "check",
    chip: "bg-confirmed text-on-confirmed border border-confirmed [--icon-cut:var(--confirmed)] [&_svg]:text-on-confirmed",
    edge: "border-l-[3px] border-l-confirmed border-solid",
    text: "text-confirmed",
  },
  observed: {
    word: "Observed",
    means: "behavior",
    explain: "Behavior. What the code does, as read by the tool. It is not a decision and never counts as intent.",
    icon: "eye",
    chip: "bg-observed-soft text-observed border border-dashed border-observed",
    edge: "border-l-[3px] border-l-observed border-dashed",
    text: "text-observed",
  },
  disputed: {
    word: "Disputed",
    means: "needs a decision",
    explain: "Needs a decision. The code contradicts this confirmed rule; a person says whether the change is intended or a regression.",
    icon: "alert",
    chip: "bg-disputed text-on-disputed border border-disputed",
    edge: "border-l-[6px] border-l-disputed border-double",
    text: "text-disputed",
  },
  superseded: {
    word: "Superseded",
    means: "archived",
    explain: "Archived. A newer rule took this one's place. Kept under History; no longer in force.",
    icon: "arrow",
    chip: "bg-sunken text-muted border border-line-strong",
    edge: "border-l-[3px] border-l-line-strong border-dotted",
    text: "text-muted",
  },
  retired: {
    word: "Retired",
    means: "archived",
    explain: "Archived. The rule was removed and is kept under History; no longer in force.",
    icon: "archive",
    chip: "bg-sunken text-muted border border-line-strong",
    edge: "border-l-[3px] border-l-line-strong border-dotted",
    text: "text-muted",
  },
  unknown: {
    word: "Unknown marker",
    means: "read-only",
    explain: "The marker on this rule is not one this version understands. The file is treated as read-only.",
    icon: "question",
    chip: "bg-error-soft text-error border border-error",
    edge: "border-l-[3px] border-l-error border-dotted",
    text: "text-error",
  },
};

export const FILTER_LABELS: readonly RuleLabel[] = ["confirmed", "observed", "disputed", "superseded", "retired"];
