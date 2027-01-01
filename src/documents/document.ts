import { fromMarkdown } from "mdast-util-from-markdown";
import type { Heading, List, ListItem as MdListItem, Nodes, RootContent } from "mdast";
import type { Diagnostic, DiagnosticCode, Severity } from "./diagnostics.ts";
import { compareDiagnostics } from "./diagnostics.ts";
import { readModel } from "./domain.ts";
import type { DomainModel, ModelBlock } from "./domain.ts";
import { readFrontMatter } from "./frontmatter.ts";
import type { DocumentLink, DocumentStatus, FrontMatter, FrontMatterData } from "./frontmatter.ts";
import { isBarePrefix, isLocalId, nextLocalId, parseMarker } from "./ids.ts";
import type { MarkerKind, RuleLabel } from "./ids.ts";
import { SourceText } from "./source.ts";
import type { LineEnding, Span } from "./source.ts";
import { mergeTags, tagRecord } from "./tags.ts";
import type { Tags } from "./tags.ts";

/** The sections the tool gives meaning to. Every other section is `other` and left alone. */
export type SectionRole = "intent" | "requirements" | "examples" | "history" | "other";
export type ItemSection = "requirements" | "examples" | "history";

const SECTION_ROLES: Readonly<Record<string, SectionRole>> = {
  Intent: "intent",
  Requirements: "requirements",
  Examples: "examples",
  History: "history",
};

/** A marker in braces directly after an item's ID tag. */
export interface Marker {
  /** Span of the braces and their contents, e.g. `{observed}`. */
  readonly span: Span;
  /** The text between the braces. */
  readonly raw: string;
  readonly kind: MarkerKind;
  /** The superseding ID for `{superseded ID}`, otherwise null. */
  readonly target: string | null;
}

/** One top-level list item under Requirements, Examples or History. */
export interface SpecItem {
  readonly section: ItemSection;
  /**
   * The name of the sub-section of Requirements the item stands under (DOC-14);
   * null for a rule before the first level 3 heading and for every item under
   * Examples or History, which are flat.
   */
  readonly subsection: string | null;
  /**
   * `rule` for items under Requirements and for marked items under History.
   * `example` for items under Examples and for unmarked items under History.
   */
  readonly role: "rule" | "example";
  /**
   * The item's whole lines: from the start of the line holding the list marker
   * (indentation included) through the line ending of its last line. Replacing
   * or removing this span replaces or removes exactly this item.
   */
  readonly span: Span;
  /** Whitespace before the list marker. */
  readonly indent: string;
  /** The list marker as written: `-`, `*`, `+`, `1.` or `1)`. */
  readonly bullet: string;
  readonly bulletSpan: Span;
  /** Whitespace between the list marker and the content. */
  readonly bulletGap: string;
  readonly ordered: boolean;
  /** The terminator of the item's last line; `""` when the file ends without one. */
  readonly lineEnding: LineEnding;
  /** The text inside the leading brackets; null when the item has no ID tag. */
  readonly id: string | null;
  /** Span of the tag with its brackets, e.g. `[LASER-01]`. */
  readonly tagSpan: Span | null;
  /** Span of the ID inside the brackets. */
  readonly idSpan: Span | null;
  readonly marker: Marker | null;
  /** Trust label for a rule (no marker means confirmed); null for an example. */
  readonly label: RuleLabel | null;
  /**
   * Span of the item's text: after the tag, the marker and the whitespace that
   * follows them, up to the end of the item's content, line ending excluded.
   */
  readonly textSpan: Span;
  readonly text: string;
  /** 1-based line of the list marker. */
  readonly line: number;
}

/**
 * A sub-section of Requirements (DOC-14): a level 3 heading, optional prose
 * under it, and the rules that stand under it up to the next level 3 heading
 * or the end of Requirements.
 */
