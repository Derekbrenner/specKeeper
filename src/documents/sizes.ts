import { z } from "zod";
import type { Section, SpecDocument } from "./document.ts";
import type { Span } from "./source.ts";

/**
 * How large a specification is, part by part (SIZE-01). Characters are counted
 * from the file; tokens are characters divided by a constant, an estimate that
 * is good for comparing two runs and for nothing else.
 */
export const CHARACTERS_PER_TOKEN = 4;

/** The parts with something to count, in the order they are shown. `rest` follows them. */
export const SIZE_PARTS = ["rules", "examples", "prose", "decisions"] as const;
export type SizePart = (typeof SIZE_PARTS)[number];

const amount = { characters: z.int().min(0), estimatedTokens: z.int().min(0) };
const PartSizeSchema = z.strictObject({ count: z.int().min(0), ...amount });
const AmountSchema = z.strictObject(amount);

export const SpecSizeSchema = z.strictObject({
  /** The text of the rules under Requirements, without IDs and markers. */
  rules: PartSizeSchema,
  /** The text of the items under Examples. */
  examples: PartSizeSchema,
  /** Intent, the descriptions of sub-sections and every other section; `count` is how many of them hold text. */
  prose: PartSizeSchema,
  /** The entries of a decisions document. */
  decisions: PartSizeSchema,
  /** Everything else in the file: front matter, headings, IDs, markers, History and blank lines. */
  rest: AmountSchema,
  total: AmountSchema,
});
export type SpecSize = z.infer<typeof SpecSizeSchema>;
export type PartSize = z.infer<typeof PartSizeSchema>;

export const ProjectSizeSchema = z.strictObject({
  /** Always true: tokens are worked out from characters and never measured. */
  tokensAreEstimates: z.literal(true),
  charactersPerToken: z.literal(CHARACTERS_PER_TOKEN),
  /** Every document, by path. */
  documents: z.array(z.strictObject({ path: z.string(), id: z.string().nullable(), size: SpecSizeSchema })),
  total: SpecSizeSchema,
});
export type ProjectSize = z.infer<typeof ProjectSizeSchema>;

export function estimateTokens(characters: number): number {
  return Math.round(characters / CHARACTERS_PER_TOKEN);
}

/** Characters as a reader counts them: one for a letter outside the basic plane too. */
function characters(text: string): number {
  let n = 0;
  for (const _ of text) n += 1;
  return n;
}

const amountOf = (n: number): { characters: number; estimatedTokens: number } => ({ characters: n, estimatedTokens: estimateTokens(n) });

export function emptySize(): SpecSize {
  const part = (): PartSize => ({ count: 0, ...amountOf(0) });
  return { rules: part(), examples: part(), prose: part(), decisions: part(), rest: amountOf(0), total: amountOf(0) };
}

/** Level 3 headings outside fenced code: the entries of a decisions section. */
function entries(body: string): number {
  let fence: string | null = null;
  let n = 0;
  for (const line of body.split(/\r\n|\r|\n/)) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark !== undefined) {
      if (fence === null) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
    } else if (fence === null && /^ {0,3}###[ \t]+\S/.test(line)) n += 1;
  }
  return n;
}

/** The descriptions of a section's sub-sections (DOC-14): the text between a level 3 heading and its rules. */
function descriptions(section: Section): readonly Span[] {
  return section.subsections.map((s) => s.proseSpan);
}

/**
 * The size of one document. Pure, and total by construction: `rest` is what
 * the other parts leave of the file, so the parts always add up to `total`.
 * A file that is not UTF-8 has no parts; its bytes are all `rest`.
 */
export function documentSize(doc: SpecDocument): SpecSize {
  const size = emptySize();
  const source = doc.source;
  if (source === null) {
    size.rest = amountOf(doc.bytes.length);
    size.total = amountOf(doc.bytes.length);
    return size;
  }
  const tally = { rules: 0, examples: 0, prose: 0, decisions: 0 };
  const count = { rules: 0, examples: 0, prose: 0, decisions: 0 };
  for (const rule of doc.rules) {
    count.rules += 1;
    tally.rules += characters(rule.text);
  }
  for (const example of doc.examples) {
    count.examples += 1;
    tally.examples += characters(example.text);
  }
  const isDecisions = doc.meta?.kind === "decision";
  const prose = (span: Span): void => {
    const text = source.slice(span).trim();
    if (text === "") return;
    count.prose += 1;
    tally.prose += characters(text);
  };
  for (const section of doc.sections) {
    if (section.role === "intent") prose(section.bodySpan);
    else if (section.role === "requirements") descriptions(section).forEach(prose);
    else if (section.role === "other") {
      if (!isDecisions) prose(section.bodySpan);
      else {
        const text = source.slice(section.bodySpan).trim();
        count.decisions += entries(text);
        tally.decisions += characters(text);
      }
    }
  }
  for (const part of SIZE_PARTS) size[part] = { count: count[part], ...amountOf(tally[part]) };
  const total = characters(source.text);
  size.total = amountOf(total);
  size.rest = amountOf(total - tally.rules - tally.examples - tally.prose - tally.decisions);
  return size;
}

/** Sizes added up. Tokens are estimated again from the sum, so a total is never a sum of rounded figures. */
export function addSizes(sizes: readonly SpecSize[]): SpecSize {
  const sum = emptySize();
  const add = (pick: (s: SpecSize) => { characters: number }): { characters: number; estimatedTokens: number } =>
    amountOf(sizes.reduce((n, s) => n + pick(s).characters, 0));
  for (const part of SIZE_PARTS) sum[part] = { count: sizes.reduce((n, s) => n + s[part].count, 0), ...add((s) => s[part]) };
  sum.rest = add((s) => s.rest);
  sum.total = add((s) => s.total);
  return sum;
}

/** The size of every document, in the order given, and of them all together. */
export function projectSize(documents: readonly SpecDocument[]): ProjectSize {
  const sized = documents.map((doc) => ({ path: doc.path, id: doc.id, size: documentSize(doc) }));
  return { tokensAreEstimates: true, charactersPerToken: CHARACTERS_PER_TOKEN, documents: sized, total: addSizes(sized.map((d) => d.size)) };
}

const number = (n: number): string => n.toLocaleString("en-US");

/** One line for people: each part with its count, characters and tokens, then the rest and the total. */
export function formatSize(size: SpecSize): string {
  const figures = (a: { characters: number; estimatedTokens: number }): string => `${number(a.characters)} characters, about ${number(a.estimatedTokens)} tokens`;
  const parts = SIZE_PARTS.filter((p) => p === "rules" || size[p].characters > 0).map((p) => `${p} ${number(size[p].count)} (${figures(size[p])})`);
  return [...parts, `rest ${figures(size.rest)}`, `total ${figures(size.total)}`].join("; ");
}
