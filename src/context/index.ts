/**
 * The rules an agent should read before touching some code (NEW-09, READ-01).
 * Intent and behavior are kept apart: a confirmed rule is what somebody
 * decided, an observed one is what the code did at a commit, and a test is
 * named without a word on whether it passes (REV-05). Ahead of them stand the
 * concepts, actors and transitions of the domain model those files and rules
 * touch, with the rules they point to (ONT-01). Calls no model.
 */
import { realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { findMentions, formatAddress, parseAddress, ruleInForce, tagsFor, loadSpecSet } from "../documents/index.ts";
import type { Actor, Cardinality, Concept, ConceptKind, SpecDocument, SpecSet, Tags, Transition, Vocabulary } from "../documents/index.ts";
import { loadEvidence } from "../evidence/index.ts";
import type { EvidenceMap, SourceReference, TestReference } from "../evidence/index.ts";
import { globsCover, isExcluded } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { requirementOrigin } from "../requirements/model.ts";
import type { RequirementOrigin } from "../requirements/model.ts";
import { evidenceInForce, ruleStatus } from "../requirements/status.ts";
import type { RequirementStatus, SourceReader } from "../requirements/status.ts";
import { readWorkingTree } from "../requirements/load.ts";
import { sessionReader, uncheckedSession } from "../sessions/index.ts";
import type { CitedSession, SessionReader } from "../sessions/index.ts";
import { addressedRules, reviewRule } from "../review/index.ts";
import type { AddressedRule } from "../review/model.ts";

/** A path asked about, relative to the project root; empty for the root itself. */
export interface PathInput {
  readonly path: string;
  /** Asks about everything below it: a directory, or a path that does not exist and could be one. */
  readonly tree: boolean;
  /** Nothing is there: it could have been a file as well as a directory. */
  readonly missing?: boolean;
}

export interface ContextRequest {
  readonly paths: readonly PathInput[];
  /** Words that must all occur in a rule, its examples, its address or its document's title. Null for none. */
  readonly text: string | null;
  /** What the domain part gives beyond its lean entries (ONT-05). Left out: nothing. */
  readonly detail?: readonly DomainDetail[] | undefined;
}

/**
 * What a reading of the domain model gives only when asked (ONT-05):
 * - `code`: the code each concept and transition cites, with its quotes, and a transition's `check`.
 * - `rules`: the rules the entries point to, with their text, each once.
 * - `mentions`: for each concept and actor, the addresses of the rules in force that name it.
 */
export const DOMAIN_DETAILS = ["code", "rules", "mentions"] as const;
export type DomainDetail = (typeof DOMAIN_DETAILS)[number];

/**
 * - `intent`: confirmed. A person decided this.
 * - `behavior`: observed. The code did this at `commit`. Nobody decided on it.
 * - `disputed`: a person decided this and the code does otherwise.
 */
export type RuleStanding = "intent" | "behavior" | "disputed";

export interface ContextRule {
  readonly address: string;
  readonly path: string;
  readonly line: number;
  readonly label: "confirmed" | "observed" | "disputed";
  readonly standing: RuleStanding;
  readonly text: string;
  readonly examples: readonly string[];
  /** Where the behavior was read from: a commit ID, "unknown", or null when no evidence is recorded. */
  readonly commit: string | null;
  /** True for an observed rule a person has reworded since. */
  readonly handEdited: boolean;
  readonly sources: readonly SourceReference[];
  /** Tests said to cover the rule. Not run, and no claim that they pass. */
  readonly tests: readonly TestReference[];
  /** For a disputed rule with a recorded cause: what the code does instead, and since when. */
  readonly dispute: { readonly status: "open" | "regression"; readonly commit: string; readonly after: string } | null;
  /**
   * How far the code is known to carry the rule out: `unimplemented`,
   * `implemented`, `test-named` (a named test exists; never that it passes) or
   * `stale`. A second axis beside `label`, and an open set of tags.
   */
  readonly status: RequirementStatus;
  /** Where the rule came from: `hand`, `document`, `sync`, `session`, `agent` or `import`. */
  readonly origin: RequirementOrigin;
  /** Planning tags by dimension, those of the document included. */
  readonly tags: Tags;
  /** Coding sessions cited for the rule, by event and byte offsets, and whether their text is on this machine. Never the text. */
  readonly sessions: readonly CitedSession[];
}

/** A concept of the domain model as its YAML states it, without positions. */
export interface ConceptFields {
  readonly slug: string;
  /** The canonical name: `name` as declared, otherwise the slug. */
  readonly name: string;
  readonly kind: ConceptKind;
  readonly aliases: readonly string[];
  readonly identity: string | null;
  /** Stored state: each axis with its values, the first being the one an instance starts in. */
  readonly state: Readonly<Record<string, readonly string[]>>;
  /** Properties worked out from other data. */
  readonly derived: Readonly<Record<string, readonly string[]>>;
  readonly relations: Readonly<Record<string, { readonly to: string; readonly cardinality: Cardinality; readonly summary: string | null }>>;
  /** Addresses of the rules that always hold for it, as the model writes them. */
  readonly invariants: readonly string[];
  readonly summary: string | null;
}

export interface ActorFields {
  readonly slug: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly summary: string | null;
}

export interface TransitionFields {
  readonly slug: string;
  /** The slug of the concept that changes. */
  readonly concept: string;
  readonly axis: string | null;
  /** Empty when it names no starting value. */
  readonly from: readonly string[];
  readonly to: string | null;
  readonly actors: readonly string[];
  readonly touches: readonly string[];
  /** Addresses of the rules that govern it, as the model writes them. */
  readonly rules: readonly string[];
  readonly check: string | null;
  readonly summary: string | null;
}

/**
 * A concept as a reading gives it by default (ONT-05): what it is called,
 * what it stores, what it is related to and the addresses of its rules. A
 * field the concept does not have is left out, so that the JSON is no larger
 * than the YAML it was read from. `identity`, the summary of a relation and
 * its line are in the domain document and in `inspectConcept`.
 */
export interface LeanConcept {
  readonly slug: string;
  readonly name: string;
  readonly kind: ConceptKind;
  readonly aliases?: readonly string[];
  readonly state?: Readonly<Record<string, readonly string[]>>;
  readonly derived?: Readonly<Record<string, readonly string[]>>;
  /** `cardinality` is given only when it is `many`; left out it is `one`, as in the YAML. */
  readonly relations?: Readonly<Record<string, { readonly to: string; readonly cardinality?: Cardinality }>>;
  /** Addresses of the rules that always hold for it. */
  readonly invariants?: readonly string[];
  /** On one line. */
  readonly summary?: string;
}

export interface LeanActor {
  readonly slug: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly summary?: string;
}

export interface LeanTransition {
  readonly slug: string;
  readonly concept: string;
  readonly axis?: string;
  readonly from?: readonly string[];
  readonly to?: string;
  /** Slugs of those who cause it: actors, and concepts that themselves act. */
  readonly actors?: readonly string[];
  readonly touches?: readonly string[];
  /** Addresses of the rules that govern it. */
  readonly rules?: readonly string[];
  readonly summary?: string;
}

const values = (list: readonly { readonly value: string }[]): string[] => list.map((v) => v.value);
const oneLine = (text: string | null): string | undefined => (text === null || text.trim() === "" ? undefined : text.trim().replace(/\s+/g, " "));
/** Without the keys that have nothing to say; the rest in the order given. */
function present<T extends object>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => !(v === undefined || v === null || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0)))) as T;
}