export interface SubSection {
  /** The heading text, e.g. `Blast shapes`. */
  readonly name: string;
  /** From the start of the heading line to the start of the next sub-section heading or the end of Requirements. */
  readonly span: Span;
  /** The heading's line, line ending included. */
  readonly headingSpan: Span;
  /**
   * The whole lines of prose between the heading and the sub-section's first
   * rule, or its end when it has no rule, without the blank lines around them.
   * Empty, at `headingSpan.end`, when there is none.
   */
  readonly proseSpan: Span;
  /** The prose as written, without its last line ending; `""` when there is none. */
  readonly prose: string;
  /**
   * Byte offset just after the last nonblank line of the sub-section, its line
   * ending included. Equals `headingSpan.end` when nothing follows the heading.
   */
  readonly contentEnd: number;
  /** The rules under the heading, in file order. */
  readonly items: readonly SpecItem[];
  /** 1-based line of the heading. */
  readonly line: number;
}

export interface Section {
  /** The heading text, e.g. `Requirements`. */
  readonly name: string;
  readonly role: SectionRole;
  /** From the start of the heading line to the start of the next section heading or end of file. */
  readonly span: Span;
  /** The heading's line or lines, line ending included. */
  readonly headingSpan: Span;
  /** Everything in the section after the heading. */
  readonly bodySpan: Span;
  /**
   * Byte offset just after the last nonblank line of the section, its line
   * ending included. Equals `headingSpan.end` when the body is blank.
   */
  readonly contentEnd: number;
  /** False when the body holds nothing but blank lines and comments. */
  readonly hasContent: boolean;
  /** Top-level list items, in file order. Empty for sections with role `intent` or `other`. */
  readonly items: readonly SpecItem[];
  /**
   * The sub-sections of Requirements, in file order (DOC-14). Empty for every
   * other section: Examples and History are flat, and level 3 headings in prose
   * sections are prose.
   */
  readonly subsections: readonly SubSection[];
  /** 1-based line of the heading. */
  readonly line: number;
}

/** A spec file as read. Never serialized: edits replace byte spans of `bytes`. */
export interface SpecDocument {
  /** Path relative to the project root, with forward slashes. */
  readonly path: string;
  /** The file exactly as read. */
  readonly bytes: Uint8Array;
  /** Decoded text and offset translation; null when the file is not UTF-8. */
  readonly source: SourceText | null;
  readonly hasBom: boolean;
  /** The line ending the file uses most; `\n` for a file with no line endings. */
  readonly lineEnding: "\n" | "\r\n";
  readonly endsWithNewline: boolean;
  readonly frontMatter: FrontMatter | null;
  /** Validated front matter; null when missing, invalid or of an unknown schema version. */
  readonly meta: FrontMatterData | null;
  /** The document ID when it could be read, even from an otherwise invalid file. */
  readonly id: string | null;
  readonly status: DocumentStatus | null;
  readonly links: readonly DocumentLink[];
  /** The document's own tags: defaults for each of its rules. */
  readonly tags: Tags;
  /** What `rule_tags` says, by local ID: what differs from `tags`. An empty list takes a default away. Use `tagsFor` for a rule's tags. */
  readonly ruleTags: ReadonlyMap<string, Tags>;
  /** Level 2 sections in file order. */
  readonly sections: readonly Section[];
  /** Rules under Requirements, in file order, whatever their marker. */
  readonly rules: readonly SpecItem[];
  /** Items under Examples. */
  readonly examples: readonly SpecItem[];
  /** Items under History: marked items are archived rules, unmarked ones their examples. */
  readonly history: readonly SpecItem[];
  /**
   * The domain model of a document of kind `domain` (ONT-01): its concepts,
   * actors and transitions. Null for every other document, and for a domain
   * document whose `Model` YAML is missing or cannot be read.
   */
  readonly model: DomainModel | null;
  /** The fenced `yaml` block under `## Model` of a domain document, also when its YAML is wrong; otherwise null. */
  readonly modelBlock: ModelBlock | null;
  /** Problems found in this file alone. Cross-document problems come from `buildSpecSet`. */
  readonly diagnostics: readonly Diagnostic[];
  /** False when any diagnostic of this file blocks writes. */
  readonly writable: boolean;
}

/**
 * Parses and validates one spec file from its bytes. Pure: no file system,
 * Git, network or model. Never throws on bad input; problems are diagnostics.
 */
