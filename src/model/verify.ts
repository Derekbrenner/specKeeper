/**
 * Mechanical checks of what the model cites (NEW-04, GIT-04). Pure: they work
 * on files `readSources` has read, so a citation is compared with the same
 * redacted text the model saw.
 *
 * How a quote is compared: line endings never count (CRLF, CR and LF are one).
 * The quote must otherwise be found exactly, except that white space around it
 * and at the start and end of each of its lines is ignored, because models
 * reindent. White space inside a line counts, and so does case. What is kept
 * is always the source's own text.
 */
import { subSectionKey } from "../documents/index.ts";
import { sourceLines } from "../evidence/index.ts";
import type { SourceReference, TestReference } from "../evidence/index.ts";
import type { EvidenceRejection } from "../write/index.ts";
import { explainUnreadable } from "./outbound.ts";
import type { SourceMap } from "./outbound.ts";
import { LIMITS, MIN_RULES_FOR_SUBSECTIONS } from "./schema.ts";
import type { CodeFinding, DocumentResponse, Finding, ProposedDocument, ProposedEvidence, ProposedRule, ProposedTest, ReadingResponse, SyncResponse, WritingResponse, WrittenGroup } from "./schema.ts";

export type RejectionCode =
  | "no-evidence"
  /** The file cannot be cited: missing, excluded, ignored, a link, binary or no path at all. */
  | "path"
  | "range"
  | "quote"
  /** Sync: not one of the rules or documents asked about. */
  | "unknown-rule"
  | "duplicate-finding"
  /** Sync: every line said to be removed is still there. */
  | "not-removed"
  /** A rule written from findings that names none of them, or states a number none of them has (NEW-21). */
  | "no-finding"
  | "number"
  /** A group of rules that is not written as a sub-section (NEW-27). Its rules stay. */
  | "group";

/** Why a rule or finding was dropped. Also what `run.rejectEvidence` takes. */
export interface Rejected extends EvidenceRejection {
  readonly code: RejectionCode;
  readonly doc: string;
}

/** A test reference dropped from a rule that was kept: tests support a rule, they do not carry it. */
export interface DroppedTest {
  readonly doc: string;
  readonly rule: string;
  readonly test: ProposedTest;
  readonly reason: string;
}

/** Checked references, in the form the evidence file takes. */
export interface Verified {
  readonly sources: SourceReference[];
  readonly tests: TestReference[];
}
export type VerifiedRule = Omit<ProposedRule, "evidence" | "tests"> & Verified;
export type VerifiedDocument = Omit<ProposedDocument, "rules"> & { readonly rules: VerifiedRule[] };
export type VerifiedFinding = Finding extends infer F ? (F extends Finding ? Omit<F, "evidence" | "tests"> & Verified : never) : never;

type Failure = { readonly code: RejectionCode; readonly reason: string };
const failed = (r: object): r is Failure => "code" in r;

const lf = (s: string): string => s.replace(/\r\n?/g, "\n");

/** The source's own text for a quote, or null when it is not in these lines. */
export function findQuote(cited: string, quote: string): string | null {
  const wanted = lf(quote).trim();
  // A brace or a comma is in every file and shows nothing.
  if (!/[\p{L}\p{N}]/u.test(wanted)) return null;
  if (cited.includes(wanted)) return wanted;
  if (!wanted.includes("\n")) return null;
  const lines = cited.split("\n");
  const flat = (all: readonly string[]): string => all.map((l) => l.trim()).join("\n");
  const haystack = flat(lines);
  const needle = flat(wanted.split("\n"));
  const at = haystack.indexOf(needle);
  if (at < 0) return null;
  const from = haystack.slice(0, at).split("\n").length - 1;
  return lines.slice(from, from + needle.split("\n").length).join("\n").trim();
}

