/**
 * Tags: free metadata on documents and rules for planning, as `key: value`
 * in any dimension (`feature: combat`, `layer: domain`). They live in the
 * front matter, so rule lines stay as they are and tags travel with the file:
 *
 *     tags:
 *       feature: combat
 *       layer: [domain, ui]
 *     rule_tags:
 *       LASER-01: { feature: lasers, layer: null }
 *
 * `tags` are defaults for every rule of the document. An entry of `rule_tags`
 * replaces the document's values in the dimensions it names, and no others;
 * `null` or an empty list says the rule has no value there. A value may be
 * a list. A number or boolean is read as the text it is written as.
 *
 * Malformed tags are errors, but the rules of the file still count and can be
 * edited: only the malformed part is left out.
 */
import { isAlias, isMap, isScalar, isSeq } from "yaml";
import type { Document, Node, Pair, YAMLMap } from "yaml";
import { z } from "zod";
import type { Span } from "./source.ts";

export const TAG_KEY_PATTERN = /^[a-z][a-z0-9_-]*$/;
export const MAX_TAG_KEY_CHARS = 50;
export const MAX_TAG_VALUE_CHARS = 100;

/** A dimension's name. */
export const TagKeySchema = z
  .string({ error: "must be a string" })
  .max(MAX_TAG_KEY_CHARS, { error: `must be at most ${MAX_TAG_KEY_CHARS} characters` })
  .regex(TAG_KEY_PATTERN, { error: "must be a tag name such as feature: lower case letters, digits, '-' and '_', starting with a letter" });

/** A tag's value: one line of any text, compared exactly, upper and lower case included. */
export const TagValueSchema = z
  .string({ error: "must be a string" })
  .min(1, { error: "must not be blank" })
  .max(MAX_TAG_VALUE_CHARS, { error: `must be at most ${MAX_TAG_VALUE_CHARS} characters` })
  .refine((s) => s === s.trim(), { error: "must not be blank, nor start or end with white space" })
  .refine((s) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(s), { error: "must be a single line without control characters" });

/** Values by dimension, in the order written. In `ruleTags` an empty list takes an inherited value away. */
export type Tags = Readonly<Record<string, readonly string[]>>;

/** One dimension as written, for diagnostics. */
export interface TagEntry {
  readonly key: string;
  readonly values: readonly string[];
  readonly keySpan: Span;
  /** Null when nothing is written after the key. */
  readonly valueSpan: Span | null;
}

export interface RuleTagEntry {
  /** The rule's local ID as written; it may name no rule. */
  readonly id: string;
  readonly idSpan: Span;
  readonly entries: readonly TagEntry[];
}

/** `tags` and `rule_tags` as read, well-formed parts only. */
export interface FrontMatterTags {
  readonly document: readonly TagEntry[];
  readonly rules: readonly RuleTagEntry[];
}

export const NO_TAGS: FrontMatterTags = { document: [], rules: [] };

/** The values in one dimension; none when there is no such tag. Safe for any key. */
export const tagValues = (tags: Tags, key: string): readonly string[] => (Object.hasOwn(tags, key) ? tags[key]! : []);

/** Entries as a record, dimensions without a value included. */
export const tagRecord = (entries: readonly TagEntry[]): Tags => Object.fromEntries(entries.map((e) => [e.key, e.values]));

/** The document's defaults with a rule's own entry laid over them, dimensions without a value left out. */
export function mergeTags(defaults: Tags, own: Tags | undefined): Tags {
  return Object.fromEntries(Object.entries({ ...defaults, ...own }).filter(([, values]) => values.length > 0));
}

/** `feature=combat, layer=domain`, for people. */
export const formatTags = (tags: Tags): string => Object.entries(tags).flatMap(([key, values]) => values.map((v) => `${key}=${v}`)).join(", ");

type Range = readonly [number, number];

/**
 * Reads both fields from parsed front matter. `span` turns a range of the
 * YAML text into a span of the file; `report` takes a problem and its range.
 */
export function readTags(ydoc: Document, root: YAMLMap, span: (range: Range) => Span, report: (message: string, range: Range) => void): FrontMatterTags {
  const real = (node: unknown): unknown => (isAlias(node) ? node.resolve(ydoc) : node);
  const rangeOf = (node: unknown, fallback: Range): Range => {
    const range = (node as Node | null)?.range;
    return range ? [range[0], range[1]] : fallback;
  };
  const isNothing = (node: unknown): boolean => node === null || node === undefined || (isScalar(node) && node.value === null);

  const valueOf = (node: unknown, where: string, range: Range): string | null => {
    if (!isScalar(node) || node.value === null) {
      report(`${where}: must be a value or a list of values`, range);
      return null;
    }
    const text = typeof node.value === "string" ? node.value : (node.source ?? String(node.value));
    const parsed = TagValueSchema.safeParse(text);
    if (parsed.success) return text;
    report(`${where}: ${parsed.error.issues[0]!.message}`, range);
    return null;
  };

  /** The pairs of a mapping whose keys are plain; anything else is reported. */
  const pairsOf = (given: unknown, where: string, example: string, fallback: Range): { key: string; range: Range; value: unknown }[] => {
    const node = real(given);
    if (isNothing(node)) return [];
    if (!isMap(node)) {
      report(`${where}: must be a mapping such as \`${example}\``, rangeOf(given, fallback));
      return [];
    }
    return node.items.flatMap((pair: Pair) => {
      const range = rangeOf(pair.key, fallback);
      if (isScalar(pair.key)) return [{ key: String(pair.key.value), range, value: pair.value }];
      report(`${where}: a name must be plain text`, range);
      return [];
    });
  };

  const entriesOf = (given: unknown, where: string, fallback: Range): TagEntry[] =>
    pairsOf(given, where, "feature: combat", fallback).flatMap(({ key, range, value }): TagEntry[] => {
      const name = `${where}.${key}`;
      const badKey = TagKeySchema.safeParse(key);
      if (!badKey.success) {
        report(`${name}: ${badKey.error.issues[0]!.message}`, range);
        return [];
      }
      const at = rangeOf(value, range);
      const node = real(value);
      let values: (string | null)[];
      if (isNothing(node)) values = [];
      else if (isSeq(node)) values = node.items.map((item) => valueOf(real(item), name, rangeOf(item, at)));
      else values = [valueOf(node, name, at)];
      if (values.includes(null)) return [];
      return [{ key, values: [...new Set(values as string[])], keySpan: span(range), valueSpan: value === null || at[0] === at[1] ? null : span(at) }];
    });

  const field = (name: string): { value: unknown; range: Range } | null => {
    const pair = root.items.find((p) => isScalar(p.key) && p.key.value === name);
    return pair ? { value: pair.value, range: rangeOf(pair.key, [0, 0]) } : null;
  };
  const tags = field("tags");
  const ruleTags = field("rule_tags");
  return {
    document: tags ? entriesOf(tags.value, "tags", tags.range) : [],
    rules: ruleTags
      ? pairsOf(ruleTags.value, "rule_tags", "LASER-01: { feature: lasers }", ruleTags.range).map(({ key, range, value }) => ({
          id: key,
          idSpan: span(range),
          entries: entriesOf(value, `rule_tags.${key}`, range),
        }))
      : [],
  };
}
