import type { MouseEvent, ReactNode } from "react";
import type { Diagnostic, Rule, RuleRef } from "../../../server/shared/model.ts";
import { LABELS } from "../labels.ts";
import { conceptRoute, formatRoute, targetRoute } from "../router.ts";
import { Icon } from "./Icons.tsx";
import { LabelChip } from "./Label.tsx";
import { PlainRich, RichLine } from "./RichText.tsx";
import { StatusChip, TagChips } from "./Status.tsx";

/** A qualified address, `doc#ID`, with the document part quieter than the ID. */
export function Address({ address, fallback }: { address: string | null; fallback: string }): ReactNode {
  if (address === null) return <span className="font-mono text-[13px] text-muted">{fallback}</span>;
  const hash = address.indexOf("#");
  return (
    <span className="font-mono text-[13px] [overflow-wrap:anywhere]">
      <span className="text-muted">{address.slice(0, hash + 1)}</span>
      <span className="font-semibold text-ink">{address.slice(hash + 1)}</span>
    </span>
  );
}

export function CopyButton({ text, copied, onCopy, label, compact = false }: { text: string; copied: boolean; onCopy: (text: string) => void; label: string; compact?: boolean }): ReactNode {
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted [--icon-cut:var(--surface)] hover:bg-sunken hover:text-ink"
      onClick={() => onCopy(text)}
      title={`${label}: ${text}`}
      aria-label={compact ? label : undefined}
    >
      <Icon name={copied ? "check" : "copy"} className="size-3.5" />
      <span aria-live="polite" className={compact && !copied ? "sr-only" : ""}>{copied ? "Copied" : label}</span>
    </button>
  );
}

export function DiagnosticLine({ diagnostic, href }: { diagnostic: Diagnostic; href?: string | null }): ReactNode {
  const error = diagnostic.severity === "error";
  const where = `${diagnostic.path}:${diagnostic.line}`;
  return (
    <div className={`flex items-start gap-2 text-sm ${error ? "text-error" : "text-muted"}`}>
      <Icon name={error ? "error" : "note"} className="mt-0.5 size-4" />
      <div className="min-w-0">
        <span className="font-semibold">{error ? "Error" : "Note"}</span>{" "}
        <span className="text-ink [overflow-wrap:anywhere]">{diagnostic.message}</span>{" "}
        {href ? (
          <a className="ref font-mono text-xs" href={href}>{where}</a>
        ) : (
          <span className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{where}</span>
        )}{" "}
        <span className="font-mono text-xs text-faint">{diagnostic.code}</span>
      </div>
    </div>
  );
}

/**
 * The badges of a rule the domain model points to (ONT-03): `Invariant` with
 * the concepts that name it under `invariants`, `Transition` with the
 * transitions that name it under `rules`. Each name opens the concept's page.
 * The word says what the badge is; nothing rests on its colour.
 */
export function DomainBadges({ domain }: { domain: Rule["domain"] }): ReactNode {
  if (!domain || domain.invariantOf.length + domain.transitionOf.length === 0) return null;
  const badge = "inline-flex flex-wrap items-center gap-x-1.5 rounded border border-line-strong bg-surface px-1.5 py-px text-xs";
  const word = "font-semibold uppercase tracking-wider text-[10.5px] text-muted";
  return (
    <>
      {domain.invariantOf.length > 0 ? (
        <span data-domain-badge="invariant" className={badge} title="The domain model names this rule as an invariant: it always holds for the concept">
          <span className={word}>Invariant</span>
          <span className="sr-only">of</span>
          {domain.invariantOf.map((c) => <a key={c.slug} className="ref" href={formatRoute(conceptRoute(c.slug))}>{c.name}</a>)}
        </span>
      ) : null}
      {domain.transitionOf.length > 0 ? (
        <span data-domain-badge="transition" className={badge} title="The domain model names this rule as governing a transition">
          <span className={word}>Transition</span>
          {domain.transitionOf.map((t) => (
            <a key={t.slug} className="ref" href={formatRoute(conceptRoute(t.concept.slug))} title={`Transition ${t.slug} of ${t.concept.name}`}>
              <span className="font-mono">{t.slug}</span>
              <span className="sr-only"> of {t.concept.name}</span>
            </a>
          ))}
        </span>
      ) : null}
    </>
  );
}

export interface RuleCardProps {
  readonly docKey: string;
  readonly rule: Rule;
  readonly selected: boolean;
  readonly combined: boolean;
  readonly copied: string | null;
  readonly onCopy: (text: string) => void;
  /** `open` asks for the detail panel as well. */
  readonly onSelect: (docKey: string, ruleKey: string, open: boolean) => void;
}