/** Checks one reference: the file can be read, the range is inside it and the quote is inside the range. */
export function checkEvidence(sources: SourceMap, evidence: ProposedEvidence): SourceReference | Failure {
  const { path, lines, quote } = evidence;
  const at = `${path}:${lines[0]}-${lines[1]}`;
  const file = sources.get(path);
  if (!file) return { code: "path", reason: `${path} was not read` };
  if (!file.ok) return { code: "path", reason: `cannot cite ${path}: ${explainUnreadable(file.reason)}` };
  const cited = lines[0] <= lines[1] ? sourceLines(file.item.text, lines) : null;
  if (cited === null) return { code: "range", reason: `${at} is not a range of lines in the file` };
  const found = findQuote(cited, quote);
  return found === null ? { code: "quote", reason: `the quote is not in ${at}` } : { path, lines, quote: found };
}

/** A test is there when its file can be read and holds its name, escapes aside. Whether it passes is never claimed. */
function checkTest(sources: SourceMap, test: ProposedTest): string | null {
  const file = sources.get(test.path);
  if (!file) return `${test.path} was not read`;
  if (!file.ok) return `cannot cite ${test.path}: ${explainUnreadable(file.reason)}`;
  const plain = (s: string): string => s.replaceAll("\\", "");
  return plain(file.item.text).includes(plain(test.name)) ? null : `${test.path} has no test of that name`;
}

/** All of an item's references; the first one that fails, fails the item. */
function checkAll(sources: SourceMap, evidence: readonly ProposedEvidence[]): SourceReference[] | Failure {
  const good: SourceReference[] = [];
  for (const e of evidence) {
    const result = checkEvidence(sources, e);
    if (failed(result)) return result;
    good.push(result);
  }
  return good;
}

function keepTests(sources: SourceMap, tests: readonly ProposedTest[], doc: string, rule: string, dropped: DroppedTest[]): TestReference[] {
  return tests.flatMap((test) => {
    const reason = checkTest(sources, test);
    if (reason === null) return [{ path: test.path, name: test.name }];
    dropped.push({ doc, rule, test, reason });
    return [];
  });
}

/** Every path a response cites: read these before verifying. For sync, `before` lists those to read at the old commit. */
export function citedPaths(response: DocumentResponse | SyncResponse): { readonly after: string[]; readonly before: string[] } {
  const after = new Set<string>();
  const before = new Set<string>();
  const items = "documents" in response ? response.documents.flatMap((d) => d.rules) : response.findings;
  for (const item of items) {
    for (const e of item.evidence) {
      after.add(e.path);
      if ("kind" in item && item.kind === "behavior_removed") before.add(e.path);
    }
    for (const t of item.tests) after.add(t.path);
  }
  return { after: [...after], before: [...before] };
}

/** Drops every rule without evidence, or with any that fails (NEW-04). `sources` is of the analyzed commit. */
export function verifyDocumentResponse(
  response: DocumentResponse,
  sources: SourceMap,
): { readonly documents: VerifiedDocument[]; readonly rejected: Rejected[]; readonly droppedTests: DroppedTest[] } {
  const rejected: Rejected[] = [];
  const droppedTests: DroppedTest[] = [];
  const documents = response.documents.map((document): VerifiedDocument => ({
    ...document,
    rules: document.rules.flatMap(({ evidence, tests, ...rule }) => {
      const name = `${document.id} [${rule.prefix}] ${rule.text}`;
      const checked = evidence.length === 0 ? { code: "no-evidence" as const, reason: "it cites no source" } : checkAll(sources, evidence);
      if (failed(checked)) {
        rejected.push({ rule: name, doc: document.id, ...checked });
        return [];
      }
      return [{ ...rule, sources: checked, tests: keepTests(sources, tests, document.id, name, droppedTests) }];
    }),
  }));
  return { documents, rejected, droppedTests };
}

/** A finding whose citations hold. */
export type CheckedFinding = Omit<CodeFinding, "evidence" | "tests"> & Verified;

