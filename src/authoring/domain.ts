/**
 * The domain model as agents keep it (ONT-01, ONT-02): the concepts, actors
 * and transitions in the `## Model` YAML of the project's one document of
 * kind `domain`, and the code its concepts and transitions cite.
 *
 * - `listDomain`: the whole model, lean unless more detail is asked for.
 * - `recordDomain`: create, update, rename and remove entries, in one write.
 * - `inspectConcept`: one concept or actor with everything that touches it.
 * - `checkImpact`: what a change to some concepts or actors puts at stake.
 * - `loadWorld`: the model, or a part of it, as compact text for an agent's context.
 *
 * The model is checked mechanically and by nothing else. An entry has no
 * trust label, and no call here waits for a person or is refused because an
 * agent made it: what is refused is a model that does not hold together, a
 * rule address that leads nowhere and a quote that is not in the code.
 * Rules stay in the documents that own them; the model only points to them.
 * None of this calls a language model.
 */
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Document as YamlDocument, isMap, isScalar, isSeq, parseDocument as parseYaml } from "yaml";
import type { Node as YamlNode, Pair, Scalar, YAMLMap } from "yaml";
import { actorFields, conceptFields, leanActor, leanConcept, leanTransition, mentionAddresses, pointerInForce, transitionFields } from "../context/index.ts";
import type { ActorFields, ConceptFields, DomainDetail, LeanActor, LeanConcept, LeanTransition, TransitionFields } from "../context/index.ts";
import { MODEL_SECTION, ModelSchema, buildSpecSet, estimateTokens, findMentions, formatAddress, loadSpecSet, resolveName, resolveRule } from "../documents/index.ts";
import type { Concept, Diagnostic, DiagnosticCode, Relation, SetDomain, SpecDocument, SpecSet, VocabularyEntry } from "../documents/index.ts";
import { applyOperation, createDocument } from "../edits/index.ts";
import type { EditOperation, NewDocument } from "../edits/index.ts";
import { emptyEvidence, evidencePath, loadEvidence, parseEvidence } from "../evidence/index.ts";
import type { DomainEntryEvidence, DomainEvidence, EvidenceFile, EvidenceMap } from "../evidence/index.ts";
import { isEmptyDomain, isEmptyEvidence, serializeEvidence } from "../evidence/file.ts";
import { UNKNOWN_REVISION } from "../git/index.ts";
import type { Project } from "../project/index.ts";
import { checkCitations, checkCode, citedPaths, documentPathFor, evidenceInForce, readWorkingTree, ruleStatus } from "../requirements/index.ts";
import type { CitedCode, CodeReference, RequirementStatus, SourceReader } from "../requirements/index.ts";
import { addressedRules } from "../review/index.ts";
import type { AddressedRule } from "../review/model.ts";
import { applyAsRun } from "../runs/index.ts";
import { readIfExists, unifiedDiff, writeFailed } from "../write/index.ts";
import type { WriteSummary } from "../write/index.ts";
import { actingOf, describeIssues, runOptions } from "./common.ts";
import type { AuthoringOptions } from "./common.ts";
import { defaultDecisionsId } from "./decisions.ts";
import { CheckImpactSchema, InspectConceptSchema, ListDomainSchema, LoadWorldSchema, RecordDomainSchema } from "./schema.ts";
import type { CheckImpactInput, InspectConceptInput, ListDomainInput, LoadWorldInput, RecordDomainInput } from "./schema.ts";

export const DOMAIN_TITLE = "Domain model";
export const DOMAIN_INTENT =
  "The words this specification is written in: the concepts the product is about, with their stored state and the rules that always hold for them, the actors, and the transitions between states with the rules that govern each. The rules themselves stay in the documents that own them; the model below points to them by address.";

// ---------------------------------------------------------------------------
// Reading: the model with its citations and the rules it points to
// ---------------------------------------------------------------------------

/** The code cited for a concept or a transition, compared with the files as they are now. */
export interface DomainCitations {
  /** Each cited place: `found`, `moved`, `missing`, `unread`, or `unchecked` when no file was read. */
  readonly sources: readonly CitedCode[];
  /** The commit the lines were read at; "unknown" for the working tree; null when nothing is cited. */
  readonly commit: string | null;
  /** True when a cited file or quote is gone: the citation has to be renewed, as for a rule whose status is `stale`. */
  readonly stale: boolean;
}

export interface DomainConcept extends ConceptFields, DomainCitations {
  readonly type: "concept";
  /** Its line in the domain document. */
  readonly line: number;
}

export interface DomainActor extends ActorFields {
  readonly type: "actor";
  readonly line: number;
}

export interface DomainTransition extends TransitionFields, DomainCitations {
  readonly line: number;
}

/**
 * A rule the model points to, under a concept's `invariants` or a
 * transition's `rules`, as it stands in the document that owns it.
 */
export interface DomainRule {
  /** The address as the model writes it. */
  readonly address: string;
  /**
   * - `in-force`: the address names a rule in force.
   * - `superseded`: it names a rule that was reworded; `inForce` is the rule that took its place, and the pointer should name that.
   * - `missing`: it names no rule, or one that was retired.
   */
  readonly state: "in-force" | "superseded" | "missing";
  /** The address of the rule in force; null for `missing`. */
  readonly inForce: string | null;
  readonly label: "confirmed" | "observed" | "disputed" | null;
  /** Its implementation status, as `list_requirements` gives it. */
  readonly status: RequirementStatus | null;
  readonly text: string | null;
  /** The spec file that owns it and its line there. */
  readonly path: string | null;
  readonly line: number | null;
  /** Who points to it: `concept requirement`, `transition confirm`. */
  readonly referencedBy: readonly string[];
}

export interface DomainListing {
  /** The domain document; null when the project has none. */
  readonly document: string | null;
  readonly path: string | null;
  /** False when there is a domain document and its `Model` YAML cannot be read; `diagnostics` says why. */
  readonly readable: boolean;
  readonly concepts: readonly DomainConcept[];
  readonly actors: readonly DomainActor[];
  readonly transitions: readonly DomainTransition[];
  /** Every rule a concept names under `invariants` or a transition under `rules`, once each, in the order they are first pointed to. */
  readonly invariants: readonly DomainRule[];
  /** What `check` says about the model, with lines in the domain document. */
  readonly diagnostics: readonly { readonly severity: string; readonly code: string; readonly message: string; readonly line: number }[];
  readonly notes: readonly string[];
}

/** Diagnostics that are about the model and not about rules or front matter. */
const MODEL_CODES: ReadonlySet<DiagnosticCode> = new Set<DiagnosticCode>([
  "missing-model",
  "duplicate-model",
  "invalid-model",
  "duplicate-model-name",
  "unknown-model-reference",
  "undeclared-state",
  "unreachable-state",
  "duplicate-domain-document",
  "unresolved-model-rule",
  "superseded-model-rule",
]);

/** The documents of kind `domain` that can be addressed, by path. A project is meant to have one. */
function domainDocuments(set: SpecSet): SpecDocument[] {
  return set.documents.filter((d) => d.id !== null && d.meta?.kind === "domain" && set.byId.get(d.id)!.length === 1);
}

/** Where a project's domain document goes when it has none: `<namespace>.domain`, beside the product document. */
export function defaultDomainId(set: SpecSet): string {
  return [...defaultDecisionsId(set).split(".").slice(0, -1), "domain"].join(".");
}

interface View {
  readonly domain: SetDomain;
  readonly id: string;
  readonly cited: DomainEvidence | undefined;
  readonly rules: ReadonlyMap<string, AddressedRule>;
  readonly citations: (kind: "concepts" | "transitions", slug: string) => DomainCitations;
  readonly concept: (slug: string) => DomainConcept;
  readonly transition: (slug: string) => DomainTransition;
  readonly rule: (address: string, referencedBy?: readonly string[]) => DomainRule;
  readonly status: (item: AddressedRule) => RequirementStatus;
}

function viewOf(set: SpecSet, evidence: EvidenceMap, readSource: SourceReader | null): View | null {
  const domain = set.domain;
  const id = domain?.document.id ?? null;
  if (!domain || id === null) return null;
  const parsed = evidence.get(id);
  const cited = parsed?.ok ? parsed.file.domain : undefined;
  const rules = new Map(addressedRules(set, evidence).map((item) => [formatAddress(item.documentId, item.ruleId), item]));
  const citations = (kind: "concepts" | "transitions", slug: string): DomainCitations => {
    const entry = cited?.[kind][slug];
    const sources = (entry?.sources ?? []).map((s) => checkCode(s, readSource));
    return { sources, commit: entry?.commit ?? null, stale: sources.some((s) => s.state === "missing") };
  };
  const status = (item: AddressedRule): RequirementStatus => ruleStatus(evidenceInForce(item.rule, item.entry), readSource).status;
  return {
    domain,
    id,
    cited,
    rules,
    citations,
    status,
    concept: (slug) => {
      const c = domain.model.concepts.find((x) => x.slug === slug)!;
      return { type: "concept", ...conceptFields(c), line: c.line, ...citations("concepts", slug) };
    },
    transition: (slug) => {
      const t = domain.model.transitions.find((x) => x.slug === slug)!;
      return { ...transitionFields(t), line: t.line, ...citations("transitions", slug) };
    },
    rule: (address, referencedBy = []) => {
      const inForce = pointerInForce(set, address);
      const item = inForce === null ? undefined : rules.get(inForce);
      if (!item) return { address, state: "missing", inForce: null, label: null, status: null, text: null, path: null, line: null, referencedBy };
      return {
        address,
        state: inForce === address ? "in-force" : "superseded",
        inForce,
        label: item.rule.label as DomainRule["label"],
        status: status(item),
        text: item.rule.text,
        path: item.document.path,
        line: item.rule.line,
        referencedBy,
      };
    },
  };
}

