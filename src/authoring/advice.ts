/**
 * What `check` reports, and beside it what the playbook expects of a
 * documented project and is missing. The second part is advice, never an
 * error: a project may have reasons, and a person decides.
 */
import { pointerInForce } from "../context/index.ts";
import { activeRules, aliasDrift, examplesFor, findMentions, formatAddress, loadSpecSet, parseAddress, resolveAddress, tagsFor, unreachableStates } from "../documents/index.ts";
import type { SpecDocument, SpecSet } from "../documents/index.ts";
import { isRuleSection } from "../edits/index.ts";
import { inspectEvidence, loadEvidence } from "../evidence/index.ts";
import type { EvidenceMap } from "../evidence/index.ts";
import { openPlans } from "../plans/index.ts";
import type { Project } from "../project/index.ts";
import { checkCode, inspectTags, readWorkingTree } from "../requirements/index.ts";
import type { SourceReader } from "../requirements/index.ts";
import { REFINES } from "./common.ts";
import { DECISIONS_HEADING, QUESTIONS_HEADING, decisionsOf } from "./decisions.ts";

export type AdviceCode =
  | "no-documents"
  | "no-product-document"
  | "rule-without-example"
  | "document-without-paths"
  | "implementation-detail"
  | "no-decisions"
  | "decision-incomplete"
  | "unknown-rule-named"
  | "shared-rule-id"
  | "documentation-only"
  | "observed-without-citation"
  | "no-rebuild-test"
  // The domain model (ONT-02)
  | "no-domain-document"
  | "alias-in-rule"
  | "unreachable-state"
  | "transition-without-actor"
  | "superseded-model-rule"
  | "domain-source-stale"
  // Plans that are not done
  | "slice-unanswered"
  | "plan-built";

export interface Advice {
  readonly code: AdviceCode;
  /** The document, rule or plan file it is about; null for the project. */
  readonly subject: string | null;
  readonly message: string;
}

export interface ProjectCheck {
  /** False when `check` has an error. Advice never makes it false. */
  readonly ok: boolean;
  readonly counts: { readonly documents: number; readonly rules: number; readonly errors: number; readonly notes: number; readonly advice: number; readonly decisions: number; readonly open_questions: number };
  /** As `speckeeper check` prints them. */
  readonly diagnostics: readonly { readonly severity: string; readonly code: string; readonly message: string; readonly path: string; readonly line: number }[];
  readonly advice: readonly Advice[];
}

const CODE_FILE = /(?<![\w/.-])[\w./-]*\w\.(?:py|pyi|ts|tsx|js|jsx|mjs|cjs|go|rs|java|kt|rb|php|cs|c|cc|cpp|h|hpp|swift|m|scala|sh|sql|html|css|scss|vue|svelte|toml|yaml|yml|json|ini|lock)\b/g;
const CALL = /(?<![\w.])[A-Za-z_][\w.]*\(\)/g;
const DOCUMENTATION = /\.(?:md|markdown|mdx|txt|rst|adoc)$/i;