export function leanConcept(c: ConceptFields): LeanConcept {
  return present({
    slug: c.slug,
    name: c.name,
    kind: c.kind,
    aliases: c.aliases,
    state: c.state,
    derived: c.derived,
    relations: Object.fromEntries(Object.entries(c.relations).map(([name, r]) => [name, r.cardinality === "many" ? { to: r.to, cardinality: r.cardinality } : { to: r.to }])),
    invariants: c.invariants,
    summary: oneLine(c.summary),
  }) as LeanConcept;
}

export function leanActor(a: ActorFields): LeanActor {
  return present({ slug: a.slug, name: a.name, aliases: a.aliases, summary: oneLine(a.summary) }) as LeanActor;
}

export function leanTransition(t: TransitionFields): LeanTransition {
  return present({ slug: t.slug, concept: t.concept, axis: t.axis, from: t.from, to: t.to, actors: t.actors, touches: t.touches, rules: t.rules, summary: oneLine(t.summary) }) as LeanTransition;
}

/**
 * The addresses of the rules in force that name each concept and actor in
 * their text or examples, by slug, in the rules' order (ONT-05: given only
 * when asked for).
 */
export function mentionAddresses(all: readonly AddressedRule[], vocabulary: Vocabulary): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const item of all) {
    const address = formatAddress(item.documentId, item.ruleId);
    const found = new Set(findMentions([item.rule.text, ...reviewRule(item).examples].join("\n"), vocabulary).mentions.map((m) => m.entry.slug));
    for (const slug of found) (out.get(slug) ?? out.set(slug, []).get(slug)!).push(address);
  }
  return out;
}