/** The rules some owners point to, once each, in the order they are first pointed to. */
function pointedRules(view: View, owners: readonly { readonly owner: string; readonly addresses: readonly string[] }[]): DomainRule[] {
  const by = new Map<string, string[]>();
  for (const { owner, addresses } of owners) for (const address of addresses) (by.get(address) ?? by.set(address, []).get(address)!).push(owner);
  return [...by].map(([address, referencedBy]) => view.rule(address, [...new Set(referencedBy)]));
}

const diagnosticsOf = (set: SpecSet, path: string): DomainListing["diagnostics"] =>
  set.diagnostics.filter((d) => d.path === path && MODEL_CODES.has(d.code)).map(({ severity, code, message, line }) => ({ severity, code, message, line }));

/** The model of a specification as it was loaded. Pure. `readSource` gives cited files as they are now; without it nothing is compared with the code. */
export function describeDomain(set: SpecSet, evidence: EvidenceMap, readSource: SourceReader | null = null): DomainListing {
  const found = domainDocuments(set);
  const view = viewOf(set, evidence, readSource);
  const empty = { concepts: [], actors: [], transitions: [], invariants: [] };
  if (found.length === 0) {
    return { document: null, path: null, readable: true, ...empty, diagnostics: [], notes: [`the project has no document of kind domain; record_domain creates ${defaultDomainId(set)} with the first entry`] };
  }
  if (!view) {
    const home = found[0]!;
    const notes = found.length > 1 ? [`${found.length} documents are of kind domain (${found.map((d) => d.id).join(", ")}); a project has one, so none is read as the model. Merge them into one`] : [`the Model of ${home.id} cannot be read; correct what \`diagnostics\` names`];
    return { document: home.id, path: home.path, readable: false, ...empty, diagnostics: found.flatMap((d) => diagnosticsOf(set, d.path)), notes };
  }
  const { model } = view.domain;
  const parsed = evidence.get(view.id);
  return {
    document: view.id,
    path: view.domain.document.path,
    readable: true,
    concepts: model.concepts.map((c) => view.concept(c.slug)),
    actors: model.actors.map((a) => ({ type: "actor", ...actorFields(a), line: a.line })),
    transitions: model.transitions.map((t) => view.transition(t.slug)),
    invariants: pointedRules(view, [
      ...model.concepts.map((c) => ({ owner: `concept ${c.slug}`, addresses: c.invariants.map((v) => v.value) })),
      ...model.transitions.map((t) => ({ owner: `transition ${t.slug}`, addresses: t.rules.map((v) => v.value) })),
    ]),
    diagnostics: diagnosticsOf(set, view.domain.document.path),
    notes: parsed && !parsed.ok ? [`the evidence of ${view.id} cannot be read, so no cited code is shown; run \`speckeeper check\``] : [],
  };
}

/** Every path the evidence cites, the domain model's sources included. */
function everyCitedPath(evidence: EvidenceMap): string[] {
  const paths = new Set(citedPaths(evidence));
  for (const parsed of evidence.values()) {
    if (!parsed.ok || !parsed.file.domain) continue;
    for (const entry of [...Object.values(parsed.file.domain.concepts), ...Object.values(parsed.file.domain.transitions)]) for (const s of entry.sources) paths.add(s.path);
  }
  return [...paths];
}

async function loadAll(project: Project): Promise<{ set: SpecSet; evidence: EvidenceMap; readSource: SourceReader }> {
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  return { set, evidence, readSource: await readWorkingTree(project, everyCitedPath(evidence)) };
}

/** A concept as `listDomain` gives it: lean, with what `detail` adds. */
export interface OutlineConcept extends LeanConcept {
  /** True when code cited for it is gone; left out otherwise. Said with or without detail. */
  readonly stale?: true;
  /** With detail `code`: each cited place with its quote, compared with the file as it is now. */
  readonly sources?: readonly CitedCode[];
  /** With detail `mentions`: the addresses of the rules in force that name it. */
  readonly mentions?: readonly string[];
}

export interface OutlineActor extends LeanActor {
  readonly mentions?: readonly string[];
}

export interface OutlineTransition extends LeanTransition {
  readonly stale?: true;
  /** With detail `code`: the check that guards it and the code cited for it. */
  readonly check?: string;
  readonly sources?: readonly CitedCode[];
}

/**
 * The domain model as an agent reads it (ONT-05): lean by default, so that
 * its JSON is no larger than the domain document it was read from.
 */
export interface DomainOutline {
  readonly document: string | null;
  readonly path: string | null;
  readonly readable: boolean;
  readonly concepts: readonly OutlineConcept[];
  readonly actors: readonly OutlineActor[];
  readonly transitions: readonly OutlineTransition[];
  /** With detail `rules`: every rule a concept names under `invariants` or a transition under `rules`, once each, with its text. */
  readonly invariants?: readonly DomainRule[];
  readonly diagnostics: DomainListing["diagnostics"];
  readonly notes: readonly string[];
}

/**
 * A listing without what was not asked for (ONT-05). Pure. `mentions` gives,
 * by slug, the addresses of the rules that name an entry; it is used only
 * with detail `mentions`.
 */
export function outlineDomain(listing: DomainListing, detail: readonly DomainDetail[] = [], mentions: ReadonlyMap<string, readonly string[]> = new Map()): DomainOutline {
  const want = new Set(detail);
  const code = (entry: DomainCitations): { stale?: true; sources?: readonly CitedCode[] } => ({ ...(entry.stale ? { stale: true as const } : {}), ...(want.has("code") && entry.sources.length > 0 ? { sources: entry.sources } : {}) });
  const named = (slug: string): { mentions?: readonly string[] } => (want.has("mentions") && mentions.has(slug) ? { mentions: mentions.get(slug)! } : {});
  return {
    document: listing.document,
    path: listing.path,
    readable: listing.readable,
    concepts: listing.concepts.map((c) => ({ ...leanConcept(c), ...code(c), ...named(c.slug) })),
    actors: listing.actors.map((a) => ({ ...leanActor(a), ...named(a.slug) })),
    transitions: listing.transitions.map((t) => ({ ...leanTransition(t), ...(want.has("code") && t.check !== null ? { check: t.check } : {}), ...code(t) })),
    ...(want.has("rules") ? { invariants: listing.invariants } : {}),
    diagnostics: listing.diagnostics,
    notes: listing.notes,
  };
}

/**
 * The project's concepts, actors and transitions (ONT-01), lean by default
 * (ONT-05): names, kinds, states, relations and the addresses of the rules
 * pointed to, in no more characters than the domain document has. `detail`
 * brings back the cited code compared with the working tree (`code`), the
 * text of every rule pointed to, once each (`rules`), and the rules that name
 * each entry (`mentions`). The workspace reads everything with
 * `describeDomain`. Reads only.
 */
export async function listDomain(project: Project, input: ListDomainInput = {}): Promise<DomainOutline> {
  const parsed = ListDomainSchema.safeParse(input);
  const { set, evidence, readSource } = await loadAll(project);
  const listing = describeDomain(set, evidence, readSource);
  if (!parsed.success) return { ...outlineDomain(listing), notes: [...listing.notes, describeIssues(parsed.error)] };
  const detail = parsed.data.detail ?? [];
  const mentions = detail.includes("mentions") && set.domain ? mentionAddresses(addressedRules(set, evidence), set.domain.vocabulary) : undefined;
  return outlineDomain(listing, detail, mentions);
}

/** A rule that names a concept or an actor in its text or examples. */
export interface MentioningRule {
  readonly address: string;
  readonly label: "confirmed" | "observed" | "disputed";
  readonly status: RequirementStatus;
  readonly text: string;
  readonly path: string;
  readonly line: number;
  /** The words it uses for the entry, as written. */
  readonly as: readonly string[];
}

/** The rules in force that mention one of the entries, in path and file order. */
function mentioningRules(view: View, slugs: ReadonlySet<string>): MentioningRule[] {
  const out: MentioningRule[] = [];
  for (const [address, item] of view.rules) {
    const examples = item.document.examples.filter((e) => e.role === "example" && e.id === item.rule.id).map((e) => e.text);
    const found = findMentions([item.rule.text, ...examples].join("\n"), view.domain.vocabulary).mentions.filter((m) => slugs.has(m.entry.slug));
    if (found.length === 0) continue;
    out.push({ address, label: item.rule.label as MentioningRule["label"], status: view.status(item), text: item.rule.text, path: item.document.path, line: item.rule.line, as: [...new Set(found.map((m) => m.text))] });
  }
  return out;
}

/** How a transition touches an entry: it `changes` the concept, `touches` it, or is `caused-by` the actor or the concept that acts. */
export type TransitionRole = "changes" | "touches" | "caused-by";

export interface TouchingTransition extends DomainTransition {
  readonly roles: readonly TransitionRole[];
}