export function parseDocument(bytes: Uint8Array, path: string): SpecDocument {
  const decoded = SourceText.decode(bytes);
  if (!(decoded instanceof SourceText)) {
    const before = SourceText.decode(bytes.subarray(0, decoded.invalidAt));
    const pos = before instanceof SourceText ? before.position(before.text.length) : { line: 1, column: 1 };
    return {
      path,
      bytes,
      source: null,
      hasBom: false,
      lineEnding: "\n",
      endsWithNewline: false,
      frontMatter: null,
      meta: null,
      id: null,
      status: null,
      links: [],
      tags: {},
      ruleTags: new Map(),
      sections: [],
      rules: [],
      examples: [],
      history: [],
      model: null,
      modelBlock: null,
      diagnostics: [
        {
          severity: "error",
          code: "invalid-utf8",
          message: `file is not valid UTF-8 (byte offset ${decoded.invalidAt})`,
          path,
          line: pos.line,
          column: pos.column,
          span: { start: decoded.invalidAt, end: decoded.invalidAt + 1 },
          blocksWrites: true,
        },
      ],
      writable: false,
    };
  }

  const src = decoded;
  const text = src.text;
  const fm = readFrontMatter(src, path);
  const diagnostics: Diagnostic[] = [...fm.diagnostics];
  const report = (
    severity: Severity,
    code: DiagnosticCode,
    message: string,
    span: Span,
    blocksWrites = false,
  ): void => {
    const pos = src.positionOfByte(span.start);
    diagnostics.push({ severity, code, message, path, line: pos.line, column: pos.column, span, blocksWrites });
  };

  const sections = readSections(src, fm.bodyStart);
  const frontMatter = fm.frontMatter;
  const meta = frontMatter?.data ?? null;

  // A file of an unknown schema version is read but not judged: its rules may differ.
  const unknownSchema = frontMatter !== null && frontMatter.schemaVersion !== null && meta === null &&
    fm.diagnostics.some((d) => d.code === "unsupported-schema");
  if (!unknownSchema) validateBody(sections, meta?.status ?? null, report);

  const tags = frontMatter?.tags ?? { document: [], rules: [] };
  const ruleIds = new Set(sections.flatMap((s) => s.items).filter((i) => i.role === "rule").map((i) => i.id));
  for (const { id, idSpan } of tags.rules) {
    if (!ruleIds.has(id)) report("note", "tags-without-rule", `rule_tags names [${id}], which is not a rule in this document`, idSpan);
  }

  // The model of a domain document. It is read beside the rules, never in place of them (ONT-01).
  const domain = meta?.kind === "domain" ? readModel(src, path, sections) : null;
  if (domain) diagnostics.push(...domain.diagnostics);

  const itemsOf = (role: SectionRole): SpecItem[] =>
    sections.filter((s) => s.role === role).flatMap((s) => s.items);

  diagnostics.sort(compareDiagnostics);
  return {
    path,
    bytes,
    source: src,
    hasBom: text.charCodeAt(0) === 0xfeff,
    lineEnding: dominantLineEnding(text),
    endsWithNewline: /[\r\n]$/.test(text),
    frontMatter,
    meta,
    id: frontMatter?.id ?? null,
    status: meta?.status ?? null,
    links: frontMatter?.links ?? [],
    tags: tagRecord(tags.document),
    ruleTags: new Map(tags.rules.map((r) => [r.id, tagRecord(r.entries)])),
    sections,
    rules: itemsOf("requirements"),
    examples: itemsOf("examples"),
    history: itemsOf("history"),
    model: domain?.model ?? null,
    modelBlock: domain?.block ?? null,
    diagnostics,
    writable: !diagnostics.some((d) => d.blocksWrites),
  };
}

function dominantLineEnding(text: string): "\n" | "\r\n" {
  let crlf = 0;
  let lf = 0;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
    if (i > 0 && text.charCodeAt(i - 1) === 0x0d) crlf += 1;
    else lf += 1;
  }
  return crlf > lf ? "\r\n" : "\n";
}

// ---------------------------------------------------------------------------
// Structure: sections and list items with spans
// ---------------------------------------------------------------------------

function plainText(node: Nodes): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  if ("children" in node) return (node.children as Nodes[]).map(plainText).join("");
  return "";
}

function isComment(node: RootContent): boolean {
  return node.type === "html" && /^<!--[\s\S]*-->\s*$/.test(node.value.trim());
}

