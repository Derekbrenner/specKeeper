import type { ReactNode } from "react";
import type { Domain, DomainLifecycle, DomainSource, DomainTransition } from "../../../server/shared/model.ts";
import { CodeLines } from "../components/Evidence.tsx";
import { Icon } from "../components/Icons.tsx";
import { RefCard } from "../components/RuleCard.tsx";
import { WORLD, conceptRoute, formatRoute, targetRoute } from "../router.ts";
import { transitionStates } from "./AuthorityMatrix.tsx";
import { SectionHeading } from "./DocumentView.tsx";
import { Axes, PointerLink, SourceList } from "./WorldView.tsx";

function Disputed(): ReactNode {
  return (
    <span data-disputed="" className="inline-flex items-center gap-1 text-xs font-semibold text-disputed" title="A rule this transition names is disputed: the code contradicts it">
      <Icon name="alert" className="size-3.5" />
      disputed rule
    </span>
  );
}

/**
 * The lifecycle of one stored state axis (ONT-02), drawn from the model's
 * transitions and nothing else. The states stand in the order the axis
 * declares them; between two neighbours an arrow is drawn when a transition
 * leads from one to the other. Every arrow is also listed beneath with its
 * transition, so one that skips a state or leads back is not lost. A
 * transition with a disputed rule is marked with an icon and the words.
 */