export function conceptFields(c: Concept): ConceptFields {
  const axes = (list: Concept["state"]): Record<string, string[]> => Object.fromEntries(list.map((a) => [a.name, values(a.values)]));
  return {
    slug: c.slug,
    name: c.name,
    kind: c.kind,
    aliases: values(c.aliases),
    identity: c.identity,
    state: axes(c.state),
    derived: axes(c.derived),
    relations: Object.fromEntries(c.relations.map((r) => [r.name, { to: r.to.value, cardinality: r.cardinality, summary: r.summary }])),
    invariants: values(c.invariants),
    summary: c.summary,
  };
}

export function actorFields(a: Actor): ActorFields {
  return { slug: a.slug, name: a.name, aliases: values(a.aliases), summary: a.summary };
}

export function transitionFields(t: Transition): TransitionFields {
  return { slug: t.slug, concept: t.concept.value, axis: t.axis?.value ?? null, from: values(t.from), to: t.to?.value ?? null, actors: values(t.actors), touches: values(t.touches), rules: values(t.rules), check: t.check, summary: t.summary };
}

/**
 * Why an entry of the domain model is in the context:
 * - `path`: its cited code, or the domain document itself, is among the paths asked about.
 * - `rule`: a rule chosen for the paths or the query names it, or it points to such a rule.
 * - `query`: the words asked for all occur in its slug, name, aliases or summary.
 * - `transition`: a transition in the context changes it or is caused by it.
 */
export type DomainTouch = "path" | "rule" | "query" | "transition";

export interface ContextConcept extends Omit<LeanConcept, "summary"> {
  readonly touchedBy: readonly DomainTouch[];
  /** With detail `code`: the code cited for it, as recorded. */
  readonly sources?: readonly SourceReference[];
  /** With detail `mentions`: the addresses of the rules in force that name it. */
  readonly mentions?: readonly string[];
}

export interface ContextActor extends Omit<LeanActor, "summary"> {
  readonly touchedBy: readonly DomainTouch[];
  readonly mentions?: readonly string[];
}

export interface ContextTransition extends Omit<LeanTransition, "summary"> {
  readonly touchedBy: readonly DomainTouch[];
  /** With detail `code`: the check that guards it and the code cited for it. */
  readonly check?: string;
  readonly sources?: readonly SourceReference[];
}

/** A rule the touched entries point to, in the document that owns it. */
export interface ContextInvariant {
  readonly address: string;
  /** The spec file that owns it. */
  readonly path: string;
  /** Who points to it: `concept requirement`, `transition confirm`. */
  readonly referencedBy: readonly string[];
  /** The rule; null when it is among the rules of `documents` in the same report, where it is given once. */
  readonly rule: ContextRule | null;
}

/**
 * The part of the domain model the request touches (ONT-01). Each entry is
 * there once, in the model's order, however many rules name it, and lean
 * (ONT-05): its names, states, relations and the addresses of its rules,
 * without its summary, which `listDomain` and `loadWorld` give.
 * Cited code, the rules pointed to and the rules that mention an entry come
 * only with the request's `detail`, so that this part is never larger than
 * the domain document.
 */
