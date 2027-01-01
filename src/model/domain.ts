/**
 * The question that asks for the project's domain model (ONT-02), and the
 * mechanical checks of its answer. The model proposes concepts, actors and
 * transitions; a program decides what of that is written. Nothing here waits
 * for a person: an entry has no label and no approval.
 *
 * One request type serves two callers, which differ only in what they put
 * into `DomainInput`:
 *
 * - An import of mapped features (`speckeeper document`) gives the rules it
 *   has written, with the lines each cites, as `documents`, and what the
 *   reading requests found about types, states and transitions as `findings`.
 *   No source file is sent a second time: every quote in the request is one
 *   an earlier answer cited and a program checked.
 * - `speckeeper domain` (slice 6) gives the rules of the specification there
 *   is with their cited lines as `documents`, no `findings`, and the Model as
 *   written in `existing`, so that a refresh keeps its slugs.
 *
 * Either way: `model.prepare(domainRequest, input)`, the outbound preview,
 * `sendInRun`, then `verifyDomain(answer.response, checksFor(input, current))`
 * and `recordDomain` with what it kept. `verifyDomain` drops and names every
 * pointer to a rule that is not there, every quote that is not in the
 * material and every reference to a state, concept or actor nobody declared;
 * the rest goes ahead.
 *
 * `sync` and `audit` ask for the same entries inside their own answers
 * (`DomainResponseSchema` as a field) and check them with `verifyDomain` too:
 * sync against the files after the change (`citesInFiles`), the audit against
 * the cited lines it sent.
 */
import { PROPERTY_NAME_PATTERN, SLUG_PATTERN, aliasDrift, findMentions, isFormOf, vocabularyKey } from "../documents/index.ts";
import type { CARDINALITIES, CONCEPT_KINDS, DomainModel, Vocabulary } from "../documents/index.ts";
import type { SourceReference } from "../evidence/index.ts";
import type { OutboundItem, SourceMap } from "./outbound.ts";
import { DATA_RULES, KIND_GUIDE, MODEL_GUIDE, part, tagger } from "./prompts.ts";
import type { RequestType } from "./provider.ts";
import { DomainResponseSchema } from "./schema.ts";
import type { DomainResponse, ProposedEvidence } from "./schema.ts";
import { checkEvidence, findQuote } from "./verify.ts";

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

/** A rule in force with the lines it cites, as the evidence file has them. */
export interface DomainRule {
  /** `document#ID`. */
  readonly address: string;
  readonly text: string;
  /** Checked citations with their quotes. One without a quote shows the model nothing and is not sent. */
  readonly cites: readonly SourceReference[];
}

export interface DomainDocument {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly rules: readonly DomainRule[];
}

/** What a reading request of an import found about a type, a state or a transition, with citations that were checked. */
export interface DomainFinding {
  readonly statement: string;
  readonly cites: readonly SourceReference[];
}

/**
 * What a domain request is made from. An import fills `documents` and
 * `findings`; `speckeeper domain` fills `documents` only. A caller with
 * another kind of checked material adds a field here and a line in `render`:
 * the answer and its checks stay as they are.
 */
export interface DomainInput {
  /** The documents whose rules the Model may point to, each rule with its cited lines. */
  readonly documents: readonly DomainDocument[];
  /** Empty when no code was read for this request. */
  readonly findings: readonly DomainFinding[];
  /** The YAML of the Model there is, exactly as written; null when the project has none. */
  readonly existing: string | null;
}