function Lifecycle({ lifecycle, transitions }: { lifecycle: DomainLifecycle; transitions: ReadonlyMap<string, DomainTransition> }): ReactNode {
  const { states, arrows } = lifecycle;
  const between = (a: string, b: string): { glyph: string; words: string; disputed: boolean } | null => {
    const forward = arrows.filter((x) => x.from === a && x.to === b);
    const back = arrows.filter((x) => x.from === b && x.to === a);
    if (forward.length + back.length === 0) return null;
    const disputed = [...forward, ...back].some((x) => x.disputed);
    if (forward.length > 0 && back.length > 0) return { glyph: "⇄", words: "leads to and back from", disputed };
    return forward.length > 0 ? { glyph: "→", words: "leads to", disputed } : { glyph: "←", words: "is reached from", disputed };
  };
  return (
    <figure data-lifecycle={lifecycle.axis} className="rounded-lg border border-line bg-surface px-4 py-3">
      <figcaption className="mb-2 flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted">stored</span>
        <span className="font-mono text-[13px] font-semibold">{lifecycle.axis}</span>
      </figcaption>
      <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-2" aria-label={`States of ${lifecycle.axis}, in the order the model declares them`}>
        {states.map((s, i) => {
          const next = states[i + 1];
          const link = next ? between(s.value, next.value) : null;
          return (
            <li key={s.value} className="flex items-center gap-x-1.5">
              <span data-state={s.value} className={`rounded-md border px-2.5 py-1 font-mono text-[13px] ${s.initial ? "border-ink font-semibold" : "border-line-strong"}`}>
                {s.value}
                {s.initial ? <span className="ml-1.5 font-sans text-[10.5px] font-normal uppercase tracking-wider text-muted">start</span> : null}
              </span>
              {next ? (
                link ? (
                  <span data-arrow="" className={`inline-flex items-center gap-0.5 px-0.5 text-base ${link.disputed ? "font-bold text-disputed" : "text-ink"}`}>
                    <span aria-hidden="true">{link.glyph}</span>
                    {link.disputed ? <Icon name="alert" className="size-3.5" /> : null}
                    <span className="sr-only">{link.words}{link.disputed ? " (a rule of this transition is disputed)" : ""}</span>
                  </span>
                ) : (
                  <span aria-hidden="true" className="px-1 text-faint">·</span>
                )
              ) : null}
            </li>
          );
        })}
      </ol>
      {arrows.length > 0 ? (
        <ul className="mt-3 space-y-1 border-t border-line pt-2 text-sm">
          {arrows.map((a, i) => {
            const t = transitions.get(a.transition);
            return (
              <li key={i} data-arrow-row={a.transition} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="font-mono text-[13px]">{a.from} → {a.to}</span>
                <span className="font-mono text-[13px] font-semibold">{a.transition}</span>
                {t && t.actors.length > 0 ? <span className="text-xs text-muted">by {t.actors.map((x) => x.name).join(", ")}</span> : null}
                {a.disputed ? <Disputed /> : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-muted">No transition of the model leads from one of these states to another.</p>
      )}
    </figure>
  );
}

/** One transition with everything the model says of it. */
function TransitionFacts({ transition: t, domain }: { transition: DomainTransition; domain: Domain }): ReactNode {
  return (
    <li data-transition={t.slug} className="rounded-lg border border-line bg-surface px-4 py-2.5 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-mono text-[13px] font-semibold">{t.slug}</span>
        <a className="ref" href={formatRoute(conceptRoute(t.concept.slug))}>{t.concept.name}</a>
        <span className="font-mono text-xs text-muted">{transitionStates(t)}</span>
        {!t.drawn ? <span className="text-xs text-muted">listed, not drawn</span> : null}
        {t.disputed ? <Disputed /> : null}
      </p>
      {t.summary ? <p className="mt-1 leading-relaxed [overflow-wrap:anywhere]">{t.summary}</p> : null}
      <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[13px] text-muted">
        {t.actors.length > 0 ? <span>Caused by {t.actors.map((a, i) => <span key={a.slug}>{i > 0 ? ", " : ""}<a className="ref" href={formatRoute(conceptRoute(a.slug))}>{a.name}</a></span>)}</span> : <span>No actor named</span>}
        {t.touches.length > 0 ? <span>Touches {t.touches.map((c, i) => <span key={c.slug}>{i > 0 ? ", " : ""}<a className="ref" href={formatRoute(conceptRoute(c.slug))}>{c.name}</a></span>)}</span> : null}
        {t.check ? <span>Check <code className="code">{t.check}</code></span> : null}
      </p>
      {t.rules.length > 0 ? (
        <p className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13px]">
          <span className="text-muted">Rules</span>
          {t.rules.map((p) => <PointerLink key={p.address} pointer={p} domain={domain} />)}
        </p>
      ) : null}
      {t.sources.length > 0 ? <div className="mt-1.5"><SourceList sources={t.sources} /></div> : null}
    </li>
  );
}

/** A cited range with its lines, the quoted ones marked, or why they cannot be shown. */
function Citation({ source, commit }: { source: DomainSource; commit: string | null }): ReactNode {
  const range = source.endLine > source.startLine ? `lines ${source.startLine} to ${source.endLine}` : `line ${source.startLine}`;
  return (
    <li data-citation={`${source.path}:${source.startLine}-${source.endLine}`}>
      <SourceList sources={[source]} />
      {source.excerpt ? (
        <div className="mt-1">
          <CodeLines startLine={source.excerpt.startLine} lines={source.excerpt.lines} marked={source.excerpt.quoteLines} label={`${source.path}, ${range}`} />
          <p className="mt-1 text-xs text-faint">
            {source.excerpt.readFrom === "commit" && commit !== null ? <>Read at commit <span className="font-mono">{commit.slice(0, 7)}</span>.</> : "Shown as the file is now."}
            {source.excerpt.truncated ? " Shortened: the cited range is longer than what is shown." : ""}
          </p>
        </div>
      ) : (
        <p className="mt-1 rounded-md border border-dashed border-line-strong px-3 py-2 text-[13px] leading-relaxed text-muted">
          <span className="font-semibold text-ink">Citation unavailable.</span> These lines cannot be read from the cited commit or from the file as it is now.
          {source.quote !== null ? <> Recorded quote: <span className="font-mono text-ink [overflow-wrap:anywhere]">{source.quote}</span></> : null}
        </p>
      )}
    </li>
  );
}

function RuleGroup({ title, lead, addresses, domain, empty }: { title: string; lead: string; addresses: readonly string[]; domain: Domain; empty: string }): ReactNode {
  const refs = addresses.flatMap((a) => domain.rules[a] ?? []);
  return (
    <section data-rule-group={title} aria-label={title}>
      <SectionHeading count={`${refs.length}`}>{title}</SectionHeading>
      <p className="mb-3 text-sm text-muted">{lead}</p>
      {refs.length > 0 ? <div className="space-y-2">{refs.map((r) => <RefCard key={`${r.docKey}#${r.ruleKey}`} rule={r} combined={false} />)}</div> : <p className="text-sm text-muted">{empty}</p>}
    </section>
  );
}

/**
 * The page of one concept or actor (ONT-02): its definition, aliases and
 * cited code, the lifecycle of each stored state axis, and the rules tied to
 * it in the documents that own them, in three groups: Invariants, then
 * Transitions, then the other rules that mention it.
 */
export function ConceptView({ domain, slug }: { domain: Domain; slug: string }): ReactNode {
  const concept = domain.concepts.find((c) => c.slug === slug);
  const actor = concept ? undefined : domain.actors.find((a) => a.slug === slug);
  const entry = concept ?? actor;
  const back = <p className="text-sm"><a className="ref" href={formatRoute(WORLD)}>World</a></p>;
  if (!entry) {
    return (
      <div data-concept-page="missing">
        {back}
        <p className="py-10 text-center text-sm text-muted">
          {domain.document === null ? "This project has no domain model yet." : <>The model has no concept or actor <span className="font-mono">{slug}</span>. It may have been renamed or removed.</>}
        </p>
      </div>
    );
  }
  const bySlug = new Map(domain.transitions.map((t) => [t.slug, t]));
  const pick = (slugs: readonly string[]): DomainTransition[] => slugs.flatMap((s) => bySlug.get(s) ?? []);
  const transitions = concept ? pick([...concept.transitions, ...concept.touchedBy]) : pick(actor!.transitions);
  const invariantPointers = concept?.invariants ?? [];
  const document = domain.document!;
  return (
    <article data-concept-page={entry.slug} aria-labelledby="concept-title">
      {back}
      <header className="mt-2">
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
          <span className="font-semibold uppercase tracking-wider">{entry.type}</span>
          {concept ? <span className="rounded border border-line-strong px-1.5 py-px">{concept.kind}</span> : null}
          {concept?.stale ? (
            <span className="inline-flex items-center gap-1 font-semibold text-error" title="A cited file or quote is gone">
              <Icon name="error" className="size-3.5" />
              citation out of date
            </span>
          ) : null}
        </p>
        <h2 id="concept-title" className="mt-1 text-[26px] font-semibold leading-tight tracking-tight">{entry.name}</h2>
        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[13px] text-muted">
          <span className="font-semibold text-ink">{entry.slug}</span>
          <a className="ref" href={formatRoute(targetRoute(false, document.docKey, null))}>{document.path}:{entry.line}</a>
        </p>
        {entry.aliases.length > 0 ? (
          <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm" data-aliases="">
            <span className="text-muted">Also called</span>
            {entry.aliases.map((a) => <span key={a} className="rounded border border-line px-1.5 py-px">{a}</span>)}
          </p>
        ) : null}
      </header>

      <section className="mt-5 rounded-lg border border-line bg-surface px-4 py-3" aria-label="Definition">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-faint">Definition</h3>
        {entry.summary ? <p className="mt-1 text-[17px] leading-relaxed [overflow-wrap:anywhere]">{entry.summary}</p> : <p className="mt-1 text-sm text-muted">The model gives no definition.</p>}
        {concept?.identity ? <p className="mt-2 text-sm leading-relaxed"><span className="text-muted">Identity</span> {concept.identity}</p> : null}
      </section>

      {concept && concept.state.length + concept.derived.length > 0 ? (
        <section aria-label="State">
          <SectionHeading>State</SectionHeading>
          <Axes state={concept.state} derived={concept.derived} />
        </section>
      ) : null}

      {concept && concept.relations.length + concept.relatedFrom.length > 0 ? (
        <section aria-label="Relations">
          <SectionHeading>Relations</SectionHeading>
          <ul className="space-y-1 text-sm">
            {concept.relations.map((r) => (
              <li key={`to-${r.name}`} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-mono text-[13px]">{r.name}</span>
                <span aria-hidden="true">→</span><span className="sr-only">leads to</span>
                <a className="ref" href={formatRoute(conceptRoute(r.to.slug))}>{r.to.name}</a>
                <span className="text-xs text-muted">({r.cardinality})</span>
                {r.summary ? <span className="text-muted">{r.summary}</span> : null}
              </li>
            ))}
            {concept.relatedFrom.map((r) => (
              <li key={`from-${r.slug}-${r.relation}`} className="flex flex-wrap items-baseline gap-x-2">
                <a className="ref" href={formatRoute(conceptRoute(r.slug))}>{r.name}</a>
                <span className="font-mono text-[13px]">{r.relation}</span>
                <span aria-hidden="true">→</span><span className="sr-only">leads to</span>
                <span>{concept.name}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {concept ? (
        <section aria-label="Lifecycle">
          <SectionHeading count={`${concept.lifecycles.length}`}>Lifecycle</SectionHeading>
          {concept.lifecycles.length > 0 ? (
            <div className="space-y-2.5">{concept.lifecycles.map((l) => <Lifecycle key={l.axis} lifecycle={l} transitions={bySlug} />)}</div>
          ) : (
            <p className="text-sm text-muted">The model stores no state for {concept.name}.</p>
          )}
          {concept.listed.length > 0 ? (
            <div className="mt-3" data-listed-transitions="">
              <p className="mb-1.5 text-sm text-muted">Listed, not drawn: the model gives these no state axis, starting state or ending state.</p>
              <ul className="space-y-1.5">{pick(concept.listed).map((t) => <TransitionFacts key={t.slug} transition={t} domain={domain} />)}</ul>
            </div>
          ) : null}
        </section>
      ) : null}

      {concept ? (
        <section aria-label="Code citations">
          <SectionHeading count={`${concept.sources.length}`}>Code citations</SectionHeading>
          {concept.sources.length > 0 ? <ul className="space-y-3">{concept.sources.map((s, i) => <Citation key={i} source={s} commit={concept.commit} />)}</ul> : <p className="text-sm text-muted">No code is cited for {concept.name}.</p>}
        </section>
      ) : null}

      {concept ? (
        <section data-rule-group="Invariants" aria-label="Invariants">
          <SectionHeading count={`${invariantPointers.length}`}>Invariants</SectionHeading>
          <p className="mb-3 text-sm text-muted">Rules the model names as always holding for {concept.name}, each in the document that owns it.</p>
          {invariantPointers.length > 0 ? (
            <div className="space-y-2">
              {invariantPointers.map((p) => {
                const ref = p.inForce === null ? undefined : domain.rules[p.inForce];
                return ref ? <RefCard key={p.address} rule={ref} combined={false} /> : <p key={p.address} className="rounded-lg border border-dashed border-line-strong px-4 py-2.5 text-sm"><PointerLink pointer={p} domain={domain} /> <span className="text-muted">names no rule in force.</span></p>;
              })}
            </div>
          ) : (
            <p className="text-sm text-muted">The model names no invariant for {concept.name}.</p>
          )}
        </section>
      ) : null}

      <section data-rule-group="Transitions" aria-label="Transitions">
        <SectionHeading count={`${transitions.length}`}>Transitions</SectionHeading>
        <p className="mb-3 text-sm text-muted">{concept ? `The transitions that change or touch ${concept.name}, and the rules that govern them.` : `The transitions ${entry.name} can cause, and the rules that govern them.`}</p>
        {transitions.length > 0 ? <ul className="mb-3 space-y-1.5">{transitions.map((t) => <TransitionFacts key={t.slug} transition={t} domain={domain} />)}</ul> : <p className="text-sm text-muted">The model names none.</p>}
        <div className="space-y-2">{entry.transitionRules.flatMap((a) => domain.rules[a] ?? []).map((r) => <RefCard key={`${r.docKey}#${r.ruleKey}`} rule={r} combined={false} />)}</div>
      </section>

      <RuleGroup
        title="Mentioning Rules"
        lead={`Other rules whose text or examples name ${entry.name}${entry.aliases.length > 0 ? " or one of its aliases" : ""}.`}
        addresses={entry.mentionedIn}
        domain={domain}
        empty={`No other rule mentions ${entry.name}.`}
      />
    </article>
  );
}
