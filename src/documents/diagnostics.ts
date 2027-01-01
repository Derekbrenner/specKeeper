import type { Span } from "./source.ts";

/** An error fails `check`. A note is reported and never fails it. */
export type Severity = "error" | "note";

export type DiagnosticCode =
  // File and front matter
  | "invalid-utf8"
  | "missing-front-matter"
  | "unterminated-front-matter"
  | "invalid-yaml"
  | "duplicate-key"
  | "invalid-front-matter"
  | "unsupported-schema"
  | "invalid-tags"
  // Document structure
  | "duplicate-section"
  | "section-name-case"
  | "missing-id"
  | "invalid-id"
  | "unallocated-id"
  | "duplicate-id"
  | "unknown-marker"
  | "example-marker"
  | "history-marker"
  | "archived-outside-history"
  | "unknown-superseded-target"
  | "orphan-example"
  | "missing-example"
  | "missing-intent"
  | "tags-without-rule"
  // The domain model (ONT-01, ONT-03)
  | "missing-model"
  | "duplicate-model"
  | "invalid-model"
  | "duplicate-model-name"
  | "unknown-model-reference"
  | "undeclared-state"
  | "unreachable-state"
  // Across documents
  | "duplicate-document-id"
  | "unresolved-link"
  | "refines-cycle"
  | "dependency-cycle"
  | "duplicate-domain-document"
  | "unresolved-model-rule"
  | "superseded-model-rule"
  | "unknown-concept-reference"
  | "alias-drift"
  | "unreadable-file"
  | "skipped-symlink"
  | "generated-copy"
  | "missing-spec-root";

export interface Diagnostic {
  readonly severity: Severity;
  readonly code: DiagnosticCode;
  readonly message: string;
  /** Path of the file, relative to the project root, with forward slashes. */
  readonly path: string;
  /** 1-based. Line 1, column 1 when the problem has no narrower location. */
  readonly line: number;
  readonly column: number;
  /** Byte span of the offending text, when there is one. */
  readonly span: Span | null;
  /**
   * True when the tool must not write to this file while the problem stands:
   * malformed files, unknown schema versions, unknown markers, duplicate IDs.
   */
  readonly blocksWrites: boolean;
}

export function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  if (a.column !== b.column) return a.column - b.column;
  if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
  if (a.code !== b.code) return a.code < b.code ? -1 : 1;
  return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
}

export function hasErrors(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === "error");
}