export interface ContextDomain {
  /** The domain document. */
  readonly document: string;
  readonly path: string;
  readonly concepts: readonly ContextConcept[];
  readonly actors: readonly ContextActor[];
  readonly transitions: readonly ContextTransition[];
  /** With detail `rules`: every rule the concepts above name under `invariants` and the transitions above under `rules`, in force, once each, in the order they are first pointed to. */
  readonly invariants?: readonly ContextInvariant[];
}

export interface ContextReport {
  readonly command: "context";
  readonly ok: true;
  /** How the arguments were read. */
  readonly request: ContextRequest;
  /** What of the domain model the paths and rules touch, to read before the rules. Null when the project has no readable domain model or nothing of it is touched. */
  readonly domain: ContextDomain | null;
  readonly documents: readonly { readonly id: string; readonly title: string; readonly path: string; readonly rules: readonly ContextRule[] }[];
  /** Paths no document covers, excluded paths and files that could not be read. */
  readonly notes: readonly string[];
}

/** Whether a document speaks about a path: through its `paths` globs, or because it is that spec file. */
function covers(document: SpecDocument, asked: PathInput): boolean {
  const { path, tree } = asked;
  if (path === "" || document.path === path || (tree && document.path.startsWith(`${path}/`))) return true;
  return globsCover(document.meta?.paths ?? [], asked);
}

const folded = (s: string): string => s.normalize("NFC").toLowerCase();

/** Picks the rules. Pure. `readSource` gives cited files as they are now; without it status is the record alone. */
export function selectContext(
  project: Pick<Project, "exclude">,
  set: SpecSet,
  evidence: EvidenceMap,
  request: ContextRequest,
  readSource: SourceReader | null = null,
  readSession: SessionReader = uncheckedSession,
): ContextReport {
  const notes: string[] = [];
  const paths = request.paths.filter((p) => {
    // A directory is excluded when anything in it would be.
    const excluded = p.path !== "" && (isExcluded(project, p.path) || (p.tree && isExcluded(project, `${p.path}/_`)));
    if (excluded) notes.push(`${p.path} is excluded in project.toml`);
    else if (!set.documents.some((d) => covers(d, p))) notes.push(`no document covers ${p.path}`);
    return !excluded;
  });
  const words = folded(request.text ?? "").split(/\s+/).filter((w) => w !== "");

  const toRule = (item: AddressedRule): ContextRule => {
    const { document, entry } = item;
    const rule = reviewRule(item);
    const dispute = rule.label === "disputed" ? entry?.dispute : undefined;
    return {
      address: rule.address,
      path: rule.path,
      line: rule.line,
      label: rule.label,
      standing: rule.label === "confirmed" ? "intent" : rule.label === "observed" ? "behavior" : "disputed",
      text: rule.text,
      examples: rule.examples,
      commit: rule.evidence?.commit ?? null,
      handEdited: rule.provenance === "hand-edited",
      sources: rule.evidence?.sources ?? [],
      tests: rule.evidence?.tests ?? [],
      dispute: dispute ? { status: dispute.status, commit: dispute.commit, after: dispute.after } : null,
      status: ruleStatus(evidenceInForce(item.rule, entry), readSource).status,
      origin: requirementOrigin(entry),
      tags: tagsFor(document, item.ruleId),
      sessions: (entry?.sessions ?? []).map(readSession),
    };
  };

  const all = addressedRules(set, evidence);
  const chosen: { item: AddressedRule; rule: ContextRule }[] = [];
  const documents = new Map<string, { id: string; title: string; path: string; rules: ContextRule[] }>();
  for (const item of all) {
    const { document, documentId } = item;
    const title = document.meta!.title;
    const matches = (): boolean => {
      const all = folded([formatAddress(documentId, item.ruleId), title, item.rule.text, ...reviewRule(item).examples].join("\n"));
      return words.length > 0 && words.every((w) => all.includes(w));
    };
    if (!paths.some((p) => covers(document, p)) && !matches()) continue;
    const into = documents.get(documentId) ?? { id: documentId, title, path: document.path, rules: [] };
    documents.set(documentId, into);
    const rule = toRule(item);
    into.rules.push(rule);
    chosen.push({ item, rule });
  }

  const domain = touchedDomain(set, evidence, paths, words, all, chosen, toRule, notes, new Set(request.detail ?? []));

  const unread = new Set(set.diagnostics.filter((d) => d.severity === "error" && d.blocksWrites).map((d) => d.path));
  for (const path of unread) notes.push(`${path} has errors and may be missing rules here; run \`speckeeper check\``);
  for (const [id, parsed] of evidence) if (!parsed.ok) notes.push(`the evidence of ${id} cannot be read; run \`speckeeper check\``);
  return { command: "context", ok: true, request, domain, documents: [...documents.values()], notes };
}

