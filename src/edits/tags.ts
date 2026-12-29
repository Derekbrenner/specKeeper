/**
 * Edits to `tags` and `rule_tags` in the front matter. Each is a byte splice
 * at the place the YAML parser reports, never a rewrite of the YAML: comments,
 * key order, quoting, indentation and line endings of everything else stay.
 */
import { isMap, isScalar, isCollection, isPair, parse as parseYaml, parseDocument as parseYamlDocument } from "yaml";
import type { Node, Pair, YAMLMap } from "yaml";
import { tagValues } from "../documents/index.ts";
import type { SourceText, SpecDocument, Tags } from "../documents/index.ts";
import { EditError } from "./draft.ts";
import type { Draft } from "./draft.ts";

/** What the front matter says, for checking that an edit did its job and nothing else. */
export interface TagSnapshot {
  readonly tags: string;
  /** Entries with something in them. */
  readonly ruleTags: string;
  /** Every other field. */
  readonly fields: string;
}

const sorted = (tags: Tags): [string, readonly string[]][] => Object.entries(tags).sort(([a], [b]) => (a < b ? -1 : 1));
const sameValues = (a: readonly string[], b: readonly string[]): boolean => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export function tagSnapshot(doc: SpecDocument, tags: Tags = doc.tags, ruleTags: ReadonlyMap<string, Tags> = doc.ruleTags): TagSnapshot {
  const { tags: _, rule_tags: __, ...fields } = (doc.frontMatter?.raw ?? {}) as Record<string, unknown>;
  return {
    tags: JSON.stringify(sorted(tags)),
    ruleTags: JSON.stringify([...ruleTags].filter(([, own]) => Object.keys(own).length > 0).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, own]) => [id, sorted(own)])),
    fields: JSON.stringify(fields),
  };
}

/** A value as YAML that reads back as the same string in a block or a flow mapping: plain when that is safe, otherwise double-quoted. */
function scalar(value: string): string {
  const reads = (source: string, wanted: unknown): boolean => {
    try {
      return JSON.stringify(parseYaml(source)) === JSON.stringify(wanted);
    } catch {
      return false;
    }
  };
  if (reads(`k: ${value}\n`, { k: value }) && reads(`{ k: ${value}, l: [${value}, x] }\n`, { k: value, l: [value, "x"] })) return value;
  return JSON.stringify(value);
}

/** One value as a scalar, several as a flow list, none as `null`. */
const render = (values: readonly string[]): string => (values.length === 0 ? "null" : values.length === 1 ? scalar(values[0]!) : `[${values.map(scalar).join(", ")}]`);

// ---------------------------------------------------------------------------
// Places in the YAML
// ---------------------------------------------------------------------------

/** The front matter as the YAML parser sees it, with positions in the whole file's text. */
class Place {
  readonly src: SourceText;
  readonly text: string;
  readonly root: YAMLMap;
  /** Start of the closing `---` line. */
  readonly end: number;
  readonly #start: number;