/** Drops every finding without evidence, or with any that fails (NEW-04). `sources` is what the request was sent. */
export function verifyReading(response: ReadingResponse, sources: SourceMap, doc: string): { readonly findings: CheckedFinding[]; readonly rejected: Rejected[]; readonly droppedTests: DroppedTest[] } {
  const rejected: Rejected[] = [];
  const droppedTests: DroppedTest[] = [];
  const findings = response.findings.flatMap(({ evidence, tests, ...finding }): CheckedFinding[] => {
    const checked = evidence.length === 0 ? { code: "no-evidence" as const, reason: "it cites no source" } : checkAll(sources, evidence);
    if (failed(checked)) {
      rejected.push({ rule: `${doc}, finding: ${finding.statement}`, doc, ...checked });
      return [];
    }
    return [{ ...finding, sources: checked, tests: keepTests(sources, tests, doc, finding.statement, droppedTests) }];
  });
  return { findings, rejected, droppedTests };
}

const WORDS = new Map<string, number>([
  ..."one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ").map((w, i): [string, number] => [w, i + 1]),
  ..."twenty thirty forty fifty sixty seventy eighty ninety".split(" ").map((w, i): [string, number] => [w, (i + 2) * 10]),
]);
const MULTIPLES = new Map([["hundred", 100], ["thousand", 1000], ["million", 1_000_000]]);

/** Numbers written as words. `one` alone is not taken for one: it is mostly no number. */
function wordNumbers(text: string): number[] {
  const found: number[] = [];
  let current: number | null = null;
  const flush = (): void => {
    if (current !== null && current !== 1) found.push(current);
    current = null;
  };
  // Whatever is neither a word nor a gap inside a number, such as a comma, ends it.
  for (const [word] of text.toLowerCase().matchAll(/\p{L}+|[^\p{L}\s-]+/gu)) {
    const value = WORDS.get(word);
    const times = MULTIPLES.get(word);
    if (times !== undefined) current = (current ?? 1) * times;
    else if (value === undefined) flush();
    else if (current !== null && (current % 100 === 0 || (current % 100 >= 20 && current % 10 === 0 && value < 10))) current += value;
    else {
      flush();
      current = value;
    }
  }
  flush();
  return found;
}

/** `1,000`, `1_000` and `1000` are one number, and so are `2.0` and `2`. A version such as 1.2.3 stays as it is. */
function plainNumbers(token: string): string[] {
  const joined = token.replaceAll("_", "");
  const whole = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(joined) ? [joined.replaceAll(",", "")] : joined.split(",");
  return whole.map((n) => (/^\d+(?:\.\d+)?$/.test(n) ? String(Number(n)) : n));
}

/**
 * The numbers a sentence states, in digits or in words, each in one spelling.
 * Digits that are part of a name, as in MP3 or 3D, are none.
 */
export function numbersIn(text: string): string[] {
  const digits = [...text.matchAll(/(?<![\p{L}\p{N}_])\d+(?:[.,_]\d+)*(?!\p{N}|D\b)/gu)].flatMap(([n]) => plainNumbers(n));
  return [...new Set([...digits, ...wordNumbers(text).map(String)])];
}

/** Every number there is in a finding, also inside names and code. Wider than `numbersIn`, so that a true rule is not dropped. */
function numbersOf(finding: CheckedFinding): string[] {
  return [finding.statement, ...finding.sources.map((s) => s.quote ?? "")].flatMap((text) => [
    ...[...text.matchAll(/\d+(?:[.,_]\d+)*/g)].flatMap(([n]) => plainNumbers(n)),
    ...[...text.matchAll(/(?<!\d)\.\d+/g)].map(([n]) => String(Number(`0${n}`))),
    ...wordNumbers(text).map(String),
  ]);
}

/** A rule with what its findings cite. */
export type ComposedRule = VerifiedRule & {
  /** The findings it rests on, by their number. */
  readonly findings: readonly number[];
  /** Citations and tests of its findings beyond what one rule may carry. */
  readonly citationsLeftOut: number;
  /** The group it names, as the model gave it and not yet checked: `groupRules` decides (NEW-27). */
  readonly group: string | null;
};

