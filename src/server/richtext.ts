/**
 * Markdown from a spec file to the wire model's rich-text nodes. A spec file
 * is untrusted data (PRV-05), so nothing here produces HTML: the output is a
 * closed set of node types, raw HTML in the source becomes a `raw` text node,
 * images become their alt text (the page never fetches anything a spec names)
 * and only http, https and mailto links survive as links. A concept or actor
 * the text names travels as a `ref` node like any other reference (ONT-03).
 */
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Definition, Nodes, Paragraph, Root } from "mdast";
import type { Rich, RichBlock, RichInline, RichRef } from "./shared/model.ts";

/** Where a recognized address, rule ID or relative link leads inside the reader. */
export type RefTarget = Pick<RichRef, "kind" | "docKey" | "ruleKey" | "title" | "slug">;

/** A place where a text names a concept or an actor of the domain model. Offsets are UTF-16 indexes into the text given. */
export interface TextMention {
  readonly start: number;
  readonly end: number;
  /** The name as the text writes it, without the brackets of `[[Name]]`. */
  readonly text: string;
  readonly target: RefTarget;
}

export interface RichOptions {
  /** Resolves `doc.id#RULE-01` (localId set) or a bare document ID (localId null). */
  readonly linkAddress?: (documentId: string, localId: string | null) => RefTarget | null;
  /** Resolves a bare rule ID such as `LASER-02` within the owning document. */
  readonly linkLocalId?: (localId: string) => RefTarget | null;
  /** Resolves a relative Markdown link such as `../git.md`. */
  readonly linkPath?: (url: string) => RefTarget | null;
  /** The concepts and actors a text names, in text order and never overlapping (`findMentions` of the domain model). */
  readonly findMentions?: (text: string) => readonly TextMention[];
}