const SYSTEM = `You describe the domain of an application for SpecKeeper, a tool that keeps a written specification true to a project's code. You answer once, with structured output only. You have no other tools and need none.

${DATA_RULES}

The domain model is the application's vocabulary. It holds no requirement of its own: every requirement stays a rule in the document that owns it, and the model points to it by its address.
- A concept is a kind of thing the application keeps or passes around. kind entity: it has an identity and a life of its own, such as an order. kind value: it is told apart only by what it holds, such as an amount of money.
- An actor is who or what causes changes from outside the model: a kind of user, another program, a timer.
- A transition is a change of one concept along one of its state axes, from one or more values to another, caused by actors or by concepts that themselves act.

Write it like this:
- Give the concepts a person would use to explain the application, not every type in the code. A helper, a container or a parameter object is none.
- slug: a lower-case key, such as trust-label. name: the one name rule text should use for it. Take the word most of the given rules use. aliases: other names the rules or the code use for exactly the same thing. A rule that uses an alias is reworded to say the name, so an alias must be right in every sentence where the name is. A kind, a part, a state or an example of the concept is never an alias: with a concept block, "rock" and "gravel" are kinds of block, not other names for it. A kind that can change belongs in a state axis; one that is fixed belongs in the summary or is a concept of its own.
- Keys have a fixed form. A slug, and every reference to one, is lower-case letters, digits, '-' and '_', starting with a letter. The name of a state axis, a derived property or a relation is one word of letters, digits, '-' and '_', starting with a letter, never a phrase with spaces. Write a state value as one short lower-case word where you can, and spell it the same under state and in a transition's from and to. For example: slug stair-bomb, axis fuse_state with the values ticking and exploded, relation placed_by to player; not "Stair bomb", "fuse state" or "is placed by".
- state: what the code stores, one entry per axis with the values it can hold, the first being the one an instance starts in. derived: what the code works out from other data and does not store. When you cannot tell which it is, leave it out.
${MODEL_GUIDE.map((line) => `- ${line}`).join("\n")}
- invariants and a transition's rules hold addresses of the given rules; a transition's rules say when it may happen or what it does. Copy an address exactly as given. Never move, repeat or reword a rule, and never invent an address.
- A transition names an axis its concept declares and values that axis declares.
- evidence: the code that defines a concept, such as its type, schema or table, or that carries out a transition. path and lines exactly as given on a "Code" line of the material, quote copied character for character from the text after it, preferably the line that declares the name.
- Write nothing the material does not show.

A program checks every entry. A pointer to a rule that is not given, a quote that is not in the material and a state nobody declared are dropped and reported; the rest is written at once, without anybody approving it.`;

const citeLines = (cites: readonly SourceReference[]): string[] => cites.flatMap((c) => (c.quote === undefined ? [] : [`Code ${c.path}:${c.lines[0]}-${c.lines[1]}: ${c.quote}`]));
const ruleBody = (r: DomainRule): string => [r.text, ...citeLines(r.cites)].join("\n");
const findingBody = (f: DomainFinding): string => [f.statement, ...citeLines(f.cites)].join("\n");

/** The project's domain model, from rules and findings whose citations were checked (ONT-02). */
export const domainRequest: RequestType<DomainInput, DomainResponse> = {
  name: "domain",
  schema: DomainResponseSchema,
  items: (input): OutboundItem[] => [
    ...input.documents.filter((d) => d.rules.length > 0).map((d) => part(`rules of ${d.id} with the lines they cite`, d.rules.map(ruleBody).join("\n"))),
    ...(input.findings.length > 0 ? [part("what was found about the domain, with the lines cited", input.findings.map(findingBody).join("\n"))] : []),
    ...(input.existing === null ? [] : [part("the domain model there is", input.existing)]),
  ],
  render: (input, nonce) => {
    const tag = tagger(nonce);
    return {
      system: SYSTEM,
      prompt: [
        `MARK is ${nonce}.`,
        "",
        "Task: describe the domain of the project as a model of its concepts, actors and transitions, from the material below.",
        "",
        `- The model is written to the project's one document of kind domain: ${KIND_GUIDE.domain}.`,
        "- The rules of the specification are given as rule, each with its address and the code it cites. They are what invariants and a transition's rules may point to.",
        ...(input.findings.length > 0 ? ["- What was found in the code about types, states and changes of state is given as domain-finding, with the code it cites."] : []),
        ...(input.existing === null
          ? []
          : ["- The model the project has is given as domain-model. Keep its slugs and names. Give an entry again only to add to it or to correct it; an entry you leave out stays as it is."]),
        "",
        ...(input.existing === null ? [] : [tag("domain-model", {}, input.existing)]),
        ...input.documents.flatMap((d) => d.rules.map((r) => tag("rule", { address: r.address, document: d.title, kind: d.kind }, ruleBody(r)))),
        ...input.findings.map((f, i) => tag("domain-finding", { number: String(i + 1) }, findingBody(f))),
        "",
        "End of the material. Answer the task stated before it.",
      ].join("\n"),
    };
  },
};