/** File and function names in text meant to be free of them. Text inside fenced code is skipped: an example of input may look like anything. */
export function implementationNames(markdown: string): string[] {
  let fenced = false;
  const found = new Set<string>();
  for (const line of markdown.split(/\r\n?|\n/)) {
    if (/^ {0,3}(?:`{3,}|~{3,})/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    for (const m of line.matchAll(CODE_FILE)) found.add(m[0]);
    for (const m of line.matchAll(CALL)) found.add(m[0]);
  }
  return [...found];
}

function prose(doc: SpecDocument): string {
  return doc.sections.filter((s) => !isRuleSection(s.name)).map((s) => Buffer.from(doc.bytes.subarray(s.headingSpan.end, s.span.end)).toString("utf8")).join("\n");
}

/**
 * `readSource` gives cited files as they are now, so that code cited for the
 * domain model which is gone is named; without it no file is compared.
 */
export function adviseSet(set: SpecSet, evidence: EvidenceMap, readSource: SourceReader | null = null): Advice[] {
  const advice: Advice[] = [];
  const say = (code: AdviceCode, subject: string | null, message: string): void => void advice.push({ code, subject, message });
  const documents = set.documents.filter((d) => d.id !== null && d.meta !== null && set.byId.get(d.id)!.length === 1);
  if (documents.length === 0) {
    say("no-documents", null, "the project has no specification yet; document_project says how to write one");
    return advice;
  }
  const product = documents.filter((d) => d.meta!.kind === "product");
  if (product.length === 0) say("no-product-document", null, "no document is of kind product: one should say what the project is for, for whom, what it does not do, how the specification is organized and when a rebuild counts as complete");
  else if (!product.some((d) => /rebuild|recreate|re-create|complete when/i.test(prose(d)))) {
    say("no-rebuild-test", product[0]!.id, "the product document does not say how the specification is organized or when a rebuild counts as complete");
  }

  for (const doc of documents) {
    const id = doc.id!;
    const kind = doc.meta!.kind;
    const rules = activeRules(doc).filter((r) => r.id !== null);
    const file = evidence.get(id);
    for (const rule of rules) {
      const address = formatAddress(id, rule.id!);
      if (examplesFor(doc, rule).length === 0) say("rule-without-example", address, "the rule has no example; every rule has one, with concrete values");
      const entry = file?.ok ? file.file.rules[rule.id!] : undefined;
      if (rule.label === "observed") {
        const sources = entry?.sources ?? [];
        if (sources.length === 0) say("observed-without-citation", address, "the rule is observed but cites no code, so nothing shows where it was read from");
        else if (sources.every((s) => DOCUMENTATION.test(s.path))) say("documentation-only", address, `the rule rests on documentation only (${[...new Set(sources.map((s) => s.path))].join(", ")}): cite the code that does it, or say in the rule's document that it is a claim of the documentation`);
      }
      for (const target of tagsFor(doc, rule.id!)[REFINES] ?? []) {
        const address2 = parseAddress(target);
        const found = address2 ? resolveAddress(set, address2) : null;
        if (!found || !found.ok || !found.rule) say("unknown-rule-named", address, `refines names ${target}, which is no rule in force`);
      }
    }
    if (rules.length > 0 && (doc.meta!.paths ?? []).length === 0 && kind !== "decision") {
      say("document-without-paths", id, "the document names no paths, so `sync` cannot tell which code changes concern it; give it the globs of the code it covers");
    }
    if (kind === "product" || kind === "behavior") {
      const names = [...new Set([...implementationNames(prose(doc)), ...rules.flatMap((r) => implementationNames([r.text, ...examplesFor(doc, r).map((e) => e.text)].join("\n")))])];
      if (names.length > 0) {
        say("implementation-detail", id, `a ${kind} document should hold for a rebuild in other technology, and this one names files or functions: ${names.slice(0, 8).join(", ")}${names.length > 8 ? `, and ${names.length - 8} more` : ""}. Say what a user or caller observes, and keep such names in the implementation document, unless a user depends on them`);
      }
    }
  }

  // IDs are unique in a document; across documents a shared one cannot name its rule alone (ADDR-04).
  const holders = new Map<string, string[]>();
  for (const doc of documents) for (const id of new Set(activeRules(doc).flatMap((r) => r.id ?? []))) holders.set(id, [...(holders.get(id) ?? []), doc.id!]);
  const shared = [...holders].filter(([, ids]) => ids.length > 1);
  if (shared.length > 0) {
    say("shared-rule-id", null, `${shared.length === 1 ? "1 rule ID is" : `${shared.length} rule IDs are`} in force in several documents, so ${shared.length === 1 ? "it names" : "each names"} a rule only together with its document: ${shared.map(([id, ids]) => `${id} (${ids.join(", ")})`).join("; ")}. Nothing has to change; a new ID is numbered over the whole project`);
  }

  adviseDomain(set, evidence, readSource, documents, say);

  const record = decisionsOf(set);
  if (record.decisions.length === 0) {
    say("no-decisions", record.document, `no decision is recorded${record.document === null ? ": the project has no document of kind decision" : ""}. Record the few choices a rebuilder would otherwise have to rediscover (engines or models, shipped content, setup and run, platform), one entry each, with record_decisions`);
  }
  for (const d of record.decisions) {
    const missing = [["choice", d.choice], ["why", d.why], ["depends on it", d.depends_on], ["change it in", d.change_in]].filter(([, v]) => v === "").map(([k]) => k);
    if (missing.length > 0) say("decision-incomplete", `${DECISIONS_HEADING}: ${d.title}`, `the decision does not say ${missing.join(", ")}`);
  }
  for (const entry of [...record.decisions.map((d) => ({ where: DECISIONS_HEADING, ...d })), ...record.questions.map((q) => ({ where: QUESTIONS_HEADING, ...q }))]) {
    const gone = entry.rules.filter((a) => {
      const found = resolveAddress(set, parseAddress(a)!);
      return !found.ok || !found.rule;
    });
    if (gone.length > 0) say("unknown-rule-named", `${entry.where}: ${entry.title}`, `it names ${gone.join(", ")}, which ${gone.length === 1 ? "is no rule" : "are no rules"} in force`);
  }
  return advice;
}