/** The address of the rule in force a pointer of the model leads to: the rule itself, or the end of its `{superseded}` chain. Null when it leads nowhere. */
export function pointerInForce(set: SpecSet, value: string): string | null {
  const address = parseAddress(value);
  if (!address || address.localId === null) return null;
  const holders = set.byId.get(address.documentId) ?? [];
  if (holders.length !== 1) return null;
  const rule = ruleInForce(holders[0]!, address.localId);
  return rule?.id != null ? formatAddress(address.documentId, rule.id) : null;
}

/**
 * The entries of the domain model a request touches, and the rules they
 * point to (ONT-01). Pure and deterministic: entries come in the model's
 * order and each once.
 *
 * A concept or actor is touched when a chosen rule or its examples name it,
 * when it points to a chosen rule, when its cited code is among the paths,
 * when the query's words are in its names, or when a touched transition
 * changes it or is caused by it. A transition is touched when it points to a
 * chosen rule, when its cited code is among the paths, or by the query. A
 * concept does not bring the transitions on it nor the rules that mention
 * it, which is what keeps the result small for a concept everything names;
 * `inspectConcept` gives those.
 */
function touchedDomain(
  set: SpecSet,
  evidence: EvidenceMap,
  paths: readonly PathInput[],
  words: readonly string[],
  all: readonly AddressedRule[],
  chosen: readonly { readonly item: AddressedRule; readonly rule: ContextRule }[],
  toRule: (item: AddressedRule) => ContextRule,
  notes: string[],
  detail: ReadonlySet<DomainDetail>,
): ContextDomain | null {
  const domain = set.domain;
  const id = domain?.document.id ?? null;
  if (!domain || id === null) return null;
  const { model, vocabulary } = domain;
  const parsed = evidence.get(id);
  const cited = parsed?.ok ? parsed.file.domain : undefined;
  const sourcesOf = (kind: "concepts" | "transitions", slug: string): readonly SourceReference[] => cited?.[kind][slug]?.sources ?? [];

  const touched = new Map<Concept | Actor | Transition, Set<DomainTouch>>();
  const touch = (entry: Concept | Actor | Transition, by: DomainTouch): void => void (touched.get(entry) ?? touched.set(entry, new Set()).get(entry)!).add(by);

  // Rules: the names they use, and the entries that point to them.
  const chosenAddresses = new Set(chosen.map((c) => c.rule.address));
  for (const { rule } of chosen) {
    for (const mention of findMentions([rule.text, ...rule.examples].join("\n"), vocabulary).mentions) touch(mention.entry, "rule");
  }
  const pointsToChosen = (refs: readonly { readonly value: string }[]): boolean => refs.some((r) => chosenAddresses.has(pointerInForce(set, r.value) ?? r.value));
  // Paths: the code an entry cites, or the domain document itself.
  const whole = paths.some((p) => p.path !== "" && (domain.document.path === p.path || (p.tree && domain.document.path.startsWith(`${p.path}/`))));
  const under = (path: string): boolean => paths.some((p) => p.path === "" || path === p.path || (p.tree && path.startsWith(`${p.path}/`)));
  const asked = (sources: readonly SourceReference[]): boolean => whole || sources.some((s) => under(s.path));
  // Query: every word is in the entry's own names.
  const named = (...parts: readonly (string | null)[]): boolean => {
    const text = folded(parts.filter((p) => p !== null).join("\n"));
    return words.length > 0 && words.every((w) => text.includes(w));
  };

  for (const concept of model.concepts) {
    if (pointsToChosen(concept.invariants)) touch(concept, "rule");
    if (asked(sourcesOf("concepts", concept.slug))) touch(concept, "path");
    if (named(concept.slug, concept.name, ...values(concept.aliases), concept.summary)) touch(concept, "query");
  }
  for (const actor of model.actors) {
    if (whole) touch(actor, "path");
    if (named(actor.slug, actor.name, ...values(actor.aliases), actor.summary)) touch(actor, "query");
  }
  for (const transition of model.transitions) {
    if (pointsToChosen(transition.rules)) touch(transition, "rule");
    if (asked(sourcesOf("transitions", transition.slug))) touch(transition, "path");
    if (named(transition.slug, transition.summary)) touch(transition, "query");
  }
  // A transition brings the concept it changes and those who cause it: actors, and concepts that themselves act (ONT-07).
  for (const transition of model.transitions) {
    if (!touched.has(transition)) continue;
    const concept = model.concepts.find((c) => c.slug === transition.concept.value);
    if (concept) touch(concept, "transition");
    for (const entry of vocabulary.entries) if (transition.actors.some((a) => a.value === entry.slug)) touch(entry, "transition");
  }
  if (touched.size === 0) return null;

  const by = (entry: Concept | Actor | Transition): DomainTouch[] => (["path", "rule", "query", "transition"] as const).filter((t) => touched.get(entry)!.has(t));
  const concepts = model.concepts.filter((c) => touched.has(c));
  const transitions = model.transitions.filter((t) => touched.has(t));

  // The rules they point to, each from the document that owns it.
  const byAddress = new Map(all.map((item) => [formatAddress(item.documentId, item.ruleId), item]));
  const invariants = new Map<string, { path: string; rule: ContextRule | null; referencedBy: string[] }>();
  const point = (owner: string, refs: readonly { readonly value: string }[]): void => {
    for (const ref of refs) {
      const address = pointerInForce(set, ref.value);
      const item = address === null ? undefined : byAddress.get(address);
      if (!item) {
        notes.push(`${owner} points to ${ref.value}, which is no rule in force; run \`speckeeper check\``);
        continue;
      }
      // A rule that is among the documents' rules is given there, and here only by its address: each rule once.
      const known = invariants.get(address!) ?? invariants.set(address!, { path: item.document.path, rule: !detail.has("rules") || chosenAddresses.has(address!) ? null : toRule(item), referencedBy: [] }).get(address!)!;
      if (!known.referencedBy.includes(owner)) known.referencedBy.push(owner);
    }
  };
  for (const concept of concepts) point(`concept ${concept.slug}`, concept.invariants);
  for (const transition of transitions) point(`transition ${transition.slug}`, transition.rules);

  const code = (kind: "concepts" | "transitions", slug: string): { sources?: readonly SourceReference[] } => {
    const sources = detail.has("code") ? sourcesOf(kind, slug) : [];
    return sources.length > 0 ? { sources } : {};
  };
  const mentioned = detail.has("mentions") ? mentionAddresses(all, vocabulary) : null;
  const mentions = (slug: string): { mentions?: readonly string[] } => (mentioned?.has(slug) ? { mentions: mentioned.get(slug)! } : {});
  // No summaries here: they are a third of the model's text, and a file much of the model touches would bring them all.
  const bare = <T extends { readonly summary?: string }>({ summary: _, ...entry }: T): Omit<T, "summary"> => entry;
  return {
    document: id,
    path: domain.document.path,
    concepts: concepts.map((c) => ({ ...bare(leanConcept(conceptFields(c))), touchedBy: by(c), ...code("concepts", c.slug), ...mentions(c.slug) })),
    actors: model.actors.filter((a) => touched.has(a)).map((a) => ({ ...bare(leanActor(actorFields(a))), touchedBy: by(a), ...mentions(a.slug) })),
    transitions: transitions.map((t) => ({ ...bare(leanTransition(transitionFields(t))), touchedBy: by(t), ...(detail.has("code") && t.check !== null ? { check: t.check } : {}), ...code("transitions", t.slug) })),
    ...(detail.has("rules") ? { invariants: [...invariants].map(([address, { path, rule, referencedBy }]) => ({ address, path, referencedBy, rule })) } : {}),
  };
}