function touchingTransitions(view: View, slugs: ReadonlySet<string>): TouchingTransition[] {
  const { model } = view.domain;
  const isConcept = (slug: string): boolean => model.concepts.some((c) => c.slug === slug);
  return model.transitions.flatMap((t): TouchingTransition[] => {
    const roles: TransitionRole[] = [];
    if (slugs.has(t.concept.value) && isConcept(t.concept.value)) roles.push("changes");
    if (t.touches.some((v) => slugs.has(v.value) && isConcept(v.value))) roles.push("touches");
    // An actor, or a concept that itself acts (ONT-07).
    if (t.actors.some((v) => slugs.has(v.value))) roles.push("caused-by");
    return roles.length > 0 ? [{ ...view.transition(t.slug), roles }] : [];
  });
}

export interface ConceptInspection {
  /** False when there is no such concept or actor; `message` says why. */
  readonly ok: boolean;
  readonly message: string | null;
  readonly document: string | null;
  readonly path: string | null;
  /** The entry with its YAML fields and, for a concept, its checked citations. */
  readonly entry: DomainConcept | DomainActor | null;
  /** Whether the name given was its slug, its canonical name or an alias. */
  readonly matched: "slug" | "name" | "alias" | null;
  /** The rules a concept names under `invariants`, in their owning documents. */
  readonly invariants: readonly DomainRule[];
  /** The transitions that change or touch the concept, or that the actor causes, with their cited code. */
  readonly transitions: readonly TouchingTransition[];
  /** The rules that govern those transitions. */
  readonly rules: readonly DomainRule[];
  /** Every rule in force that names the entry in its text or examples. */
  readonly mentions: readonly MentioningRule[];
  /** Concepts it is related to, either way. */
  readonly related: readonly { readonly slug: string; readonly name: string; readonly relation: string; readonly direction: "to" | "from" }[];
}

/**
 * One concept or actor by slug, name or alias in any case, with its YAML
 * fields, its citations compared with the code, the rules it points to, the
 * transitions on it and every rule that mentions it, each in the document
 * that owns it. Reads only.
 */
export async function inspectConcept(project: Project, input: InspectConceptInput): Promise<ConceptInspection> {
  const none = (message: string, more: Partial<ConceptInspection> = {}): ConceptInspection => ({ ok: false, message, document: null, path: null, entry: null, matched: null, invariants: [], transitions: [], rules: [], mentions: [], related: [], ...more });
  const parsed = InspectConceptSchema.safeParse(input);
  if (!parsed.success) return none(describeIssues(parsed.error));
  const { set, evidence, readSource } = await loadAll(project);
  const view = viewOf(set, evidence, readSource);
  if (!view) return none(describeDomain(set, evidence).notes[0] ?? "the project has no domain model");
  const at = { document: view.id, path: view.domain.document.path };
  const term = resolveName(view.domain.vocabulary, parsed.data.name);
  if (!term) {
    const known = view.domain.vocabulary.entries.map((e) => e.name);
    return none(`${view.id} has no concept or actor called "${parsed.data.name}"${known.length > 0 ? `; it has ${known.join(", ")}` : ""}`, at);
  }
  const { model } = view.domain;
  const entry = term.entry;
  const slugs = new Set([entry.slug]);
  const transitions = touchingTransitions(view, slugs);
  const related =
    entry.type === "concept"
      ? [
          ...entry.relations.flatMap((r) => model.concepts.filter((c) => c.slug === r.to.value).map((c) => ({ slug: c.slug, name: c.name, relation: r.name, direction: "to" as const }))),
          ...model.concepts.flatMap((c) => c.relations.filter((r) => r.to.value === entry.slug && c !== entry).map((r) => ({ slug: c.slug, name: c.name, relation: r.name, direction: "from" as const }))),
        ]
      : [];
  return {
    ok: true,
    message: null,
    ...at,
    entry: entry.type === "concept" ? view.concept(entry.slug) : { type: "actor", ...actorFields(entry), line: entry.line },
    matched: term.via,
    invariants: entry.type === "concept" ? pointedRules(view, [{ owner: `concept ${entry.slug}`, addresses: entry.invariants.map((v) => v.value) }]) : [],
    transitions,
    rules: pointedRules(view, transitions.map((t) => ({ owner: `transition ${t.slug}`, addresses: t.rules }))),
    mentions: mentioningRules(view, slugs),
    related,
  };
}

/** A rule a change to the entries puts at stake, and how it is tied to them. */
export interface ImpactRule {
  readonly address: string;
  readonly label: "confirmed" | "observed" | "disputed";
  readonly status: RequirementStatus;
  readonly text: string;
  readonly path: string;
  readonly line: number;
  /** `invariant`: an entry names it under `invariants`. `transition`: it governs a touching transition. `mention`: its text names an entry. */
  readonly via: readonly ("invariant" | "transition" | "mention")[];
  /** For a disputed rule with a recorded cause: what the code does instead. */
  readonly codeDoesInstead: string | null;
}

export interface ImpactReport {
  /** False when a name given is no concept or actor, or the project has no model; what was found is returned all the same. */
  readonly ok: boolean;
  readonly message: string | null;
  readonly document: string | null;
  readonly path: string | null;
  /** The entries the names stand for, in the model's order. */
  readonly entries: readonly { readonly type: "concept" | "actor"; readonly slug: string; readonly name: string }[];
  /** Names that are no concept or actor of the model. */
  readonly unknown: readonly string[];
  /** The rules the concepts name under `invariants`: what must go on holding. */
  readonly invariants: readonly DomainRule[];
  /** The transitions that change or touch the concepts or are caused by the actors, with the code each cites. */
  readonly transitions: readonly TouchingTransition[];
  /** The rules that govern those transitions. */
  readonly rules: readonly DomainRule[];
  /** Rules tied to the entries that are disputed: the code contradicts them now. */
  readonly disputes: readonly ImpactRule[];
  /** Rules tied to the entries that are not implemented yet, or whose citation went stale: the work list for them. */
  readonly unimplemented: readonly ImpactRule[];
  /** How many rules in force mention the entries; `inspectConcept` lists them. */
  readonly mentioning: number;
}

/**
 * What a change to some concepts or actors puts at stake (ONT-02): the rules
 * they name as invariants, the transitions that touch them with the code
 * each cites, and among all rules tied to them the disputed ones and those
 * still to be built. Deterministic: the same files give the same answer, in
 * the model's and the documents' order. Reads only.
 */
export async function checkImpact(project: Project, input: CheckImpactInput): Promise<ImpactReport> {
  const none = (message: string, more: Partial<ImpactReport> = {}): ImpactReport => ({ ok: false, message, document: null, path: null, entries: [], unknown: [], invariants: [], transitions: [], rules: [], disputes: [], unimplemented: [], mentioning: 0, ...more });
  const parsed = CheckImpactSchema.safeParse(input);
  if (!parsed.success) return none(describeIssues(parsed.error));
  const { set, evidence, readSource } = await loadAll(project);
  const view = viewOf(set, evidence, readSource);
  if (!view) return none(describeDomain(set, evidence).notes[0] ?? "the project has no domain model");
  const { model, vocabulary } = view.domain;
  const names = [...(parsed.data.concepts ?? []), ...(parsed.data.actors ?? [])];
  const slugs = new Set<string>();
  const unknown: string[] = [];
  for (const name of names) {
    const term = resolveName(vocabulary, name);
    if (term) slugs.add(term.entry.slug);
    else unknown.push(name);
  }
  const entries = vocabulary.entries.filter((e) => slugs.has(e.slug));
  const concepts = model.concepts.filter((c) => slugs.has(c.slug));
  const transitions = touchingTransitions(view, slugs);
  const invariants = pointedRules(view, concepts.map((c) => ({ owner: `concept ${c.slug}`, addresses: c.invariants.map((v) => v.value) })));
  const rules = pointedRules(view, transitions.map((t) => ({ owner: `transition ${t.slug}`, addresses: t.rules })));
  const mentions = mentioningRules(view, slugs);

  // Every rule tied to the entries, with how, in the documents' order.
  const via = new Map<string, Set<ImpactRule["via"][number]>>();
  const tie = (address: string | null, how: ImpactRule["via"][number]): void => {
    if (address !== null) (via.get(address) ?? via.set(address, new Set()).get(address)!).add(how);
  };
  for (const r of invariants) tie(r.inForce, "invariant");
  for (const r of rules) tie(r.inForce, "transition");
  for (const m of mentions) tie(m.address, "mention");
  const tied = [...view.rules].flatMap(([address, item]): ImpactRule[] => {
    const how = via.get(address);
    if (!how) return [];
    const dispute = item.rule.label === "disputed" ? item.entry?.dispute : undefined;
    return [{ address, label: item.rule.label as ImpactRule["label"], status: view.status(item), text: item.rule.text, path: item.document.path, line: item.rule.line, via: (["invariant", "transition", "mention"] as const).filter((h) => how.has(h)), codeDoesInstead: dispute?.after ?? null }];
  });
  return {
    ok: unknown.length === 0,
    message: unknown.length === 0 ? null : `${view.id} has no concept or actor called ${unknown.map((n) => `"${n}"`).join(", ")}; it has ${vocabulary.entries.map((e) => e.name).join(", ")}`,
    document: view.id,
    path: view.domain.document.path,
    entries: entries.map((e) => ({ type: e.type, slug: e.slug, name: e.name })),
    unknown,
    invariants,
    transitions,
    rules,
    disputes: tied.filter((r) => r.label === "disputed"),
    unimplemented: tied.filter((r) => r.status === "unimplemented" || r.status === "stale"),
    mentioning: mentions.length,
  };
}

// ---------------------------------------------------------------------------
// The model as text for an agent's context (ONT-03, ONT-04)
// ---------------------------------------------------------------------------