// ---------------------------------------------------------------------------
// Checking the answer
// ---------------------------------------------------------------------------

/** What an answer is held against. */
export interface DomainChecks {
  /** Addresses of the rules in force a pointer may name. */
  readonly addresses: ReadonlySet<string>;
  /** Why a pointer to any other address is dropped. Default: no rule in force has that address. */
  readonly notAmong?: string | undefined;
  /** The Model the project has, for what an entry may refer to and what it keeps; null when there is none. */
  readonly current: DomainModel | null;
  /** One citation checked against what the request carried: the reference to record, or why there is none. */
  readonly cite: (evidence: ProposedEvidence) => SourceReference | string;
}

/** A citation holds when the material has a checked one of that file whose quote contains it. The lines recorded are the material's. */
export function citesInMaterial(cites: readonly SourceReference[]): DomainChecks["cite"] {
  return (e) => {
    const same = cites.filter((c) => c.path === e.path && c.quote !== undefined);
    if (same.length === 0) return `${e.path} is not among the code the material cites`;
    for (const c of same) {
      const found = findQuote(c.quote!, e.quote);
      if (found !== null) return { path: c.path, lines: [c.lines[0], c.lines[1]], quote: found };
    }
    return `the quote is not in the lines of ${e.path} the material cites`;
  };
}

/** The lines of a file a quote is at, the place nearest to line `near` when there are several; null when the file does not have it. */
export function quoteLines(content: string, quote: string, near: number): [number, number] | null {
  const text = content.replace(/\r\n?/g, "\n");
  const found = findQuote(text, quote);
  if (found === null) return null;
  const more = found.split("\n").length - 1;
  let best: number | null = null;
  let line = 1;
  let from = 0;
  for (let at = text.indexOf(found); at >= 0; at = text.indexOf(found, at + 1)) {
    line += text.slice(from, at).split("\n").length - 1;
    from = at;
    if (best === null || Math.abs(line - near) < Math.abs(best - near)) best = line;
  }
  return best === null ? null : [best, best + more];
}

/** A citation holds when the files of the request have the quote, as for a rule (NEW-04). Lines that do not have it are put right: the quote decides. */
export function citesInFiles(sources: SourceMap): DomainChecks["cite"] {
  return (e) => {
    const checked = checkEvidence(sources, e);
    if (!("code" in checked)) return checked;
    const file = sources.get(e.path);
    const lines = file?.ok ? quoteLines(file.item.text, e.quote, e.lines[0]) : null;
    const again = lines === null ? checked : checkEvidence(sources, { ...e, lines });
    return "code" in again ? checked.reason : again;
  };
}

/** The checks for an answer to `domainRequest`: pointers may name the rules sent, quotes must be in the lines sent. */
export function checksFor(input: DomainInput, current: DomainModel | null): DomainChecks {
  const rules = input.documents.flatMap((d) => d.rules);
  return { addresses: new Set(rules.map((r) => r.address)), current, cite: citesInMaterial([...rules.flatMap((r) => r.cites), ...input.findings.flatMap((f) => f.cites)]) };
}

type Axes = Record<string, string[]>;
/** A concept as `recordDomain` takes it. Lists are whole: what the Model had is in them already. */
export interface KeptConcept {
  readonly slug: string;
  readonly kind: (typeof CONCEPT_KINDS)[number];
  readonly name?: string;
  readonly aliases?: string[];
  readonly identity?: string;
  readonly summary?: string;
  readonly state?: Axes;
  readonly derived?: Axes;
  readonly relations?: Record<string, { to: string; cardinality?: (typeof CARDINALITIES)[number] }>;
  readonly invariants?: string[];
  readonly sources?: { path: string; lines: [number, number]; quote: string }[];
}
export interface KeptActor {
  readonly slug: string;
  readonly name?: string;
  readonly aliases?: string[];
  readonly summary?: string;
}
export interface KeptTransition {
  readonly slug: string;
  readonly concept: string;
  readonly axis?: string;
  readonly from?: string[];
  readonly to?: string;
  readonly actors?: string[];
  readonly touches?: string[];
  readonly rules?: string[];
  readonly check?: string;
  readonly summary?: string;
  readonly sources?: { path: string; lines: [number, number]; quote: string }[];
}

/** Something the model proposed that is not written, and why. `what` names the entry and the part of it. */
export interface DroppedDomain {
  readonly what: string;
  readonly reason: string;
}

