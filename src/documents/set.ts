import type { Diagnostic, DiagnosticCode, Severity } from "./diagnostics.ts";
import { compareDiagnostics } from "./diagnostics.ts";
import type { SpecDocument, SpecItem } from "./document.ts";
import { activeRules, findRule, ruleInForce } from "./document.ts";
import { aliasDrift, buildVocabulary, findMentions } from "./domain.ts";
import type { DomainModel, ModelValue, Vocabulary } from "./domain.ts";
import type { DocumentLink, LinkRel } from "./frontmatter.ts";
import { formatAddress, parseAddress, parseRuleReference } from "./ids.ts";
import type { Address } from "./ids.ts";
import type { Span } from "./source.ts";

/** The project's domain model with the document that holds it (ONT-01). */
export interface SetDomain {
  readonly document: SpecDocument;
  readonly model: DomainModel;
  /** The model's names, ready for `findMentions`. */
  readonly vocabulary: Vocabulary;
}

/** All documents under a spec root, validated together. */
export interface SpecSet {
  /** In path order. */
  readonly documents: readonly SpecDocument[];
  /** Every diagnostic: per file, across files, and from loading. Sorted by path and line. */
  readonly diagnostics: readonly Diagnostic[];
  /** Documents by ID. An ID claimed by several files maps to all of them. */
  readonly byId: ReadonlyMap<string, readonly SpecDocument[]>;
  /** Paths the tool must not write to. */
  readonly readOnlyPaths: ReadonlySet<string>;
  /**
   * The domain model, when exactly one document is of kind `domain` and its
   * `Model` YAML could be read. Null otherwise: no rule text is bound then.
   */
  readonly domain: SetDomain | null;
}

/**
 * Validates documents against each other (DOC-16 unique IDs, DOC-05 links and
 * cycles, ONT-01 one domain document, ONT-03 the model's rule addresses and
 * the names rules mention) and merges the result with each file's own
 * diagnostics. Pure.
 * `extra` carries diagnostics from loading, such as unreadable files.
 */
