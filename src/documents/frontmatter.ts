import { isMap, isNode, isScalar, parseDocument as parseYaml } from "yaml";
import { z } from "zod";
import type { Diagnostic, DiagnosticCode } from "./diagnostics.ts";
import { DOCUMENT_ID_PATTERN } from "./ids.ts";
import type { SourceText, Span } from "./source.ts";
import { NO_TAGS, readTags } from "./tags.ts";
import type { FrontMatterTags } from "./tags.ts";

export const SUPPORTED_SCHEMA = 1;
export const DOCUMENT_KINDS = ["product", "domain", "behavior", "architecture", "implementation", "decision"] as const;
export const DOCUMENT_STATUSES = ["draft", "accepted", "superseded", "retired"] as const;
export const LINK_RELS = ["depends_on", "refines", "related_to"] as const;

export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];
export type LinkRel = (typeof LINK_RELS)[number];

const documentId = z.string({ error: "must be a string" }).regex(DOCUMENT_ID_PATTERN, {
  error: "must match ^[a-z][a-z0-9_.-]*$",
});

/**
 * Front matter of a schema 1 document. Unknown fields are allowed and kept:
 * the file is never re-serialized, so they survive every edit.
 */
export const FrontMatterSchema = z.looseObject({
  schema: z.literal(SUPPORTED_SCHEMA),
  id: documentId,
  kind: z.enum(DOCUMENT_KINDS, { error: `must be one of ${DOCUMENT_KINDS.join(", ")}` }),
  status: z.enum(DOCUMENT_STATUSES, { error: `must be one of ${DOCUMENT_STATUSES.join(", ")}` }),
  title: z
    .string({ error: "must be a string" })
    .refine((s) => s.trim() !== "", { error: "must not be blank" }),
  paths: z
    .array(z.string({ error: "must be a string" }).min(1, { error: "must not be empty" }), {
      error: "must be a list of globs",
    })
    .optional(),
  links: z
    .array(
      z.looseObject(
        {
          rel: z.enum(LINK_RELS, { error: `must be one of ${LINK_RELS.join(", ")}` }),
          target: documentId,
        },
        { error: "must be a mapping with rel and target" },
      ),
      { error: "must be a list of {rel, target}" },
    )
    .optional(),
});

export type FrontMatterData = z.infer<typeof FrontMatterSchema>;

export interface FrontMatterField {
  /** Span of the key, without the colon. */
  readonly keySpan: Span;
  /** Span of the value node; null when the value is empty. */
  readonly valueSpan: Span | null;
}

export interface DocumentLink {
  readonly rel: LinkRel;
  readonly target: string;
  /** Span of the link's entry in the `links` list. */
  readonly span: Span;
}

export interface FrontMatter {
  /** From the opening `---` through the line ending of the closing `---`. */
  readonly span: Span;
  /** The YAML between the delimiter lines. */
  readonly yamlSpan: Span;
  /** The YAML as plain data, whatever it holds; undefined when it does not parse. */
  readonly raw: unknown;
  /** Validated fields; null when the front matter is invalid or its schema version is unknown. */
  readonly data: FrontMatterData | null;
  /** The `schema` value when it is an integer, otherwise null. */
  readonly schemaVersion: number | null;
  /** The `id` value when it is a well-formed document ID, even if other fields are invalid. */
  readonly id: string | null;
  /** Spans of the top-level keys and values, in file order, unknown fields included. */
  readonly fields: ReadonlyMap<string, FrontMatterField>;
  readonly links: readonly DocumentLink[];
  /** `tags` and `rule_tags`, with spans. Malformed parts are left out and reported. */
  readonly tags: FrontMatterTags;
}

export interface FrontMatterResult {
  readonly frontMatter: FrontMatter | null;
  /** UTF-16 index where the Markdown body starts. */
  readonly bodyStart: number;
  readonly diagnostics: Diagnostic[];
}

const DELIMITER = /^---[ \t]*$/;

