/**
 * Markdown to HTML for the viewer. A spec file is untrusted data, so this is a
 * whitelist renderer: it emits a fixed set of tags and attributes, escapes
 * every piece of text, and never passes raw HTML through. Raw HTML in a spec
 * is shown as text; comments are dropped. Images are never loaded: they are
 * shown as their alt text, so a spec cannot make the page fetch anything.
 */
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Definition, Nodes, Paragraph, Root } from "mdast";

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Where a recognized address, rule ID or relative link leads inside the viewer. */
export interface LinkTarget {
  /** A fragment URL of the viewer, e.g. `#combat.weapons#LASER-01`. */
  readonly href: string;
  /** `missing-rule`: the document exists and the rule does not. */
  readonly kind: "rule" | "document" | "missing-rule";
  readonly title?: string;
}

export interface RenderOptions {
  /** Added to heading depths so document headings nest under the page's own. Default 1. */
  readonly headingShift?: number;
  /** Resolves `doc.id#RULE-01` (localId set) or a bare document ID (localId null). */
  readonly linkAddress?: (documentId: string, localId: string | null) => LinkTarget | null;
  /** Resolves a bare rule ID such as `LASER-02` within the owning document. */
  readonly linkLocalId?: (localId: string) => LinkTarget | null;
  /** Resolves a relative Markdown link such as `../git.md`. */
  readonly linkPath?: (url: string) => LinkTarget | null;
}

/** Tags and attributes this renderer can emit. The escaping test holds it to them. */
export const ALLOWED_TAGS: readonly string[] = [
  "a", "blockquote", "br", "code", "del", "em", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre",
  "span", "strong", "table", "tbody", "td", "th", "thead", "tr", "ul",
];
export const ALLOWED_ATTRIBUTES: readonly string[] = ["class", "href", "title", "rel", "target", "start", "data-lang"];

