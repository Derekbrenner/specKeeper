import type { ReactNode } from "react";
import type { Domain, DomainAxis, DomainPointer, DomainSource } from "../../../server/shared/model.ts";
import { Icon } from "../components/Icons.tsx";
import { DiagnosticLine, RefCard } from "../components/RuleCard.tsx";
import { plural } from "../components/ui.ts";
import { conceptRoute, formatRoute, targetRoute } from "../router.ts";
import { AuthorityMatrix } from "./AuthorityMatrix.tsx";
import { SectionHeading } from "./DocumentView.tsx";

/** A rule address the model writes, as a link to the rule in the document that owns it. */
export function PointerLink({ pointer, domain }: { pointer: DomainPointer; domain: Domain }): ReactNode {
  const ref = pointer.inForce === null ? undefined : domain.rules[pointer.inForce];
  if (!ref) return <span className="ref-missing font-mono text-[13px]" title="No rule in force has this address">{pointer.address}</span>;
  return (
    <a className="ref font-mono text-[13px]" href={formatRoute(targetRoute(false, ref.docKey, ref.ruleKey))} title={pointer.state === "superseded" ? `Reworded: now ${pointer.inForce}` : ref.docTitle}>
      {pointer.address}
      {pointer.state === "superseded" ? <span className="font-sans text-xs text-muted"> (now {pointer.inForce})</span> : null}
    </a>
  );
}

/**
 * State axes and derived properties side by side. Stored state is a solid
 * box marked "stored", a derived property a dashed one marked "derived": the
 * word and the border tell them apart, not a colour.
 */
export function Axes({ state, derived }: { state: readonly DomainAxis[]; derived: readonly DomainAxis[] }): ReactNode {
  if (state.length + derived.length === 0) return null;
  const row = (axis: DomainAxis, stored: boolean): ReactNode => (
    <li key={`${stored}${axis.name}`} data-axis={stored ? "stored" : "derived"} className={`flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-md border px-2.5 py-1.5 ${stored ? "border-line-strong bg-surface" : "border-dashed border-line-strong"}`}>
      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted">{stored ? "stored" : "derived"}</span>
      <span className="font-mono text-[13px] font-semibold">{axis.name}</span>
      {axis.values.map((v) => <code key={v} className="code">{v}</code>)}
      {axis.values.length === 0 ? <span className="text-xs text-muted">no listed values</span> : null}
    </li>
  );
  return <ul className="space-y-1.5">{[...state.map((a) => row(a, true)), ...derived.map((a) => row(a, false))]}</ul>;
}

const STATE_WORDS: Record<DomainSource["state"], string> = {
  found: "found",
  moved: "moved in the file",
  missing: "no longer in the code",
  unread: "cannot be read",
  unchecked: "not compared",
};