function readSections(src: SourceText, bodyStart: number): Section[] {
  const text = src.text;
  // The Markdown parser decides what is a heading or a list item, so anything
  // inside fenced or indented code, HTML blocks and comments is ignored.
  const tree = fromMarkdown(text.slice(bodyStart));
  const abs = (offset: number | undefined): number => bodyStart + (offset ?? 0);

  interface Open {
    heading: Heading;
    start: number;
    headingEnd: number;
    nodes: RootContent[];
  }
  const open: Open[] = [];
  for (const node of tree.children) {
    if (node.type === "heading" && node.depth === 2 && node.position) {
      open.push({
        heading: node,
        start: src.lineStart(abs(node.position.start.offset)),
        headingEnd: src.lineEnd(abs(node.position.end.offset)).end,
        nodes: [],
      });
    } else {
      open[open.length - 1]?.nodes.push(node);
    }
  }

  return open.map((o, i): Section => {
    const end = open[i + 1]?.start ?? text.length;
    const name = plainText(o.heading).trim();
    const role = SECTION_ROLES[name] ?? "other";
    let last = end;
    while (last > o.headingEnd && /\s/.test(text[last - 1]!)) last -= 1;
    const contentEnd = last > o.headingEnd ? src.lineEnd(last).end : o.headingEnd;
    const items: SpecItem[] = [];
    const subsections: SubSection[] = [];
    if (role === "requirements" || role === "examples" || role === "history") {
      // A level 3 heading under Requirements opens a sub-section (DOC-14).
      // Anywhere else, and at any other depth, a heading is passed over.
      let sub: OpenSubSection | null = null;
      const close = (to: number): void => {
        if (sub) subsections.push(closeSubSection(src, sub, to));
      };
      for (const node of o.nodes) {
        if (role === "requirements" && node.type === "heading" && node.depth === 3 && node.position) {
          const start = src.lineStart(abs(node.position.start.offset));
          close(start);
          sub = {
            name: plainText(node).trim(),
            start,
            headingEnd: src.lineEnd(abs(node.position.end.offset)).end,
            firstItem: null,
            items: [],
          };
          continue;
        }
        if (node.type !== "list") continue;
        for (const li of node.children) {
          const item = readItem(src, bodyStart, node, li, role, sub?.name ?? null);
          if (!item) continue;
          items.push(item);
          if (sub) {
            sub.firstItem ??= src.lineStart(abs(li.position!.start.offset));
            sub.items.push(item);
          }
        }
      }
      close(end);
    }
    return {
      name,
      role,
      span: src.span(o.start, end),
      headingSpan: src.span(o.start, o.headingEnd),
      bodySpan: src.span(o.headingEnd, end),
      contentEnd: src.byte(contentEnd),
      hasContent: o.nodes.some((n) => !isComment(n)),
      items,
      subsections,
      line: src.position(o.start).line,
    };
  });
}

interface OpenSubSection {
  name: string;
  /** UTF-16 index of the start of the heading line. */
  start: number;
  /** UTF-16 index just after the heading line's terminator. */
  headingEnd: number;
  /** UTF-16 index of the start of the line of the first rule; null while there is none. */
  firstItem: number | null;
  items: SpecItem[];
}

/** Works out a sub-section's spans once the index it ends at is known. */
function closeSubSection(src: SourceText, sub: OpenSubSection, end: number): SubSection {
  const text = src.text;
  const nonblankEnd = (from: number, to: number): number => {
    let last = to;
    while (last > from && /\s/.test(text[last - 1]!)) last -= 1;
    return last > from ? src.lineEnd(last).end : from;
  };
  // Prose: what stands between the heading and the first rule, or the end.
  const proseLimit = sub.firstItem ?? end;
  const proseEnd = nonblankEnd(sub.headingEnd, proseLimit);
  let proseStart = sub.headingEnd;
  while (proseStart < proseEnd && /\s/.test(text[proseStart]!)) proseStart += 1;
  proseStart = proseEnd > sub.headingEnd ? src.lineStart(proseStart) : sub.headingEnd;
  return {
    name: sub.name,
    span: src.span(sub.start, end),
    headingSpan: src.span(sub.start, sub.headingEnd),
    proseSpan: src.span(proseStart, proseEnd),
    prose: text.slice(proseStart, proseEnd).replace(/(?:\r\n?|\n)$/, ""),
    contentEnd: src.byte(nonblankEnd(sub.headingEnd, end)),
    items: sub.items,
    line: src.position(sub.start).line,
  };
}