export interface VerifiedDomain {
  /** In the shape of `recordDomain`'s input; all three may be empty. */
  readonly concepts: KeptConcept[];
  readonly actors: KeptActor[];
  readonly transitions: KeptTransition[];
  /** Entries of the Model the answer says are gone. Whether their code is gone is the caller's to check. */
  readonly removed: { readonly type: "concept" | "actor" | "transition"; readonly slug: string }[];
  readonly dropped: DroppedDomain[];
}

const TERM = /^[^[\]`\r\n]+$/;
const union = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];

const MAX_NAME = 100;
/**
 * The name itself when it is valid, otherwise the valid one a phrase gives:
 * lower case, `_` for spaces and nothing else that does not belong ("is
 * played in" is `is_played_in`). Null when nothing valid is left.
 */
function validName(given: string, pattern: RegExp): string | null {
  if (given.length <= MAX_NAME && pattern.test(given)) return given;
  const name = given.trim().toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_-]/g, "").replace(/_{2,}/g, "_").replace(/^[^a-z]+/, "").slice(0, MAX_NAME).replace(/[_-]+$/, "");
  return pattern.test(name) ? name : null;
}
const badName = (taken: string | null): string => (taken === null ? "its name is not one word of letters, digits, '-' and '_'" : `another is called ${taken} already`);

/**
 * Checks everything an answer proposes for the Model (ONT-02, ONT-05). A
 * pointer to a rule that is not in force, a quote that is not in the
 * material, and a reference to a concept, an actor, an axis or a state value
 * nobody declared is dropped and named in `dropped`. A slug or a name written
 * as a phrase is made into a valid one, and so is what refers to it. A new concept or
 * transition left with nothing checked to stand on is dropped whole; an
 * entry the Model has already is only ever added to. Pure.
 */
export function verifyDomain(response: DomainResponse, checks: DomainChecks): VerifiedDomain {
  const dropped: DroppedDomain[] = [];
  const drop = (what: string, reason: string): void => void dropped.push({ what, reason });
  const current = checks.current;
  const had = {
    concepts: new Map((current?.concepts ?? []).map((c) => [c.slug, c])),
    actors: new Map((current?.actors ?? []).map((a) => [a.slug, a])),
    transitions: new Map((current?.transitions ?? []).map((t) => [t.slug, t])),
  };
  /** The valid name of each item, one item per name. One written as a valid name goes before one whose name had to be made, wherever it stands. */
  const byName = <T>(pattern: RegExp, items: readonly T[], of: (item: T) => string, refuse: (item: T, taken: string | null) => void): [string, T][] => {
    const written = new Set(items.map(of).filter((n) => validName(n, pattern) === n));
    const taken = new Set<string>();
    return items.flatMap((item): [string, T][] => {
      const name = validName(of(item), pattern);
      if (name === null || taken.has(name) || (name !== of(item) && written.has(name))) return refuse(item, name), [];
      taken.add(name);
      return [[name, item]];
    });
  };
  const firstOf = <E extends { readonly slug: string }>(type: string, entries: readonly E[]): E[] =>
    byName(SLUG_PATTERN, entries, (e) => e.slug, (e, taken) =>
      drop(`${type} ${e.slug}`, taken === null ? "its slug is not a lower-case key of letters, digits, '-' and '_'" : taken === e.slug ? "the answer gives it twice; the first was used" : `the answer has a ${type} ${taken} already`),
    ).map(([slug, e]) => ({ ...e, slug }));
  /** What an entry is referred to by, written as its slug is. */
  const ref = (slug: string): string => validName(slug, SLUG_PATTERN) ?? slug;

  const proposedConcepts = firstOf("concept", response.concepts);
  // A concept that acts is named under a transition's actors by its slug; declared again as an actor it would be two entries of one name (ONT-07).
  const conceptNamed = new Set([...had.concepts.keys(), ...proposedConcepts.map((c) => c.slug)]);
  const proposedActors = firstOf("actor", response.actors).filter((a) => !conceptNamed.has(a.slug) || had.actors.has(a.slug) || (drop(`actor ${a.slug}`, `${a.slug} is a concept; a transition names it under actors by that slug`), false));
  const pointers = (what: string, given: readonly string[] | undefined, hadPointers: readonly string[]): string[] | undefined => {
    const good = (given ?? []).filter((a) => checks.addresses.has(a) || (drop(`${what}, pointer to ${a}`, checks.notAmong ?? "no rule in force has that address"), false));
    return good.length > 0 ? union(hadPointers, good) : undefined;
  };
  const cited = (what: string, given: readonly ProposedEvidence[] | undefined): { path: string; lines: [number, number]; quote: string }[] => {
    const out = new Map<string, { path: string; lines: [number, number]; quote: string }>();
    for (const e of given ?? []) {
      const checked = checks.cite(e);
      if (typeof checked === "string") drop(`${what}, citation of ${e.path}:${e.lines[0]}-${e.lines[1]}`, checked);
      else if (checked.quote !== undefined) out.set(JSON.stringify(checked), { path: checked.path, lines: [checked.lines[0], checked.lines[1]], quote: checked.quote });
    }
    return [...out.values()];
  };
  const axes = (what: string, as: string, given: readonly { name: string; values: string[] }[] | undefined, needsValue: boolean): Axes | undefined => {
    const valued = (given ?? []).filter((a) => !needsValue || a.values.length > 0 || (drop(`${what}, ${as} ${a.name}`, "it names no value"), false));
    const out = byName(PROPERTY_NAME_PATTERN, valued, (a) => a.name, (a, taken) => drop(`${what}, ${as} ${a.name}`, badName(taken))).map(([name, a]): [string, string[]] => [name, [...new Set(a.values)]]);
    return out.length > 0 ? Object.fromEntries(out) : undefined;
  };

  // Concepts first: transitions and relations refer to them.
  const conceptSlugs = new Set([...had.concepts.keys(), ...proposedConcepts.map((c) => c.slug)]);
  const concepts: KeptConcept[] = [];
  for (const c of proposedConcepts) {
    const what = `concept ${c.slug}`;
    const old = had.concepts.get(c.slug);
    const sources = cited(what, c.evidence);
    const invariants = pointers(what, c.invariants, old?.invariants.map((v) => v.value) ?? []);
    if (!old && sources.length === 0 && invariants === undefined) {
      conceptSlugs.delete(c.slug);
      drop(what, (c.evidence ?? []).length + (c.invariants ?? []).length === 0 ? "it cites no code and points to no rule" : "none of its citations and pointers holds");
      continue;
    }
    const state = axes(what, "state axis", c.state, true);
    const derived = axes(what, "derived property", c.derived, false);
    concepts.push({
      slug: c.slug,
      kind: c.kind,
      ...(c.identity ? { identity: c.identity } : {}),
      ...(c.summary ? { summary: c.summary } : {}),
      ...(state ? { state } : {}),
      ...(derived ? { derived } : {}),
      ...(invariants ? { invariants } : {}),
      ...(sources.length > 0 ? { sources } : {}),
    });
  }
  // Names: one entry per word. The Model's own claims come first, then every slug, every name and every alias of the
  // entries that stay, each in the order of the slugs, so that the order of the answer decides nothing.
  const claimed = new Map<string, string>();
  const claim = (term: string, own: string): string => claimed.get(vocabularyKey(term)) ?? (claimed.set(vocabularyKey(term), own), own);
  for (const e of [...(current?.concepts ?? []), ...(current?.actors ?? [])]) for (const t of [e.slug, ...(e.declaredName ? [e.declaredName.value] : []), ...e.aliases.map((a) => a.value)]) claim(t, e.slug);
  const naming = [
    ...concepts.map((kept) => {
      const old = had.concepts.get(kept.slug);
      const values = [...Object.values(kept.state ?? {}), ...Object.values(kept.derived ?? {}), ...[...(old?.state ?? []), ...(old?.derived ?? [])].map((a) => a.values.map((v) => v.value))].flat();
      return { type: "concept", given: proposedConcepts.find((c) => c.slug === kept.slug)!, hadAliases: old?.aliases ?? [], values };
    }),
    ...proposedActors.map((given) => ({ type: "actor", given, hadAliases: had.actors.get(given.slug)?.aliases ?? [], values: [] as string[] })),
  ].sort((a, b) => (a.given.slug < b.given.slug ? -1 : a.given.slug > b.given.slug ? 1 : 0));
  const free = (what: string, own: string, as: string, term: string): boolean => {
    if (!TERM.test(term)) return drop(`${what}, ${as} ${JSON.stringify(term)}`, "a name holds no brackets or backticks"), false;
    const owner = claim(term, own);
    return owner === own || (drop(`${what}, ${as} ${JSON.stringify(term)}`, `${owner} is called that already`), false);
  };
  const names = new Map<string, { name?: string; aliases?: string[] }>();
  for (const { given } of naming) claim(given.slug, given.slug);
  for (const { type, given } of naming) {
    const what = `${type} ${given.slug}`;
    names.set(what, given.name != null && free(what, given.slug, "name", given.name) ? { name: given.name } : {});
  }
  for (const { type, given, hadAliases, values } of naming) {
    const what = `${type} ${given.slug}`;
    const own = names.get(what)!;
    const more = (given.aliases ?? []).filter((a) => {
      if (a === own.name) return false;
      // A kind or a state is not another name: rules that say it would be reworded to say the concept.
      const value = values.find((v) => isFormOf(a, v));
      if (value !== undefined) return drop(`${what}, alias ${JSON.stringify(a)}`, `it is the value ${JSON.stringify(value)} of ${given.slug}, not another name for it`), false;
      return free(what, given.slug, "alias", a);
    });
    if (more.length > 0) own.aliases = union(hadAliases.map((a) => a.value), more);
  }
  // Relations once it is known which concepts stay.
  for (const [i, kept] of concepts.entries()) {
    const what = `concept ${kept.slug}`;
    const given = (proposedConcepts.find((c) => c.slug === kept.slug)!.relations ?? []).filter((r) => conceptSlugs.has(ref(r.to)) || (drop(`${what}, relation ${r.name}`, `there is no concept ${r.to}`), false));
    const relations = byName(PROPERTY_NAME_PATTERN, given, (r) => r.name, (r, taken) => drop(`${what}, relation ${r.name}`, badName(taken))).map(([name, r]) => [name, { to: ref(r.to), ...(r.cardinality ? { cardinality: r.cardinality } : {}) }] as const);
    concepts[i] = { ...kept, ...names.get(what), ...(relations.length > 0 ? { relations: Object.fromEntries(relations) } : {}) };
  }

  const actors: KeptActor[] = proposedActors.map((a) => ({ slug: a.slug, ...names.get(`actor ${a.slug}`), ...(a.summary ? { summary: a.summary } : {}) }));
  const actorSlugs = new Set([...had.actors.keys(), ...actors.map((a) => a.slug)]);

  /** The values an axis of a concept declares, after this answer: what it gives replaces what the Model has, axis by axis. */
  const valuesOf = (concept: string, name: string): readonly string[] | null =>
    concepts.find((c) => c.slug === concept)?.state?.[name] ?? had.concepts.get(concept)?.state.find((s) => s.name === name)?.values.map((v) => v.value) ?? null;
  const transitions: KeptTransition[] = [];
  for (const given of firstOf("transition", response.transitions)) {
    const t = { ...given, concept: ref(given.concept), axis: given.axis == null ? null : (validName(given.axis, PROPERTY_NAME_PATTERN) ?? given.axis) };
    const what = `transition ${t.slug}`;
    const old = had.transitions.get(t.slug);
    if (!conceptSlugs.has(t.concept)) {
      drop(what, `there is no concept ${t.concept}`);
      continue;
    }
    const from = t.from ?? [];
    if (t.axis == null && (from.length > 0 || t.to != null)) {
      drop(what, "it names state values and no axis");
      continue;
    }
    if (t.axis != null) {
      const declared = valuesOf(t.concept, t.axis);
      if (declared === null) {
        drop(what, `${t.concept} declares no state axis ${t.axis}`);
        continue;
      }
      const undeclared = [...from, ...(t.to == null ? [] : [t.to])].filter((v) => !declared.includes(v));
      if (undeclared.length > 0) {
        drop(what, `${t.concept}.${t.axis} declares no value ${undeclared.map((v) => JSON.stringify(v)).join(" or ")}`);
        continue;
      }
    }
    const sources = cited(what, t.evidence);
    const rules = pointers(what, t.rules, old?.rules.map((v) => v.value) ?? []);
    if (!old && sources.length === 0 && rules === undefined) {
      drop(what, (t.evidence ?? []).length + (t.rules ?? []).length === 0 ? "it cites no code and points to no rule" : "none of its citations and pointers holds");
      continue;
    }
    const known = (as: string, slugs: readonly string[] | undefined, among: ReadonlySet<string>, kind: string): string[] =>
      [...new Set((slugs ?? []).map(ref))].filter((s) => among.has(s) || (drop(`${what}, ${as} ${s}`, `there is no ${kind} ${s}`), false));
    // Whoever causes it: an actor, or a concept that itself acts (ONT-07).
    const by = known("actor", t.actors, new Set([...actorSlugs, ...conceptSlugs]), "actor");
    const touches = known("touched concept", t.touches, conceptSlugs, "concept");
    transitions.push({
      slug: t.slug,
      concept: t.concept,
      ...(t.axis != null ? { axis: t.axis } : {}),
      ...(from.length > 0 ? { from: [...new Set(from)] } : {}),
      ...(t.to != null ? { to: t.to } : {}),
      ...(by.length > 0 ? { actors: union(old?.actors.map((v) => v.value) ?? [], by) } : {}),
      ...(touches.length > 0 ? { touches: union(old?.touches.map((v) => v.value) ?? [], touches) } : {}),
      ...(rules ? { rules } : {}),
      ...(t.check ? { check: t.check } : {}),
      ...(t.summary ? { summary: t.summary } : {}),
      ...(sources.length > 0 ? { sources } : {}),
    });
  }

  const removed = (response.removed ?? []).filter((r) => {
    const there = r.type === "concept" ? had.concepts.has(r.slug) : r.type === "actor" ? had.actors.has(r.slug) : had.transitions.has(r.slug);
    if (!there) drop(`${r.type} ${r.slug}, removal`, "the model has no such entry");
    return there;
  });
  return { concepts, actors, transitions, removed, dropped };
}

/** A rule that says what should be, whatever the code does: a person decided it. */
export interface GoverningRule {
  readonly address: string;
  readonly label: "confirmed" | "disputed";
}

/** An entry whose removal or rewriting was refused. Whether its citations still hold is the caller's to check. */
export interface HeldEntry {
  readonly type: "concept" | "actor" | "transition";
  readonly slug: string;
  readonly what: string;
  readonly reason: string;
}

/**
 * Keeps what confirmed and disputed rules govern (ONT-01). A change to the
 * code cannot settle what such a rule says, so an entry that points to one
 * is not removed, a transition keeps its concept, axis and endpoints, and a
 * concept keeps its states; states may still be added. What a governed
 * transition refers to stays with it. `governing` gives the first confirmed
 * or disputed rule in force among some pointers. Pure.
 */
export function keepGoverned(verified: VerifiedDomain, current: DomainModel, governing: (pointers: readonly string[]) => GoverningRule | null): { readonly kept: VerifiedDomain; readonly held: HeldEntry[] } {
  const held: HeldEntry[] = [];
  const dropped = [...verified.dropped];
  const because = (rule: GoverningRule): string => `${rule.address}, which it points to, is ${rule.label}`;
  const values = (list: readonly { readonly value: string }[]): string[] => list.map((v) => v.value);
  const governed = current.transitions.flatMap((t) => {
    const rule = governing(values(t.rules));
    return rule === null ? [] : [{ t, rule }];
  });

  const concepts = verified.concepts.map((c): KeptConcept => {
    const old = current.concepts.find((o) => o.slug === c.slug);
    if (!old) return c;
    const rule = governing(values(old.invariants));
    const keep = (as: string, given: Axes | undefined, had: readonly { readonly name: string; readonly values: readonly { readonly value: string }[] }[]): Axes | undefined =>
      given &&
      Object.fromEntries(
        Object.entries(given).map(([name, proposed]) => {
          const before = values(had.find((a) => a.name === name)?.values ?? []);
          const users = as === "state axis" ? governed.filter(({ t }) => t.concept.value === c.slug && t.axis?.value === name) : [];
          const needed = rule ? before : before.filter((v) => users.some(({ t }) => t.to?.value === v || values(t.from).includes(v)));
          const lost = needed.filter((v) => !proposed.includes(v));
          if (lost.length > 0) dropped.push({ what: `concept ${c.slug}, ${as} ${name}`, reason: `${lost.map((v) => JSON.stringify(v)).join(" and ")} stays: ${rule ? because(rule) : `transition ${users[0]!.t.slug} uses it and ${users[0]!.rule.address} is ${users[0]!.rule.label}`}` });
          // The first value is the one an instance starts in, so the order is part of what stays.
          return [name, rule ? union(before, proposed) : lost.length > 0 ? union(before.filter((v) => proposed.includes(v) || lost.includes(v)), proposed) : proposed];
        }),
      );
    const state = keep("state axis", c.state, old.state);
    const derived = keep("derived property", c.derived, old.derived);
    return { ...c, ...(state ? { state } : {}), ...(derived ? { derived } : {}) };
  });

  const transitions = verified.transitions.filter((t) => {
    const own = governed.find((g) => g.t.slug === t.slug);
    if (!own) return true;
    const from = values(own.t.from);
    const same =
      t.concept === own.t.concept.value &&
      (t.axis === undefined || t.axis === own.t.axis?.value) &&
      (t.to === undefined || t.to === own.t.to?.value) &&
      (t.from === undefined || (t.from.length === from.length && t.from.every((v) => from.includes(v))));
    if (!same) held.push({ type: "transition", slug: t.slug, what: `transition ${t.slug}`, reason: `it stays as it is: ${because(own.rule)}` });
    return same;
  });

  const removed = verified.removed.filter((r) => {
    const concept = r.type === "concept" ? current.concepts.find((c) => c.slug === r.slug) : undefined;
    const rule = r.type === "transition" ? governed.find((g) => g.t.slug === r.slug)?.rule : concept && governing(values(concept.invariants));
    const user = r.type === "transition" ? undefined : governed.find(({ t }) => (r.type === "actor" ? values(t.actors) : [t.concept.value, ...values(t.touches), ...values(t.actors)]).includes(r.slug));
    if (!rule && !user) return true;
    if (held.some((h) => h.type === r.type && h.slug === r.slug)) return false;
    held.push({ type: r.type, slug: r.slug, what: `${r.type} ${r.slug}, removal`, reason: `it stays: ${rule ? because(rule) : `transition ${user!.t.slug} refers to it and ${user!.rule.address} is ${user!.rule.label}`}` });
    return false;
  });
  return { kept: { ...verified, concepts, transitions, removed, dropped }, held };
}

/** What an answer kept as `recordDomain`'s input, or null when nothing is left to write. */
export function domainEntries(kept: Pick<VerifiedDomain, "concepts" | "actors" | "transitions">): { concepts?: KeptConcept[]; actors?: KeptActor[]; transitions?: KeptTransition[] } | null {
  if (kept.concepts.length + kept.actors.length + kept.transitions.length === 0) return null;
  return { ...(kept.concepts.length > 0 ? { concepts: kept.concepts } : {}), ...(kept.actors.length > 0 ? { actors: kept.actors } : {}), ...(kept.transitions.length > 0 ? { transitions: kept.transitions } : {}) };
}

// ---------------------------------------------------------------------------
// Canonical names in rule text
// ---------------------------------------------------------------------------

/**
 * A rule's text with every alias written as the canonical name its entry
 * declares (ONT-01 of the audit): "marker" becomes `TrustLabel`. Another form
 * of the name itself, such as its plural, is left alone, and so is `[[alias]]`
 * and anything inside inline code. Null when the text uses no alias.
 * Deterministic: `findMentions` decides what names what.
 */
export function canonicalWording(text: string, vocabulary: Vocabulary): { readonly text: string; readonly replaced: readonly { readonly alias: string; readonly canonical: string }[] } | null {
  const { mentions } = findMentions(text, vocabulary);
  if (aliasDrift(mentions).length === 0) return null;
  let out = "";
  let at = 0;
  const replaced = new Map<string, { alias: string; canonical: string }>();
  for (const m of mentions) {
    const name = m.entry.declaredName?.value;
    if (m.explicit || m.via !== "alias" || name === undefined || isFormOf(m.term, name)) continue;
    out += text.slice(at, m.start) + name;
    at = m.end;
    replaced.set(vocabularyKey(m.term), { alias: m.text, canonical: name });
  }
  return { text: out + text.slice(at), replaced: [...replaced.values()] };
}