export function buildSpecSet(documents: readonly SpecDocument[], extra: readonly Diagnostic[] = []): SpecSet {
  const docs = [...documents].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const diagnostics: Diagnostic[] = [...extra];
  for (const doc of docs) diagnostics.push(...doc.diagnostics);

  const report = (
    doc: SpecDocument,
    severity: Severity,
    code: DiagnosticCode,
    message: string,
    span: Span | null,
    blocksWrites = false,
  ): void => {
    const pos = span && doc.source ? doc.source.positionOfByte(span.start) : { line: 1, column: 1 };
    diagnostics.push({ severity, code, message, path: doc.path, line: pos.line, column: pos.column, span, blocksWrites });
  };

  const byId = new Map<string, SpecDocument[]>();
  for (const doc of docs) {
    if (doc.id === null) continue;
    const list = byId.get(doc.id);
    if (list) list.push(doc);
    else byId.set(doc.id, [doc]);
  }

  for (const [id, holders] of byId) {
    if (holders.length < 2) continue;
    const paths = holders.map((d) => d.path).join(", ");
    for (const doc of holders) {
      const span = doc.frontMatter?.fields.get("id")?.valueSpan ?? null;
      report(doc, "error", "duplicate-document-id", `document ID ${id} is used by ${holders.length} files: ${paths}`, span, true);
    }
  }

  // Links. Only documents with valid front matter have any.
  const edges: Record<LinkRel, Map<string, { to: string; doc: SpecDocument; link: DocumentLink }[]>> = {
    depends_on: new Map(),
    refines: new Map(),
    related_to: new Map(),
  };
  for (const doc of docs) {
    if (doc.id === null) continue;
    for (const link of doc.links) {
      if (!byId.has(link.target)) {
        const accepted = doc.status === "accepted";
        report(
          doc,
          accepted ? "error" : "note",
          "unresolved-link",
          `${link.rel} target ${link.target} is not a document under the spec root${accepted ? "; an accepted document requires resolved links" : ""}`,
          link.span,
        );
        continue;
      }
      const out = edges[link.rel].get(doc.id);
      const edge = { to: link.target, doc, link };
      if (out) out.push(edge);
      else edges[link.rel].set(doc.id, [edge]);
    }
  }

  // Refining in a circle is an error. Depending in a circle is reported for
  // review. Mutual related_to is allowed.
  for (const rel of ["refines", "depends_on"] as const) {
    const graph = edges[rel];
    const reaches = (from: string, goal: string): string[] | null => {
      const cameFrom = new Map<string, string>();
      const queue = [from];
      const seen = new Set(queue);
      while (queue.length > 0) {
        const at = queue.shift()!;
        if (at === goal) {
          const trail = [goal];
          for (let n = goal; n !== from; ) {
            n = cameFrom.get(n)!;
            trail.unshift(n);
          }
          return trail;
        }
        for (const e of graph.get(at) ?? []) {
          if (seen.has(e.to)) continue;
          seen.add(e.to);
          cameFrom.set(e.to, at);
          queue.push(e.to);
        }
      }
      return null;
    };
    for (const [from, out] of graph) {
      for (const edge of out) {
        const back = reaches(edge.to, from);
        if (!back) continue;
        const cycle = [from, ...back].join(" -> ");
        if (rel === "refines") {
          report(edge.doc, "error", "refines-cycle", `refines cycle: ${cycle}`, edge.link.span);
        } else {
          report(edge.doc, "note", "dependency-cycle", `dependency cycle, review it: ${cycle}`, edge.link.span);
        }
      }
    }
  }

  // A project has at most one domain document (ONT-01). With several, none is the vocabulary.
  const domainDocs = docs.filter((d) => d.meta?.kind === "domain");
  if (domainDocs.length > 1) {
    const paths = domainDocs.map((d) => d.path).join(", ");
    for (const doc of domainDocs) {
      const span = doc.frontMatter?.fields.get("kind")?.valueSpan ?? null;
      report(doc, "error", "duplicate-domain-document", `a project has at most one document of kind domain; ${domainDocs.length} files are: ${paths}`, span);
    }
  }
  const holder = domainDocs.length === 1 ? domainDocs[0]! : null;
  const domain: SetDomain | null = holder?.model ? { document: holder, model: holder.model, vocabulary: buildVocabulary(holder.model) } : null;

  if (domain) {
    // Every `invariants` and `rules` address names a rule in force (ONT-03).
    const pointer = (owner: string, ref: ModelValue): void => {
      const problem = pointerProblem(byId, ref.value);
      if (problem === null) return;
      // A superseded rule with a rule in force in its place still resolves: advice to repoint, not an error.
      if (problem.successor) report(domain.document, "note", "superseded-model-rule", `${owner} points to ${ref.value}, ${problem.message}`, ref.span);
      else report(domain.document, "error", "unresolved-model-rule", `${owner} points to ${ref.value}, ${problem.message}`, ref.span);
    };
    for (const concept of domain.model.concepts) for (const ref of concept.invariants) pointer(`invariant of concept ${concept.slug}`, ref);
    for (const transition of domain.model.transitions) for (const ref of transition.rules) pointer(`transition ${transition.slug}`, ref);

    // The names rules mention (ONT-03): an unknown `[[Name]]` is an error, an alias in place of the canonical name is advice.
    for (const doc of docs) {
      const source = doc.source;
      if (!source) continue;
      for (const rule of activeRules(doc)) {
        const base = source.indexOfByte(rule.textSpan.start);
        const span = (m: { start: number; end: number }): Span => source.span(base + m.start, base + m.end);
        const found = findMentions(rule.text, domain.vocabulary);
        const tag = rule.id === null ? "a rule" : `[${rule.id}]`;
        for (const ref of found.unknown) {
          report(doc, "error", "unknown-concept-reference", `${tag} mentions [[${ref.name}]], which is not a concept or actor of ${domain.document.id ?? domain.document.path}`, span(ref));
        }
        for (const { mention, canonical } of aliasDrift(found.mentions)) {
          report(doc, "note", "alias-drift", `${tag} writes "${mention.text}", an alias of ${mention.entry.type} ${canonical}; write ${canonical}`, span(mention));
        }
      }
    }
  }

  diagnostics.sort(compareDiagnostics);
  const readOnlyPaths = new Set<string>();
  for (const d of diagnostics) if (d.blocksWrites) readOnlyPaths.add(d.path);
  return { documents: docs, diagnostics, byId, readOnlyPaths, domain };
}

/**
 * Why a rule address in the model does not name a rule in force; null when it
 * does. `successor` says that a rule in force has taken its place.
 */