  constructor(doc: SpecDocument) {
    this.src = doc.source!;
    this.text = this.src.text;
    const { yamlSpan } = doc.frontMatter!;
    this.#start = this.src.indexOfByte(yamlSpan.start);
    this.end = this.src.indexOfByte(yamlSpan.end);
    this.root = parseYamlDocument(this.text.slice(this.#start, this.end), { prettyErrors: false }).contents as unknown as YAMLMap;
  }

  start(node: unknown): number {
    return this.#start + (node as Node).range![0];
  }

  /** End of a key, or of a scalar as the parser gives it. */
  after(node: unknown): number {
    return this.#start + (node as Node).range![1];
  }

  /** Just after a node's last character, without trailing blank space or comments. */
  nodeEnd(node: unknown): number {
    if (isCollection(node) && !node.flow) {
      const last = node.items.at(-1);
      if (isPair(last)) return this.pairEnd(last);
      if (last) return this.nodeEnd(last);
    }
    let end = this.after(node);
    while (end > this.start(node) && /\s/.test(this.text[end - 1]!)) end -= 1;
    return end;
  }

  /** Just after the colon that follows a pair's key; after the key when there is none, as in `{a}`. */
  colon(pair: Pair): number {
    const end = this.after(pair.key);
    return end + (/^\s*:/.exec(this.text.slice(end, this.end))?.[0].length ?? 0);
  }

  /** True when nothing is written as the pair's value. */
  bare(pair: Pair): boolean {
    const { value } = pair;
    return value === null || (isScalar(value) && value.value === null && value.range![0] === value.range![1]);
  }

  pairEnd(pair: Pair): number {
    return this.bare(pair) ? this.colon(pair) : this.nodeEnd(pair.value);
  }
}

const find = (map: YAMLMap, key: string): Pair | undefined => map.items.find((p) => isScalar(p.key) && String(p.key.value) === key);
/** Nothing, `null`, `~` or `{}`: a mapping with no entries. */
const isEmpty = (value: unknown): boolean => value === null || (isScalar(value) && value.value === null) || (isMap(value) && value.items.length === 0);

function splice(draft: Draft, src: SourceText, from: number, to: number, insert: string): void {
  draft.splice(src.byte(from), src.byte(to) - src.byte(from), insert);
}

function byHand(path: readonly string[], why: string): EditError {
  return new EditError("not-writable", `${path.join(".")} in the front matter ${why}; edit it by hand`, path[0] === "rule_tags" ? (path[1] ?? null) : null);
}

/** The whitespace before a key that starts its line. */
function indentOf(place: Place, pair: Pair, path: readonly string[]): string {
  const at = place.start(pair.key);
  const indent = place.text.slice(place.src.lineStart(at), at).replace(/^\ufeff/, "");
  if (!/^[ \t]*$/.test(indent)) throw byHand(path, "is laid out in a way this cannot change safely");
  return indent;
}

/** `value` nested below `rest`, in flow style: `{ LASER-01: { feature: lasers } }`. */
const nested = (rest: readonly string[], value: string): string => (rest.length === 0 ? value : `{ ${rest[0]}: ${nested(rest.slice(1), value)} }`);

/**
 * Writes `value`, already YAML, at `path`, creating what is missing on the
 * way: `tags:` and `rule_tags:` as blocks at the end of the front matter, a
 * rule's own entry as `{ key: value }` on one line, and a field of the front
 * matter itself, such as `paths`, beside its key.
 */
function put(draft: Draft, path: readonly string[], value: string): void {
  const place = new Place(draft.doc);
  const { src, text } = place;
  let map = place.root;
  for (let depth = 0; ; depth += 1) {
    const rest = path.slice(depth + 1);
    const pair = find(map, path[depth]!);
    if (!pair) {
      insertPair(draft, place, map, path, depth, value);
      return;
    }
    if (rest.length > 0 && isMap(pair.value) && pair.value.items.length > 0) {
      map = pair.value;
      continue;
    }
    if (rest.length > 0 && !isEmpty(pair.value)) throw byHand(path.slice(0, depth + 1), "is not a mapping");
    const colon = place.colon(pair);
    if (place.bare(pair)) {
      if (depth === 0 && !map.flow) {
        const line = src.lineEnd(colon);
        splice(draft, src, line.end, line.end, `${indentOf(place, pair, path)}  ${rest[0]}: ${nested(rest.slice(1), value)}${line.eol}`);
      } else {
        const hasColon = text[colon - 1] === ":";
        splice(draft, src, colon, colon, `${hasColon ? "" : ":"} ${nested(rest, value)}`);
      }
      return;
    }
    const start = place.start(pair.value);
    const end = place.nodeEnd(pair.value);
    const written = nested(rest, value);
    if (!isCollection(pair.value) || pair.value.flow) splice(draft, src, start, end, written);
    // A block list starts on a line of its own; what replaces it goes beside the key, before any comment there.
    else if (text.slice(colon, start).trim() === "") splice(draft, src, colon, end, ` ${written}`);
    else splice(draft, src, colon, src.lineEnd(end).end, ` ${written}${text.slice(colon, src.lineStart(start))}`);
    return;
  }
}

function insertPair(draft: Draft, place: Place, map: YAMLMap, path: readonly string[], depth: number, value: string): void {
  const { src, text } = place;
  const key = path[depth]!;
  const rest = path.slice(depth + 1);
  const last = map.items.at(-1)!;
  if (map.flow) {
    const at = place.pairEnd(last);
    splice(draft, src, at, at, `, ${key}: ${nested(rest, value)}`);
    return;
  }
  const indent = indentOf(place, map.items[0]!, path.slice(0, depth));
  let at: number;
  if (depth === 0) {
    at = place.end;
    while (at > 0 && /\s/.test(text[at - 1]!)) at -= 1;
  } else {
    at = place.pairEnd(last);
  }
  const line = src.lineEnd(at);
  const { eol } = line;
  const body = depth === 0 && rest.length > 0 ? `${eol}${indent}  ${rest[0]}: ${nested(rest.slice(1), value)}` : ` ${nested(rest, value)}`;
  splice(draft, src, line.end, line.end, `${indent}${key}:${body}${eol}`);
}

/** Takes the entry at `path` out, and a parent left with nothing in it, not even a comment. */
function drop(draft: Draft, path: readonly string[]): void {
  const place = new Place(draft.doc);
  const { src, text } = place;
  const chain: { map: YAMLMap; pair: Pair }[] = [];
  let map: unknown = place.root;
  for (const key of path) {
    const pair = isMap(map) ? find(map, key) : undefined;
    if (!pair) return;
    chain.push({ map: map as YAMLMap, pair });
    map = pair.value;
  }
  for (let depth = chain.length - 1; ; depth -= 1) {
    const { map: holder, pair } = chain[depth]!;
    const start = place.start(pair.key);
    const end = place.pairEnd(pair);
    const parent = depth > 0 ? chain[depth - 1]!.pair : null;
    if (parent && holder.items.length === 1) {
      const around = holder.flow
        ? text.slice(place.start(holder), start) + text.slice(end, place.nodeEnd(holder))
        : text.slice(place.colon(parent), start);
      if (!around.includes("#")) continue;
    }
    if (!holder.flow) {
      indentOf(place, pair, path.slice(0, depth + 1));
      splice(draft, src, src.lineStart(start), src.lineEnd(end).end, "");
      return;
    }
    const index = holder.items.indexOf(pair);
    const next = holder.items[index + 1];
    const previous = holder.items[index - 1];
    let from = start;
    let to = end;
    if (next && !text.slice(end, place.start(next.key)).includes("#")) to = place.start(next.key);
    else if (!next && previous && !text.slice(place.pairEnd(previous), start).includes("#")) from = place.pairEnd(previous);
    else to += /^\s*,/.exec(text.slice(end))?.[0].length ?? 0;
    splice(draft, src, from, to, "");
    return;
  }
}

/** Gives an entry of `rule_tags` another ID, quoted as it was. */
function rename(draft: Draft, from: string, to: string): void {
  const place = new Place(draft.doc);
  const map = find(place.root, "rule_tags")!.value;
  const key = find(map as YAMLMap, from)!.key;
  const start = place.start(key);
  const quote = /^["']/.exec(place.text.slice(start))?.[0] ?? "";
  splice(draft, place.src, start, place.after(key), `${quote}${to}${quote}`);
}

// ---------------------------------------------------------------------------
// What operations do with them
// ---------------------------------------------------------------------------

export interface TagChange {
  readonly set?: Tags | undefined;
  readonly remove?: readonly string[] | undefined;
  readonly inherit?: readonly string[] | undefined;
}

/**
 * Changes the tags of the document (`id` null) or of one rule, and returns
 * whether anything changed and what the front matter should now say.
 *
 * `rule_tags` holds only what differs from the document: a value equal to the
 * default is not repeated, removing an inherited value writes `null`, and
 * nothing is written for a rule whose tags are already as asked.
 */
export function changeTags(draft: Draft, id: string | null, change: TagChange): { readonly changed: boolean; readonly expected: TagSnapshot } {
  const before = draft.doc;
  const defaults: Tags = id === null ? {} : before.tags;
  const own: Record<string, readonly string[]> = { ...(id === null ? before.tags : before.ruleTags.get(id)) };
  const pathTo = (key: string): string[] => (id === null ? ["tags", key] : ["rule_tags", id, key]);
  let changed = false;
  const dropOwn = (key: string): void => {
    if (!Object.hasOwn(own, key)) return;
    drop(draft, pathTo(key));
    delete own[key];
    changed = true;
  };
  const write = (key: string, values: readonly string[]): void => {
    const effective = Object.hasOwn(own, key) ? own[key]! : tagValues(defaults, key);
    if (sameValues(effective, values)) return;
    if (sameValues(tagValues(defaults, key), values)) return dropOwn(key);
    put(draft, pathTo(key), render(values));
    own[key] = values;
    changed = true;
  };
  for (const key of change.inherit ?? []) dropOwn(key);
  for (const key of change.remove ?? []) write(key, []);
  for (const [key, values] of Object.entries(change.set ?? {})) write(key, [...new Set(values)]);
  const expected = id === null ? tagSnapshot(before, own) : tagSnapshot(before, before.tags, new Map([...before.ruleTags, [id, own]]));
  return { changed, expected };
}

/**
 * Keeps `rule_tags` in step when a rule's ID changes (`to` is the new one) or
 * the rule leaves Requirements (`to` is null). A leftover entry under the new
 * ID was some other rule's and goes. Tags never stand in the way of the
 * operation itself: an entry that cannot be changed safely, for example one
 * that uses YAML anchors, is left as it is and `check` names it.
 */
export function moveTags(draft: Draft, from: string, to: string | null): void {
  const { bytes, doc } = draft;
  const entries = doc.ruleTags;
  if (!entries.has(from) && (to === null || !entries.has(to))) return;
  const wanted = new Map(entries);
  wanted.delete(from);
  if (to !== null) wanted.delete(to);
  const moved = entries.get(from);
  if (to !== null && moved) wanted.set(to, moved);
  const expected = tagSnapshot(doc, doc.tags, wanted);
  const known = doc.diagnostics.filter((d) => d.severity === "error").length;
  try {
    if (to !== null && entries.has(to)) drop(draft, ["rule_tags", to]);
    if (moved) {
      if (to === null) drop(draft, ["rule_tags", from]);
      else rename(draft, from, to);
    }
    const errors = draft.doc.diagnostics.filter((d) => d.severity === "error").length;
    if (draft.doc.writable && errors <= known && JSON.stringify(tagSnapshot(draft.doc)) === JSON.stringify(expected)) return;
  } catch (error) {
    if (!(error instanceof EditError)) throw error;
  }
  draft.bytes = bytes;
  draft.doc = doc;
}

// ---------------------------------------------------------------------------
// Title, paths and links
// ---------------------------------------------------------------------------

export interface MetaChange {
  readonly title?: string | undefined;
  readonly paths?: readonly string[] | undefined;
  readonly links?: readonly { readonly rel: string; readonly target: string }[] | undefined;
}

/**
 * Sets the title, the `paths` list or the `links` list, each as a whole, with
 * the same splices tags are written with. An empty list takes its field out.
 * Returns whether anything changed. Tags and every other field stay.
 */
export function changeMeta(draft: Draft, change: MetaChange): boolean {
  const meta = draft.doc.meta;
  if (meta === null) throw new EditError("not-writable", "the front matter cannot be read");
  let changed = false;
  if (change.title !== undefined && change.title !== meta.title) {
    put(draft, ["title"], JSON.stringify(change.title));
    changed = true;
  }
  const list = (key: "paths" | "links", now: string, wanted: readonly string[]): void => {
    if (now === JSON.stringify(wanted)) return;
    if (wanted.length === 0) drop(draft, [key]);
    else put(draft, [key], `[${wanted.join(", ")}]`);
    changed = true;
  };
  if (change.paths !== undefined) list("paths", JSON.stringify((meta.paths ?? []).map((p) => JSON.stringify(p))), change.paths.map((p) => JSON.stringify(p)));
  if (change.links !== undefined) {
    const flow = (l: { readonly rel: string; readonly target: string }): string => `{rel: ${l.rel}, target: ${l.target}}`;
    list("links", JSON.stringify((meta.links ?? []).map(flow)), change.links.map(flow));
  }
  return changed;
}
