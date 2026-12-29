import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { DOCUMENT_ID_PATTERN, DOCUMENT_KINDS, DOCUMENT_STATUSES, LINK_RELS, SUPPORTED_SCHEMA, parseDocument } from "../documents/index.ts";
import { applyOperations } from "./apply.ts";
import type { EditOptions } from "./apply.ts";
import { NewRuleSchema, describeIssues } from "./operations.ts";
import type { EditOperation } from "./operations.ts";
import type { EditResult } from "./result.ts";

const documentId = z.string().regex(DOCUMENT_ID_PATTERN, { error: "must match ^[a-z][a-z0-9_.-]*$" });
const oneLine = z
  .string()
  .trim()
  .refine((s) => !/[\r\n\u2028\u2029]/.test(s), { error: "must be a single line" });

/** What a new document is made from. Unknown fields are rejected. */
export const NewDocumentSchema = z.strictObject({
  id: documentId,
  kind: z.enum(DOCUMENT_KINDS),
  status: z.enum(DOCUMENT_STATUSES).default("draft"),
  title: oneLine.min(1, { error: "must not be blank" }),
  /** Globs naming the code the document covers. Left out of the file when empty. */
  paths: z.array(z.string().min(1).refine((s) => !/[\r\n]/.test(s), { error: "must be a single line" })).default([]),
  links: z.array(z.strictObject({ rel: z.enum(LINK_RELS), target: documentId })).default([]),
  /** One paragraph on one line. An empty Intent section is written when blank or absent. */
  intent: oneLine.default(""),
  /** Rules to add in order, each as an `add` operation without its `op` field. */
  rules: z.array(NewRuleSchema).default([]),
});
export type NewDocument = z.input<typeof NewDocumentSchema>;

/**
 * Builds a new document: front matter, Intent, Requirements and Examples with
 * LF line endings, then the rules added one by one by the edit engine, so a
 * created document and an edited one are laid out the same way. The result
 * is refused unless it validates with no errors.
 */
export function createDocument(input: NewDocument, options: EditOptions = {}): EditResult {
  const parsed = NewDocumentSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        reason: "invalid-operation",
        message: `invalid document: ${describeIssues(parsed.error)}`,
        operationIndex: null,
        id: null,
        diagnostics: [],
      },
    };
  }
  const d = parsed.data;
  const lines = [
    "---",
    `schema: ${SUPPORTED_SCHEMA}`,
    `id: ${d.id}`,
    `kind: ${d.kind}`,
    `status: ${d.status}`,
    `title: ${yamlScalar(d.title)}`,
  ];
  if (d.paths.length > 0) lines.push("paths:", ...d.paths.map((p) => `  - ${yamlScalar(p)}`));
  if (d.links.length > 0) lines.push("links:", ...d.links.map((l) => `  - {rel: ${l.rel}, target: ${l.target}}`));
  lines.push("---", "", "## Intent");
  if (d.intent !== "") lines.push(d.intent);
  lines.push("", "## Requirements", "", "## Examples", "");
  const scaffold = Buffer.from(lines.join("\n"), "utf8");

  const operations: EditOperation[] = d.rules.map((rule) => ({ op: "add", ...rule }));
  const result = applyOperations(scaffold, operations, options);
  if (!result.ok) return result;
  const document = result.changed ? result.document : parseDocument(scaffold, options.path ?? "document.md");
  const errors = document.diagnostics.filter((x) => x.severity === "error");
  if (errors.length > 0) {
    return {
      ok: false,
      error: {
        reason: "new-errors",
        message: `the document would be invalid: ${errors.map((x) => `line ${x.line}: ${x.message}`).join("; ")}`,
        operationIndex: null,
        id: null,
        diagnostics: errors,
      },
    };
  }
  // A created document is always new bytes, even with no rules.
  return { ok: true, bytes: result.changed ? result.bytes : scaffold, changed: true, document, effects: result.effects };
}

/** A YAML scalar that reads back as `value`: plain when that is safe, otherwise double-quoted. */
function yamlScalar(value: string): string {
  const reads = (source: string, wrap: (v: string) => unknown): boolean => {
    try {
      return JSON.stringify(parseYaml(source)) === JSON.stringify(wrap(value));
    } catch {
      return false;
    }
  };
  const plain = value !== "" && value === value.trim() && !/[\r\n]/.test(value);
  if (plain && reads(`k: ${value}\n`, (v) => ({ k: v })) && reads(`- ${value}\n`, (v) => [v])) return value;
  return JSON.stringify(value);
}