const BULLET = /^(?:[-+*]|\d{1,9}[.)])/;
const TAG = /^\[([^\]\r\n]*)\]/;
const MARKER = /^([ \t]*)\{([^}\r\n]*)\}/;

function readItem(
  src: SourceText,
  bodyStart: number,
  list: List,
  li: MdListItem,
  section: ItemSection,
  subsection: string | null,
): SpecItem | null {
  if (!li.position) return null;
  const text = src.text;
  const bulletStart = bodyStart + (li.position.start.offset ?? 0);
  const bullet = BULLET.exec(text.slice(bulletStart, bulletStart + 12))?.[0];
  if (bullet === undefined) return null;
  const lineStart = src.lineStart(bulletStart);
  const bulletEnd = bulletStart + bullet.length;

  // End of content: the parser's end, pulled back over any trailing blank space.
  let contentEnd = Math.max(bulletEnd, bodyStart + (li.position.end.offset ?? 0));
  while (contentEnd > bulletEnd && /\s/.test(text[contentEnd - 1]!)) contentEnd -= 1;
  const lastLine = src.lineEnd(contentEnd);

  let at = bulletEnd;
  while (at < contentEnd && (text[at] === " " || text[at] === "\t")) at += 1;
  const bulletGap = text.slice(bulletEnd, at);

  let id: string | null = null;
  let tagSpan: Span | null = null;
  let idSpan: Span | null = null;
  let marker: Marker | null = null;
  const tag = TAG.exec(text.slice(at, contentEnd));
  if (tag) {
    id = tag[1]!;
    tagSpan = src.span(at, at + tag[0].length);
    idSpan = src.span(at + 1, at + tag[0].length - 1);
    at += tag[0].length;
    const m = MARKER.exec(text.slice(at, contentEnd));
    if (m) {
      const start = at + m[1]!.length;
      const end = at + m[0].length;
      marker = { span: src.span(start, end), raw: m[2]!, ...parseMarker(m[2]!.trim()) };
      at = end;
    }
    while (at < contentEnd && (text[at] === " " || text[at] === "\t")) at += 1;
  }

  const role = section === "requirements" || (section === "history" && marker !== null) ? "rule" : "example";
  return {
    section,
    subsection,
    role,
    span: src.span(lineStart, lastLine.end),
    indent: text.slice(lineStart, bulletStart),
    bullet,
    bulletSpan: src.span(bulletStart, bulletEnd),
    bulletGap,
    ordered: list.ordered === true,
    lineEnding: lastLine.eol,
    id,
    tagSpan,
    idSpan,
    marker,
    label: role === "rule" ? (marker === null ? "confirmed" : marker.kind) : null,
    textSpan: src.span(at, contentEnd),
    text: text.slice(at, contentEnd),
    line: src.position(bulletStart).line,
  };
}

// ---------------------------------------------------------------------------
// Validation within one document (DOC-02 to DOC-04)
// ---------------------------------------------------------------------------

type Report = (
  severity: Severity,
  code: DiagnosticCode,
  message: string,
  span: Span,
  blocksWrites?: boolean,
) => void;