// An address, a dotted document ID, or a numbered rule ID, not glued to a longer word.
const REFERENCE =
  /(?<![A-Za-z0-9_.#/-])(?:([a-z][a-z0-9_.-]*)#([A-Z][A-Z0-9_-]*)|([a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+)|([A-Z][A-Z0-9_]*-\d+))(?![A-Za-z0-9_#])/g;

type TextOrRef = { t: "text"; v: string } | RichRef;

/** Splits text into plain runs and the references it mentions. */
function withReferences(text: string, options: RichOptions): TextOrRef[] {
  if (text === "") return [];
  if (!options.linkAddress && !options.linkLocalId) return [{ t: "text", v: text }];
  const out: TextOrRef[] = [];
  let at = 0;
  for (const m of text.matchAll(REFERENCE)) {
    let matched = m[0];
    let target: RefTarget | null = null;
    if (m[1] !== undefined && m[2] !== undefined) {
      // A rule ID does not end in punctuation that belongs to the sentence.
      const localId = m[2].replace(/[-_]+$/, "");
      matched = `${m[1]}#${localId}`;
      target = localId === "" ? null : (options.linkAddress?.(m[1], localId) ?? null);
    } else if (m[3] !== undefined) {
      matched = m[3].replace(/[.\-_]+$/, "");
      target = options.linkAddress?.(matched, null) ?? null;
    } else if (m[4] !== undefined) {
      target = options.linkLocalId?.(m[4]) ?? null;
    }
    if (!target) continue;
    if (m.index > at) out.push({ t: "text", v: text.slice(at, m.index) });
    out.push({ t: "ref", ...target, text: matched });
    at = m.index + matched.length;
  }
  if (at < text.length) out.push({ t: "text", v: text.slice(at) });
  return out;
}

/**
 * A text node as plain runs, references and mentions of concepts and actors.
 * An address or rule ID wins over a name inside it. Mentions are found in the
 * whole source where the node is the source's own text, so that what decides
 * a mention (the start of a sentence, inline code) is what the rule's author
 * wrote; a node the parser changed (an escape, an entity) is looked at alone.
 */
function textRuns(node: { readonly value: string; readonly position?: { readonly start: { readonly offset?: number | undefined }; readonly end: { readonly offset?: number | undefined } } | undefined }, state: State): TextOrRef[] {
  const text = node.value;
  const pieces = withReferences(text, state.options);
  const find = state.options.findMentions;
  if (!find || text === "") return pieces;
  const from = node.position?.start.offset;
  const to = node.position?.end.offset;
  let mentions: readonly TextMention[];
  if (from !== undefined && to !== undefined && state.source.slice(from, to) === text) {
    state.mentions ??= find(state.source);
    mentions = state.mentions.filter((m) => m.start >= from && m.end <= to).map((m) => ({ ...m, start: m.start - from, end: m.end - from }));
  } else {
    mentions = find(text);
  }
  if (mentions.length === 0) return pieces;
  const out: TextOrRef[] = [];
  let at = 0;
  for (const piece of pieces) {
    const length = piece.t === "text" ? piece.v.length : piece.text.length;
    if (piece.t === "text") {
      let done = at;
      for (const m of mentions) {
        if (m.start < done || m.end > at + length) continue;
        if (m.start > done) out.push({ t: "text", v: text.slice(done, m.start) });
        out.push({ t: "ref", ...m.target, text: m.text });
        done = m.end;
      }
      if (done < at + length) out.push({ t: "text", v: text.slice(done, at + length) });
    } else {
      out.push(piece);
    }
    at += length;
  }
  return out;
}

function externalUrl(url: string): string | null {
  const u = url.trim();
  return /^(?:https?:\/\/|mailto:)/i.test(u) ? u : null;
}

interface State {
  readonly source: string;
  readonly options: RichOptions;
  readonly definitions: ReadonlyMap<string, Definition>;
  /** True inside a link, where references are not linked again. */
  inLink: boolean;
  /** The mentions of the whole source, found once when first needed. */
  mentions: readonly TextMention[] | null;
}

function plain(nodes: readonly RichInline[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.t === "text" || n.t === "raw") out += n.v;
    else if (n.t === "ref") out += n.text;
    else if (n.t === "break") out += " ";
    else out += plain(n.c);
  }
  return out;
}

function link(url: string, title: string | null | undefined, inner: RichInline[], state: State): RichInline[] {
  if (state.inLink) return inner;
  const external = externalUrl(url);
  if (external !== null) return [{ t: "link", url: external, title: title ?? null, c: inner }];
  const target = state.options.linkPath?.(url) ?? null;
  if (target) return [{ t: "ref", ...target, text: plain(inner) }];
  // javascript:, data:, a path that is not a spec: shown, never followed.
  return [{ t: "dead", url, c: inner }];
}

function inlines(nodes: readonly Nodes[], state: State): RichInline[] {
  const out: RichInline[] = [];
  for (const node of nodes) out.push(...inline(node, state));
  return out;
}

function inside(node: { children: Nodes[] }, state: State): RichInline[] {
  return inlines(node.children, state);
}

function inline(node: Nodes, state: State): RichInline[] {
  switch (node.type) {
    case "text":
      return state.inLink ? [{ t: "text", v: node.value }] : textRuns(node, state);
    case "inlineCode":
      return [{ t: "code", c: state.inLink ? [{ t: "text", v: node.value }] : withReferences(node.value, state.options) }];
    case "emphasis":
      return [{ t: "em", c: inside(node as { children: Nodes[] }, state) }];
    case "strong":
      return [{ t: "strong", c: inside(node as { children: Nodes[] }, state) }];
    case "delete":
      return [{ t: "del", c: inside(node as { children: Nodes[] }, state) }];
    case "break":
      return [{ t: "break" }];
    case "link": {
      const was = state.inLink;
      state.inLink = true;
      const inner = inside(node as { children: Nodes[] }, state);
      state.inLink = was;
      return link(node.url, node.title, inner, state);
    }
    case "linkReference": {
      const def = state.definitions.get(node.identifier);
      const was = state.inLink;
      state.inLink = true;
      const inner = inside(node as { children: Nodes[] }, state);
      state.inLink = was;
      return def ? link(def.url, def.title, inner, state) : inner;
    }
    case "image":
    case "imageReference":
      return [{ t: "raw", v: `[${node.alt ? `image: ${node.alt}` : "image"}]` }];
    case "html": {
      if (/^<!--[\s\S]*-->$/.test(node.value.trim())) return [];
      return [{ t: "raw", v: node.value }];
    }
    case "definition":
      return [];
    default:
      if ("children" in node) return inside(node as { children: Nodes[] }, state);
      if ("value" in node && typeof node.value === "string") return [{ t: "text", v: node.value }];
      return [];
  }
}

// The Markdown parser here has no table extension, and specs use pipe tables.
// A paragraph whose second line is a delimiter row becomes a table.
const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]!;
    if (c === "\\" && line[i + 1] === "|") {
      cell += "|";
      i += 1;
    } else if (c === "`") {
      inCode = !inCode;
      cell += c;
    } else if (c === "|" && !inCode) {
      cells.push(cell);
      cell = "";
    } else {
      cell += c;
    }
  }
  cells.push(cell);
  if (cells.length > 1 && cells[0]!.trim() === "") cells.shift();
  if (cells.length > 1 && cells[cells.length - 1]!.trim() === "") cells.pop();
  return cells.map((c) => c.trim());
}