export interface WorldReport {
  /** False when there is no model to read, a focus name is not in it, or the input is wrong; `message` says why and `text` is empty. */
  readonly ok: boolean;
  /** Why nothing was returned, or that the text could not be made as short as `limit` asks; otherwise null. */
  readonly message: string | null;
  /** Markdown, made to be read as it is. */
  readonly text: string;
  /** An estimate, from the characters of `text`. */
  readonly tokens: number;
  /** The slugs the focus names stand for, in the model's order. */
  readonly focus: readonly string[];
  /** The names of the concepts and actors in the text: with everything the model says of them, or in outline. */
  readonly shown: { readonly full: readonly string[]; readonly outline: readonly string[] };
  /** The names of the concepts and actors the text only names as not shown. */
  readonly omitted: readonly string[];
  /** The slugs of the transitions the text only names as not shown. */
  readonly omittedTransitions: readonly string[];
  /** The names of the concepts and actors, and the slugs of the transitions, that say less than they would without `limit`. */
  readonly shortened: readonly string[];
  /** Focus names that are no concept or actor of the model. */
  readonly unknown: readonly string[];
}

/** How much of an entry the text gives: everything, a short block, a single line, or its name among those not shown. */
type Detail = "full" | "outline" | "line" | "omitted";

/** How many steps each entry is from the focus. A step is a relation, in either direction, or a transition, which joins the concept it changes, those it touches and its actors. */
function stepsFrom(model: SetDomain["model"], focus: ReadonlySet<string>): Map<string, number> {
  const joined = [
    ...model.concepts.flatMap((c) => c.relations.map((r) => [c.slug, r.to.value])),
    ...model.transitions.map((t) => [t.concept, ...t.touches, ...t.actors].map((v) => v.value)),
  ];
  const steps = new Map([...focus].map((slug) => [slug, 0]));
  for (let at = 0, size = -1; size !== steps.size; at += 1) {
    size = steps.size;
    const reached = joined.filter((group) => group.some((slug) => steps.get(slug) === at)).flat();
    for (const slug of reached) if (!steps.has(slug)) steps.set(slug, at + 1);
  }
  return steps;
}

const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
const onOneLine = (text: string): string => text.trim().replace(/\s+/g, " ");
const ended = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);
const placeOf = (s: CitedCode): string => `${s.path}:${s.lines[0]}-${s.lines[1]}${s.state === "moved" ? ` (now ${s.now![0]}-${s.now![1]})` : s.state === "missing" ? " (gone)" : ""}`;

/** What the text holds at one point of shortening it. */
interface WorldState {
  readonly detail: Map<string, Detail>;
  ruleText: boolean;
  /** Without a focus: whether each transition has its line. With one, those of the entries in full are shown. */
  transitions: boolean;
}

/**
 * The domain model, or the part of it around some entries, as Markdown that
 * is cheap to read into an agent's context (ONT-03). Without `focus` every
 * concept, actor and transition is in outline. With it the entries named are
 * given in full, with the transitions on them and the text of the rules they
 * point to, each with its label and status; those within `depth` steps are
 * in outline; the rest is named.
 *
 * Over `limit` tokens the text is shortened, and only as far as needed
 * (ONT-04): outlines become single lines, the farthest first; then rule text
 * gives way to addresses; then entries are left out, the farthest first; and
 * the focus itself is shortened last. Without a focus the end of the model
 * counts as the farthest.
 *
 * Deterministic, in the model's order. Reads only.
 */