/**
 * Advice about the domain model (ONT-02). None of it is an error and none
 * waits for a person: an agent acts on it with `record_domain` or by
 * rewording a rule.
 *
 * - Behavior rules and no document of kind `domain` to name what they are about.
 * - A rule that writes an alias where the concept or actor has a canonical name.
 * - A stored state value no transition leads to.
 * - Transitions that name nobody who causes them, all in one piece of advice (ONT-07).
 * - An `invariants` or `rules` pointer to a rule that was reworded, when the
 *   rule that took its place is in force.
 * - Code cited for a concept or a transition that is no longer there, as a
 *   rule's citation goes stale.
 */
function adviseDomain(set: SpecSet, evidence: EvidenceMap, readSource: SourceReader | null, documents: readonly SpecDocument[], say: (code: AdviceCode, subject: string | null, message: string) => void): void {
  const domain = set.domain;
  if (!set.documents.some((d) => d.meta?.kind === "domain")) {
    const behavior = documents.filter((d) => d.meta!.kind === "behavior" && activeRules(d).length > 0);
    if (behavior.length > 0) {
      say("no-domain-document", null, `${behavior.length === 1 ? "1 behavior document has" : `${behavior.length} behavior documents have`} rules and no document is of kind domain: name the concepts the rules are about, their stored state, the actors and the transitions once, with record_domain, so that every rule uses the same words`);
    }
    return;
  }
  const id = domain?.document.id ?? null;
  if (!domain || id === null) return;

  for (const doc of documents) {
    for (const rule of activeRules(doc)) {
      if (rule.id === null) continue;
      for (const { mention, canonical } of aliasDrift(findMentions(rule.text, domain.vocabulary).mentions)) {
        say("alias-in-rule", formatAddress(doc.id!, rule.id), `the rule writes "${mention.text}", an alias of ${mention.entry.type} ${canonical}; write ${canonical}, the canonical name in ${id}`);
      }
    }
  }
  for (const { concept, axis, values } of unreachableStates(domain.model)) {
    const names = values.map((v) => `\`${v.value}\``).join(", ");
    say("unreachable-state", `${id}: ${concept.slug}.${axis.name}`, `concept ${concept.slug} declares ${names} on \`${axis.name}\` and no transition leads there: record the transition that reaches ${values.length === 1 ? "it" : "them"}, or take the ${values.length === 1 ? "value" : "values"} out, with record_domain`);
  }
  const causeless = domain.model.transitions.filter((t) => t.actors.length === 0).map((t) => t.slug);
  if (causeless.length > 0) {
    say("transition-without-actor", id, `${causeless.length === 1 ? "transition" : "transitions"} ${causeless.join(", ")} ${causeless.length === 1 ? "names" : "name"} nobody under \`actors\`: name whoever the governing rule says does it, an actor or a concept that itself acts, with record_domain`);
  }
  const repoint = (owner: string, field: string, address: string): void => {
    const inForce = pointerInForce(set, address);
    if (inForce !== null && inForce !== address) say("superseded-model-rule", `${id}: ${owner}`, `\`${field}\` of ${owner} names ${address}, which was superseded; ${inForce} is in force in its place. Point to ${inForce} with record_domain`);
  };
  for (const concept of domain.model.concepts) for (const ref of concept.invariants) repoint(`concept ${concept.slug}`, "invariants", ref.value);
  for (const transition of domain.model.transitions) for (const ref of transition.rules) repoint(`transition ${transition.slug}`, "rules", ref.value);

  const parsed = evidence.get(id);
  const cited = parsed?.ok ? parsed.file.domain : undefined;
  if (!cited || readSource === null) return;
  const stale = (owner: string, sources: readonly { path: string; lines: [number, number]; quote?: string | undefined }[]): void => {
    for (const source of sources) {
      const checked = checkCode(source, readSource);
      if (checked.state === "missing") say("domain-source-stale", `${id}: ${owner}`, `the code cited for ${owner} is gone: ${source.path}:${source.lines[0]}-${source.lines[1]} no longer holds the cited ${source.quote === undefined ? "lines" : "quote"}. Cite it again with record_domain`);
    }
  };
  for (const concept of domain.model.concepts) stale(`concept ${concept.slug}`, cited.concepts[concept.slug]?.sources ?? []);
  for (const transition of domain.model.transitions) stale(`transition ${transition.slug}`, cited.transitions[transition.slug]?.sources ?? []);
}

