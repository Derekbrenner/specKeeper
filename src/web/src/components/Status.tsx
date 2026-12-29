import type { ReactNode } from "react";
import type { Tags } from "../../../server/shared/model.ts";
import { ALL_REQUIREMENTS, formatRoute } from "../router.ts";
import { STATUS_PHRASES, orderStatuses, statusStyle } from "../status.ts";
import { Icon } from "./Icons.tsx";

/**
 * The implementation status of a rule: icon and word in a squared outline.
 * Never drawn like a trust label, and never placed inside one (REV-05).
 */
export function StatusChip({ status, phrase, showPhrase = false }: { status: string; phrase?: string | null; showPhrase?: boolean }): ReactNode {
  const style = statusStyle(status);
  const words = phrase ?? STATUS_PHRASES[status] ?? status;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" data-status={status} title={`Status: ${words}. A status says what the project holds for the rule, not whether a test passes.`}>
      <span className={`inline-flex items-center gap-1 rounded-[4px] border bg-surface px-1.5 py-px text-xs font-medium ${style.text} ${style.border}`}>
        <Icon name={style.icon} className="size-3.5" />
        <span className="sr-only">Status: </span>
        {style.word}
      </span>
      {showPhrase ? <span className="text-xs text-muted">{words}</span> : null}
    </span>
  );
}

/** Counts per status, each with its icon and word. Statuses with no rule are left out unless `all` names them. */
export function StatusCounts({ counts, compact = false, all }: { counts: Readonly<Record<string, number>>; compact?: boolean; all?: readonly string[] }): ReactNode {
  const tags = orderStatuses([...new Set([...(all ?? []), ...Object.keys(counts)])]).filter((t) => all !== undefined || (counts[t] ?? 0) > 0);
  if (tags.length === 0) return null;
  return (
    <span className={`inline-flex flex-wrap items-center ${compact ? "gap-x-2" : "gap-x-3"} gap-y-0.5 text-xs tabular-nums`} data-status-counts="">
      {tags.map((tag) => {
        const n = counts[tag] ?? 0;
        const style = statusStyle(tag);
        return (
          <span key={tag} className={`inline-flex items-center gap-0.5 ${n === 0 ? "text-faint" : style.text}`} title={`${n} ${STATUS_PHRASES[tag] ?? tag}`}>
            <Icon name={style.icon} className="size-3.5" />
            <span className="font-medium">{n}</span>
            {compact ? <span className="sr-only">{style.word.toLowerCase()}</span> : <span className="ml-0.5 font-normal">{style.word.toLowerCase()}</span>}
          </span>
        );
      })}
    </span>
  );
}

/** A rule's tags, each a link to the requirements that share it. */
export function TagChips({ tags, link = true }: { tags: Tags; link?: boolean }): ReactNode {
  const pairs = Object.entries(tags).flatMap(([key, values]) => values.map((value) => [key, value] as const));
  if (pairs.length === 0) return null;
  const chip = "inline-flex max-w-full items-center gap-1 rounded-[4px] bg-sunken px-1.5 py-px font-mono text-[11px] text-muted no-underline";
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1" data-tags="">
      {pairs.map(([key, value]) => {
        const body = (
          <>
            <Icon name="tag" className="size-3" />
            <span className="truncate"><span className="text-faint">{key}=</span><span className="text-ink">{value}</span></span>
          </>
        );
        return link ? (
          <a key={`${key}=${value}`} className={`${chip} hover:text-ink`} href={formatRoute({ ...ALL_REQUIREMENTS, tags: [`${key}=${value}`] })} title={`Every requirement tagged ${key}=${value}`}>{body}</a>
        ) : (
          <span key={`${key}=${value}`} className={chip}>{body}</span>
        );
      })}
    </span>
  );
}