export async function loadWorld(project: Project, input: LoadWorldInput = {}): Promise<WorldReport> {
  const none = (message: string, unknown: readonly string[] = []): WorldReport => ({ ok: false, message, text: "", tokens: 0, focus: [], shown: { full: [], outline: [] }, omitted: [], omittedTransitions: [], shortened: [], unknown });
  const parsed = LoadWorldSchema.safeParse(input);
  if (!parsed.success) return none(describeIssues(parsed.error));
  const { focus: names = [], depth = 1, rules, limit } = parsed.data;
  const { set, evidence, readSource } = await loadAll(project);
  const view = viewOf(set, evidence, readSource);
  if (!view) {
    const why = describeDomain(set, evidence).notes[0] ?? "the project has no domain model";
    return none(domainDocuments(set).length === 0 ? `${why}, and \`speckeeper domain\` makes one from the specification's rules` : why);
  }
  const { model, vocabulary } = view.domain;
  const { entries } = vocabulary;
  const focus = new Set<string>();
  const unknown: string[] = [];
  for (const name of names) {
    const term = resolveName(vocabulary, name);
    if (term) focus.add(term.entry.slug);
    else unknown.push(name);
  }
  if (unknown.length > 0) return none(`${view.id} has no concept or actor called ${unknown.map((n) => `"${n}"`).join(", ")}${entries.length > 0 ? `; it has ${entries.map((e) => e.name).join(", ")}` : ""}`, unknown);

  const focused = focus.size > 0;
  const steps = stepsFrom(model, focus);
  const onFocus = new Map(entries.filter((e) => focus.has(e.slug)).map((e) => [e.slug, touchingTransitions(view, new Set([e.slug])).map((t) => t.slug)]));
  const state: WorldState = {
    detail: new Map(entries.map((e) => [e.slug, !focused ? "outline" : focus.has(e.slug) ? "full" : (steps.get(e.slug) ?? Infinity) <= depth ? "outline" : "omitted"])),
    ruleText: rules === undefined ? focused : rules === "text",
    transitions: true,
  };
  const detailOf = (e: VocabularyEntry): Detail => state.detail.get(e.slug)!;
  const invariantsOf = (e: VocabularyEntry): string[] => (e.type === "concept" ? e.invariants.map((v) => v.value) : []);
  const shownTransitions = (): DomainTransition[] => {
    const slugs = new Set(entries.flatMap((e) => (detailOf(e) === "full" ? onFocus.get(e.slug)! : [])));
    return model.transitions.filter((t) => (focused ? slugs.has(t.slug) : state.transitions)).map((t) => view.transition(t.slug));
  };

  const title = (e: VocabularyEntry): string => `${e.name}${e.name === e.slug ? "" : ` [${e.slug}]`}${e.type === "concept" ? ` (${e.kind})` : ""}`;
  const withSummary = (head: string, summary: string | null): string => (summary === null ? head : `${head}: ${onOneLine(summary)}`);
  const axes = (e: Concept): string[] => [
    ...e.state.map((a) => `${a.name}: ${a.values.map((v) => v.value).join(" | ")}`),
    ...e.derived.map((a) => `${a.name} (derived)${a.values.length > 0 ? `: ${a.values.map((v) => v.value).join(" | ")}` : ""}`),
  ];
  const relation = (r: Relation): string => `${r.name} → ${r.to.value}${r.cardinality === "many" ? " (many)" : ""}`;
  const bullets = (lines: readonly string[]): string[] => lines.map((l) => `- ${l}`);

  const full = (e: VocabularyEntry): string[] => {
    const lines = [`### ${title(e)}`, ""];
    if (e.summary !== null) lines.push(onOneLine(e.summary), "");
    const facts = e.aliases.length > 0 ? [`also called ${e.aliases.map((a) => a.value).join(", ")}`] : [];
    if (e.type === "concept") {
      if (e.identity !== null) facts.push(`told apart by: ${onOneLine(e.identity)}`);
      facts.push(...axes(e));
      for (const r of e.relations) facts.push(withSummary(relation(r), r.summary));
      for (const c of model.concepts) if (c !== e) for (const r of c.relations) if (r.to.value === e.slug) facts.push(withSummary(`${c.slug} ${relation(r)}`, r.summary));
      if (e.invariants.length > 0) facts.push(`always: ${invariantsOf(e).join(", ")}`);
      const { sources } = view.citations("concepts", e.slug);
      if (sources.length > 0) facts.push(`code: ${sources.map(placeOf).join(", ")}`);
    }
    return facts.length > 0 ? [...lines, ...bullets(facts), ""] : lines;
  };
  const outline = (e: VocabularyEntry): string[] => {
    if (e.type === "actor") return [`- ${withSummary(title(e), e.summary)}`];
    const facts = axes(e);
    if (e.relations.length > 0) facts.push(e.relations.map(relation).join(", "));
    if (e.invariants.length > 0) facts.push(`always: ${invariantsOf(e).join(", ")}`);
    return [`**${title(e)}**${e.summary === null ? "" : `: ${onOneLine(e.summary)}`}`, ...bullets(facts), ""];
  };
  const transitionLine = (t: DomainTransition, whole: boolean): string => {
    const move = t.axis === null ? "" : `.${t.axis} ${t.from.join(" | ") || "(new)"} → ${t.to ?? "(any)"}`;
    const parts = [`${t.slug}: ${t.concept}${move}`];
    if (t.actors.length > 0) parts.push(`by ${t.actors.join(", ")}`);
    if (whole && t.touches.length > 0) parts.push(`touches ${t.touches.join(", ")}`);
    if (t.rules.length > 0) parts.push(`rules [${t.rules.join(", ")}]`);
    const line = parts.join(", ");
    if (!whole) return `- ${line}`;
    const more = [t.summary === null ? null : ended(onOneLine(t.summary)), t.check === null ? null : `Guarded by \`${t.check}\`.`, t.sources.length > 0 ? `Code: ${t.sources.map(placeOf).join(", ")}.` : null].filter((m) => m !== null);
    return `- ${[more.length > 0 ? ended(line) : line, ...more].join(" ")}`;
  };
  const ruleLine = (address: string): string => {
    const r = view.rule(address);
    if (r.text === null) return `- ${address}: no such rule`;
    // Every rule says what it is: intent or observation, and whether it is built.
    const notes = [r.state === "superseded" ? `reworded as ${r.inForce}` : null, r.label, r.status].filter((n) => n !== null);
    return `- ${address} (${notes.join(", ")}): ${onOneLine(r.text)}`;
  };

  const render = (tokens: number): string => {
    const at = (detail: Detail, type?: VocabularyEntry["type"]): VocabularyEntry[] => entries.filter((e) => detailOf(e) === detail && (type === undefined || e.type === type));
    const transitions = shownTransitions();
    const lines: string[] = [];
    const section = (heading: string, body: readonly string[]): void => {
      if (body.length === 0) return;
      if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
      lines.push(`## ${heading}`, "", ...body);
    };
    const around = focused ? ` around ${entries.filter((e) => focus.has(e.slug)).map((e) => e.name).join(", ")}` : "";
    lines.push(`# Domain model${around}`, "", `${view.id} has ${plural(model.concepts.length, "concept")}, ${plural(model.actors.length, "actor")} and ${plural(model.transitions.length, "transition")}. The first value of a state is the one it starts in; "always" names the rules that hold for a concept at all times.`);
    section("In full", at("full").flatMap(full));
    const brief = (type: VocabularyEntry["type"]): string[] => {
      const blocks = at("outline", type).flatMap(outline);
      const single = at("line", type).map((e) => `- ${title(e)}${e.type === "concept" && e.state.length > 0 ? `: ${e.state.map((a) => a.name).join(", ")}` : ""}`);
      return [...blocks, ...single];
    };
    // What is asked for comes first, with its transitions and rules; the neighbours follow.
    const neighbours = (): void => {
      section(focused ? "Concepts nearby" : "Concepts", brief("concept"));
      section(focused ? "Actors nearby" : "Actors", brief("actor"));
    };
    if (!focused) neighbours();
    section("Transitions", transitions.map((t) => transitionLine(t, focused)));
    if (state.ruleText) {
      const addresses = [...entries.flatMap((e) => (detailOf(e) === "full" || (rules === "text" && detailOf(e) === "outline") ? invariantsOf(e) : [])), ...transitions.flatMap((t) => t.rules)];
      section("Rules", [...new Set(addresses)].map(ruleLine));
    }
    if (focused) neighbours();
    if (lines[lines.length - 1] !== "") lines.push("");
    const left = at("omitted");
    const leftTransitions = model.transitions.filter((t) => !transitions.some((s) => s.slug === t.slug));
    if (left.length > 0) lines.push(`Not shown: ${left.map((e) => e.name).join(", ")}.`);
    if (leftTransitions.length > 0) lines.push(`${left.length > 0 ? "\n" : ""}Transitions not shown: ${leftTransitions.map((t) => t.slug).join(", ")}.`);
    if (left.length + leftTransitions.length > 0) lines.push("");
    const less = shortenedNames();
    if (less.length > 0) lines.push(`Shortened to fit ${limit} tokens: ${less.join(", ")}.`, "");
    lines.push(`About ${tokens} tokens.`);
    return `${lines.join("\n")}\n`;
  };

  const touched = new Set<string>();
  const shortenedNames = (): string[] => [...entries.filter((e) => touched.has(e.slug)).map((e) => e.name), ...model.transitions.filter((t) => touched.has(`transition ${t.slug}`)).map((t) => t.slug)];
  /** The text that states its own size, which the digits of that size are part of. */
  const measured = (): { text: string; tokens: number } => {
    let tokens = 0;
    for (let round = 0; ; round += 1) {
      const text = render(tokens);
      const now = estimateTokens([...text].length);
      if (now === tokens || round === 5) return { text, tokens: now };
      tokens = now;
    }
  };

  // What can be given up, in order.
  const groups: VocabularyEntry[][] = focused
    ? Array.from({ length: depth }, (_, i) => entries.filter((e) => steps.get(e.slug) === depth - i))
    : [...entries].reverse().map((e) => [e]);
  const lower = (group: readonly VocabularyEntry[], detail: Detail) => (): void => {
    for (const e of group) {
      state.detail.set(e.slug, detail);
      touched.add(e.slug);
    }
  };
  const cuts: (() => void)[] = [
    ...groups.map((g) => lower(g, "line")),
    () => {
      if (!state.ruleText) return;
      for (const e of entries) if (detailOf(e) === "full" ? invariantsOf(e).length + onFocus.get(e.slug)!.reduce((n, slug) => n + view.transition(slug).rules.length, 0) > 0 : detailOf(e) === "outline" && rules === "text" && invariantsOf(e).length > 0) touched.add(e.slug);
      if (!focused) for (const t of model.transitions) if (t.rules.length > 0) touched.add(`transition ${t.slug}`);
      state.ruleText = false;
    },
    ...(focused ? [] : [() => {
      state.transitions = false;
      for (const t of model.transitions) touched.add(`transition ${t.slug}`);
    }]),
    ...groups.map((g) => lower(g, "omitted")),
    ...(["outline", "line"] as const).flatMap((detail) => entries.filter((e) => focus.has(e.slug)).reverse().map((e) => lower([e], detail))),
  ];
  let out = measured();
  for (const cut of cuts) {
    if (limit === undefined || out.tokens <= limit) break;
    cut();
    out = measured();
  }
  const namesAt = (...details: Detail[]): string[] => entries.filter((e) => details.includes(detailOf(e))).map((e) => e.name);
  const shown = new Set(shownTransitions().map((t) => t.slug));
  return {
    ok: true,
    message: limit !== undefined && out.tokens > limit ? `the text cannot be made shorter than about ${out.tokens} tokens, which is over the limit of ${limit}` : null,
    ...out,
    focus: entries.filter((e) => focus.has(e.slug)).map((e) => e.slug),
    shown: { full: namesAt("full"), outline: namesAt("outline", "line") },
    omitted: namesAt("omitted"),
    omittedTransitions: model.transitions.filter((t) => !shown.has(t.slug)).map((t) => t.slug),
    shortened: shortenedNames(),
    unknown: [],
  };
}

// ---------------------------------------------------------------------------
// The Model YAML as data, and editing its text
// ---------------------------------------------------------------------------

const SECTIONS = ["concepts", "actors", "transitions"] as const;
type SectionName = (typeof SECTIONS)[number];
/** One entry as plain data, in the order its fields are written; an actor with no field is an empty object. */
type EntryData = Record<string, unknown>;
type ModelContent = Record<SectionName, Record<string, EntryData>>;

/** The order fields are written in for an entry that is new. */
const FIELD_ORDER: Record<SectionName, readonly string[]> = {
  concepts: ["kind", "name", "aliases", "identity", "state", "derived", "relations", "invariants", "summary"],
  actors: ["name", "aliases", "summary"],
  transitions: ["concept", "axis", "from", "to", "actors", "touches", "rules", "check", "summary"],
};

const lf = (text: string): string => text.replace(/\r\n?/g, "\n");

/** The YAML's content; null when it does not parse or has the wrong shape. */
function readContent(yaml: string): ModelContent | null {
  const doc = parseYaml(yaml, { uniqueKeys: true });
  if (doc.errors.length > 0) return null;
  let raw: unknown;
  try {
    raw = doc.toJS() ?? {};
  } catch {
    return null;
  }
  const parsed = ModelSchema.safeParse(raw);
  if (!parsed.success) return null;
  const section = (name: SectionName): Record<string, EntryData> => Object.fromEntries(Object.entries(parsed.data[name] ?? {}).map(([slug, entry]) => [slug, { ...(entry ?? {}) }]));
  return { concepts: section("concepts"), actors: section("actors"), transitions: section("transitions") };
}

/** Thrown inside `spliceYaml` when the YAML is laid out in a way it does not edit in place. */
class Unusual extends Error {}

interface YamlStyle {
  readonly indent: number;
  readonly padding: boolean;
}

const styleOptions = (style: YamlStyle) => ({ lineWidth: 0, indent: style.indent, flowCollectionPadding: style.padding, nullStr: "" }) as const;

/** A value as a YAML node: lists of plain values on one line, as `[a, b]`; everything else in block style. */
function valueNode(doc: YamlDocument, value: unknown): YamlNode {
  const node = doc.createNode(value) as YamlNode;
  const flow = (n: unknown): void => {
    if (isSeq(n)) {
      if (n.items.every((i) => isScalar(i))) n.flow = true;
      else n.items.forEach(flow);
    } else if (isMap(n)) n.items.forEach((p) => flow(p.value));
  };
  flow(node);
  return node;
}

/**
 * Makes the entry at `path` hold `next`. A field that did not change keeps
 * its node, so its comments and the order of the keys stay; a field that is
 * new goes to the end.
 */
function setEntry(doc: YamlDocument, path: readonly string[], before: EntryData | null, next: EntryData): void {
  if (Object.keys(next).length === 0) {
    doc.setIn(path, null);
    return;
  }
  const node = doc.getIn(path, true);
  if (!isMap(node) || before === null) {
    doc.setIn(path, valueNode(doc, next));
    return;
  }
  for (const key of Object.keys(before)) if (!(key in next)) node.delete(key);
  // A string is given as it is: a scalar that is there then keeps its style of quoting.
  for (const [key, value] of Object.entries(next)) {
    if (isDeepStrictEqual(before[key], value)) continue;
    const fresh = typeof value === "string" ? value : valueNode(doc, value);
    // A mapping written on one line stays on one line.
    const old = node.get(key, true);
    if (isMap(old) && isMap(fresh) && old.flow === true) fresh.flow = true;
    node.set(key, fresh);
  }
}