/** One rule in a document: label, address, text, examples and anything wrong with it. */
export function RuleCard({ docKey, rule, selected, combined, copied, onCopy, onSelect }: RuleCardProps): ReactNode {
  const style = LABELS[rule.label];
  const archived = rule.section === "history";
  const interactive = (e: MouseEvent): boolean => (e.target as Element).closest("a,button") !== null;
  const detail = rule.label === "superseded" && rule.supersededBy ? `by ${rule.supersededBy.id}` : rule.label === "unknown" && rule.marker ? `{${rule.marker}}` : null;
  return (
    <article
      data-rule-card=""
      data-doc={docKey}
      data-rule={rule.key}
      tabIndex={0}
      aria-current={selected ? "true" : undefined}
      aria-label={`${style.word} rule ${rule.address ?? rule.key}`}
      className={`group relative cursor-pointer scroll-mt-32 rounded-r-lg border-y border-r border-line px-4 py-3 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${style.edge} ${
        rule.label === "disputed" ? "bg-disputed-soft" : "bg-surface"
      } ${selected ? "ring-2 ring-accent" : "hover:border-r-line-strong"}`}
      onClick={(e) => {
        if (!interactive(e) && window.getSelection()?.isCollapsed !== false) onSelect(docKey, rule.key, true);
      }}
      onFocus={(e) => {
        if (e.target === e.currentTarget) onSelect(docKey, rule.key, false);
      }}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === "o")) {
          e.preventDefault();
          onSelect(docKey, rule.key, true);
        }
      }}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <LabelChip label={rule.label} detail={detail} />
        {rule.implementation ? <StatusChip status={rule.implementation.status} phrase={rule.implementation.phrase} /> : null}
        <Address address={rule.address} fallback={rule.id ?? `line ${rule.line}`} />
        <DomainBadges domain={rule.domain} />
        {rule.address ? (
          <span className={`-my-1 ml-auto flex items-center transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100 ${copied === rule.address ? "" : "opacity-0"}`}>
            <CopyButton text={rule.address} copied={copied === rule.address} onCopy={onCopy} label="Copy address" compact />
          </span>
        ) : null}
      </header>
      <div className={`mt-1.5 text-[16px] leading-relaxed [overflow-wrap:anywhere] ${archived ? "text-muted" : "text-ink"}`}>
        <RichLine rich={rule.rich} />
      </div>
      {rule.examples.length > 0 ? (
        <ul className="mt-2.5 space-y-1.5 border-l border-line-strong pl-3">
          {rule.examples.map((example) => (
            <li key={example.line} className="text-sm leading-relaxed text-muted [overflow-wrap:anywhere]">
              <span className="mr-2 text-[11px] font-semibold uppercase tracking-wider text-faint">Example</span>
              <RichLine rich={example.rich} />
            </li>
          ))}
        </ul>
      ) : null}
      {rule.implementation && Object.keys(rule.implementation.tags).length > 0 ? <p className="mt-2"><TagChips tags={rule.implementation.tags} /></p> : null}
      {rule.supersededBy || rule.supersedes.length > 0 ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-muted">
          {rule.supersededBy ? (
            <span>
              Superseded by{" "}
              {rule.supersededBy.ruleKey !== null ? (
                <a className="ref font-mono text-[13px]" href={formatRoute(targetRoute(combined, docKey, rule.supersededBy.ruleKey))}>{rule.supersededBy.id}</a>
              ) : (
                <span className="ref-missing font-mono text-[13px]" title="No rule with this ID in the document">{rule.supersededBy.id}</span>
              )}
            </span>
          ) : null}
          {rule.supersedes.map((old) => (
            <span key={old.ruleKey}>
              Replaces <a className="ref font-mono text-[13px]" href={formatRoute(targetRoute(combined, docKey, old.ruleKey))}>{old.id}</a>, now in History
            </span>
          ))}
        </p>
      ) : null}
      {rule.diagnostics.length > 0 ? (
        <div className="mt-2 space-y-1">
          {rule.diagnostics.map((d, i) => (
            <DiagnosticLine key={i} diagnostic={d} />
          ))}
        </div>
      ) : null}
    </article>
  );
}

/** A rule shown outside its document, as a link to it: search results, needs attention. */
export function RefCard({ rule, combined, example }: { rule: RuleRef; combined: boolean; example?: string | null }): ReactNode {
  const style = LABELS[rule.label];
  return (
    <a
      data-rule-card=""
      href={formatRoute(targetRoute(combined, rule.docKey, rule.ruleKey))}
      className={`block rounded-r-lg border-y border-r border-line px-4 py-3 no-underline outline-none hover:border-r-line-strong focus-visible:ring-2 focus-visible:ring-accent ${style.edge} ${
        rule.label === "disputed" ? "bg-disputed-soft" : "bg-surface"
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <LabelChip label={rule.label} />
        <Address address={rule.address} fallback={`${rule.docKey} line ${rule.line}`} />
        <span className="ml-auto text-xs text-muted">{rule.docTitle}</span>
      </div>
      <div className={`mt-1.5 text-[15px] leading-relaxed [overflow-wrap:anywhere] ${rule.section === "history" ? "text-muted" : "text-ink"}`}>
        <PlainRich><RichLine rich={rule.rich} /></PlainRich>
      </div>
      {example ? (
        <div className="mt-1.5 border-l border-line-strong pl-3 text-sm text-muted">
          <span className="mr-2 text-[11px] font-semibold uppercase tracking-wider text-faint">Example</span>
          {example}
        </div>
      ) : null}
      <div className="mt-1 font-mono text-xs text-faint">{rule.path}:{rule.line}</div>
    </a>
  );
}