function validateBody(sections: readonly Section[], status: DocumentStatus | null, report: Report): void {
  const seenRoles = new Map<SectionRole, Section>();
  for (const s of sections) {
    if (s.role === "other") {
      const expected = Object.keys(SECTION_ROLES).find((n) => n.toLowerCase() === s.name.toLowerCase());
      if (expected) {
        report("note", "section-name-case", `section "${s.name}" is not read as ${expected}; write it "${expected}"`, s.headingSpan);
      }
      continue;
    }
    const first = seenRoles.get(s.role);
    if (first) {
      report("error", "duplicate-section", `second ${s.name} section; the first is on line ${first.line}`, s.headingSpan, true);
    } else {
      seenRoles.set(s.role, s);
    }
  }

  const items = sections.flatMap((s) => s.items);
  const where = (item: SpecItem): Span => item.tagSpan ?? item.bulletSpan;

  // IDs are well formed.
  const usable: SpecItem[] = [];
  for (const item of items) {
    if (item.id === null) {
      report("error", "missing-id", `list item under ${sectionName(item.section)} does not start with an ID in brackets`, where(item));
    } else if (!isLocalId(item.id)) {
      report("error", "invalid-id", `ID "${item.id}" does not match ^[A-Z][A-Z0-9_-]*$`, where(item));
    } else {
      usable.push(item);
      if (item.role === "rule" && isBarePrefix(item.id)) {
        report("note", "unallocated-id", `[${item.id}] has no number yet; \`speckeeper check --fix\` allocates one`, where(item));
      }
    }
  }

  // Markers.
  for (const item of usable) {
    const marker = item.marker;
    if (!marker) continue;
    if (item.section === "examples") {
      report("error", "example-marker", `example [${item.id}] carries a marker {${marker.raw}}; examples take none`, marker.span);
    } else if (marker.kind === "unknown") {
      report("error", "unknown-marker", `unknown marker {${marker.raw}} on [${item.id}]; the file is read-only`, marker.span, true);
    } else if (item.section === "history" && (marker.kind === "observed" || marker.kind === "disputed")) {
      report("error", "history-marker", `[${item.id}] in History must be {superseded ID} or {retired}, not {${marker.raw}}`, marker.span);
    } else if (item.section === "requirements" && (marker.kind === "superseded" || marker.kind === "retired")) {
      report("note", "archived-outside-history", `[${item.id}] is {${marker.raw}} but still under Requirements; archived rules belong in History`, marker.span);
    }
  }

  // Rule IDs are unique across active and archived rules.
  const rules = usable.filter((i) => i.role === "rule");
  const ruleById = new Map<string, SpecItem>();
  for (const rule of rules) {
    const first = ruleById.get(rule.id!);
    if (first) {
      const reuse = first.section !== rule.section ? " (an archived ID is never reused)" : "";
      report("error", "duplicate-id", `duplicate rule ID [${rule.id}]; first used on line ${first.line}${reuse}`, where(rule), true);
    } else {
      ruleById.set(rule.id!, rule);
    }
  }
  for (const rule of rules) {
    const target = rule.marker?.kind === "superseded" ? rule.marker.target : null;
    if (target !== null && (target === rule.id || !ruleById.has(target))) {
      report("error", "unknown-superseded-target", `[${rule.id}] is superseded by [${target}], which is not a rule in this document`, rule.marker!.span);
    }
  }

  // Examples belong to a rule in the same part of the document.
  const requirementIds = new Set(rules.filter((r) => r.section === "requirements").map((r) => r.id!));
  const historyIds = new Set(rules.filter((r) => r.section === "history").map((r) => r.id!));
  const exampleIds = new Set<string>();
  for (const item of usable) {
    if (item.role !== "example") continue;
    if (item.section === "examples") {
      exampleIds.add(item.id!);
      if (!requirementIds.has(item.id!)) {
        const hint = historyIds.has(item.id!) ? "; its rule is archived, so the example belongs in History" : "";
        report("error", "orphan-example", `example [${item.id}] has no rule under Requirements${hint}`, where(item));
      }
    } else if (!historyIds.has(item.id!)) {
      report("error", "orphan-example", `[${item.id}] in History has no marker and no archived rule with that ID`, where(item));
    }
  }

  // Every confirmed rule of an accepted document has an example.
  for (const rule of rules) {
    if (rule.section !== "requirements" || exampleIds.has(rule.id!)) continue;
    if (rule.label === "observed") {
      report("note", "missing-example", `observed rule [${rule.id}] has no example`, where(rule));
    } else if (rule.label === "confirmed" || rule.label === "disputed") {
      const accepted = status === "accepted";
      report(
        accepted ? "error" : "note",
        "missing-example",
        `${rule.label} rule [${rule.id}] has no example${accepted ? "; an accepted document requires one" : ""}`,
        where(rule),
      );
    }
  }

  if (status === "accepted") {
    const intent = seenRoles.get("intent");
    if (!intent) {
      const anchor = sections[0]?.headingSpan ?? { start: 0, end: 0 };
      report("error", "missing-intent", "an accepted document requires an Intent section", anchor);
    } else if (!intent.hasContent) {
      report("error", "missing-intent", "an accepted document requires a nonempty Intent", intent.headingSpan);
    }
  }
}