const indentLines = (text: string, by: number): string => text.split("\n").map((l) => (l === "" ? l : " ".repeat(by) + l)).join("\n");

/** One entry as YAML text at the given indentation, ending in a line ending. */
function renderEntry(slug: string, entry: EntryData, at: number, style: YamlStyle): string {
  const doc = new YamlDocument({ [slug]: null });
  setEntry(doc, [slug], null, entry);
  return indentLines(doc.toString(styleOptions(style)), at);
}

const renderSection = (name: SectionName, entries: Readonly<Record<string, EntryData>>, style: YamlStyle): string =>
  `${name}:\n${Object.entries(entries).map(([slug, entry]) => renderEntry(slug, entry, style.indent, style)).join("")}`;

interface ContentChange {
  readonly before: ModelContent;
  readonly after: ModelContent;
  /** For an entry that was renamed: its new slug to the one it had. */
  readonly was: Readonly<Record<SectionName, ReadonlyMap<string, string>>>;
}

/**
 * Edits the YAML text in place: only the lines of an entry that changed are
 * written again, an entry that is new goes after the last one of its kind,
 * and every other byte stays as it is, comments included. Throws `Unusual`
 * for a layout it does not handle; `editYaml` then takes another way.
 */
function spliceYaml(yaml: string, change: ContentChange, style: YamlStyle): string {
  const doc = parseYaml(yaml);
  if (doc.errors.length > 0) throw new Unusual();
  const root = doc.contents;
  if (root !== null && (!isMap(root) || root.flow === true)) throw new Unusual();
  const lineStart = (offset: number): number => yaml.lastIndexOf("\n", offset - 1) + 1;
  const edits: { start: number; end: number; text: string }[] = [];
  let appended = "";

  for (const name of SECTIONS) {
    const before = change.before[name];
    const after = change.after[name];
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    const at = root === null ? -1 : root.items.findIndex((p) => isScalar(p.key) && p.key.value === name);
    if (at < 0) {
      if (Object.keys(after).length > 0) appended += renderSection(name, after, style);
      continue;
    }
    const pair = root!.items[at]!;
    const map = pair.value;
    if (!isMap(map) || map.flow === true || map.items.length === 0) throw new Unusual();
    // Where the section ends: at the next key of the model, or with the text.
    const nextKey = root!.items[at + 1]?.key;
    const sectionEnd = isScalar(nextKey) && nextKey.range ? lineStart(nextKey.range[0]) : yaml.length;
    const keys = map.items.map((p) => p.key);
    const starts = keys.map((key) => {
      if (!isScalar(key) || !key.range || typeof key.value !== "string") throw new Unusual();
      const start = lineStart(key.range[0]);
      if (yaml.slice(start, key.range[0]).trim() !== "") throw new Unusual();
      return start;
    });
    const column = (keys[0] as Scalar).range![0] - starts[0]!;
    if (column === 0 || keys.some((key, i) => (key as Scalar).range![0] - starts[i]! !== column)) throw new Unusual();
    // An entry runs to the next one, less the blank lines and the comments at its own depth that lead up to that.
    const ends = starts.map((start, i) => {
      const hard = starts[i + 1] ?? sectionEnd;
      let end = start;
      for (let line = start; line < hard; ) {
        const stop = yaml.indexOf("\n", line);
        const next = stop < 0 || stop >= hard ? hard : stop + 1;
        const text = yaml.slice(line, next);
        const depth = text.length - text.trimStart().length;
        if (text.trim() !== "" && !(text.trimStart().startsWith("#") && depth <= column)) end = next;
        line = next;
      }
      return end;
    });

    const slugs = keys.map((key) => (key as Scalar).value as string);
    if (JSON.stringify(slugs) !== JSON.stringify(Object.keys(before))) throw new Unusual();
    const kept = new Map<string, string>();
    for (const slug of Object.keys(after)) kept.set(change.was[name].get(slug) ?? slug, slug);
    slugs.forEach((old, i) => {
      const slug = kept.get(old);
      if (slug === undefined) {
        edits.push({ start: starts[i]!, end: ends[i]!, text: "" });
        return;
      }
      if (slug === old && isDeepStrictEqual(before[old], after[slug])) return;
      // The entry's own lines, as a document of their own: every comment in them is kept by it.
      const chunk = yaml.slice(starts[i]!, ends[i]!).split("\n").map((l) => l.slice(Math.min(column, l.length - l.trimStart().length))).join("\n");
      const sub = parseYaml(chunk);
      const top = sub.contents;
      if (sub.errors.length > 0 || !isMap(top) || top.items.length !== 1 || !isScalar(top.items[0]!.key)) throw new Unusual();
      (top.items[0]!.key as Scalar).value = slug;
      setEntry(sub, [slug], before[old]!, after[slug]!);
      edits.push({ start: starts[i]!, end: ends[i]!, text: indentLines(sub.toString(styleOptions({ ...style, indent: column })), column) });
    });
    const added = Object.keys(after).filter((slug) => !slugs.includes(change.was[name].get(slug) ?? slug));
    if (added.length > 0) {
      const end = ends[ends.length - 1]!;
      const text = added.map((slug) => renderEntry(slug, after[slug]!, column, { ...style, indent: column })).join("");
      edits.push({ start: end, end, text: end > 0 && yaml[end - 1] !== "\n" ? `\n${text}` : text });
    }
  }

  let out = yaml;
  // From the end, so that earlier offsets stay true. At one place the insertion goes after the removal.
  for (const edit of edits.map((e, i) => ({ ...e, i })).sort((a, b) => b.start - a.start || b.i - a.i)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  if (appended !== "") out = `${out}${out === "" || out.endsWith("\n") ? "" : "\n"}${appended}`;
  return out;
}

/** The whole document through the YAML library: comments and key order stay, the layout of what was not touched may not. */
function rewriteYaml(yaml: string, change: ContentChange, style: YamlStyle): string {
  const doc = parseYaml(yaml);
  if (doc.errors.length > 0) throw new Unusual();
  if (!isMap(doc.contents)) doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
  for (const name of SECTIONS) {
    const before = change.before[name];
    const after = change.after[name];
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    if (!isMap(doc.get(name, true))) doc.set(name, doc.createNode({}));
    const map = doc.get(name, true) as YAMLMap;
    const kept = new Map<string, string>();
    for (const slug of Object.keys(after)) kept.set(change.was[name].get(slug) ?? slug, slug);
    for (const old of Object.keys(before)) {
      const slug = kept.get(old);
      if (slug === undefined) {
        map.delete(old);
        continue;
      }
      const pair = map.items.find((p) => isScalar(p.key) && p.key.value === old) as Pair<Scalar, unknown> | undefined;
      if (pair) pair.key.value = slug;
      setEntry(doc, [name, slug], before[old]!, after[slug]!);
    }
    for (const slug of Object.keys(after)) if (!((change.was[name].get(slug) ?? slug) in before)) setEntry(doc, [name, slug], null, after[slug]!);
  }
  return doc.toString(styleOptions(style));
}

/** The model written out anew: what remains when its text cannot be edited. Comments are lost. */
function renderContent(content: ModelContent, style: YamlStyle): string {
  return SECTIONS.filter((name) => Object.keys(content[name]).length > 0).map((name) => renderSection(name, content[name], style)).join("");
}

/**
 * The YAML with the change made. The text is edited in place where its
 * layout allows, otherwise through the YAML library, and as a last resort
 * written anew; each result is read back and taken only when it holds
 * exactly the content wanted.
 */
export function editYaml(yaml: string, change: ContentChange): string {
  const text = lf(yaml);
  const column = /^( +)\S/m.exec(text)?.[1]?.length;
  // Brackets are padded when most of those in the text are: `{ to: bomb }` or `{to: bomb}`.
  const padded = (text.match(/[{[] +\S/g) ?? []).length;
  const style: YamlStyle = { indent: column === undefined || column > 8 ? 2 : column, padding: padded > (text.match(/[{[]\S/g) ?? []).length };
  const holds = (out: string): boolean => isDeepStrictEqual(readContent(out), change.after);
  for (const way of [spliceYaml, rewriteYaml]) {
    try {
      const out = way(text, change, style);
      if (holds(out)) return out;
    } catch (e) {
      if (!(e instanceof Unusual)) throw e;
    }
  }
  return renderContent(change.after, style);
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export type DomainEntryType = "concept" | "actor" | "transition";

export interface RecordedDomainEntry {
  readonly type: DomainEntryType;
  /** The slug given. */
  readonly slug: string;
  /** The slug it has now, when it was renamed. */
  readonly renamedTo?: string;
  /** `refused` on every entry when the call as a whole was: nothing is written unless all of it holds. */
  readonly outcome: "added" | "updated" | "renamed" | "removed" | "unchanged" | "refused";
  /** What is wrong with this entry, or worth knowing about it. */
  readonly message: string | null;
}

export interface RecordDomainReport {
  readonly ok: boolean;
  readonly document: string | null;
  readonly path: string | null;
  readonly documentCreated: boolean;
  readonly results: readonly RecordedDomainEntry[];
  /** Why nothing was written, one reason each: an entry that does not hold, a model error with its line, a citation that is not in the code. */
  readonly problems: readonly string[];
  /** Worth knowing though nothing is wrong, such as a pointer to a rule that was reworded. */
  readonly notes: readonly string[];
  /** Why nothing was written, in one line; null when it was, or nothing needed writing. */
  readonly message: string | null;
  /**
   * The evidence file and whether the code cited for concepts and transitions
   * was written to it (for a dry run: would be), with that change as a diff.
   * Null when no citation changed.
   */
  readonly evidence: { readonly path: string; readonly written: boolean; readonly diff: string } | null;
  /** The write of the Markdown file. */
  readonly write: WriteSummary;
}

const SECTION_OF: Record<DomainEntryType, SectionName> = { concept: "concepts", actor: "actors", transition: "transitions" };

/** A field as given: undefined keeps, null or an empty list takes out, anything else sets. */
function setField(entry: EntryData, key: string, given: unknown): void {
  if (given === undefined) return;
  if (given === null || (Array.isArray(given) && given.length === 0)) delete entry[key];
  else entry[key] = given;
}

/** A keyed field (`state`, `derived`, `relations`) merged by key: null takes a key out, and the field goes when no key is left. */
function mergeField(entry: EntryData, key: string, given: Record<string, unknown> | null | undefined): void {
  if (given === undefined) return;
  const next: Record<string, unknown> = given === null ? {} : { ...(entry[key] as Record<string, unknown> | undefined) };
  for (const [name, value] of Object.entries(given ?? {})) {
    if (value === null) delete next[name];
    else next[name] = value;
  }
  if (Object.keys(next).length === 0) delete entry[key];
  else entry[key] = next;
}

const inOrder = (name: SectionName, entry: EntryData): EntryData => Object.fromEntries(FIELD_ORDER[name].flatMap((key) => (key in entry ? [[key, entry[key]]] : [])));

/**
 * Creates, updates, renames and removes concepts, actors and transitions in
 * the `## Model` YAML of the domain document (ONT-01), which is created,
 * as `<namespace>.domain` beside the product document, when the project has
 * none. Entries are found by slug. A field left out keeps what the entry
 * has, null takes it out, a list replaces the list, and `state`, `derived`
 * and `relations` are merged by key. Renaming an entry takes along every
 * reference to it in the model and the code it cites.
 *
 * Code given as `sources` for a concept or a transition is checked like a
 * rule's citations (the file is there, the lines are in it and the quote is
 * in the lines) and kept in the document's evidence file (ONT-02).
 *
 * All or nothing. Before anything is written the model that would result is
 * validated as `check` validates it: unique slugs, names and aliases,
 * references that resolve, states an axis declares, and rule addresses that
 * name a rule in force. When anything does not hold, nothing is written and
 * `problems` says what. That is the only refusal there is: no entry needs
 * anybody's approval, and an agent's call is treated as a person's.
 *
 * Only the entries named are written again. The rest of the file stays byte
 * for byte, and so does the YAML of the entries not touched, comments
 * included; within an entry that changes, comments and the order of its
 * keys stay where the YAML library keeps them.
 */
export async function recordDomain(project: Project, input: RecordDomainInput, options: AuthoringOptions = {}): Promise<RecordDomainReport> {
  const acting = actingOf(options, "domain");
  const report = (write: WriteSummary, more: Partial<RecordDomainReport>): RecordDomainReport => ({ ok: false, document: null, path: null, documentCreated: false, results: [], problems: [], notes: [], message: null, evidence: null, write, ...more });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = RecordDomainSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeIssues(parsed.error), problems: [describeIssues(parsed.error)] });
  const data = parsed.data;

  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const found = domainDocuments(set);
  if (found.length > 1) return report(await nothing(), { message: `${found.length} documents are of kind domain (${found.map((d) => d.id).join(", ")}); a project has one. Merge them into one first` });
  const home = found[0] ?? null;
  const id = home?.id ?? data.document ?? defaultDomainId(set);
  if (home === null && set.byId.has(id)) return report(await nothing(), { message: `${id} exists and is not of kind domain; pass document with another ID for the domain document` });
  const path = home?.path ?? documentPathFor(project.specRoot, id);
  const at = { document: home?.id ?? null, path: home?.path ?? null };
  if (home && set.readOnlyPaths.has(home.path)) return report(await nothing(), { ...at, message: `${home.path} has errors that block writes; run \`speckeeper check\`` });
  const block = home?.modelBlock ?? null;
  const before = readContent(block?.yaml ?? "");
  if (home && block && (home.model === null || before === null)) {
    const why = home.diagnostics.filter((d) => d.severity === "error" && MODEL_CODES.has(d.code)).map((d) => `line ${d.line}: ${d.message}`);
    return report(await nothing(), { ...at, problems: why, message: `the Model of ${home.id} cannot be read, so it cannot be changed entry by entry; correct it in ${home.path} first: ${why.join("; ")}` });
  }
  const parsedEvidence = evidence.get(id);
  if (parsedEvidence && !parsedEvidence.ok) return report(await nothing(), { ...at, message: `the evidence of ${id} cannot be read: ${parsedEvidence.message}; run \`speckeeper check\`` });

  // The content wanted: every entry given applied in order, concepts first.
  const after: ModelContent = { concepts: { ...before!.concepts }, actors: { ...before!.actors }, transitions: { ...before!.transitions } };
  const was: Record<SectionName, Map<string, string>> = { concepts: new Map(), actors: new Map(), transitions: new Map() };
  const results: RecordedDomainEntry[] = [];
  const problems: string[] = [];
  /** What to do with the code cited for an entry, by the slug it ends up with. */
  const cite: { kind: "concepts" | "transitions"; slug: string; from: string; code: readonly CodeReference[] | null | undefined; removed: boolean }[] = [];

  const apply = (type: DomainEntryType, given: { slug: string; rename?: string | undefined; remove?: boolean | undefined; sources?: CodeReference[] | null | undefined }, build: (entry: EntryData) => void, needs: string | null): void => {
    const name = SECTION_OF[type];
    const section = after[name];
    const old = section[given.slug];
    const result = (outcome: RecordedDomainEntry["outcome"], message: string | null = null, renamedTo?: string): void => void results.push({ type, slug: given.slug, ...(renamedTo === undefined ? {} : { renamedTo }), outcome, message });
    const refuse = (message: string): void => {
      problems.push(`${type} ${given.slug}: ${message}`);
      result("refused", message);
    };
    if (given.remove) {
      if (old === undefined) return result("unchanged", "there is no such entry");
      delete section[given.slug];
      if (name !== "actors") cite.push({ kind: name, slug: given.slug, from: given.slug, code: undefined, removed: true });
      return result("removed");
    }
    const slug = given.rename ?? given.slug;
    if (old === undefined && given.rename !== undefined) return refuse(`there is no ${type} ${given.slug} to rename`);
    if (slug !== given.slug && section[slug] !== undefined) return refuse(`there is a ${type} ${slug} already`);
    const entry: EntryData = { ...old };
    build(entry);
    if (needs !== null && !(needs in entry)) return refuse(`a new ${type} needs \`${needs}\``);
    const next = inOrder(name, entry);
    if (slug !== given.slug) {
      // The entry keeps its place, and whatever names it follows.
      after[name] = Object.fromEntries(Object.entries(section).map(([key, value]) => (key === given.slug ? [slug, next] : [key, value])));
      was[name].set(slug, was[name].get(given.slug) ?? given.slug);
      was[name].delete(given.slug);
      follow(after, type, given.slug, slug);
    } else section[slug] = next;
    if (name !== "actors") cite.push({ kind: name, slug, from: given.slug, code: given.sources, removed: false });
    if (old === undefined) result("added");
    else if (slug !== given.slug) result("renamed", null, slug);
    else result(isDeepStrictEqual(old, next) && given.sources === undefined ? "unchanged" : "updated");
  };

  /**
   * Pointers as the model keeps them: each by the address taken for it
   * (ADDR-01 to ADDR-03). One at which nothing is found stays as given, and
   * the model's own check says so with its line (ONT-03).
   */
  const taken: string[] = [];
  const pointers = (owner: string, given: readonly string[] | null | undefined): string[] | null | undefined =>
    given == null ? given : [...new Set(given.map((ref) => {
      const rule = resolveRule(set, ref);
      if (!rule.ok && (rule.candidates.length > 0 || !ref.includes("#"))) problems.push(`${owner}: ${rule.message}`);
      if (rule.ok && rule.taken !== null) taken.push(`${owner}: ${rule.taken}`);
      return rule.ok ? rule.address : ref;
    }))];

  for (const c of data.concepts ?? []) {
    apply("concept", c, (entry) => {
      for (const key of ["kind", "name", "aliases", "identity", "summary"] as const) setField(entry, key, c[key]);
      setField(entry, "invariants", pointers(`concept ${c.slug}`, c.invariants));
      mergeField(entry, "state", c.state);
      mergeField(entry, "derived", c.derived);
      mergeField(entry, "relations", c.relations);
    }, "kind");
  }
  for (const a of data.actors ?? []) {
    apply("actor", a, (entry) => {
      for (const key of ["name", "aliases", "summary"] as const) setField(entry, key, a[key]);
    }, null);
  }
  for (const t of data.transitions ?? []) {
    apply("transition", t, (entry) => {
      for (const key of ["concept", "axis", "to", "actors", "touches", "check", "summary"] as const) setField(entry, key, t[key]);
      setField(entry, "rules", pointers(`transition ${t.slug}`, t.rules));
      setField(entry, "from", Array.isArray(t.from) && t.from.length === 1 ? t.from[0] : t.from);
    }, "concept");
  }

  // The code cited, checked as a rule's citations are (ONT-02).
  const time = (options.now?.() ?? new Date()).toISOString();
  const cited: DomainEvidence = { concepts: { ...parsedEvidence?.file.domain?.concepts }, transitions: { ...parsedEvidence?.file.domain?.transitions } };
  for (const c of cite) {
    const entries = cited[c.kind];
    const kept = entries[c.from];
    if (c.from !== c.slug || c.removed) delete entries[c.from];
    if (c.removed) continue;
    if (kept !== undefined && c.from !== c.slug) entries[c.slug] = kept;
    if (c.code === undefined) continue;
    if (c.code === null || c.code.length === 0) {
      delete entries[c.slug];
      continue;
    }
    const checked = await checkCitations(project, c.code, []);
    for (const p of checked.problems) problems.push(`${c.kind === "concepts" ? "concept" : "transition"} ${c.slug}: ${p.reference}: ${p.reason}`);
    if (checked.problems.length > 0) continue;
    const next: DomainEntryEvidence = { commit: checked.commit ?? UNKNOWN_REVISION, time, sources: checked.sources };
    // The same places cited again keep their time, so a rerun changes no bytes.
    entries[c.slug] = kept !== undefined && isDeepStrictEqual(kept.sources, next.sources) && kept.commit === next.commit ? kept : next;
  }
  // Only entries the model has cite code.
  for (const kind of ["concepts", "transitions"] as const) for (const slug of Object.keys(cited[kind])) if (!(slug in after[kind])) delete cited[kind][slug];

  const refused = (more: Partial<RecordDomainReport> = {}): Promise<RecordDomainReport> =>
    nothing().then((write) => report(write, { ...at, results: results.map((r) => (r.outcome === "refused" ? r : { ...r, outcome: "refused" as const })), problems, message: `nothing was written: ${problems.join("; ")}`, ...more }));
  if (problems.length > 0) return refused();

  // The file as it would be, validated before anything is written (ONT-03).
  const yaml = editYaml(block?.yaml ?? "", { before: before!, after, was });
  const operation: EditOperation = { op: "set-section", heading: MODEL_SECTION, body: modelBody(home, yaml) };
  const product = set.documents.find((d) => d.meta?.kind === "product")?.id;
  const create: Omit<NewDocument, "rules"> | null = home ? null : { id, kind: "domain", title: DOMAIN_TITLE, intent: DOMAIN_INTENT, links: product == null ? [] : [{ rel: "related_to", target: product }] };
  let start = home?.bytes ?? null;
  if (start === null) {
    const created = createDocument(create!, { path });
    if (!created.ok) {
      problems.push(created.error.message);
      return refused();
    }
    start = created.bytes;
  }
  const edited = applyOperation(start, operation, { path });
  if (!edited.ok) {
    problems.push(...(edited.error.diagnostics.length > 0 ? edited.error.diagnostics.map((d) => `line ${d.line}: ${d.message}`) : [edited.error.message]));
    return refused();
  }
  const candidate = edited.document;
  const next = buildSpecSet([...set.documents.filter((d) => d.path !== path), candidate]);
  const key = (d: Diagnostic): string => `${d.path}|${d.code}|${d.message}`;
  const known = new Set(set.diagnostics.map(key));
  for (const d of next.diagnostics) {
    if (d.severity !== "error") continue;
    if (d.path === path ? MODEL_CODES.has(d.code) : d.code === "unknown-concept-reference" && !known.has(key(d))) problems.push(`${d.path === path ? "" : `${d.path} `}line ${d.line}: ${d.message}`);
  }
  if (problems.length > 0) return refused();
  const notes = [...taken, ...next.diagnostics.filter((d) => d.path === path && d.code === "superseded-model-rule" && !known.has(key(d))).map((d) => d.message)];

  // What changes: the Markdown, the evidence, both or neither.
  const evidenceFile = evidencePath(id);
  const withDomain = (file: EvidenceFile): Uint8Array | null => {
    const { domain: _, ...rest } = file;
    const out: EvidenceFile = isEmptyDomain(cited) ? rest : { ...rest, domain: cited };
    return isEmptyEvidence(out) ? null : Buffer.from(serializeEvidence(out), "utf8");
  };
  const citedBefore = parsedEvidence?.file.domain ?? { concepts: {}, transitions: {} };
  const evidenceChanged = !isDeepStrictEqual(JSON.parse(JSON.stringify(citedBefore)), JSON.parse(JSON.stringify(cited)));
  // The evidence goes with the Markdown through the one write path, so the run records both (APP-06, SEE-01).
  const request = { documents: [{ path, ...(create ? { create } : {}), steps: [{ operation }], ...(evidenceChanged ? { domain: isEmptyDomain(cited) ? null : cited } : {}) }] };
  const done = { ...at, document: id, path, results, notes };
  if (!edited.changed && home !== null && !evidenceChanged) return report(await nothing(), { ...done, ok: true });

  // The change to the evidence by itself, for the report: the rest of the file is as it is on disk.
  const evidenceDiff = (): string => {
    if (!evidenceChanged) return "";
    const bytes = readIfExists(join(project.projectRoot, evidenceFile));
    const file = bytes === null ? null : parseEvidence(bytes, id);
    return file !== null && !file.ok ? "" : unifiedDiff(evidenceFile, bytes, withDomain(file?.file ?? emptyEvidence(id)));
  };
  const diff = evidenceDiff();
  const args = results.map((r) => `${r.type}:${r.renamedTo ?? r.slug}`);
  const summary = await applyAsRun(project, request, { ...runOptions(options), command: acting.tool, args });
  const wrote = evidenceChanged ? { path: evidenceFile, written: !options.dryRun && summary.outcome === "written" && summary.filesWritten.includes(evidenceFile), diff } : null;
  if (options.dryRun) return report(summary, { ...done, ok: !writeFailed(summary), documentCreated: home === null, evidence: wrote });
  const skipped = summary.filesSkipped.find((f) => f.path === path || f.path === evidenceFile);
  const failure = skipped ? `${skipped.path}: ${skipped.message}` : summary.outcome === "declined" ? "the change was not confirmed: this folder is not in a Git repository, so it needs --yes" : null;
  if (failure !== null) return report(summary, { ...done, document: at.document, path, evidence: wrote, results: results.map((r) => ({ ...r, outcome: "refused" as const, message: failure })), problems: [failure], message: failure });
  return report(summary, { ...done, ok: !writeFailed(summary), documentCreated: home === null, evidence: wrote });
}

/** Takes every reference to a renamed concept or actor along. */
function follow(content: ModelContent, type: DomainEntryType, from: string, to: string): void {
  const swap = (value: unknown): unknown => (Array.isArray(value) ? value.map((v) => (v === from ? to : v)) : value === from ? to : value);
  const rewrite = (name: SectionName, change: (entry: EntryData) => EntryData): void => {
    content[name] = Object.fromEntries(Object.entries(content[name]).map(([slug, entry]) => {
      const next = change(entry);
      return [slug, isDeepStrictEqual(next, entry) ? entry : next];
    }));
  };
  if (type === "concept") {
    rewrite("concepts", (entry) => {
      const relations = entry["relations"] as Record<string, { to: string }> | undefined;
      return relations === undefined ? entry : { ...entry, relations: Object.fromEntries(Object.entries(relations).map(([name, r]) => [name, r.to === from ? { ...r, to } : r])) };
    });
    // A concept that acts is named under `actors` too (ONT-07).
    rewrite("transitions", (entry) => ({ ...entry, ...("concept" in entry ? { concept: swap(entry["concept"]) } : {}), ...("touches" in entry ? { touches: swap(entry["touches"]) } : {}), ...("actors" in entry ? { actors: swap(entry["actors"]) } : {}) }));
  } else if (type === "actor") {
    rewrite("transitions", (entry) => ("actors" in entry ? { ...entry, actors: swap(entry["actors"]) } : entry));
  }
}

/** The body of the Model section with the YAML in its fenced block; every other line of the section as it is. */
function modelBody(home: SpecDocument | null, yaml: string): string {
  const fenced = `\`\`\`yaml\n${yaml}${yaml === "" || yaml.endsWith("\n") ? "" : "\n"}\`\`\``;
  const section = home?.sections.find((s) => s.name === MODEL_SECTION);
  if (!home || !section) return fenced;
  const text = (from: number, to: number): string => Buffer.from(home.bytes.subarray(from, to)).toString("utf8");
  const block = home.modelBlock;
  if (!block) {
    const prose = text(section.headingSpan.end, section.span.end).replace(/\s+$/, "");
    return prose.trim() === "" ? fenced : `${prose}\n\n${fenced}`;
  }
  const tail = text(block.yamlSpan.end, section.span.end);
  // A block that was never closed is closed with the fence it was opened with.
  const closed = text(block.yamlSpan.end, block.span.end).trim() !== "";
  const mark = /^ {0,3}(`{3,}|~{3,})/.exec(text(block.span.start, block.yamlSpan.start))?.[1] ?? "```";
  return `${text(section.headingSpan.end, block.yamlSpan.start)}${yaml}${yaml === "" || yaml.endsWith("\n") ? "" : "\n"}${closed ? tail : `${mark}\n${tail}`}`;
}