function pointerProblem(byId: ReadonlyMap<string, readonly SpecDocument[]>, value: string): { message: string; successor: boolean } | null {
  const no = (message: string): { message: string; successor: boolean } => ({ message, successor: false });
  const address = parseAddress(value);
  if (!address || address.localId === null) return no("which is not a rule address");
  const holders = byId.get(address.documentId) ?? [];
  if (holders.length === 0) return no(`but no document has the ID ${address.documentId}`);
  if (holders.length > 1) return no(`but ${holders.length} files claim the ID ${address.documentId}`);
  const doc = holders[0]!;
  const rule = findRule(doc, address.localId);
  if (!rule) return no(`but ${address.documentId} has no rule ${address.localId}`);
  const inForce = ruleInForce(doc, address.localId);
  if (inForce === rule) return null;
  const successor = inForce?.id != null ? `; ${formatAddress(address.documentId, inForce.id)} is in force in its place` : "";
  return { message: `which is ${rule.label === "superseded" || rule.label === "retired" ? rule.label : "not in force"}${successor}`, successor: inForce?.id != null };
}

export type Resolution =
  | { readonly ok: true; readonly document: SpecDocument; readonly rule: SpecItem | null }
  | { readonly ok: false; readonly reason: "unknown-document" | "ambiguous-document" | "unknown-rule" };

/** Finds the document, and the rule when the address names one, for `doc#ID`. */
export function resolveAddress(set: SpecSet, address: Address): Resolution {
  const holders = set.byId.get(address.documentId);
  if (!holders || holders.length === 0) return { ok: false, reason: "unknown-document" };
  if (holders.length > 1) return { ok: false, reason: "ambiguous-document" };
  const document = holders[0]!;
  if (address.localId === null) return { ok: true, document, rule: null };
  const rule = findRule(document, address.localId);
  return rule ? { ok: true, document, rule } : { ok: false, reason: "unknown-rule" };
}

export type RuleResolution =
  | {
      readonly ok: true;
      readonly document: SpecDocument;
      readonly rule: SpecItem;
      /** The address that was taken: what a result names, whatever was given. */
      readonly address: string;
      /** A sentence naming the address taken, when it is not the one given; null when it is. */
      readonly taken: string | null;
    }
  | {
      readonly ok: false;
      readonly reason: "not-a-rule" | "unknown-document" | "ambiguous-document" | "unknown-rule" | "shared-id";
      /** The refusal in words to act on, the candidates included. */
      readonly message: string;
      /** For `shared-id`: the addresses of the rules in force with the ID. Empty otherwise. */
      readonly candidates: readonly string[];
    };

/**
 * Finds the one rule that was named, as every command and tool that takes a
 * rule's address does. The rule at the address given comes first, archived or
 * not. Without one, the only rule in force with the ID is taken: for a bare
 * ID (ADDR-01) and for an address whose document has no such rule (ADDR-02),
 * a document that does not exist included. Several rules in force with the ID
 * are candidates, and none is taken (ADDR-03).
 *
 * To ask whether an address holds exactly as written, as the checks do, use
 * `resolveAddress`.
 */
export function resolveRule(set: SpecSet, given: string): RuleResolution {
  const no = (reason: (RuleResolution & { ok: false })["reason"], message: string, candidates: readonly string[] = []): RuleResolution => ({ ok: false, reason, message, candidates });
  const named = parseRuleReference(given);
  if (!named) return no("not-a-rule", `"${given}" is not a rule's address; write it as combat.weapons#LASER-01`);
  const { documentId, localId } = named;
  const exact = documentId === null ? null : resolveAddress(set, { documentId, localId });
  if (exact?.ok && exact.rule) return { ok: true, document: exact.document, rule: exact.rule, address: given, taken: null };
  if (exact?.ok === false && exact.reason === "ambiguous-document") return no("ambiguous-document", `several files use the document ID ${documentId}; run \`speckeeper check\``);

  const missing = documentId === null ? null : exact?.ok === false && exact.reason === "unknown-document" ? `no document has the ID ${documentId}` : `no rule [${localId}] in ${documentId}`;
  const found = set.documents.flatMap((document) => (document.id === null || set.byId.get(document.id)!.length > 1 ? [] : activeRules(document).filter((r) => r.id === localId).slice(0, 1).map((rule) => ({ document, rule, address: formatAddress(document.id!, localId) }))));
  if (found.length === 1) {
    const only = found[0]!;
    return { ok: true, ...only, taken: `${missing === null ? `${localId} was given without its document` : missing}: ${only.address}, the only rule in force with that ID, was taken` };
  }
  if (found.length === 0) return no(exact?.ok === false ? exact.reason : "unknown-rule", missing ?? `no rule in force has the ID ${localId}`);
  const candidates = found.map((f) => f.address);
  return no("shared-id", `${missing === null ? "" : `${missing}, and `}${candidates.length} rules in force have the ID ${localId}: name one of ${candidates.join(", ")}`, candidates);
}
