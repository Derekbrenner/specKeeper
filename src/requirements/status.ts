/**
 * Implementation status: how far the code is known to carry a rule out. It is
 * a second axis beside the trust label (observed, confirmed, disputed), and it
 * is never written in the Markdown: it is worked out from the rule's evidence
 * and the files that evidence cites.
 *
 * Pure. `readSource` gives the present text of a cited file; without it the
 * status is what the record alone says and nothing is checked.
 */
import { digestText, isMarkedUncited, sourceLines, supplant } from "../evidence/index.ts";
import type { RuleEvidence, SourceReference, TestReference } from "../evidence/index.ts";
import { findQuote } from "../model/verify.ts";

/**
 * The status tags there are today. An open set: a status is a string in code
 * and in JSON, and a new tag is one more entry here. Readers must show a tag
 * they do not know rather than fail on it.
 */
export const STATUS_TAGS = [
  { tag: "unimplemented", meaning: "No code is cited for the rule." },
  { tag: "implemented", meaning: "Every cited source still holds its quote. No named test was found." },
  {
    tag: "test-named",
    meaning: "Implemented, and at least one named test exists: its file holds a test of that name. The test was created; whether it passes is not known, because tests are never run here.",
  },
  { tag: "stale", meaning: "Code was cited, but a cited file or quote is gone. It was implemented when it was cited; the citation has to be renewed or the code restored." },
] as const;

export type KnownStatus = (typeof STATUS_TAGS)[number]["tag"];
/** A known tag, or one added later. */
export type RequirementStatus = KnownStatus | (string & {});

/** A status as a filter names it: `verified` is what `test-named` was called before, and still means it (REQ-11). */
export const statusFilter = (tag: string): string => (tag === "verified" ? "test-named" : tag);

export const isKnownStatus = (tag: string): tag is KnownStatus => STATUS_TAGS.some((s) => s.tag === tag);

/** What a status reads as beside a rule. Never a claim that a test passes (REV-05). `marked`: implemented on someone's word, with no code cited. */
export function statusPhrase(status: RequirementStatus, marked = false): string {
  if (marked && status === "implemented") return "implemented, no code cited";
  switch (status) {
    case "unimplemented":
      return "not implemented";
    case "implemented":
      return "implemented, no test recorded";
    case "test-named":
      return "implemented, test created (not run)";
    case "stale":
      return "citation stale";
    default:
      return status;
  }
}

/** A cited file as it is now. `excluded`: not to be read (PRV-01), so nothing is known. */
export type SourceText = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: "missing" | "excluded" };
export type SourceReader = (path: string) => SourceText;

/**
 * - `found`: the quote is inside the cited lines.
 * - `moved`: the quote is in the file at other lines (`now`), as after an edit above it.
 * - `missing`: the file is gone, or the quote is nowhere in it.
 * - `unread`: the file may not be read, so nothing is known.
 * - `unchecked`: no file was looked at; this is the record alone.
 */
export type CitationState = "found" | "moved" | "missing" | "unread" | "unchecked";

export interface CitedCode {
  readonly path: string;
  readonly lines: readonly [number, number];
  readonly quote: string | null;
  readonly state: CitationState;
  /** Where the quote is now, for `moved`. */
  readonly now: readonly [number, number] | null;
}

export interface CitedTest {
  readonly path: string;
  readonly name: string;
  /** `found`: the file holds a test of that name. Never whether it passes. */
  readonly state: Exclude<CitationState, "moved">;
}

export interface StatusReport {
  readonly status: RequirementStatus;
  readonly code: readonly CitedCode[];
  readonly tests: readonly CitedTest[];
  /** What is behind a `stale` status or a test that was not found, in words. */
  readonly notes: readonly string[];
  /** True when the rule was marked implemented without citing code: nothing is compared with the code (MARK-02). */
  readonly marked: boolean;
}

/**
 * The evidence that counts for a rule as it reads now. A confirmed rule whose
 * words are not the ones its evidence was recorded for was reworded, by
 * whatever route, and nobody has cited code for the new words: its citations
 * and its mark belong to the wording before, so they are set aside as what
 * the rule replaced and the rule is unimplemented (PLAN-02). The old words
 * are not known here; `adopt` records them when Git has them.
 */
export function evidenceInForce<T extends RuleEvidence>(rule: { readonly id: string | null; readonly label: string | null; readonly text: string }, entry: T | null | undefined): T | null {
  if (!entry) return null;
  if (rule.label !== "confirmed" || rule.id === null || entry.digest === digestText(rule.text)) return entry;
  return supplant(entry, { id: rule.id, text: null, time: entry.implemented?.time ?? entry.time ?? "1970-01-01T00:00:00.000Z" });
}