/**
 * What the domain model says about a group of rules, such as a slice's
 * (BUILD-08): the slugs of the concepts and transitions that cite code in the
 * files these rules cite, and the addresses of those rules that name no
 * concept, in their text or an example. All empty without a domain model.
 */
export function domainOfRules(set: SpecSet, evidence: EvidenceMap, addresses: readonly string[]): { readonly concepts: readonly string[]; readonly transitions: readonly string[]; readonly rulesWithoutConcept: readonly string[] } {
  if (!set.domain) return { concepts: [], transitions: [], rulesWithoutConcept: [] };
  const wanted = new Set(addresses);
  const rules = addressedRules(set, evidence).filter((item) => wanted.has(formatAddress(item.documentId, item.ruleId)));
  const files = [...new Set(rules.flatMap((item) => (evidenceInForce(item.rule, item.entry)?.sources ?? []).map((s) => s.path)))];
  const { domain } = selectContext({ exclude: [] }, set, evidence, { paths: files.map((path) => ({ path, tree: false })), text: null });
  const citing = (entries: readonly { readonly slug: string; readonly touchedBy: readonly DomainTouch[] }[]): string[] => entries.filter((e) => e.touchedBy.includes("path")).map((e) => e.slug);
  const { vocabulary } = set.domain;
  const mentions = mentionAddresses(rules, vocabulary);
  const naming = new Set(vocabulary.entries.flatMap((e) => (e.type === "concept" ? (mentions.get(e.slug) ?? []) : [])));
  return { concepts: citing(domain?.concepts ?? []), transitions: citing(domain?.transitions ?? []), rulesWithoutConcept: rules.map((item) => formatAddress(item.documentId, item.ruleId)).filter((a) => !naming.has(a)) };
}

