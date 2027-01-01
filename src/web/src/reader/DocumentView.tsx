import type { ReactNode } from "react";
import type { Document, DocumentLink, RuleLabel } from "../../../server/shared/model.ts";
import { Icon } from "../components/Icons.tsx";
import { CountTrio } from "../components/Label.tsx";
import { StatusCounts } from "../components/Status.tsx";
import { RichBody, RichLine } from "../components/RichText.tsx";
import { DiagnosticLine, RuleCard } from "../components/RuleCard.tsx";
import { WORLD, formatRoute, targetRoute } from "../router.ts";
import { SizeLine } from "./Size.tsx";
import { ruleGroups, subSectionAnchor } from "./subsections.ts";

const REL_WORDS: Record<string, [string, string]> = {
  depends_on: ["Depends on", "Depended on by"],
  refines: ["Refines", "Refined by"],
  related_to: ["Related to", "Related to"],
};

function Links({ links, incoming, combined }: { links: readonly DocumentLink[]; incoming: boolean; combined: boolean }): ReactNode {
  const byRel = new Map<string, DocumentLink[]>();
  for (const l of links) byRel.set(l.rel, [...(byRel.get(l.rel) ?? []), l]);
  return [...byRel].map(([rel, list]) => (
    <p key={`${incoming}${rel}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span className="text-muted">{REL_WORDS[rel]?.[incoming ? 1 : 0] ?? rel}</span>
      {list.map((l) =>
        l.docKey !== null ? (
          <a key={l.target} className="ref" href={formatRoute(targetRoute(combined, l.docKey, null))} title={l.target}>{l.title ?? l.target}</a>
        ) : (
          <span key={l.target} className="ref-missing font-mono text-[13px]" title="No document with this ID in the project">{l.target}</span>
        ),
      )}
    </p>
  ));
}

export function SectionHeading({ children, count }: { children: ReactNode; count?: string }): ReactNode {
  return (
    <h3 className="mb-3 mt-9 flex items-baseline gap-3 border-b border-line pb-1.5 text-[13px] font-semibold uppercase tracking-wider text-muted">
      {children}
      {count ? <span className="font-normal normal-case tracking-normal text-faint">{count}</span> : null}
    </h3>
  );
}

export interface DocumentViewProps {
  readonly document: Document;
  readonly combined: boolean;
  /** Empty shows every label. */
  readonly labels: ReadonlySet<RuleLabel>;
  /** Only rules with this tag, as `key=value`; null for all. */
  readonly tag?: string | null;
  readonly selectedRule: string | null;
  readonly copied: string | null;
  readonly onCopy: (text: string) => void;
  readonly onSelect: (docKey: string, ruleKey: string, open: boolean) => void;
  /**
   * For the domain document: its model drawn as cards, shown where the Model
   * section is, with the YAML folded away beneath. Null while it is not
   * loaded or cannot be read: the YAML is then shown as written.
   */
  readonly model?: ReactNode;
}

/** One document: what it is, its intent, its rules with examples, its other sections, its History. */
export function DocumentView({ document: doc, combined, labels, tag = null, selectedRule, copied, onCopy, onSelect, model = null }: DocumentViewProps): ReactNode {
  const show = (label: RuleLabel): boolean => labels.size === 0 || labels.has(label);
  const eq = tag === null ? -1 : tag.indexOf("=");
  const tagged = (r: Document["rules"][number]): boolean => tag === null || (r.implementation?.tags[tag.slice(0, eq)] ?? []).includes(tag.slice(eq + 1));
  const history = doc.history.filter((r) => show(r.label) && tagged(r));
  const filtered = labels.size > 0 || tag !== null;
  // Requirements in file order: the rules above the first sub-section heading, then each sub-section with its prose and rules (UI-18).
  const groups = ruleGroups(doc, (r) => show(r.label) && tagged(r), filtered);
  const shown = groups.reduce((n, g) => n + g.rules.length, 0);
  const fileDiagnostics = doc.diagnostics.filter((d) => d.ruleKey === null);
  const looseExamples = doc.loose.filter((l) => l.section === "examples");
  const looseHistory = doc.loose.filter((l) => l.section === "history");
  const card = (rule: Document["rules"][number]): ReactNode => (
    <RuleCard
      key={rule.key}
      docKey={doc.key}
      rule={rule}
      selected={selectedRule === rule.key}
      combined={combined}
      copied={copied}
      onCopy={onCopy}
      onSelect={onSelect}
    />
  );

  return (
    <article data-doc-section={doc.key} className="scroll-mt-32" aria-labelledby={`title-${doc.key}`}>
      <header>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
          {doc.kind ? <span className="font-semibold uppercase tracking-wider">{doc.kind}</span> : null}
          {doc.status ? <span className="rounded border border-line-strong px-1.5 py-px">{doc.status}</span> : null}
          {doc.state !== "ok" ? (
            <span className="inline-flex items-center gap-1 rounded border border-error bg-error-soft px-1.5 py-px font-semibold text-error">
              <Icon name="error" className="size-3.5" />
              {doc.state === "unreadable" ? "Could not be read" : "Could not be parsed"}
            </span>
          ) : null}
          {!doc.writable && doc.state === "ok" ? (
            <span className="inline-flex items-center gap-1 rounded border border-line-strong px-1.5 py-px" title="A problem in this file makes the tool treat it as read-only">
              <Icon name="lock" className="size-3.5" />
              read-only
            </span>
          ) : null}
        </p>
        <h2 id={`title-${doc.key}`} className="mt-1 text-[26px] font-semibold leading-tight tracking-tight">
          {combined ? <a className="no-underline hover:underline" href={formatRoute(targetRoute(false, doc.key, null))}>{doc.title}</a> : doc.title}
        </h2>
        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[13px] text-muted">
          {doc.id ? <span className="font-semibold text-ink">{doc.id}</span> : null}
          <span className="[overflow-wrap:anywhere]">{doc.path}</span>
          {doc.id ? (
            <button type="button" className="inline-flex items-center gap-1 rounded px-1 font-sans text-xs hover:bg-sunken hover:text-ink" onClick={() => onCopy(doc.id!)}>
              <Icon name={copied === doc.id ? "check" : "copy"} className="size-3.5" />
              {copied === doc.id ? "Copied" : "Copy ID"}
            </button>
          ) : null}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
          <CountTrio counts={doc.counts} />
          <span className="border-l border-line pl-4" title="Implementation status of the rules in force"><StatusCounts counts={doc.statusCounts} /></span>
          {doc.counts.superseded + doc.counts.retired > 0 ? (
            <span className="text-xs text-muted">{doc.counts.superseded + doc.counts.retired} archived</span>
          ) : null}
        </div>
        {doc.state !== "unreadable" ? <SizeLine size={doc.size} /> : null}
        {doc.kind === "domain" ? (
          <p className="mt-3 text-sm text-muted">
            This document holds the domain model: its concepts, actors and transitions are drawn below and in{" "}
            <a className="ref" href={formatRoute(WORLD)}>World</a>. Agents maintain it; the YAML it is written in is folded away under the drawing.
          </p>
        ) : null}
        {doc.links.length + doc.linkedFrom.length + doc.paths.length + doc.mentionedBy.length > 0 ? (
          <div className="mt-3 space-y-1 text-sm">
            <Links links={doc.links} incoming={false} combined={combined} />
            <Links links={doc.linkedFrom} incoming={true} combined={combined} />
            {doc.mentionedBy.length > 0 ? (
              <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-muted">Mentioned in</span>
                {doc.mentionedBy.map((m) => (
                  <a key={`${m.docKey}#${m.ruleKey ?? ""}:${m.text}`} className="ref font-mono text-[13px]" href={formatRoute(targetRoute(combined, m.docKey, m.ruleKey))} title={m.title}>{m.text}</a>
                ))}
              </p>
            ) : null}
            {doc.paths.length > 0 ? (
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-muted">Covers</span>
                {doc.paths.map((p) => <code key={p} className="code">{p}</code>)}
              </p>
            ) : null}
          </div>
        ) : null}
      </header>

      {fileDiagnostics.length > 0 ? (
        <div className="mt-4 space-y-1.5 rounded-lg border border-line bg-surface p-3">
          {fileDiagnostics.map((d, i) => <DiagnosticLine key={i} diagnostic={d} />)}
        </div>
      ) : null}

      {doc.preamble ? <RichBody rich={doc.preamble.rich} className="mt-5 text-[15px]" /> : null}

      {doc.intent ? (
        <section className="mt-6 rounded-lg border border-line bg-surface px-4 py-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-faint">Intent</h3>
          <RichBody rich={doc.intent.rich} className="mt-1 text-[17px]" />
        </section>
      ) : null}

      {/* The domain document holds a model, not rules: an empty Requirements section says nothing there. */}
      {doc.rules.length > 0 || (doc.state === "ok" && doc.kind !== "domain") ? (
        <section>
          <SectionHeading count={filtered ? `${shown} of ${doc.rules.length} shown` : `${doc.rules.length}`}>Requirements</SectionHeading>
          {groups.map(({ sub, rules }) =>
            sub === null ? (
              <div key="top" className="space-y-2.5">{rules.map(card)}</div>
            ) : (
              <section key={sub.line} data-subsection={sub.name} aria-labelledby={subSectionAnchor(doc.key, sub.line)}>
                <h4 id={subSectionAnchor(doc.key, sub.line)} className="mb-2 mt-7 flex scroll-mt-32 items-baseline gap-3 text-[17px] font-semibold tracking-tight">
                  {sub.name}
                  <span className="text-xs font-normal text-faint">{filtered ? `${rules.length} of ${sub.rules} shown` : `${sub.rules}`}</span>
                </h4>
                {sub.rich ? <RichBody rich={sub.rich} className="mb-3 text-[15px]" /> : null}
                {rules.length > 0 ? <div className="space-y-2.5">{rules.map(card)}</div> : <p className="text-sm text-muted">No rules under this heading.</p>}
              </section>
            ),
          )}
          {groups.length === 0 ? (
            <p className="text-sm text-muted">{doc.rules.length === 0 ? "This document has no rules under Requirements." : "No rule here matches what you are filtering by."}</p>
          ) : null}
        </section>
      ) : null}

      {looseExamples.length > 0 ? (
        <section>
          <SectionHeading count={`${looseExamples.length}`}>Examples without a rule</SectionHeading>
          <ul className="space-y-2">
            {looseExamples.map((item) => (
              <li key={item.line} className="rounded-lg border border-dashed border-line-strong px-4 py-2.5 text-sm">
                {item.id ? <span className="mr-2 font-mono text-[13px] font-semibold">{item.id}</span> : null}
                <RichLine rich={item.rich} />
                <div className="mt-1 space-y-1">{item.diagnostics.map((d, i) => <DiagnosticLine key={i} diagnostic={d} />)}</div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {doc.sections.map((section) =>
        doc.kind === "domain" && section.name === "Model" && model !== null ? (
          <section key={section.line} data-model-drawn="">
            {model}
            <details className="mt-8 rounded-lg border border-line bg-surface px-4 py-2.5" data-model-source="">
              <summary className="cursor-pointer text-sm text-muted">The model as written (YAML)</summary>
              <RichBody rich={section.rich} className="mt-2 text-[15px]" />
            </details>
          </section>
        ) : (
          <section key={section.line}>
            <SectionHeading>{section.name}</SectionHeading>
            <RichBody rich={section.rich} className="text-[15px]" />
          </section>
        ),
      )}

      {history.length + looseHistory.length > 0 ? (
        <section>
          <SectionHeading count={filtered ? `${history.length} of ${doc.history.length} shown` : `${doc.history.length} archived`}>History</SectionHeading>
          <p className="mb-3 text-sm text-muted">Rules that are no longer in force, kept so their IDs are never reused.</p>
          <div className="space-y-2.5">{history.map(card)}</div>
          {looseHistory.length > 0 ? (
            <ul className="mt-2.5 space-y-2">
              {looseHistory.map((item) => (
                <li key={item.line} className="rounded-lg border border-dashed border-line-strong px-4 py-2.5 text-sm text-muted">
                  {item.id ? <span className="mr-2 font-mono text-[13px] font-semibold">{item.id}</span> : null}
                  <RichLine rich={item.rich} />
                  <div className="mt-1 space-y-1">{item.diagnostics.map((d, i) => <DiagnosticLine key={i} diagnostic={d} />)}</div>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </article>
  );
}