/** Cited code as a short list: file, lines and how the citation compares with the file now. */
export function SourceList({ sources }: { sources: readonly DomainSource[] }): ReactNode {
  if (sources.length === 0) return null;
  return (
    <ul className="space-y-0.5 text-[13px]">
      {sources.map((s, i) => (
        <li key={i} className="flex flex-wrap items-baseline gap-x-2" data-source-state={s.state}>
          <span className="font-mono [overflow-wrap:anywhere]">{s.path}</span>
          <span className="text-muted">{s.endLine > s.startLine ? `lines ${s.startLine} to ${s.endLine}` : `line ${s.startLine}`}</span>
          {s.state !== "found" ? (
            <span className={`inline-flex items-center gap-1 text-xs ${s.state === "missing" ? "font-semibold text-error" : "text-muted"}`}>
              {s.state === "missing" ? <Icon name="error" className="size-3.5" /> : null}
              {STATE_WORDS[s.state]}
              {s.state === "moved" && s.now ? `, now lines ${s.now[0]} to ${s.now[1]}` : ""}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }): ReactNode {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
      <dt className="text-muted">{term}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function ConceptCard({ concept }: { concept: Domain["concepts"][number] }): ReactNode {
  const href = formatRoute(conceptRoute(concept.slug));
  return (
    <article data-concept={concept.slug} aria-labelledby={`concept-${concept.slug}`} className="rounded-lg border border-line bg-surface px-4 py-3">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h4 id={`concept-${concept.slug}`} className="text-[17px] font-semibold tracking-tight">
          <a className="no-underline hover:underline" href={href}>{concept.name}</a>
        </h4>
        <span className="rounded border border-line-strong px-1.5 py-px text-xs text-muted">{concept.kind}</span>
        <span className="font-mono text-xs text-faint">{concept.slug}</span>
        {concept.stale ? (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-error" title="A cited file or quote is gone">
            <Icon name="error" className="size-3.5" />
            citation out of date
          </span>
        ) : null}
      </header>
      {concept.summary ? <p className="mt-1.5 text-[15px] leading-relaxed [overflow-wrap:anywhere]">{concept.summary}</p> : null}
      <dl className="mt-2 space-y-1">
        {concept.identity ? <Fact term="Identity">{concept.identity}</Fact> : null}
        {concept.relations.length > 0 ? (
          <Fact term="Relations">
            <span className="flex flex-wrap gap-x-3 gap-y-0.5">
              {concept.relations.map((r) => (
                <span key={r.name} title={r.summary ?? undefined}>
                  <span className="font-mono text-[13px]">{r.name}</span> → <a className="ref" href={formatRoute(conceptRoute(r.to.slug))}>{r.to.name}</a>{" "}
                  <span className="text-xs text-muted">({r.cardinality})</span>
                </span>
              ))}
            </span>
          </Fact>
        ) : null}
      </dl>
      {concept.state.length + concept.derived.length > 0 ? <div className="mt-2.5"><Axes state={concept.state} derived={concept.derived} /></div> : null}
      {concept.sources.length > 0 ? (
        <div className="mt-2.5">
          <p className="mb-0.5 text-[11px] font-semibold uppercase tracking-wider text-faint">Cited code</p>
          <SourceList sources={concept.sources} />
        </div>
      ) : null}
      <p className="mt-2.5 flex flex-wrap gap-x-3 text-xs text-muted">
        <a className="ref" href={href}>Open {concept.name}</a>
        <span>{plural(concept.invariants.length, "invariant")}</span>
        <span>{plural(concept.transitions.length, "transition")}</span>
        <span>mentioned in {plural(concept.mentionedIn.length, "other rule")}</span>
      </p>
    </article>
  );
}

/**
 * The model itself, drawn: its diagnostics, the concepts as cards, the
 * actors, the invariants and who can cause what. World shows it under its
 * heading, and the domain document shows it in place of its YAML, without
 * the diagnostics, which that document lists itself.
 */
export function WorldBody({ domain, notes = true }: { domain: Domain; notes?: boolean }): ReactNode {
  const document = domain.document;
  if (document === null) return null;
  return (
    <>
      {notes && domain.diagnostics.length + domain.notes.length > 0 ? (
        <div className="mt-4 space-y-1.5 rounded-lg border border-line bg-surface p-3">
          {domain.diagnostics.map((d, i) => <DiagnosticLine key={i} diagnostic={d} href={formatRoute(targetRoute(false, document.docKey, null))} />)}
          {domain.notes.map((n, i) => <p key={i} className="text-sm text-muted">{n}</p>)}
        </div>
      ) : null}

      <section aria-label="Concepts">
        <SectionHeading count={`${domain.concepts.length}`}>Concepts</SectionHeading>
        {domain.concepts.length > 0 ? (
          <div className="space-y-2.5">{domain.concepts.map((c) => <ConceptCard key={c.slug} concept={c} />)}</div>
        ) : (
          <p className="text-sm text-muted">The model names no concepts.</p>
        )}
      </section>

      <section aria-label="Actors">
        <SectionHeading count={`${domain.actors.length}`}>Actors</SectionHeading>
        {domain.actors.length > 0 ? (
          <ul className="space-y-1.5">
            {domain.actors.map((a) => (
              <li key={a.slug} data-actor={a.slug} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-lg border border-line bg-surface px-4 py-2.5 text-sm">
                <a className="ref text-[15px] font-semibold" href={formatRoute(conceptRoute(a.slug))}>{a.name}</a>
                <span className="font-mono text-xs text-faint">{a.slug}</span>
                {a.summary ? <span className="min-w-0 basis-full leading-relaxed [overflow-wrap:anywhere]">{a.summary}</span> : null}
                <span className="text-xs text-muted">can cause {plural(a.transitions.length, "transition")}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">The model names no actors.</p>
        )}
      </section>

      <section aria-label="Invariants">
        <SectionHeading count={`${domain.invariants.length}`}>Invariants</SectionHeading>
        <p className="mb-3 text-sm text-muted">Rules the concepts name as always holding. Each is shown as it stands in the document that owns it.</p>
        {domain.invariants.length > 0 ? (
          <ul className="space-y-2.5">
            {domain.invariants.map((p) => {
              const ref = p.inForce === null ? undefined : domain.rules[p.inForce];
              return (
                <li key={p.address} data-invariant={p.address}>
                  <p className="mb-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider">Invariant of</span>
                    {p.concepts.map((c) => <a key={c.slug} className="ref" href={formatRoute(conceptRoute(c.slug))}>{c.name}</a>)}
                    {p.state === "superseded" ? <span>the model writes {p.address}, which was reworded</span> : null}
                  </p>
                  {ref ? <RefCard rule={ref} combined={false} /> : <p className="rounded-lg border border-dashed border-line-strong px-4 py-2.5 text-sm"><PointerLink pointer={p} domain={domain} /> <span className="text-muted">names no rule in force.</span></p>}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-muted">No concept names an invariant.</p>
        )}
      </section>

      <section aria-label="Who can cause what">
        <SectionHeading count={`${domain.matrix.actors.length} × ${domain.transitions.length}`}>Who can cause what</SectionHeading>
        <p className="mb-3 text-sm text-muted">Each transition of the model with the actors it names. A transition without a starting or an ending state is listed here like any other.</p>
        <AuthorityMatrix domain={domain} />
      </section>
    </>
  );
}

/**
 * The World view (ONT-01): the project's concepts with their identity, stored
 * and derived state, relations and cited code, its actors, the invariant
 * rules the model names, and who can cause which transition. All of it is the
 * `Model` YAML of the domain document as it was read; nothing is inferred.
 *
 * `action` is the place of the button that builds or refreshes the model
 * (ONT-04): it is shown in the heading, and in the empty state when the
 * project has no model yet.
 */
export function WorldView({ domain, action = null }: { domain: Domain; action?: ReactNode }): ReactNode {
  const heading = <h2 className="text-[26px] font-semibold leading-tight tracking-tight">World</h2>;
  if (domain.document === null || !domain.readable) {
    const none = domain.document === null;
    return (
      <div data-world="empty">
        {heading}
        <div className="mt-5 rounded-lg border border-dashed border-line-strong px-5 py-6 text-sm leading-relaxed">
          <p className="font-semibold text-ink">{none ? "This project has no domain model yet." : `The model in ${domain.document!.id ?? domain.document!.path} cannot be read.`}</p>
          <p className="mt-1.5 text-muted">
            {none
              ? "A domain model names the concepts the specification is written in, their states, the actors, and the transitions between states, in one document of kind domain. Agents write and maintain it; the rules stay in the documents that own them. Documents and rules read exactly as before without one."
              : "Its Model section has errors, listed below. Until they are corrected nothing is drawn here; documents and rules read as before."}
          </p>
          {!none ? (
            <p className="mt-2"><a className="ref" href={formatRoute(targetRoute(false, domain.document!.docKey, null))}>Open {domain.document!.title}</a></p>
          ) : null}
          {/* The button that builds the model goes here (ONT-04). */}
          <div className="mt-4" data-domain-action="">{action}</div>
        </div>
        {domain.diagnostics.length > 0 ? (
          <div className="mt-4 space-y-1.5 rounded-lg border border-line bg-surface p-3">
            {domain.diagnostics.map((d, i) => <DiagnosticLine key={i} diagnostic={d} href={d.docKey !== null ? formatRoute(targetRoute(false, d.docKey, null)) : null} />)}
          </div>
        ) : null}
      </div>
    );
  }
  const { document } = domain;
  return (
    <div data-world="">
      <header className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          {heading}
          <p className="mt-1 text-sm leading-relaxed text-muted">
            The words this specification is written in, drawn from the model in{" "}
            <a className="ref" href={formatRoute(targetRoute(false, document.docKey, null))} title={document.path}>{document.id ?? document.title}</a>
            : {plural(domain.concepts.length, "concept")}, {plural(domain.actors.length, "actor")} and {plural(domain.transitions.length, "transition")}. Agents maintain it and it is checked mechanically; the rules it points to stay in their own documents.
          </p>
        </div>
        {/* The button that refreshes the model goes here (ONT-04). */}
        <div data-domain-action="">{action}</div>
      </header>

      <WorldBody domain={domain} />
    </div>
  );
}