/** At most `max` references, in their order: when there are more, first one of each file, then a second one of each, and so on. */
function spread<R extends { readonly path: string }>(all: readonly R[], max: number): R[] {
  const seen = new Map<string, number>();
  const ranked = all.map((reference, at) => {
    const rank = seen.get(reference.path) ?? 0;
    seen.set(reference.path, rank + 1);
    return { reference, at, rank };
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.at - b.at).slice(0, max).sort((a, b) => a.at - b.at).map((r) => r.reference);
}

const distinct = <R>(all: readonly R[]): R[] => [...new Map(all.map((r) => [JSON.stringify(r), r])).values()];

/**
 * Gives each written rule the citations of the findings it names (NEW-21).
 * `findings` are those the request was sent, the first being number 1. A rule
 * that names none of them is dropped, and so is one that states a number none
 * of its own has. Its example is free: a case may use any numbers.
 */
export function composeRules(response: WritingResponse, findings: readonly CheckedFinding[], doc: string): { readonly rules: ComposedRule[]; readonly groups: readonly WrittenGroup[]; readonly rejected: Rejected[] } {
  const rejected: Rejected[] = [];
  const rules = response.rules.flatMap(({ findings: named, group, ...rule }): ComposedRule[] => {
    const reject = (code: RejectionCode, reason: string): [] => {
      rejected.push({ rule: `${doc} [${rule.prefix}] ${rule.text}`, doc, code, reason });
      return [];
    };
    const numbers = [...new Set(named)].filter((n) => findings[n - 1] !== undefined);
    if (numbers.length === 0) return reject("no-finding", named.length === 0 ? "it names no finding it rests on" : `it names no finding there is, only ${named.join(", ")}`);
    const own = numbers.map((n) => findings[n - 1]!);
    const known = new Set(own.flatMap(numbersOf));
    const unknown = numbersIn(rule.text).filter((n) => !known.has(n));
    if (unknown.length > 0) return reject("number", `it states ${unknown.join(" and ")}, which none of the findings it names has`);
    const sources = distinct(own.flatMap((f) => f.sources));
    const tests = distinct(own.flatMap((f) => f.tests));
    const [keptSources, keptTests] = [spread(sources, LIMITS.evidence), spread(tests, LIMITS.tests)];
    return [{ ...rule, sources: keptSources, tests: keptTests, findings: numbers, citationsLeftOut: sources.length - keptSources.length + tests.length - keptTests.length, group: group ?? null }];
  });
  return { rules, groups: response.groups ?? [], rejected };
}

/** A sub-section is for what several rules have in common: one rule alone has nothing in common with another. */
export const MIN_RULES_IN_SUBSECTION = 2;
/** A feature is divided only where it has distinct parts: one part is no division. */
export const MIN_SUBSECTIONS = 2;
/** Two sentences need no more. */
export const MAX_DESCRIPTION_CHARS = 400;
export const MAX_SUBSECTION_NAME_CHARS = 60;

/** What reads back from a `###` heading exactly as it was written: words, with no Markdown in them. */
const PLAIN_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ,'’()\/-]*$/u;
/** The words a requirement is stated with. A description says what rules are about, so it needs none of them. */
const REQUIRING = /\b(?:must|shall|should|never|always|cannot|can't|may not|has to|have to|at most|at least|no more than|required)\b/i;
const ABBREVIATION = /\b(e\.g|i\.e|etc|vs)\./gi;

/** How many sentences a line of prose has. A full stop inside a number or a name ends none. */
function sentencesIn(text: string): number {
  const plain = text.trim().replace(ABBREVIATION, "$1");
  const ends = [...plain.matchAll(/[.!?]+["'”’)\]]*(?=\s|$)/g)];
  const last = ends.at(-1);
  // Words after the last full stop are a sentence too.
  return ends.length + (last !== undefined && last.index + last[0].length === plain.length ? 0 : 1);
}

/** Why a description may not stand above the rules given, or null (NEW-27). */
function descriptionProblem(description: string, rules: readonly ComposedRule[], findings: readonly CheckedFinding[]): string | null {
  const text = description.trim();
  // Anything else at the start of a line can be read as a heading, a list item or a quote.
  if (!/^\p{L}/u.test(text)) return "its description does not begin with a word";
  if (text.length > MAX_DESCRIPTION_CHARS) return `its description is ${text.length} characters long, and ${MAX_DESCRIPTION_CHARS} is the most`;
  const sentences = sentencesIn(text);
  if (sentences > 2) return `its description is ${sentences} sentences long, and one or two is what a description is`;
  // Held to its rules' findings as a rule is to its own (NEW-21).
  const known = new Set(rules.flatMap((r) => r.findings.flatMap((n) => (findings[n - 1] ? numbersOf(findings[n - 1]!) : []))));
  const unknown = numbersIn(text).filter((n) => !known.has(n));
  if (unknown.length > 0) return `its description states ${unknown.join(" and ")}, which no finding of its rules has`;
  const requiring = REQUIRING.exec(text);
  if (requiring) return `its description says "${requiring[0]}", which states a requirement, and only a rule does that`;
  return null;
}

/** Where a rule is written: in the sub-section named, which is created with the description when the document has none of that name. */
export interface Placement {
  readonly subsection?: string;
  readonly description?: string;
}

/**
 * Decides which of the groups the model gave become sub-sections (NEW-27),
 * and gives the rules in the order they are written in: first those in no new
 * sub-section, as the model ordered them, then each new sub-section's.
 *
 * `rules` are those that will be written, and `existing` says what the
 * document holds already. A rule may always join a sub-section that is there.
 * A new one is made only when the document comes to at least
 * `MIN_RULES_FOR_SUBSECTIONS` rules, at least `MIN_RULES_IN_SUBSECTION` of
 * these rules name it, its name is plain words, its description is one or two
 * sentences that state no number its rules' findings lack and no requirement
 * word, and the document then has at least `MIN_SUBSECTIONS`. A group that
 * fails is reported and costs no rule: its rules are written without it.
 */
export function groupRules<R extends ComposedRule>(
  rules: readonly R[],
  groups: readonly WrittenGroup[],
  findings: readonly CheckedFinding[],
  doc: string,
  existing: { readonly rules: number; readonly subsections: readonly string[] } = { rules: 0, subsections: [] },
): { readonly rules: (R & Placement)[]; readonly rejected: Rejected[] } {
  const rejected: Rejected[] = [];
  const reject = (name: string, reason: string): void => {
    rejected.push({ rule: `${doc}, sub-section "${name}"`, doc, code: "group", reason: `${reason}; its rules are written without it` });
  };
  const there = new Map(existing.subsections.map((name): [string, string] => [subSectionKey(name), name]));
  // The first of a name counts. One that no rule names is dropped without a word: nothing is lost with it.
  const given = new Map<string, WrittenGroup>();
  for (const g of groups) if (!given.has(subSectionKey(g.name)) && !there.has(subSectionKey(g.name))) given.set(subSectionKey(g.name), g);
  const members = new Map<string, R[]>();
  const unknown = new Set<string>();
  for (const rule of rules) {
    if (rule.group === null) continue;
    const key = subSectionKey(rule.group);
    if (given.has(key)) members.set(key, [...(members.get(key) ?? []), rule]);
    else if (!there.has(key) && !unknown.has(key)) {
      unknown.add(key);
      reject(rule.group.trim(), "no group of that name was given");
    }
  }

  const total = existing.rules + rules.length;
  let made: { readonly key: string; readonly group: WrittenGroup }[] = [];
  if (total < MIN_RULES_FOR_SUBSECTIONS) {
    if (members.size > 0) {
      rejected.push({ rule: `${doc}, sub-sections`, doc, code: "group", reason: `the document comes to ${total} ${total === 1 ? "rule" : "rules"}, and fewer than ${MIN_RULES_FOR_SUBSECTIONS} are written as a flat list` });
    }
  } else {
    for (const [key, group] of given) {
      const own = members.get(key);
      if (own === undefined) continue;
      const name = group.name.trim();
      const problem = !PLAIN_NAME.test(name) || name.length > MAX_SUBSECTION_NAME_CHARS
        ? `its name is not a heading of at most ${MAX_SUBSECTION_NAME_CHARS} characters in plain words`
        : own.length < MIN_RULES_IN_SUBSECTION
          ? `only ${own.length} rule names it, and a sub-section is for what several rules have in common`
          : descriptionProblem(group.description, own, findings);
      if (problem === null) made.push({ key, group });
      else reject(name, problem);
    }
    if (made.length > 0 && there.size + made.length < MIN_SUBSECTIONS) {
      reject(made[0]!.group.name.trim(), "it would be the only sub-section, and a feature is divided only where it has distinct parts");
      made = [];
    }
  }

  const keys = new Set(made.map((m) => m.key));
  const keyOf = (rule: R): string | null => (rule.group === null ? null : subSectionKey(rule.group));
  const before = rules.filter((r) => !keys.has(keyOf(r) ?? "")).map((r): R & Placement => {
    const name = there.get(keyOf(r) ?? "");
    return name === undefined ? r : { ...r, subsection: name };
  });
  const under = made.flatMap(({ key, group }) =>
    members.get(key)!.map((r, i): R & Placement => ({ ...r, subsection: group.name.trim(), ...(i === 0 ? { description: group.description.trim() } : {}) })),
  );
  return { rules: [...before, ...under], rejected };
}

export interface SyncContext {
  /** Files after the change, at the analyzed commit. */
  readonly after: SourceMap;
  /** Files before the change, where removed behavior is cited. */
  readonly before: SourceMap;
  /** The rules asked about. */
  readonly candidates: readonly { readonly doc: string; readonly id: string }[];
  /** IDs of the documents new behavior may be added to. */
  readonly documents: readonly string[];
}

/**
 * Checks findings (GIT-04). A rejected finding, and a candidate in
 * `unreported`, is a rule nothing is known about: never report it as
 * unchanged (GIT-08).
 */
export function verifySyncResponse(
  response: SyncResponse,
  context: SyncContext,
): { readonly findings: VerifiedFinding[]; readonly rejected: Rejected[]; readonly droppedTests: DroppedTest[]; readonly unreported: string[] } {
  const rejected: Rejected[] = [];
  const droppedTests: DroppedTest[] = [];
  const asked = new Set(context.candidates.map((c) => `${c.doc}#${c.id}`));
  const seen = new Set<string>();
  const findings = response.findings.flatMap((finding): VerifiedFinding[] => {
    const { evidence, tests, ...rest } = finding;
    const isNew = finding.kind === "behavior_new";
    const name = isNew ? `${finding.doc} [${finding.rule}] ${finding.proposed.text}` : `${finding.doc}#${finding.rule}`;
    const reject = (failure: Failure): [] => {
      rejected.push({ rule: name, doc: finding.doc, ...failure });
      return [];
    };
    if (isNew ? !context.documents.includes(finding.doc) : !asked.has(name)) return reject({ code: "unknown-rule", reason: "it was not among the rules asked about" });
    if (!isNew) {
      if (seen.has(name)) return reject({ code: "duplicate-finding", reason: "it was already reported on in the same response" });
      seen.add(name);
    }
    if (evidence.length === 0 && finding.kind !== "behavior_unchanged") return reject({ code: "no-evidence", reason: "it cites no source" });
    const removed = finding.kind === "behavior_removed";
    const sources = checkAll(removed ? context.before : context.after, evidence);
    if (failed(sources)) return reject(sources);
    if (removed && sources.every((s) => stillThere(context.after, s))) return reject({ code: "not-removed", reason: "every line it says was removed is still in the file" });
    return [{ ...rest, sources, tests: keepTests(context.after, tests, finding.doc, name, droppedTests) } as VerifiedFinding];
  });
  const known = new Set(findings.map((f) => `${f.doc}#${f.rule}`));
  return { findings, rejected, droppedTests, unreported: [...asked].filter((a) => !known.has(a) && !rejected.some((r) => r.rule === a)) };
}

function stillThere(after: SourceMap, source: SourceReference): boolean {
  const file = after.get(source.path);
  return file?.ok === true && findQuote(lf(file.item.text), source.quote!) !== null;
}