export function readFrontMatter(src: SourceText, path: string): FrontMatterResult {
  const text = src.text;
  const diagnostics: Diagnostic[] = [];
  const report = (code: DiagnosticCode, message: string, start: number, end: number = start): void => {
    const pos = src.position(start);
    diagnostics.push({
      severity: "error",
      code,
      message,
      path,
      line: pos.line,
      column: pos.column,
      span: end > start ? src.span(start, end) : null,
      blocksWrites: true,
    });
  };

  const open = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const first = src.lineEnd(open);
  if (!DELIMITER.test(text.slice(open, first.contentEnd)) || first.eol === "") {
    report("missing-front-matter", "file does not start with YAML front matter (`---`)", open);
    return { frontMatter: null, bodyStart: open, diagnostics };
  }

  const yamlStart = first.end;
  let yamlEnd = -1;
  let closeEnd = -1;
  for (let at = yamlStart; at < text.length; ) {
    const line = src.lineEnd(at);
    if (DELIMITER.test(text.slice(at, line.contentEnd))) {
      yamlEnd = at;
      closeEnd = line.end;
      break;
    }
    if (line.end === at) break;
    at = line.end;
  }
  if (yamlEnd < 0) {
    report("unterminated-front-matter", "front matter has no closing `---` line", open, first.contentEnd);
    return { frontMatter: null, bodyStart: text.length, diagnostics };
  }

  const at = (offset: number): number => yamlStart + offset;
  const ydoc = parseYaml(text.slice(yamlStart, yamlEnd), { uniqueKeys: true, prettyErrors: false });
  for (const err of ydoc.errors) {
    const code = err.code === "DUPLICATE_KEY" ? "duplicate-key" : "invalid-yaml";
    report(code, `front matter: ${err.message}`, at(err.pos[0]), at(err.pos[1]));
  }

  const fields = new Map<string, FrontMatterField>();
  const links: DocumentLink[] = [];
  let raw: unknown;
  let data: FrontMatterData | null = null;
  let schemaVersion: number | null = null;
  let id: string | null = null;
  let tags: FrontMatterTags = NO_TAGS;

  const finish = (): FrontMatterResult => ({
    frontMatter: {
      span: src.span(open, closeEnd),
      yamlSpan: src.span(yamlStart, yamlEnd),
      raw,
      data,
      schemaVersion,
      id,
      fields,
      links,
      tags,
    },
    bodyStart: closeEnd,
    diagnostics,
  });

  if (ydoc.errors.length > 0) return finish();

  const root = ydoc.contents;
  if (!isMap(root)) {
    report("invalid-front-matter", "front matter must be a YAML mapping", open, first.contentEnd);
    return finish();
  }
  try {
    raw = ydoc.toJS();
  } catch (e) {
    report("invalid-yaml", `front matter: ${e instanceof Error ? e.message : String(e)}`, open);
    return finish();
  }
  for (const pair of root.items) {
    const key = pair.key;
    if (!isScalar(key) || !key.range) continue;
    const value = pair.value;
    fields.set(String(key.value), {
      keySpan: src.span(at(key.range[0]), at(key.range[1])),
      valueSpan: isNode(value) && value.range ? src.span(at(value.range[0]), at(value.range[1])) : null,
    });
  }

  /** UTF-16 range of the YAML node at a path, or of its nearest existing ancestor. */
  const locate = (pathKeys: readonly PropertyKey[]): [number, number] => {
    for (let n = pathKeys.length; n > 0; n--) {
      const node = ydoc.getIn(pathKeys.slice(0, n), true);
      if (isNode(node) && node.range) return [at(node.range[0]), at(node.range[1])];
    }
    return [open, first.contentEnd];
  };

  const record = raw as Record<string, unknown>;
  if (typeof record["id"] === "string" && DOCUMENT_ID_PATTERN.test(record["id"])) id = record["id"];

  if (!("schema" in record)) {
    report("invalid-front-matter", "front matter: missing required field `schema`", open, first.contentEnd);
    return finish();
  }
  if (typeof record["schema"] !== "number" || !Number.isInteger(record["schema"])) {
    report("invalid-front-matter", "front matter: schema: must be an integer", ...locate(["schema"]));
    return finish();
  }
  schemaVersion = record["schema"];
  if (schemaVersion !== SUPPORTED_SCHEMA) {
    report(
      "unsupported-schema",
      `unsupported schema version ${schemaVersion}; this version reads schema ${SUPPORTED_SCHEMA}. The file is read-only.`,
      ...locate(["schema"]),
    );
    return finish();
  }

  // Tags are planning metadata: a mistake in them is an error to fix, but it neither hides the rules nor blocks edits.
  tags = readTags(
    ydoc,
    root,
    ([start, end]) => src.span(at(start), at(end)),
    (message, [start, end]) => {
      const pos = src.position(at(start));
      const span = end > start ? src.span(at(start), at(end)) : null;
      diagnostics.push({ severity: "error", code: "invalid-tags", message: `front matter: ${message}`, path, line: pos.line, column: pos.column, span, blocksWrites: false });
    },
  );

  const parsed = FrontMatterSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const top = issue.path[0];
      const missing = issue.path.length === 1 && typeof top === "string" && !(top in record);
      if (missing) {
        report("invalid-front-matter", `front matter: missing required field \`${top}\``, open, first.contentEnd);
      } else {
        const where = issue.path.map(String).join(".");
        report("invalid-front-matter", `front matter: ${where}: ${issue.message}`, ...locate(issue.path));
      }
    }
    return finish();
  }

  data = parsed.data;
  (data.links ?? []).forEach((link, i) => {
    const [start, end] = locate(["links", i]);
    links.push({ rel: link.rel, target: link.target, span: src.span(start, end) });
  });
  return finish();
}
