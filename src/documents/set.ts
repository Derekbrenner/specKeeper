import type { Diagnostic, DiagnosticCode, Severity } from "./diagnostics.ts";
import { compareDiagnostics } from "./diagnostics.ts";
import type { SpecDocument, SpecItem } from "./document.ts";
import { findRule } from "./document.ts";
import type { DocumentLink, LinkRel } from "./frontmatter.ts";
import type { Address } from "./ids.ts";
import type { Span } from "./source.ts";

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
}

/**
 * Validates documents against each other (DOC-01 unique IDs, DOC-05 links and
 * cycles) and merges the result with each file's own diagnostics. Pure.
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

  diagnostics.sort(compareDiagnostics);
  const readOnlyPaths = new Set<string>();
  for (const d of diagnostics) if (d.blocksWrites) readOnlyPaths.add(d.path);
  return { documents: docs, diagnostics, byId, readOnlyPaths };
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