// An address, a dotted document ID, or a numbered rule ID, not glued to a longer word.
const REFERENCE =
  /(?<![A-Za-z0-9_.#/-])(?:([a-z][a-z0-9_.-]*)#([A-Z][A-Z0-9_-]*)|([a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+)|([A-Z][A-Z0-9_]*-\d+))(?![A-Za-z0-9_#])/g;

function anchor(target: LinkTarget, inner: string): string {
  const title = target.title ? ` title="${escapeHtml(target.title)}"` : "";
  return `<a class="ref ref-${target.kind}" href="${escapeHtml(target.href)}"${title}>${inner}</a>`;
}

/** Escapes text and links the addresses and rule IDs it mentions. */
function linkReferences(text: string, options: RenderOptions): string {
  if (!options.linkAddress && !options.linkLocalId) return escapeHtml(text);
  let out = "";
  let at = 0;
  for (const m of text.matchAll(REFERENCE)) {
    let matched = m[0];
    let target: LinkTarget | null = null;
    if (m[1] !== undefined && m[2] !== undefined) {
      // A rule ID may not end in punctuation that belongs to the sentence.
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
    out += escapeHtml(text.slice(at, m.index)) + anchor(target, escapeHtml(matched));
    at = m.index + matched.length;
  }
  return out + escapeHtml(text.slice(at));
}

function externalHref(url: string): string | null {
  const u = url.trim();
  return /^(?:https?:\/\/|mailto:)/i.test(u) ? u : null;
}

interface State {
  readonly source: string;
  readonly options: RenderOptions;
  readonly definitions: ReadonlyMap<string, Definition>;
  /** True inside a link, where nested anchors are not allowed. */
  inLink: boolean;
}

function link(url: string, title: string | null | undefined, inner: string, state: State): string {
  if (state.inLink) return inner;
  const external = externalHref(url);
  if (external !== null) {
    const t = title ? ` title="${escapeHtml(title)}"` : "";
    return `<a class="external" href="${escapeHtml(external)}"${t} rel="noopener noreferrer" target="_blank">${inner}</a>`;
  }
  const target = state.options.linkPath?.(url) ?? null;
  if (target) return anchor(target, inner);
  // Anything else (javascript:, data:, a path that is not a spec) is not a link here.
  return `<span class="dead-link" title="${escapeHtml(url)}">${inner}</span>`;
}

function children(node: { children: Nodes[] }, state: State): string {
  return node.children.map((c) => render(c, state)).join("");
}

function render(node: Nodes, state: State): string {
  switch (node.type) {
    case "root":
      return children(node as { children: Nodes[] }, state);
    case "paragraph":
      return table(node, state) ?? `<p>${children(node as { children: Nodes[] }, state)}</p>\n`;
    case "heading": {
      const depth = Math.min(6, Math.max(2, node.depth + (state.options.headingShift ?? 1)));
      return `<h${depth}>${children(node as { children: Nodes[] }, state)}</h${depth}>\n`;
    }
    case "text":
      return state.inLink ? escapeHtml(node.value) : linkReferences(node.value, state.options);
    case "emphasis":
      return `<em>${children(node as { children: Nodes[] }, state)}</em>`;
    case "strong":
      return `<strong>${children(node as { children: Nodes[] }, state)}</strong>`;
    case "delete":
      return `<del>${children(node as { children: Nodes[] }, state)}</del>`;
    case "inlineCode":
      return `<code>${state.inLink ? escapeHtml(node.value) : linkReferences(node.value, state.options)}</code>`;
    case "code": {
      const lang = node.lang ? ` data-lang="${escapeHtml(node.lang)}"` : "";
      return `<pre${lang}><code>${escapeHtml(node.value)}</code></pre>\n`;
    }
    case "blockquote":
      return `<blockquote>\n${children(node as { children: Nodes[] }, state)}</blockquote>\n`;
    case "list": {
      const tag = node.ordered ? "ol" : "ul";
      const start = node.ordered && typeof node.start === "number" && node.start !== 1 ? ` start="${node.start}"` : "";
      const items = node.children
        .map((li) => {
          const inner = li.children
            .map((c) =>
              !node.spread && !li.spread && c.type === "paragraph"
                ? (table(c, state) ?? children(c as { children: Nodes[] }, state))
                : render(c, state),
            )
            .join("");
          return `<li>${inner}</li>\n`;
        })
        .join("");
      return `<${tag}${start}>\n${items}</${tag}>\n`;
    }
    case "listItem":
      return `<li>${children(node as { children: Nodes[] }, state)}</li>\n`;
    case "thematicBreak":
      return "<hr>\n";
    case "break":
      return "<br>\n";
    case "link": {
      const was = state.inLink;
      state.inLink = true;
      const inner = children(node as { children: Nodes[] }, state);
      state.inLink = was;
      return link(node.url, node.title, inner, state);
    }
    case "linkReference": {
      const def = state.definitions.get(node.identifier);
      const was = state.inLink;
      state.inLink = true;
      const inner = children(node as { children: Nodes[] }, state);
      state.inLink = was;
      return def ? link(def.url, def.title, inner, state) : inner;
    }
    case "image":
    case "imageReference": {
      const alt = node.alt ? `image: ${node.alt}` : "image";
      return `<span class="image-placeholder">[${escapeHtml(alt)}]</span>`;
    }
    case "html": {
      const value = node.value.trim();
      if (/^<!--[\s\S]*-->$/.test(value)) return "";
      return `<code class="raw-html">${escapeHtml(node.value)}</code>`;
    }
    case "definition":
      return "";
    default:
      // Node types this reader does not know are shown as their text.
      if ("children" in node) return children(node as { children: Nodes[] }, state);
      if ("value" in node && typeof node.value === "string") return escapeHtml(node.value);
      return "";
  }
}

// The Markdown parser here has no table extension, and specs use pipe tables.
// A paragraph whose second line is a delimiter row is rendered as a table.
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

function table(node: Paragraph, state: State): string | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return null;
  const lines = state.source.slice(start, end).split(/\r?\n/);
  if (lines.length < 2 || !lines[0]!.includes("|") || !DELIMITER_ROW.test(lines[1]!) || !lines[1]!.includes("-")) {
    return null;
  }
  const header = splitRow(lines[0]!);
  if (splitRow(lines[1]!).length !== header.length) return null;
  const cell = (tag: "th" | "td", text: string): string =>
    `<${tag}>${renderInline(text, { ...state.options, headingShift: state.options.headingShift })}</${tag}>`;
  const head = `<thead><tr>${header.map((c) => cell("th", c)).join("")}</tr></thead>\n`;
  const rows = lines
    .slice(2)
    .filter((l) => l.trim() !== "")
    .map((l) => {
      const cells = splitRow(l);
      return `<tr>${header.map((_, i) => cell("td", cells[i] ?? "")).join("")}</tr>\n`;
    })
    .join("");
  return `<table>\n${head}<tbody>\n${rows}</tbody>\n</table>\n`;
}

function parse(source: string, options: RenderOptions): { tree: Root; state: State } {
  const tree = fromMarkdown(source);
  const definitions = new Map<string, Definition>();
  const collect = (node: Nodes): void => {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if ("children" in node) for (const c of node.children as Nodes[]) collect(c);
  };
  collect(tree);
  return { tree, state: { source, options, definitions, inLink: false } };
}

/** Renders a block of Markdown: a section body, an Intent, a preamble. */
export function renderMarkdown(source: string, options: RenderOptions = {}): string {
  const { tree, state } = parse(source, options);
  return render(tree, state);
}

/**
 * Renders the text of a rule or example. Text that is one paragraph comes back
 * without the `<p>` wrapper so it can sit inline; anything more is rendered as blocks.
 */
export function renderInline(source: string, options: RenderOptions = {}): string {
  const { tree, state } = parse(source, options);
  const blocks = tree.children.filter((c) => c.type !== "definition");
  const only = blocks[0];
  if (blocks.length === 1 && only && only.type === "paragraph") {
    return table(only, state) ?? children(only as { children: Nodes[] }, state);
  }
  return render(tree, state);
}