function table(node: Paragraph, state: State): RichBlock | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return null;
  const lines = state.source.slice(start, end).split(/\r?\n/);
  if (lines.length < 2 || !lines[0]!.includes("|") || !DELIMITER_ROW.test(lines[1]!) || !lines[1]!.includes("-")) {
    return null;
  }
  const header = splitRow(lines[0]!);
  if (splitRow(lines[1]!).length !== header.length) return null;
  const cell = (text: string): RichInline[] => flatten(toRich(text, state.options));
  return {
    t: "table",
    head: header.map(cell),
    rows: lines
      .slice(2)
      .filter((l) => l.trim() !== "")
      .map((l) => {
        const cells = splitRow(l);
        return header.map((_, i) => cell(cells[i] ?? ""));
      }),
  };
}

/** The inline content of blocks, for places that hold one line, such as a table cell. */
function flatten(blocks: Rich): RichInline[] {
  const out: RichInline[] = [];
  for (const b of blocks) {
    if (b.t === "p" || b.t === "heading") out.push(...b.c);
    else if (b.t === "pre") out.push({ t: "code", c: [{ t: "text", v: b.v }] });
  }
  return out;
}

function blocks(nodes: readonly Nodes[], state: State): RichBlock[] {
  const out: RichBlock[] = [];
  for (const node of nodes) out.push(...block(node, state));
  return out;
}

function block(node: Nodes, state: State): RichBlock[] {
  switch (node.type) {
    case "root":
      return blocks(node.children, state);
    case "paragraph": {
      const t = table(node, state);
      if (t) return [t];
      const c = inside(node as { children: Nodes[] }, state);
      return c.length > 0 ? [{ t: "p", c }] : [];
    }
    case "heading":
      return [{ t: "heading", depth: node.depth, c: inside(node as { children: Nodes[] }, state) }];
    case "code":
      return [{ t: "pre", lang: node.lang ?? null, v: node.value }];
    case "blockquote":
      return [{ t: "quote", c: blocks(node.children, state) }];
    case "list":
      return [
        {
          t: "list",
          ordered: node.ordered === true,
          start: node.ordered && typeof node.start === "number" ? node.start : null,
          items: node.children.map((li) => blocks(li.children, state)),
        },
      ];
    case "listItem":
      return blocks(node.children, state);
    case "thematicBreak":
      return [{ t: "hr" }];
    case "html": {
      if (/^<!--[\s\S]*-->$/.test(node.value.trim())) return [];
      return [{ t: "p", c: [{ t: "raw", v: node.value }] }];
    }
    case "definition":
      return [];
    default: {
      const c = inline(node, state);
      return c.length > 0 ? [{ t: "p", c }] : [];
    }
  }
}

/** Parses Markdown (a rule's text, an example, a section body) into rich-text blocks. */
export function toRich(source: string, options: RichOptions = {}): Rich {
  const tree: Root = fromMarkdown(source);
  const definitions = new Map<string, Definition>();
  const collect = (node: Nodes): void => {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if ("children" in node) for (const c of node.children as Nodes[]) collect(c);
  };
  collect(tree);
  return block(tree, { source, options, definitions, inLink: false, mentions: null });
}

/** The text of rich blocks with all markup removed, for search and snippets. */
export function plainText(rich: Rich): string {
  const parts: string[] = [];
  const walk = (b: RichBlock): void => {
    switch (b.t) {
      case "p":
      case "heading":
        parts.push(plain(b.c));
        break;
      case "pre":
        parts.push(b.v);
        break;
      case "quote":
        b.c.forEach(walk);
        break;
      case "list":
        b.items.forEach((item) => item.forEach(walk));
        break;
      case "table":
        parts.push([...b.head, ...b.rows.flat()].map(plain).join(" "));
        break;
      case "hr":
        break;
    }
  };
  rich.forEach(walk);
  return parts.join(" ");
}