function sectionName(section: ItemSection): string {
  return section === "requirements" ? "Requirements" : section === "examples" ? "Examples" : "History";
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export function findSection(doc: SpecDocument, role: Exclude<SectionRole, "other">): Section | null {
  return doc.sections.find((s) => s.role === role) ?? null;
}

/**
 * The sub-section of Requirements with this name, compared without regard to
 * case or to the amount of white space; the first one when several match.
 */
export function findSubSection(doc: SpecDocument, name: string): SubSection | null {
  const key = subSectionKey(name);
  return findSection(doc, "requirements")?.subsections.find((s) => subSectionKey(s.name) === key) ?? null;
}

/** What two sub-section names are compared by. */
export function subSectionKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Rules under Requirements that are in force: confirmed, observed or disputed. */
export function activeRules(doc: SpecDocument): SpecItem[] {
  return doc.rules.filter((r) => r.label === "confirmed" || r.label === "observed" || r.label === "disputed");
}

/** Superseded and retired rules, wherever they sit. */
export function archivedRules(doc: SpecDocument): SpecItem[] {
  return [...doc.rules, ...doc.history].filter(
    (r) => r.role === "rule" && (r.label === "superseded" || r.label === "retired"),
  );
}

/**
 * The rule in force that stands where this one stood: the rule itself when it
 * is in force, otherwise the end of its `{superseded ID}` chain. Null when the
 * chain ends in a retired rule, a missing one or a circle. This is how a
 * pointer to a reworded rule finds its successor.
 */
export function ruleInForce(doc: SpecDocument, localId: string): SpecItem | null {
  const seen = new Set<string>();
  for (let id: string | null = localId; id !== null && !seen.has(id); ) {
    seen.add(id);
    const rule = findRule(doc, id);
    if (!rule) return null;
    if (rule.section === "requirements" && (rule.label === "confirmed" || rule.label === "observed" || rule.label === "disputed")) return rule;
    id = rule.marker?.kind === "superseded" ? rule.marker.target : null;
  }
  return null;
}

/** The rule with this local ID: under Requirements first, then in History. */
export function findRule(doc: SpecDocument, localId: string): SpecItem | null {
  return (
    doc.rules.find((r) => r.id === localId) ??
    doc.history.find((r) => r.role === "rule" && r.id === localId) ??
    null
  );
}

/** Examples of a rule, from the part of the document the rule lives in. */
export function examplesFor(doc: SpecDocument, rule: SpecItem): SpecItem[] {
  const pool = rule.section === "history" ? doc.history : doc.examples;
  return pool.filter((i) => i.role === "example" && i.id === rule.id);
}

/** The entries of `rule_tags` that name no rule of the document, active or archived: the ones `check` notes as `tags-without-rule`. */
export function staleTagIds(doc: SpecDocument): string[] {
  const ruleIds = new Set(doc.sections.flatMap((s) => s.items).filter((i) => i.role === "rule").map((i) => i.id));
  return [...doc.ruleTags.keys()].filter((id) => !ruleIds.has(id));
}

/** A rule's tags: the document's, with what `rule_tags` says about the rule laid over them. */
export function tagsFor(doc: SpecDocument, localId: string | null): Tags {
  return mergeTags(doc.tags, localId === null ? undefined : doc.ruleTags.get(localId));
}

/** Every local ID the document has used, active or archived, rules and examples. */
export function usedLocalIds(doc: SpecDocument): string[] {
  const ids = new Set<string>();
  for (const item of [...doc.rules, ...doc.examples, ...doc.history]) {
    if (item.id !== null && isLocalId(item.id)) ids.add(item.id);
  }
  return [...ids];
}

/**
 * The ID a new rule with this prefix would get in this document. `reserved`
 * names IDs the text no longer shows but that are spent, such as those of
 * rejected rules (DOC-11).
 */
export function allocateLocalId(doc: SpecDocument, prefix: string, reserved: Iterable<string> = []): string {
  return nextLocalId(prefix, [...usedLocalIds(doc), ...reserved]);
}