const lf = (s: string): string => s.replace(/\r\n?/g, "\n");
const at = (s: { path: string; lines: readonly [number, number] }): string => `${s.path}:${s.lines[0]}-${s.lines[1]}`;

/** Where a quote is in a file, as a line range; null when it is not there. */
export function locateQuote(content: string, quote: string): [number, number] | null {
  const text = lf(content);
  const found = findQuote(text, quote);
  if (found === null) return null;
  let index = text.indexOf(found);
  if (index < 0) {
    // Found with its lines reindented: look for its first line and count from there.
    const first = found.split("\n")[0]!;
    index = text.indexOf(first);
    if (index < 0) return null;
  }
  const from = text.slice(0, index).split("\n").length;
  return [from, from + found.split("\n").length - 1];
}

export function checkCode(source: SourceReference, readSource: SourceReader | null): CitedCode {
  const base = { path: source.path, lines: source.lines, quote: source.quote ?? null, now: null };
  if (readSource === null) return { ...base, state: "unchecked" };
  const file = readSource(source.path);
  if (!file.ok) return { ...base, state: file.reason === "excluded" ? "unread" : "missing" };
  const cited = sourceLines(file.text, source.lines);
  if (source.quote === undefined) return { ...base, state: cited === null ? "missing" : "found" };
  if (cited !== null && findQuote(lf(cited), source.quote) !== null) return { ...base, state: "found" };
  const now = locateQuote(file.text, source.quote);
  return now === null ? { ...base, state: "missing" } : { ...base, state: "moved", now };
}

/** A test is there when its file holds its name, escapes aside. Whether it passes is never claimed. */
export function testNamed(content: string, name: string): boolean {
  const plain = (s: string): string => s.replaceAll("\\", "");
  return plain(content).includes(plain(name));
}

export function checkTest(test: TestReference, readSource: SourceReader | null): CitedTest {
  if (readSource === null) return { ...test, state: "unchecked" };
  const file = readSource(test.path);
  if (!file.ok) return { ...test, state: file.reason === "excluded" ? "unread" : "missing" };
  return { ...test, state: testNamed(file.text, test.name) ? "found" : "missing" };
}

/**
 * The status of one rule from its evidence entry.
 *
 * - No cited code: `unimplemented`, whatever tests are named.
 * - A cited source that is `missing`: `stale`.
 * - Otherwise `implemented`, and `test-named` when a named test is `found`
 *   (or, with nothing checked, is recorded).
 *
 * A source that only `moved` still counts: the code is there, a few lines on.
 * One that may not be read counts as the record has it.
 */
export function ruleStatus(entry: Pick<RuleEvidence, "sources" | "tests" | "implemented"> | null | undefined, readSource: SourceReader | null): StatusReport {
  const code = (entry?.sources ?? []).map((s) => checkCode(s, readSource));
  const tests = (entry?.tests ?? []).map((t) => checkTest(t, readSource));
  const notes: string[] = [];
  if (code.length === 0) {
    // Marked implemented on someone's word: no code is cited, so nothing can go stale (MARK-02).
    if (isMarkedUncited(entry)) {
      const by = entry!.implemented!;
      notes.push(`no code is cited: marked implemented by ${by.by === "agent" ? "an agent" : "a person"} (${by.tool}) on ${by.time.slice(0, 10)}`);
      return { status: "implemented", code, tests, notes, marked: true };
    }
    if (tests.length > 0) notes.push("tests are named but no code is cited");
    return { status: "unimplemented", code, tests, notes, marked: false };
  }
  for (const c of code) {
    if (c.state === "missing") notes.push(`${at(c)} no longer holds the cited ${c.quote === null ? "lines" : "quote"}`);
    else if (c.state === "moved") notes.push(`the quote cited at ${at(c)} is now at lines ${c.now![0]}-${c.now![1]}`);
    else if (c.state === "unread") notes.push(`${c.path} is excluded and was not read`);
  }
  for (const t of tests) if (t.state === "missing") notes.push(`${t.path} has no test named "${t.name}"`);
  if (code.some((c) => c.state === "missing")) return { status: "stale", code, tests, notes, marked: false };
  const tested = tests.some((t) => t.state === "found" || t.state === "unchecked" || t.state === "unread");
  return { status: tested ? "test-named" : "implemented", code, tests, notes, marked: false };
}