/**
 * Advice about the plans not marked done, each kind once per plan: fully
 * cited slices nobody answered for (BUILD-09), and a plan whose rules are all
 * implemented, which can be closed (VIEW-06).
 */
async function advisePlans(project: Project): Promise<Advice[]> {
  const advice: Advice[] = [];
  for (const plan of (await openPlans(project)).plans) {
    const open = plan.slices.filter((s) => s.answer === "unanswered").map((s) => s.number);
    if (open.length > 0) {
      const one = open.length === 1;
      advice.push({ code: "slice-unanswered", subject: plan.path, message: `${one ? `slice ${open[0]} is` : `slices ${open.join(", ")} are`} fully cited, and nobody has said whether ${one ? "its" : "their"} decisions and domain model changes were recorded or there were none: record them, then call answer_slice${one ? "" : " for each"}` });
    }
    const { total, implemented } = plan.progress;
    if (total > 0 && implemented === total) {
      advice.push({ code: "plan-built", subject: plan.path, message: `${total === 1 ? "the one rule it names is" : `all ${total} rules it names are`} implemented and it is ${plan.status === null ? "not marked done" : `still ${plan.status}`}: it can be closed${open.length > 0 ? " once its slices are answered for" : ""}, by writing \`Status: done\` with the date in the file` });
    }
  }
  return advice;
}

/** Everything there is to advise on, from a specification and evidence already read. */
export async function adviseProject(project: Project, set: SpecSet, evidence: EvidenceMap): Promise<Advice[]> {
  // Only the files the domain model cites are read, to see whether its citations still hold (ONT-02).
  const domainId = set.domain?.document.id ?? null;
  const domainEvidence = domainId === null ? undefined : evidence.get(domainId);
  const cited = domainEvidence?.ok && domainEvidence.file.domain ? [...Object.values(domainEvidence.file.domain.concepts), ...Object.values(domainEvidence.file.domain.transitions)].flatMap((e) => e.sources.map((s) => s.path)) : [];
  return [...adviseSet(set, evidence, cited.length === 0 ? null : await readWorkingTree(project, cited)), ...(await advisePlans(project))];
}

/** `check` and the advice together, from the files as they are. Reads only. */
export async function checkProject(project: Project): Promise<ProjectCheck> {
  const set = await loadSpecSet(project);
  const evidence = await loadEvidence(project.projectRoot);
  const diagnostics = [...set.diagnostics, ...inspectEvidence(set, evidence), ...inspectTags(set, project.tagDimensions ?? [])]
    .map(({ severity, code, message, path, line }) => ({ severity, code, message, path, line }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  const advice = await adviseProject(project, set, evidence);
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const record = decisionsOf(set);
  return {
    ok: errors === 0,
    counts: {
      documents: set.documents.length,
      rules: set.documents.reduce((n, d) => n + activeRules(d).length, 0),
      errors,
      notes: diagnostics.length - errors,
      advice: advice.length,
      decisions: record.decisions.length,
      open_questions: record.questions.length,
    },
    diagnostics,
    advice,
  };
}
