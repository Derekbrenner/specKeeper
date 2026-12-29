import type { ReactNode } from "react";
import type { LabelCounts, RuleLabel } from "../../../server/shared/model.ts";
import { LABELS } from "../labels.ts";
import { Icon } from "./Icons.tsx";

/** The trust label of a rule: icon, word and what kind of statement it is. */
export function LabelChip({ label, detail, showMeaning = true }: { label: RuleLabel; detail?: string | null; showMeaning?: boolean }): ReactNode {
  const style = LABELS[label];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={style.explain}>
      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-px text-xs font-semibold ${style.chip}`}>
        <Icon name={style.icon} className="size-3.5" />
        {style.word}
        {detail ? <span className="font-mono font-medium">{detail}</span> : null}
      </span>
      {showMeaning ? <span className="text-xs text-muted">{style.means}</span> : null}
    </span>
  );
}

const SHOWN: readonly RuleLabel[] = ["confirmed", "observed", "disputed"];

/** Confirmed, observed and disputed counts, each with its icon and a spoken name. */
export function CountTrio({ counts, compact = false }: { counts: LabelCounts; compact?: boolean }): ReactNode {
  return (
    <span className={`inline-flex items-center ${compact ? "gap-2" : "gap-3"} text-xs tabular-nums`}>
      {SHOWN.map((label) => {
        const n = counts[label];
        const style = LABELS[label];
        return (
          <span
            key={label}
            className={`inline-flex items-center gap-0.5 ${n === 0 ? "text-faint" : style.text} [--icon-cut:var(--surface)]`}
            title={`${n} ${style.word.toLowerCase()}`}
          >
            <Icon name={style.icon} className="size-3.5" />
            <span className={n > 0 && label === "disputed" ? "font-bold" : "font-medium"}>{n}</span>
            {compact ? <span className="sr-only">{style.word.toLowerCase()}</span> : <span className="ml-0.5 font-normal">{style.word.toLowerCase()}</span>}
          </span>
        );
      })}
    </span>
  );
}