/** A path outside the project, which no document can cover. */
export class OutsideProjectError extends Error {}

/**
 * Reads command-line arguments as paths and words. An argument is a path when
 * it names something on disk, relative to `cwd`, or has a slash and no space.
 * All the others together are one query.
 */
export async function parseContextRequest(project: Pick<Project, "projectRoot">, cwd: string, args: readonly string[]): Promise<ContextRequest> {
  const paths: PathInput[] = [];
  const words: string[] = [];
  for (const arg of args) {
    if (arg.trim() === "") continue;
    const at = resolve(cwd, arg);
    const found = await stat(at).catch(() => null);
    if (!found && (!arg.includes("/") || /\s/.test(arg))) {
      words.push(arg.trim());
      continue;
    }
    const inside = below(project.projectRoot, at);
    if (inside === null) throw new OutsideProjectError(`${arg} is outside the project ${project.projectRoot}`);
    paths.push({ path: inside, tree: found === null || found.isDirectory(), ...(found === null ? { missing: true } : {}) });
  }
  return { paths, text: words.length > 0 ? words.join(" ") : null };
}

function below(root: string, at: string): string | null {
  const from = (a: string, b: string): string | null => {
    const path = relative(a, b);
    return isAbsolute(path) || path.split(sep)[0] === ".." ? null : path.split(sep).join("/");
  };
  const direct = from(root, at);
  if (direct !== null) return direct;
  try {
    // The same folder by another name, as /tmp and /private/tmp are.
    return from(realpathSync(root), realpathSync(at));
  } catch {
    return null;
  }
}

export async function loadContext(project: Project, request: ContextRequest): Promise<ContextReport> {
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  // Only the files the chosen rules cite are read, to see whether their citations still hold.
  const sessions = sessionReader(project);
  const chosen = selectContext(project, set, evidence, request, null, sessions);
  const rules = [...chosen.documents.flatMap((d) => d.rules), ...(chosen.domain?.invariants ?? []).flatMap((i) => (i.rule === null ? [] : [i.rule]))];
  const cited = rules.flatMap((r) => [...r.sources.map((s) => s.path), ...r.tests.map((t) => t.path)]);
  return cited.length === 0 ? chosen : selectContext(project, set, evidence, request, await readWorkingTree(project, cited), sessions);
}
