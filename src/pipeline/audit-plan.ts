/**
 * From a model's proposed corrections to document changes (AUDIT-03 to
 * AUDIT-09). Pure: everything it needs of the project is in `AuditSpec`, so
 * the same answer about the same specification gives the same changes.
 *
 * It is the only judge of an answer. Each correction is checked against the
 * specification, those that hold are carried out together in memory, and the
 * result is checked once more as a whole: every rule and every citation of it
 * is still there, apart from the removals that are listed, and every rule a
 * person decided on is as it was. Nothing the model says about sources or
 * tests is used; they are united from the evidence.
 */
import { REFINES } from "../authoring/common.ts";
import { DECISIONS_HEADING, DECISIONS_INTENT, DECISIONS_TITLE, QUESTIONS_HEADING, decisionsOf, defaultDecisionsId, splitEntries } from "../authoring/decisions.ts";
import { MODEL_SECTION, activeRules, archivedRules, buildSpecSet, examplesFor, formatAddress, isBarePrefix, nextLocalId, parseAddress, parseLocalId, tagsFor, usedLocalIds } from "../documents/index.ts";
import type { DocumentKind, LinkRel, SpecDocument, SpecItem, SpecSet, Tags } from "../documents/index.ts";
import { isRuleSection } from "../edits/index.ts";
import { digestText, evidencePath, parseEvidence, ruleProvenance, spentIds } from "../evidence/index.ts";
import type { EvidenceFile, EvidenceMap, RejectedRule, RuleEvidence, SourceReference, TestReference } from "../evidence/index.ts";
import { REDACTED } from "../redact/index.ts";
import type { AuditResponse, ProposedCorrection, ProposedNewDocument, RemovalCategory } from "../model/audit.ts";
import { matchesAnyGlob } from "../project/index.ts";
import { documentPathFor } from "../requirements/index.ts";
import { checkCode } from "../requirements/status.ts";
import type { SourceReader } from "../requirements/status.ts";
import type { AuditCorrectionRecord, AuditRecord } from "../runs/index.ts";
import { planDocument } from "../write/plan.ts";
import type { ChangeStep, DocumentChange, EvidenceDraft } from "../write/index.ts";

// ---------------------------------------------------------------------------
// What a sentence states exactly (AUDIT-04)
// ---------------------------------------------------------------------------

const UNITS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    ms: "ms millisecond milliseconds", s: "s sec secs second seconds", min: "min mins minute minutes", h: "h hr hrs hour hours", day: "day days", week: "week weeks", month: "month months", year: "year years",
    "%": "% percent", px: "px pixel pixels", b: "b byte bytes", kb: "kb kib kilobyte kilobytes", mb: "mb mib megabyte megabytes", gb: "gb gib gigabyte gigabytes", m: "m meter meters metre metres", km: "km kilometer kilometers", hz: "hz", fps: "fps", "°": "° deg degree degrees",
  }).flatMap(([unit, words]) => words.split(" ").map((w): [string, string] => [w, unit])),
);
const NUMBER_WORDS: ReadonlyMap<string, string> = new Map("two three four five six seven eight nine ten eleven twelve".split(" ").map((w, i) => [w, String(i + 2)]));

const QUOTED = /“([^”]{1,300})”|"([^"]{1,300})"|`([^`]{1,300})`|(?<=^|[\s([])'([^']{1,300})'(?=$|[\s).,;:\]])/g;
/** Setting names, flags, identifiers, file names, addresses: anything written as a machine reads it. */
const NAMES = new RegExp(
  [
    String.raw`\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)\]]+`,
    String.raw`(?<![\w-])--[a-z][\w-]*`,
    String.raw`(?<!\w)(?:\/[\w.@-]+)+`,
    String.raw`\b[\w-]+(?:[./][\w-]*[A-Za-z][\w-]*)+`,
    String.raw`\b[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+\b`,
    String.raw`\b[a-z]+[A-Z]\w*`,
    String.raw`\b[A-Za-z]+-\d+\b`,
    String.raw`\bv\d+(?:\.\d+)*\b`,
  ].join("|"),
  "g",
);
const NUMBER = /(?<![\w.])(\d[\d,_]*(?:\.\d+)?)(?:\s?(%|°|[A-Za-z]+))?/g;

interface Exact {
  readonly kind: "text" | "number";
  /** As written, for the report. */
  readonly shown: string;
  readonly value: string;
  readonly unit: string;
}

const plainNumber = (written: string): string => {
  const digits = written.replace(/[,_]/g, "");
  const n = Number(digits);
  return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? String(n) : digits;
};

function exactValues(text: string): Exact[] {
  const out: Exact[] = [];
  const blank = (match: string): string => " ".repeat(match.length);
  let rest = text.replace(QUOTED, (match, ...groups: (string | undefined)[]) => {
    const inner = groups.slice(0, 4).find((g) => g !== undefined)!.trim();
    if (inner !== "") out.push({ kind: "text", shown: match, value: inner.toLowerCase(), unit: "" });
    return blank(match);
  });
  rest = rest.replace(NAMES, (match) => {
    const name = match.replace(/[.,:;]+$/, "");
    out.push({ kind: "text", shown: name, value: name.toLowerCase(), unit: "" });
    return blank(match);
  });
  for (const m of rest.matchAll(NUMBER)) {
    const unit = UNITS.get((m[2] ?? "").toLowerCase()) ?? "";
    const written = m[1]!.replace(/[,_]+$/, "");
    out.push({ kind: "number", shown: unit === "" ? written : `${written} ${m[2]}`.replace(" %", "%"), value: plainNumber(written), unit });
  }
  for (const m of rest.matchAll(/\b([a-z]+)\b(?:[\s-]([a-z]+))?/gi)) {
    const value = NUMBER_WORDS.get(m[1]!.toLowerCase());
    if (value !== undefined) out.push({ kind: "number", shown: UNITS.has((m[2] ?? "").toLowerCase()) ? m[0] : m[1]!, value, unit: UNITS.get((m[2] ?? "").toLowerCase()) ?? "" });
  }
  return out;
}

const CONDITION = /\b(?:only (?:if|when|while|after|before|for|from|in|on|with)|even (?:if|when)|as long as|unless|except|until|if|when|while|after|before|without|whenever)\b[^.;,:]*/gi;
const FILLER = new Set("only even long unless except until when while after before without whenever that this with from they them their then than have been were will does into onto over also each every some such same other".split(" "));
const stem = (word: string): string => word.replace(/(?:ing|ed|es|s)$/, "");
const contentWords = (text: string): string[] => [...new Set((text.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []).filter((w) => !FILLER.has(w)).map(stem))];

/**
 * What `before` states exactly and `after` does not: numbers with their unit,
 * quoted text, names, and conditions most of whose words are gone. By the
 * words alone, so it names too much rather than too little.
 */
export function lostValues(before: string, after: string): string[] {
  const kept = exactValues(after);
  const lower = after.toLowerCase();
  const lost = exactValues(before).filter((v) =>
    v.kind === "text" ? !lower.includes(v.value) : !kept.some((k) => k.kind === "number" && k.value === v.value && (k.unit === v.unit || k.unit === "" || v.unit === "")),
  );
  const words = new Set(contentWords(after));
  const conditions = (before.match(CONDITION) ?? []).filter((clause) => {
    const said = contentWords(clause);
    return said.length > 0 && said.filter((w) => words.has(w)).length * 2 < said.length;
  });
  return [...new Set([...lost.map((v) => v.shown), ...conditions.map((c) => c.trim())])];
}

/** Values of a proposed wording that are nowhere in what it was made from: the model's own, so the wording is not used. */
function inventedValues(proposed: string, material: string): string[] {
  const lower = material.toLowerCase();
  const digits = lower.replace(/(?<=\d)[,_](?=\d)/g, "");
  const said = new Set(exactValues(material).filter((v) => v.kind === "number").map((v) => v.value));
  const has = (v: Exact): boolean =>
    v.kind === "text" ? lower.includes(v.value) : said.has(v.value) || new RegExp(`(?<![\\d.])${v.value.replace(".", "\\.")}(?!\\d|\\.\\d)`).test(digits);
  return [...new Set(exactValues(proposed).filter((v) => !has(v)).map((v) => v.shown))];
}

// ---------------------------------------------------------------------------
// The specification as the planner sees it
// ---------------------------------------------------------------------------

/**
 * Who a rule's wording belongs to. An observed rule a person has reworded or
 * typed (`worded`) may move with its document, but nobody but a person
 * rewords or removes it (DOC-08).
 */
export type Standing = "observed" | "worded" | "confirmed" | "disputed";

export interface AuditRule {
  readonly address: string;
  readonly id: string;
  readonly doc: AuditDoc;
  readonly item: SpecItem;
  readonly examples: readonly string[];
  readonly entry: RuleEvidence | null;
  readonly standing: Standing;
}

export interface AuditDoc {
  readonly id: string;
  readonly path: string;
  readonly document: SpecDocument;
  readonly evidence: EvidenceFile | null;
  readonly rules: AuditRule[];
}

export interface AuditSpec {
  readonly specRoot: string;
  readonly set: SpecSet;
  /** Documents that can be audited, in path order. */
  readonly docs: readonly AuditDoc[];
  readonly byId: ReadonlyMap<string, AuditDoc>;
  readonly rules: ReadonlyMap<string, AuditRule>;
  /** The evidence of every document there is or was: a new document may take an ID that was used before. */
  readonly evidence: EvidenceMap;
  /** A spec or evidence file as it was read; null when it does not exist. */
  readonly file: (path: string) => Uint8Array | null;
  /** Why a spec file cannot be written, by path; for one that does not exist yet as well. */
  readonly blocked: (path: string) => string | null;
  /** The lines a source cites, as they were at the commit it was recorded for; null when they cannot be shown. */
  readonly citedText: (source: SourceReference, commit: string) => string | null;
  /** The present text of cited files. */
  readonly readSource: SourceReader;
  /** The commit that holds these files as they are now, or "unknown". */
  readonly commitOf: (paths: readonly string[]) => string;
  readonly commit: string;
  readonly time: string;
  /** The model that answered, recorded with wording it wrote. */
  readonly model: string;
}

/** Documents and rules that can be named in a correction. A rule without an ID, or with one that is used twice, cannot. */
export function auditDocs(set: SpecSet, evidence: EvidenceMap): AuditDoc[] {
  return set.documents.flatMap((document): AuditDoc[] => {
    if (document.id === null || document.meta === null || set.byId.get(document.id)!.length !== 1) return [];
    const parsed = evidence.get(document.id);
    const file = parsed?.ok ? parsed.file : null;
    const doc: AuditDoc = { id: document.id, path: document.path, document, evidence: file, rules: [] };
    for (const item of activeRules(document)) {
      if (item.id === null || isBarePrefix(item.id) || document.rules.filter((r) => r.id === item.id).length !== 1) continue;
      const entry = file?.rules[item.id] ?? null;
      const standing: Standing = item.label === "observed" ? (ruleProvenance(item, entry) === "recorded" ? "observed" : "worded") : (item.label as "confirmed" | "disputed");
      doc.rules.push({ address: formatAddress(document.id, item.id), id: item.id, doc, item, examples: examplesFor(document, item).map((e) => e.text), entry, standing });
    }
    return [doc];
  });
}

export const intentOf = (document: SpecDocument): string => {
  const section = document.sections.find((s) => s.role === "intent");
  return section ? bodyOf(document, section).replace(/\s+/g, " ") : "";
};
const bodyOf = (document: SpecDocument, section: SpecDocument["sections"][number]): string =>
  Buffer.from(document.bytes.subarray(section.headingSpan.end, section.span.end)).toString("utf8").replace(/\r\n?/g, "\n").replace(/^\n+/, "").replace(/\s+$/, "");

// ---------------------------------------------------------------------------
// Checking what was proposed
// ---------------------------------------------------------------------------

type Dropped = AuditRecord["dropped"][number];
type Suggestion = AuditRecord["suggestions"][number];
type Question = AuditRecord["questions"][number];

interface Base {
  /** Position in the answer: the correction's name while it is planned. */
  readonly at: number;
  readonly proposed: ProposedCorrection;
}
interface Merge extends Base { readonly kind: "merge"; readonly survivor: AuditRule; readonly others: readonly AuditRule[]; readonly to: string; readonly text: string; readonly examples: readonly string[]; readonly declaredLost: readonly string[]; readonly notes: string[] }
interface Move extends Base { readonly kind: "move"; readonly rule: AuditRule; readonly to: string }
interface Remove extends Base { readonly kind: "remove"; readonly rule: AuditRule; readonly category: RemovalCategory }
interface Correct extends Base { readonly kind: "correct"; readonly rule: AuditRule; readonly text: string; readonly examples: readonly string[]; readonly shownBy: { readonly source: SourceReference; readonly commit: string } }
interface Combine extends Base { readonly kind: "combine"; readonly sources: readonly AuditDoc[]; readonly into: string; readonly notes: string[] }
interface Ask extends Base { readonly kind: "question"; readonly rules: readonly AuditRule[]; readonly title: string; readonly question: string; readonly today: string }
type Accepted = Merge | Move | Remove | Correct | Combine | Ask;

const addressesOf = (c: ProposedCorrection): string[] =>
  c.kind === "merge" || c.kind === "question" || c.kind === "suggestion" ? [...new Set(c.rules)] : c.kind === "combine" ? [...new Set([...c.documents, c.into])] : c.kind === "correct" ? [c.rule, c.contradicts] : [c.rule];
const dropOf = (c: ProposedCorrection, why: string): Dropped => ({ kind: c.kind, addresses: addressesOf(c), reason: c.reason, why });
const whose = (r: AuditRule): string => (r.standing === "worded" ? `${r.address} was worded by a person` : `${r.address} is ${r.standing}`);
const decided = (r: AuditRule): boolean => r.standing === "confirmed" || r.standing === "disputed";

/** Text outside the rules that names addresses, in the decisions documents: they are kept pointing at the right rule. */
const ADDRESS = /[a-z][a-z0-9_.-]*#[A-Z][A-Z0-9_-]*/g;
const isDecisions = (doc: AuditDoc): boolean => doc.document.meta!.kind === "decision";
const proseOf = (document: SpecDocument): SpecDocument["sections"] => document.sections.filter((s) => !isRuleSection(s.name));

function check(answer: AuditResponse, spec: AuditSpec): { accepted: Accepted[]; dropped: Dropped[]; suggestions: Suggestion[]; questions: Question[]; declared: Map<string, ProposedNewDocument> } {
  const accepted: Accepted[] = [];
  const dropped: Dropped[] = [];
  const suggestions: Suggestion[] = [];
  const questions: Question[] = [];
  const declared = new Map<string, ProposedNewDocument>();
  for (const d of answer.documents) if (!declared.has(d.id) && !spec.set.byId.has(d.id)) declared.set(d.id, d);

  const namedInDecisions = new Set(spec.docs.filter(isDecisions).flatMap((d) => proseOf(d.document).flatMap((s) => bodyOf(d.document, s).match(ADDRESS) ?? [])));
  const usedRules = new Map<string, string>();
  const combined = new Map<string, "source" | "target">();
  const asked = decisionsOf(spec.set).questions;

  for (const [at, c] of answer.corrections.entries()) {
    const drop = (why: string): void => void dropped.push(dropOf(c, why));
    const suggest = (suggestion: string): void => void suggestions.push({ addresses: addressesOf(c), suggestion, reason: c.reason });
    /** The rules named, or null after saying why they cannot be used. */
    const rulesNamed = (addresses: readonly string[], claims: readonly string[] = addresses): AuditRule[] | null => {
      const unknown = addresses.filter((a) => !spec.rules.has(a));
      if (unknown.length > 0) return drop(`there is no rule in force at ${unknown.join(", ")}`), null;
      const taken = claims.find((a) => usedRules.has(a));
      if (taken !== undefined) return drop(`${taken} is already part of another correction (${usedRules.get(taken)})`), null;
      return addresses.map((a) => spec.rules.get(a)!);
    };
    const claim = (rules: readonly AuditRule[]): void => rules.forEach((r) => usedRules.set(r.address, c.kind));
    /** Why rules cannot go into a document. */
    const targetProblem = (id: string): string | null => {
      const doc = spec.byId.get(id);
      // The Model points to rules; they stay in the documents that own them, with their addresses (ONT-01).
      if (doc) return isDecisions(doc) ? `${id} records decisions and holds no rules` : doc.document.meta!.kind === "domain" ? `${id} holds the domain model and no rules: a rule stays in the document that owns it, and the model points to it` : null;
      if (spec.set.byId.has(id)) return `the document ${id} cannot be read without errors; run \`speckeeper check\``;
      if (!declared.has(id)) return `no document has the ID ${id}, and the answer does not describe a new one`;
      if ((declared.get(id)!.kind as string) === "domain") return `${id} would be a domain document, which holds the model and no rules`;
      const path = documentPathFor(spec.specRoot, id);
      return spec.set.documents.some((d) => d.path === path) || spec.file(path) !== null ? `the new document ${id} would be ${path}, which exists` : null;
    };
    const wordingProblem = (text: string, examples: readonly string[], material: readonly AuditRule[]): string | null => {
      const proposed = [text, ...examples].join("\n");
      if (proposed.includes(REDACTED)) return "the proposed wording holds the mark of a redacted secret";
      const known = material.flatMap((r) => [r.item.text, ...r.examples, ...(r.entry?.sources ?? []).flatMap((s) => [s.path, s.quote ?? "", spec.citedText(s, r.entry!.commit) ?? ""])]).join("\n");
      const invented = inventedValues(proposed, known);
      return invented.length > 0 ? `the proposed wording states ${invented.join(", ")}, which neither the rules nor the lines they cite do` : null;
    };

    switch (c.kind) {
      case "merge": {
        const names = [...new Set(c.rules)];
        const rules = rulesNamed(names);
        if (rules === null) break;
        if (names.length < 2) { drop("it names one rule only"); break; }
        const survivor = rules.find((r) => r.address === c.survivor);
        if (!survivor) { drop(`the rule that is to remain, ${c.survivor}, is not one of those merged`); break; }
        const persons = rules.filter((r) => r.standing !== "observed");
        if (persons.length > 1 || persons.some((r) => r.standing === "disputed")) {
          suggest(`These rules may say the same: ${persons.map(whose).join(", ")}. Proposed as one: ${c.text}`);
          break;
        }
        const [kept] = persons;
        if (kept) {
          // The person's rule stays where it is and as it is, whatever the answer says about it.
          const notes = kept !== survivor || c.text !== kept.item.text ? [`${whose(kept)}, so it stays in its own words`] : [];
          claim(rules);
          accepted.push({ at, proposed: c, kind: "merge", survivor: kept, others: rules.filter((r) => r !== kept), to: kept.doc.id, text: kept.item.text, examples: kept.examples, declaredLost: c.lost, notes });
          break;
        }
        const to = c.to ?? survivor.doc.id;
        const problem = targetProblem(to) ?? wordingProblem(c.text, c.examples, rules);
        if (problem !== null) { drop(problem); break; }
        if (rules.every((r) => (r.entry?.sources ?? []).length === 0)) { drop("the remaining rule would have no source, because none of the rules cites one"); break; }
        claim(rules);
        accepted.push({ at, proposed: c, kind: "merge", survivor, others: rules.filter((r) => r !== survivor), to, text: c.text, examples: c.examples, declaredLost: c.lost, notes: [] });
        break;
      }
      case "move": {
        const rules = rulesNamed([c.rule]);
        if (rules === null) break;
        const rule = rules[0]!;
        if (decided(rule)) { suggest(`${whose(rule)}. It may belong in ${c.to}`); break; }
        const problem = targetProblem(c.to) ?? (rule.doc.id === c.to ? `it is in ${c.to} already` : null);
        if (problem !== null) { drop(problem); break; }
        claim(rules);
        accepted.push({ at, proposed: c, kind: "move", rule, to: c.to });
        break;
      }
      case "remove": {
        const rules = rulesNamed([c.rule]);
        if (rules === null) break;
        const rule = rules[0]!;
        if (rule.standing !== "observed") { suggest(`${whose(rule)}. It may describe no behavior of the product (${c.category})`); break; }
        if (namedInDecisions.has(rule.address)) { drop("a recorded decision or open question names it"); break; }
        claim(rules);
        accepted.push({ at, proposed: c, kind: "remove", rule, category: c.category });
        break;
      }
      case "correct": {
        const rules = rulesNamed([c.rule, c.contradicts], [c.rule]);
        if (rules === null) break;
        const [rule, other] = rules as [AuditRule, AuditRule];
        if (rule === other) { drop("it names one rule only"); break; }
        const persons = rules.filter((r) => r.standing !== "observed");
        if (persons.length > 0) { suggest(`${persons.map(whose).join(", ")}, and ${rule.address} and ${other.address} contradict each other. Proposed for ${rule.address}: ${c.text}`); break; }
        const [from, to] = c.shown_by.lines as [number, number];
        const shown = rules.flatMap((r) => (r.entry?.sources ?? []).map((source) => ({ source, commit: r.entry!.commit }))).find(({ source: s }) => s.path === c.shown_by.path && s.lines[0] === from && s.lines[1] === to);
        if (!shown) { drop(`neither rule cites ${c.shown_by.path}:${from}-${to}, which is said to show which one is right`); break; }
        if (spec.citedText(shown.source, shown.commit) === null) { drop(`${c.shown_by.path}:${from}-${to}, which is said to show which one is right, no longer reads as it was cited`); break; }
        const problem = wordingProblem(c.text, c.examples, rules);
        if (problem !== null) { drop(problem); break; }
        if (c.text === rule.item.text && JSON.stringify(c.examples) === JSON.stringify(rule.examples)) { drop("it changes nothing"); break; }
        claim([rule]);
        accepted.push({ at, proposed: c, kind: "correct", rule, text: c.text, examples: c.examples, shownBy: shown });
        break;
      }
      case "combine": {
        const ids = [...new Set(c.documents)].filter((id) => id !== c.into);
        const unknown = ids.filter((id) => !spec.byId.has(id));
        if (unknown.length > 0) { drop(`no document that can be combined has the ID ${unknown.join(", ")}`); break; }
        if (ids.length === 0) { drop("it names one document only"); break; }
        const twice = ids.find((id) => combined.has(id)) ?? (combined.get(c.into) === "source" ? c.into : undefined);
        if (twice !== undefined) { drop(`the document ${twice} is already part of another correction (combine)`); break; }
        const problem = targetProblem(c.into);
        if (problem !== null) { drop(problem); break; }
        const sources = ids.map((id) => spec.byId.get(id)!);
        const kept = sources.flatMap((d) => (undeletable(d) === null ? [] : [`${d.id} ${undeletable(d)}`]));
        if (kept.length > 0) { suggest(`These documents may describe one feature, but an audit does not take apart a document a person has decided on: ${kept.join("; ")}`); break; }
        for (const id of ids) combined.set(id, "source");
        combined.set(c.into, "target");
        const notes = spec.byId.has(c.into) && answer.documents.some((d) => d.id === c.into) ? [`${c.into} exists, so its title and intent stay`] : [];
        accepted.push({ at, proposed: c, kind: "combine", sources, into: c.into, notes });
        break;
      }
      case "question": {
        const rules = rulesNamed([...new Set(c.rules)]);
        if (rules === null) break;
        if (rules.length < 2) { drop("it names one rule only"); break; }
        if (rules.some(decided)) { suggest(`${rules.filter(decided).map(whose).join(", ")}. ${c.question} Today: ${c.today}`); break; }
        const names = rules.map((r) => r.address).sort();
        const known = asked.find((q) => JSON.stringify([...q.rules].sort()) === JSON.stringify(names));
        if (known) {
          questions.push({ title: known.title, question: known.question, today: known.today, rules: names, document: decisionsOf(spec.set).document!, recorded: false });
          break;
        }
        claim(rules);
        accepted.push({ at, proposed: c, kind: "question", rules, title: c.title, question: c.question, today: c.today });
        break;
      }
      case "suggestion": {
        const unknown = c.rules.filter((a) => !spec.rules.has(a));
        if (unknown.length > 0) drop(`there is no rule in force at ${unknown.join(", ")}`);
        else suggest(c.suggestion);
      }
    }
  }
  return { accepted, dropped, suggestions, questions, declared };
}

/** Why an audit may not delete a document; null when it may. What a person decided on, or once did, is not deleted with it. */
function undeletable(doc: AuditDoc): string | null {
  const { document } = doc;
  const persons = doc.rules.filter(decided);
  if (persons.length > 0) return `holds ${persons.map((r) => r.address).join(", ")}, which ${persons.length === 1 ? "is" : "are"} a person's decision`;
  if (document.status !== "draft") return `is ${document.status}`;
  if (document.meta!.kind === "decision" || document.meta!.kind === "product" || document.meta!.kind === "domain") return `is of kind ${document.meta!.kind}`;
  if (archivedRules(document).length > 0) return "holds archived rules";
  if ((doc.evidence?.removed ?? []).length > 0) return "has code to remove on record";
  if (doc.rules.length !== document.rules.length) return "has rules without a usable ID; run `speckeeper check`";
  return null;
}

// ---------------------------------------------------------------------------
// Carrying the corrections out in memory
// ---------------------------------------------------------------------------

/** What becomes of one document. */
interface Work {
  readonly id: string;
  readonly path: string;
  readonly doc: AuditDoc | null;
  readonly create: ProposedNewDocument | { readonly id: string; readonly kind: "decision"; readonly title: string; readonly intent: string } | null;
  readonly used: Set<string>;
  readonly out: ChangeStep[];
  readonly rewrites: ChangeStep[];
  readonly adds: ChangeStep[];
  readonly tags: ChangeStep[];
  readonly reject: RejectedRule[];
  readonly prose: Map<string, string>;
  paths: string[];
  links: { rel: LinkRel; target: string }[];
}

interface Built {
  readonly works: ReadonlyMap<string, Work>;
  /** Documents deleted, each with the one that takes over. */
  readonly deleted: ReadonlyMap<string, string>;
  /** Old address to new, for every rule that has another one now. */
  readonly renamed: ReadonlyMap<string, string>;
  readonly touches: ReadonlyMap<number, ReadonlySet<string>>;
  readonly corrections: ReadonlyMap<number, AuditCorrectionRecord>;
  readonly questions: ReadonlyMap<number, Question>;
  readonly notes: readonly string[];
  readonly suggestions: readonly Suggestion[];
  /** Corrections that turned out not to be possible. */
  readonly failed: ReadonlyMap<number, string>;
}

const sourceKey = (s: SourceReference): string => JSON.stringify([s.path, s.lines, s.quote ?? null]);
const testKey = (t: TestReference): string => JSON.stringify([t.path, t.name]);
const distinct = <T>(items: readonly T[], key: (item: T) => string): T[] => items.filter((item, i) => items.findIndex((o) => key(o) === key(item)) === i);
const at = (s: SourceReference): string => `${s.path}:${s.lines[0]}-${s.lines[1]}`;

/**
 * Sources of several rules as those of one. An entry has one commit for all
 * of them, so sources read at different commits are first found again in the
 * files as they are now; a string says why that did not work.
 */
function unite(parts: readonly { readonly sources: readonly SourceReference[]; readonly commit: string }[], spec: AuditSpec): { readonly sources: SourceReference[]; readonly commit: string } | string {
  const filled = parts.filter((p) => p.sources.length > 0);
  const commits = new Set(filled.map((p) => p.commit));
  if (commits.size <= 1) return { sources: distinct(filled.flatMap((p) => p.sources), sourceKey), commit: filled[0]?.commit ?? spec.commit };
  const now: SourceReference[] = [];
  for (const { sources, commit } of filled) {
    for (const s of sources) {
      const found = checkCode(s, spec.readSource);
      const current = spec.readSource(s.path);
      const same = s.quote !== undefined || (current.ok && spec.citedText(s, commit) === current.text.split(/\r\n|\r|\n/).slice(s.lines[0] - 1, s.lines[1]).join("\n"));
      if ((found.state !== "found" && found.state !== "moved") || !same) return `the rules were read at different commits, and ${at(s)} no longer reads as it was cited, so their citations cannot be put together; renew them first`;
      now.push({ ...s, lines: [...(found.now ?? s.lines)] as [number, number] });
    }
  }
  return { sources: distinct(now, sourceKey), commit: spec.commitOf([...new Set(now.map((s) => s.path))]) };
}

function build(accepted: readonly Accepted[], declared: ReadonlyMap<string, ProposedNewDocument>, spec: AuditSpec): Built {
  const works = new Map<string, Work>();
  const touches = new Map<number, Set<string>>(accepted.map((a) => [a.at, new Set<string>()]));
  const failed = new Map<number, string>();
  const corrections = new Map<number, AuditCorrectionRecord>();
  const questions = new Map<number, Question>();
  const notes: string[] = [];
  const suggestions: Suggestion[] = [];
  const renamed = new Map<string, string>();
  const homes = new Map<string, string>();
  for (const a of accepted) if (a.kind === "combine") for (const d of a.sources) homes.set(d.id, a.into);
  const finalDoc = (id: string): string => homes.get(id) ?? id;

  const work = (id: string, creating: Work["create"] = declared.get(id) ?? null): Work => {
    const had = works.get(id);
    if (had) return had;
    const doc = spec.byId.get(id) ?? null;
    const parsed = spec.evidence.get(id);
    const made: Work = {
      id, doc, path: doc?.path ?? documentPathFor(spec.specRoot, id), create: doc ? null : creating,
      used: new Set([...(doc ? usedLocalIds(doc.document) : []), ...(parsed?.ok ? spentIds(parsed.file) : [])]),
      out: [], rewrites: [], adds: [], tags: [], reject: [], prose: new Map(),
      paths: [...(doc?.document.meta!.paths ?? [])], links: (doc?.document.links ?? []).map((l) => ({ rel: l.rel, target: l.target })),
    };
    works.set(id, made);
    return made;
  };
  const touch = (by: Iterable<number>, id: string): Work => {
    const w = work(id);
    for (const i of by) touches.get(i)!.add(w.path);
    return w;
  };

  // 1. What each rule becomes.
  interface Fate {
    readonly rule: AuditRule;
    readonly by: Set<number>;
    /** The document it ends up in. */
    readonly to: string;
    readonly text: string;
    readonly examples: readonly string[];
    readonly evidence: EvidenceDraft | null;
    /** Rules merged into it. */
    readonly absorbed: readonly AuditRule[];
    /** The examples replace the rule's own instead of only adding to them. */
    readonly replace: boolean;
  }
  const fates = new Map<string, Fate>();
  /** Rules that go for good, with the correction that takes them out and the reason to remember. */
  const gone = new Map<string, { readonly rule: AuditRule; readonly by: number; readonly reason: string; readonly into: string | null }>();
  const carried = (rule: AuditRule): EvidenceDraft | null => rule.entry; // The digest goes along: it is what says that a person reworded the rule.
  const leftOut = new Map<number, string[]>();

  for (const a of accepted) {
    if (a.kind === "merge") {
      const { survivor, others } = a;
      let evidence = carried(survivor);
      if (survivor.standing === "confirmed") {
        const held = new Set((survivor.entry?.sources ?? []).map((s) => at(s)));
        leftOut.set(a.at, [...new Set(others.flatMap((o) => (o.entry?.sources ?? []).map(at)).filter((s) => !held.has(s)))]);
        if ((survivor.entry?.sources ?? []).length === 0) {
          suggestions.push({ addresses: [survivor.address], suggestion: `${survivor.address} cites no code. The rules merged into it cited ${leftOut.get(a.at)!.join(", ") || "none either"}; cite it with \`speckeeper implement\` if that carries it out`, reason: a.proposed.reason });
        }
      } else {
        const entries = [survivor, ...others].flatMap((r) => (r.entry ? [r.entry] : []));
        const united = unite(entries, spec);
        if (typeof united === "string") {
          failed.set(a.at, united);
          continue;
        }
        const base = survivor.entry ?? { ...entries[0]!, digest: undefined };
        const { digest, ...rest } = base;
        const hint = entries.find((e) => e.confirm_hint !== undefined)?.confirm_hint;
        const list = <K extends "dismissed" | "sessions" | "checks">(key: K): object => {
          const all = distinct(entries.flatMap((e) => (e[key] ?? []) as unknown[]), (v) => JSON.stringify(v));
          return all.length > 0 ? { [key]: all } : {};
        };
        const reworded = survivor.item.text !== a.text;
        evidence = {
          ...rest,
          ...united,
          tests: distinct(entries.flatMap((e) => e.tests), testKey),
          ...(reworded ? { model: spec.model, time: spec.time } : {}),
          ...(hint === undefined ? {} : { confirm_hint: hint }),
          ...list("dismissed"), ...list("sessions"), ...list("checks"),
          // A person's wording keeps the digest that marks it as theirs.
          digest: reworded || digest === undefined ? digestText(a.text) : digest,
        } as EvidenceDraft;
        if (survivor.entry === null) evidence = survivor.standing === "worded" ? { ...evidence, origin: "hand", model: null } : evidence;
      }
      fates.set(survivor.address, { rule: survivor, by: new Set([a.at]), to: finalDoc(a.to), text: a.text, examples: a.examples, evidence, absorbed: others, replace: false });
      for (const o of others) gone.set(o.address, { rule: o, by: a.at, reason: `merged into another rule by an audit: ${a.proposed.reason}`, into: survivor.address });
    } else if (a.kind === "move") {
      const to = finalDoc(a.to);
      if (to === a.rule.doc.id) {
        failed.set(a.at, `${a.to} becomes part of ${to}, where the rule is already`);
        continue;
      }
      fates.set(a.rule.address, { rule: a.rule, by: new Set([a.at]), to, text: a.rule.item.text, examples: a.rule.examples, evidence: carried(a.rule), absorbed: [], replace: false });
    } else if (a.kind === "correct") {
      const united = unite([{ sources: a.rule.entry!.sources, commit: a.rule.entry!.commit }, { sources: [a.shownBy.source], commit: a.shownBy.commit }], spec);
      if (typeof united === "string") {
        failed.set(a.at, united);
        continue;
      }
      const evidence: EvidenceDraft = { ...a.rule.entry!, ...united, model: spec.model, time: spec.time, digest: digestText(a.text) };
      fates.set(a.rule.address, { rule: a.rule, by: new Set([a.at]), to: finalDoc(a.rule.doc.id), text: a.text, examples: a.examples, evidence, absorbed: [], replace: true });
    } else if (a.kind === "remove") gone.set(a.rule.address, { rule: a.rule, by: a.at, reason: `removed by an audit (${a.category}): ${a.proposed.reason}`, into: null });
  }
  for (const a of accepted) {
    if (a.kind !== "combine") continue;
    for (const d of a.sources) {
      for (const rule of d.rules) {
        const fate = fates.get(rule.address);
        if (fate) fate.by.add(a.at);
        else if (!gone.has(rule.address)) fates.set(rule.address, { rule, by: new Set([a.at]), to: a.into, text: rule.item.text, examples: rule.examples, evidence: carried(rule), absorbed: [], replace: false });
      }
    }
  }
  if (failed.size > 0) return { works, deleted: new Map(), renamed, touches, corrections, questions, notes, suggestions, failed };

  // 2. Addresses: an ID is kept where the document never used it, otherwise the next free one is given (DOC-03).
  const landed = new Map<string, { readonly doc: string; readonly id: string }>();
  for (const [address, f] of fates) {
    if (f.to === f.rule.doc.id) {
      landed.set(address, { doc: f.to, id: f.rule.id });
      continue;
    }
    const target = touch(f.by, f.to);
    const id = target.used.has(f.rule.id) ? nextLocalId(parseLocalId(f.rule.id).prefix, target.used) : f.rule.id;
    target.used.add(id);
    landed.set(address, { doc: f.to, id });
    renamed.set(address, formatAddress(f.to, id));
  }
  for (const [address, g] of gone) if (g.into !== null) renamed.set(address, formatAddress(landed.get(g.into)!.doc, landed.get(g.into)!.id));

  // 3. Documents left without a rule are deleted, once another one has taken over what they stand for.
  const deleted = new Map(homes);
  const emptied = spec.docs.filter((d) => !homes.has(d.id) && d.rules.length > 0 && undeletable(d) === null && d.rules.every((r) => gone.has(r.address) || (landed.has(r.address) && landed.get(r.address)!.doc !== d.id)) && ![...landed.values()].some((l) => l.doc === d.id));
  const byOf = (d: AuditDoc): number[] => [...new Set(d.rules.flatMap((r) => [...(gone.has(r.address) ? [gone.get(r.address)!.by] : []), ...(fates.get(r.address)?.by ?? [])]))];
  for (const d of emptied) {
    const why = keepReason(d);
    const heir = why === null ? heirOf(d) : null;
    if (heir === null) {
      touch(byOf(d), d.id);
      notes.push(`${d.id} has no rule left and stays: ${why ?? "no other document can take over the code it covers and the rules removed from it"}`);
      continue;
    }
    deleted.set(d.id, heir);
    notes.push(`${d.id} had no rule left and was deleted. ${heir} now covers its code (${(d.document.meta!.paths ?? []).join(", ") || "none"}) and remembers the rules removed from it`);
    touch(byOf(d), heir);
    const paths = d.document.meta!.paths ?? [];
    if (paths.length > 0 && d.rules.every((r) => accepted.some((a) => a.kind === "remove" && a.rule === r && (a.category === "vendored" || a.category === "license")))) {
      suggestions.push({ addresses: [d.id], suggestion: `Add ${paths.join(", ")} to \`exclude\` in .speckeeper/project.toml, so that this code is not read again`, reason: "every rule about it was removed as not being the product's own" });
    }
  }

  function keepReason(d: AuditDoc): string | null {
    if (proseOf(d.document).some((s) => s.role !== "intent" && bodyOf(d.document, s) !== "")) return "it holds prose besides its intent";
    return spec.docs.some((o) => o !== d && o.document.links.some((l) => l.target === d.id) && spec.blocked(o.path) !== null) ? "a document that links to it cannot be written to" : null;
  }
  /**
   * The document that takes over: the one most of its rules went to; when they
   * were all removed the implementation document, which says what the project
   * is made of; without one, the document that covers the nearest code.
   */
  function heirOf(d: AuditDoc): string | null {
    const went = new Map<string, number>();
    for (const r of d.rules) {
      const to = landed.get(r.address)?.doc ?? (gone.get(r.address)?.into != null ? landed.get(gone.get(r.address)!.into!)!.doc : null);
      if (to !== null) went.set(to, (went.get(to) ?? 0) + 1);
    }
    const [most] = [...went].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    if (most) return most[0];
    const leaving = new Set(emptied.map((e) => e.id));
    const candidates = [
      ...spec.docs.filter((o) => !homes.has(o.id) && !leaving.has(o.id) && !isDecisions(o) && spec.blocked(o.path) === null).map((o) => ({ id: o.id, kind: o.document.meta!.kind, paths: o.document.meta!.paths ?? [] })),
      ...[...works.values()].flatMap((w) => (w.create ? [{ id: w.id, kind: w.create.kind, paths: w.paths }] : [])),
    ];
    const shared = (a: string, b: string, by: RegExp): number => {
      const [x, y] = [a.split(by), b.split(by)];
      let n = 0;
      while (n < x.length && n < y.length && x[n] === y[n]) n += 1;
      return n;
    };
    const own = d.document.meta!.paths ?? [];
    const near = (o: (typeof candidates)[number]): number[] => [
      o.kind === "implementation" ? 1 : 0,
      Math.max(0, ...own.flatMap((p) => o.paths.map((q) => shared(p, q, /\//)))),
      shared(d.id, o.id, /\./),
      o.kind === "product" ? 0 : 1,
    ];
    const ranked = candidates.map((o) => ({ id: o.id, rank: near(o) })).sort((a, b) => a.rank.reduce((diff, n, i) => diff || b.rank[i]! - n, 0) || (a.id < b.id ? -1 : 1));
    return ranked[0]?.id ?? null;
  }
  const heir = (id: string): string => {
    let now = id;
    for (const seen = new Set<string>(); deleted.has(now) && !seen.has(now); now = deleted.get(now)!) seen.add(now);
    return now;
  };

  // 4. Tags, with `refines` pointing at the new addresses.
  const removedForGood = new Set([...gone].filter(([, g]) => g.into === null).map(([address]) => address));
  const follow = (values: readonly string[], self: string): string[] => [...new Set(values.filter((v) => !removedForGood.has(v)).map((v) => renamed.get(v) ?? v))].filter((v) => v !== self);
  const tagsOf = (f: Fate, self: string): Record<string, string[]> => {
    const all = new Map<string, string[]>();
    const take = (tags: Tags): void => {
      for (const [key, values] of Object.entries(tags)) all.set(key, [...new Set([...(all.get(key) ?? []), ...values])]);
    };
    take(tagsFor(f.rule.doc.document, f.rule.id));
    if (!decided(f.rule)) for (const o of f.absorbed) take(tagsFor(o.doc.document, o.id));
    return Object.fromEntries([...all].map(([key, values]) => [key, key === REFINES ? follow(values, self) : values]));
  };
  const retag = (w: Work, id: string | null, before: Tags, after: Readonly<Record<string, readonly string[]>>): void => {
    const changed = Object.keys(after).filter((k) => JSON.stringify(before[k] ?? []) !== JSON.stringify(after[k]));
    if (changed.length === 0) return;
    const set = Object.fromEntries(changed.filter((k) => after[k]!.length > 0).map((k) => [k, [...after[k]!]]));
    const remove = changed.filter((k) => after[k]!.length === 0);
    w.tags.push({ operation: { op: "tag", ...(id === null ? {} : { id }), ...(Object.keys(set).length > 0 ? { set } : {}), ...(remove.length > 0 ? { remove } : {}) } });
  };

  // 5. The steps for the rules.
  for (const g of gone.values()) touch([g.by], g.rule.doc.id).out.push({ operation: { op: "remove", id: g.rule.id, expectLabel: "observed" }, expectText: g.rule.item.text });
  for (const [address, f] of fates) {
    const { rule } = f;
    const place = landed.get(address)!;
    const self = formatAddress(place.doc, place.id);
    const tags = tagsOf(f, self);
    if (decided(rule)) continue; // Its document need not even be written.
    const home = touch(f.by, rule.doc.id);
    // Where an added rule lands is DOC-15's: at the end of the sub-section named, else after the last rule with its prefix, else at the end of Requirements.
    const add = (w: Work, id: string, subsection: string | null = null): void => {
      const own = Object.fromEntries(Object.entries(tags).filter(([, values]) => values.length > 0));
      w.adds.push({
        operation: { op: "add", id, label: "observed", text: f.text, examples: [...f.examples], ...(Object.keys(own).length > 0 ? { tags: own } : {}), ...(subsection === null ? {} : { subsection }) },
        ...(f.evidence === null ? {} : { evidence: f.evidence }),
      });
    };
    const cut: ChangeStep = { operation: { op: "cut", id: rule.id, expectLabel: "observed" }, expectText: rule.item.text };
    if (place.doc !== rule.doc.id) {
      home.out.push(cut);
      add(touch(f.by, place.doc), place.id);
    } else if (f.replace && f.examples.length < rule.examples.length) {
      // An example of the wrong behavior must not stay, and rewriting in place only ever adds: the rule is written anew under its ID.
      home.out.push(cut);
      // In its own document it goes back into the sub-section it stood in, whose heading and prose the cut left standing.
      add(home, rule.id, rule.item.subsection);
    } else {
      home.rewrites.push({ operation: { op: "rewrite", id: rule.id, text: f.text, ...(f.examples.length > 0 ? { examples: [...f.examples] } : {}), expectLabel: "observed" }, expectText: rule.item.text, ...(f.evidence === null ? {} : { evidence: f.evidence }) });
      retag(home, rule.id, tagsFor(rule.doc.document, rule.id), tags);
    }
  }

  // 6. What documents take over from those that are deleted: code, links and prose.
  /** The corrections that delete a document. */
  const takenBy = (id: string): number[] => (homes.has(id) ? accepted.filter((a) => a.kind === "combine" && a.sources.some((d) => d.id === id)).map((a) => a.at) : byOf(spec.byId.get(id)!));
  for (const [id, first] of deleted) {
    const d = spec.byId.get(id)!;
    const by = takenBy(id);
    const taker = touch(by, heir(first));
    touch(by, id);
    taker.paths = [...new Set([...taker.paths, ...(d.document.meta!.paths ?? [])])];
    if (homes.has(id)) {
      taker.links = [...taker.links, ...d.document.links.map((l) => ({ rel: l.rel, target: l.target }))];
      for (const s of proseOf(d.document)) {
        const body = bodyOf(d.document, s);
        if (s.role === "intent" || body === "") continue;
        const taken = (heading: string): boolean => taker.prose.has(heading) || (taker.doc?.document.sections.some((o) => o.name === heading) ?? false);
        const titled = `${s.name} (${d.document.meta!.title})`.slice(0, 120).trim();
        taker.prose.set(!taken(s.name) ? s.name : !taken(titled) ? titled : `${s.name} (${id})`.slice(0, 120), body);
      }
    }
    for (const o of spec.docs) if (!deleted.has(o.id) && o.document.links.some((l) => l.target === id)) touch(by, o.id);
  }
  for (const w of works.values()) {
    if (deleted.has(w.id)) continue;
    // A change to code that a rule cites has to reach the document the rule is in, or sync would not see it.
    const cited = [...fates].filter(([address, f]) => landed.get(address)!.doc === w.id && !decided(f.rule)).flatMap(([, f]) => (f.evidence?.sources ?? []).map((s) => s.path));
    for (const path of new Set(cited)) if (!matchesAnyGlob(w.paths, path)) w.paths.push(...globFor(path));
    w.links = distinct(w.links.map((l) => ({ ...l, target: heir(l.target) })).filter((l) => l.target !== w.id), (l) => JSON.stringify(l));
  }

  // 7. Rules elsewhere that refine one with a new address, and what the decisions name.
  const moversOf = new Map<string, Set<number>>();
  for (const [address, f] of fates) if (renamed.has(address)) moversOf.set(address, f.by);
  for (const [address, g] of gone) moversOf.set(address, new Set([g.by, ...(g.into === null ? [] : (fates.get(g.into)?.by ?? []))]));
  for (const d of spec.docs) {
    if (deleted.has(d.id)) continue;
    const followed = (id: string | null, before: Tags): void => {
      const refines = before[REFINES] ?? [];
      if (!refines.some((v) => moversOf.has(v))) return;
      const by = new Set(refines.flatMap((v) => [...(moversOf.get(v) ?? [])]));
      retag(touch(by, d.id), id, before, { [REFINES]: follow(refines, id === null ? "" : formatAddress(d.id, id)) });
    };
    followed(null, d.document.tags);
    for (const r of d.rules) if (!gone.has(r.address) && (!fates.has(r.address) || decided(r))) followed(r.id, Object.hasOwn(d.document.ruleTags.get(r.id) ?? {}, REFINES) ? tagsFor(d.document, r.id) : {});
    if (d.document.meta!.kind === "product" && spec.blocked(d.path) === null) {
      for (const s of proseOf(d.document)) {
        const body = bodyOf(d.document, s);
        const { text, followed: ids } = followDocuments(body, (id) => (!deleted.has(id) ? id : spec.byId.get(id)!.rules.every((x) => removedForGood.has(x.address)) && !homes.has(id) ? null : heir(id)));
        if (ids.length === 0 || d.document.sections.filter((o) => o.name === s.name).length > 1) continue;
        touch(new Set(ids.flatMap(takenBy)), d.id).prose.set(s.name, text);
      }
    }
    if (!isDecisions(d)) continue;
    for (const s of proseOf(d.document)) {
      const body = bodyOf(d.document, s);
      const named = (body.match(ADDRESS) ?? []).filter((a) => renamed.has(a));
      if (named.length === 0 || d.document.sections.filter((o) => o.name === s.name).length > 1) continue;
      touch(new Set(named.flatMap((a) => [...moversOf.get(a)!])), d.id).prose.set(s.name, followText(body, renamed));
    }
  }

  // 7b. The domain model's pointers go with the rules they name (ONT-01): a rule that has another address now is named by
  // it, and one that was removed for good is taken off the list, in the same group as the correction that did it. The
  // YAML is edited where the pointer stands, so that every other byte of it stays.
  const domain = spec.set.domain;
  if (domain && domain.document.id !== null && spec.byId.has(domain.document.id) && !deleted.has(domain.document.id)) {
    const { document, model } = domain;
    const section = document.sections.find((o) => o.name === MODEL_SECTION);
    const bytes = Buffer.from(document.bytes);
    const cuts: { start: number; end: number; text: string }[] = [];
    const by = new Set<number>();
    const lineOf = (at: number): { start: number; end: number; text: string } => {
      const start = bytes.lastIndexOf(10, at - 1) + 1;
      const next = bytes.indexOf(10, at);
      const end = next < 0 ? bytes.length : next + 1;
      return { start, end, text: bytes.subarray(start, end).toString("utf8") };
    };
    for (const list of [...model.concepts.map((c) => c.invariants), ...model.transitions.map((t) => t.rules)]) {
      const leaving = list.filter((p) => removedForGood.has(p.value));
      for (const p of list) {
        const movers = moversOf.get(p.value);
        if (!movers) continue;
        if (!removedForGood.has(p.value)) {
          const to = renamed.get(p.value);
          if (to === undefined) continue;
          for (const i of movers) by.add(i);
          cuts.push({ start: p.span.start, end: p.span.end, text: to });
          continue;
        }
        // Only an item on a line of its own can be taken out without reading the YAML again; the key goes with its last item.
        const line = lineOf(p.span.start);
        const key = leaving.length === list.length ? lineOf(lineOf(list[0]!.span.start).start - 1) : null;
        const plain = /^\s*-\s*["']?[^\s"']+["']?\s*$/.test(line.text) && (key === null || (list.every((o) => lineOf(o.span.start).start >= key.end) && /^\s*(?:invariants|rules):\s*$/.test(key.text)));
        if (!plain) {
          for (const i of movers) failed.set(i, `${document.id} names ${p.value} in its model in a way that cannot be taken out by a program; take the pointer out first`);
          continue;
        }
        for (const i of movers) by.add(i);
        cuts.push({ start: line.start, end: line.end, text: "" });
        if (key !== null && !cuts.some((c) => c.start === key.start)) cuts.push({ start: key.start, end: key.end, text: "" });
      }
    }
    if (section && cuts.length > 0 && failed.size === 0) {
      let body = Buffer.from(bytes.subarray(section.headingSpan.end, section.span.end));
      for (const c of [...cuts].sort((a, b) => b.start - a.start)) {
        const [from, to] = [c.start - section.headingSpan.end, c.end - section.headingSpan.end];
        body = Buffer.concat([body.subarray(0, from), Buffer.from(c.text, "utf8"), body.subarray(to)]);
      }
      touch(by, document.id!).prose.set(MODEL_SECTION, body.toString("utf8").replace(/\r\n?/g, "\n").replace(/^\n+/, "").replace(/\s+$/, ""));
    }
  }

  // 8. Rules that are not to be proposed again are remembered where a later import will look: with the documents that cover the code they cited.
  const covering = [
    ...spec.docs.filter((d) => !deleted.has(d.id)).map((d) => ({ id: d.id, path: d.path, paths: works.get(d.id)?.paths ?? d.document.meta!.paths ?? [] })),
    ...[...works.values()].filter((w) => w.create !== null).map((w) => ({ id: w.id, path: w.path, paths: w.paths })),
  ].sort((a, b) => (a.path < b.path ? -1 : 1));
  const remember = (by: readonly number[], from: string, records: readonly RejectedRule[]): void => {
    const files = new Set(records.flatMap((r) => r.sources.map((s) => s.path)));
    const owners = [...files].flatMap((file) => covering.find((c) => matchesAnyGlob(c.paths, file))?.id ?? []);
    const ids = new Map<string, string | null>();
    for (const home of new Set([heir(from), ...owners])) {
      const w = touch(by, home);
      ids.clear();
      for (const r of records) {
        if (r.id !== null && home !== from && !ids.has(r.id)) {
          const id = w.used.has(r.id) ? nextLocalId(parseLocalId(r.id).prefix, w.used) : r.id;
          w.used.add(id);
          ids.set(r.id, id);
        }
        w.reject.push({ ...r, id: r.id === null ? null : (ids.get(r.id) ?? r.id) });
      }
    }
  };
  for (const [id] of deleted) {
    const old = spec.byId.get(id)!;
    const by = homes.has(id) ? accepted.filter((a) => a.kind === "combine" && a.sources.includes(old)).map((a) => a.at) : byOf(old);
    if ((old.evidence?.rejected ?? []).length > 0) remember(by, id, old.evidence!.rejected);
  }
  for (const { rule, by, reason } of gone.values()) {
    const sources = (rule.entry?.sources ?? []).flatMap((s) => {
      const text = spec.citedText(s, rule.entry!.commit);
      return text === null ? [] : [{ path: s.path, lines: s.lines, digest: digestText(text) }];
    });
    remember([by], rule.doc.id, [{ id: rule.id, digest: digestText(rule.item.text), sources, reason: reason.replace(/\s+/g, " ").trim(), time: spec.time }]);
  }

  // 9. Questions go to the decisions document, under the addresses the rules have now.
  const record = decisionsOf(spec.set);
  const decisionsId = record.document ?? defaultDecisionsId(spec.set);
  for (const a of accepted) {
    if (a.kind !== "question") continue;
    if (record.document === null && (spec.set.byId.has(decisionsId) || declared.has(decisionsId))) {
      failed.set(a.at, `there is no decisions document, and ${decisionsId}, where it would be created, is something else`);
      continue;
    }
    const w = work(decisionsId, { id: decisionsId, kind: "decision", title: DECISIONS_TITLE, intent: DECISIONS_INTENT });
    touches.get(a.at)!.add(w.path);
    if (w.create && !w.prose.has(DECISIONS_HEADING)) w.prose.set(DECISIONS_HEADING, "");
    const section = w.doc?.document.sections.find((s) => s.name === QUESTIONS_HEADING);
    const body = w.prose.get(QUESTIONS_HEADING) ?? (section ? bodyOf(w.doc!.document, section) : "");
    const titles = new Set(splitEntries(body).entries.map((e) => e.title.toLowerCase()));
    let title = a.title;
    for (let n = 2; titles.has(title.toLowerCase()); n += 1) title = `${a.title} (${n})`;
    const rules = [...new Set(a.rules.map((r) => renamed.get(r.address) ?? r.address))];
    // Written together with whatever gives one of its rules a new address.
    for (const r of a.rules) if (renamed.has(r.address)) touch([a.at], landed.get(r.address)!.doc);
    const entry = [`### ${title}`, "", `- **Question:** ${a.question}`, `- **Today:** ${a.today}`, `- **Rules:** ${rules.join(", ")}`].join("\n");
    w.prose.set(QUESTIONS_HEADING, body === "" ? entry : `${body}\n\n${entry}`);
    questions.set(a.at, { title, question: a.question, today: a.today, rules, document: decisionsId, recorded: true });
  }

  // 10. The report.
  const stated = (r: AuditRule): { address: string; text: string } => ({ address: r.address, text: r.item.text });
  const newOf = (address: string): string => renamed.get(address) ?? address;
  for (const a of accepted) {
    if (a.kind === "question") continue;
    const base: AuditCorrectionRecord = { kind: a.kind, reason: a.proposed.reason, category: null, before: [], after: [], moved: [], lost: [], citationsLeftOut: leftOut.get(a.at) ?? [], notes: "notes" in a ? [...a.notes] : [] };
    const movedOf = (rules: readonly AuditRule[]): { from: string; to: string }[] => rules.flatMap((r) => (renamed.has(r.address) ? [{ from: r.address, to: renamed.get(r.address)! }] : []));
    if (a.kind === "merge") {
      const all = [a.survivor, ...a.others];
      // Rewritten in place, a rule keeps the examples beyond those given; written anew in another document, it has only those.
      const kept = renamed.has(a.survivor.address) ? [] : a.survivor.examples.slice(a.examples.length);
      const remaining = [a.text, ...a.examples, ...kept].join("\n");
      const lost = new Map<string, string[]>();
      for (const r of all) for (const value of lostValues([r.item.text, ...r.examples].join("\n"), remaining)) lost.set(value, [...(lost.get(value) ?? []), r.address]);
      for (const value of a.declaredLost) if (!lost.has(value) && !remaining.toLowerCase().includes(value.toLowerCase())) lost.set(value, all.filter((r) => [r.item.text, ...r.examples].join("\n").toLowerCase().includes(value.toLowerCase())).map((r) => r.address));
      corrections.set(a.at, { ...base, before: all.map(stated), after: [{ address: newOf(a.survivor.address), text: a.text }], moved: movedOf(all), lost: [...lost].map(([value, rules]) => ({ value, rules: rules.length > 0 ? rules : a.others.map((o) => o.address) })) });
    } else if (a.kind === "combine") {
      const title = (id: string): string => spec.byId.get(id)?.document.meta!.title ?? declared.get(id)!.title;
      corrections.set(a.at, {
        ...base,
        before: a.sources.map((d) => ({ address: d.id, text: `${d.document.meta!.title}: ${intentOf(d.document)}` })),
        after: [{ address: a.into, text: title(a.into) }],
        moved: movedOf(a.sources.flatMap((d) => d.rules.filter((r) => fates.get(r.address)?.to === a.into))),
      });
    } else {
      const text = a.kind === "correct" ? a.text : a.rule.item.text;
      corrections.set(a.at, { ...base, category: a.kind === "remove" ? a.category : null, before: [stated(a.rule)], after: a.kind === "remove" ? [] : [{ address: newOf(a.rule.address), text }], moved: movedOf([a.rule]) });
    }
  }
  return { works, deleted, renamed, touches, corrections, questions, notes, suggestions, failed };
}

/** A glob that names this one file, also when its name holds glob characters, as `app/[slug]/page.tsx` does. */
function globFor(path: string): string[] {
  return [path, path.replace(/[*?[{]/g, (c) => `[${c}]`), `${path.slice(0, path.lastIndexOf("/") + 1)}*`].filter((glob) => matchesAnyGlob([glob], path)).slice(0, 1);
}

/**
 * The rows of a table of documents, such as a product document's, for
 * documents that are part of another one now. The first row that comes to
 * stand for a document stays. It gets the questions of all of them, and what
 * else the row of the document itself says, if it had one. The row of one that
 * is gone with all it said (null) goes too. Each table is taken by itself, and
 * code blocks are left alone.
 */
function followDocuments(body: string, nowIn: (id: string) => string | null): { readonly text: string; readonly followed: string[] } {
  const ROW = /^\|\s*(`?)([a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*)\1\s*\|(.*)\|\s*$/;
  const followed: string[] = [];
  const lines: (string | null)[] = body.split("\n");
  const rows = new Map<string, { at: number; tick: string; cells: string[]; own: boolean; changed: boolean }>();
  const endTable = (): void => {
    for (const [id, r] of rows) if (r.changed) lines[r.at] = `| ${r.tick}${id}${r.tick} | ${r.cells.join(" | ")} |`;
    rows.clear();
  };
  let fence: string | null = null;
  for (const [at, line] of body.split("\n").entries()) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = null;
      continue;
    }
    if (mark) fence = mark;
    if (!line.startsWith("|")) endTable();
    const m = ROW.exec(line);
    if (!m) continue;
    const id = nowIn(m[2]!);
    const own = id === m[2]!;
    if (!own) followed.push(m[2]!);
    if (id === null) {
      lines[at] = null;
      continue;
    }
    const cells = m[3]!.split(/(?<!\\)\|/).map((c) => c.trim());
    const first = rows.get(id);
    if (!first) rows.set(id, { at, tick: m[1]!, cells, own, changed: !own });
    else if (!own || first.changed) {
      const [asked = "", more = ""] = [first.cells[0], cells[0]];
      const question = more === "" || asked.includes(more) ? asked : `${asked} ${more}`.trim();
      first.cells = [question, ...(own && !first.own ? cells : first.cells).slice(1)];
      first.own ||= own;
      first.changed = true;
      lines[at] = null;
    }
  }
  endTable();
  return { text: lines.filter((l) => l !== null).join("\n"), followed };
}

/** Replaces addresses in prose; a `Rules` line that then names one twice names it once. */
function followText(body: string, renamed: ReadonlyMap<string, string>): string {
  return body
    .replace(ADDRESS, (a) => renamed.get(a) ?? a)
    .split("\n")
    .map((line) => {
      const m = /^([-*+]\s+\*\*Rules(?::\*\*|\*\*:)\s*)(.+)$/.exec(line);
      const parts = m?.[2]!.split(/\s*,\s*/) ?? [];
      return m && parts.every((p) => parseAddress(p.replace(/`/g, ""))?.localId != null) ? m[1] + [...new Set(parts)].join(", ") : line;
    })
    .join("\n");
}

// ---------------------------------------------------------------------------
// The files that come of it
// ---------------------------------------------------------------------------

/** One file as it is, as it is between the two writes of a group, and as it will be. Null when it does not exist. */
export interface AuditFile {
  readonly path: string;
  readonly area: "spec" | "state";
  readonly base: Uint8Array | null;
  readonly middle: Uint8Array | null;
  readonly next: Uint8Array | null;
}

/** Documents that change together, or not at all (AUDIT-09). */
export interface AuditGroup {
  /** Rules are taken out, added and rewritten. */
  readonly changes: readonly DocumentChange[];
  /** Then the documents left empty are deleted: the write path refuses to delete one that still has a rule. */
  readonly deletions: readonly DocumentChange[];
  readonly files: readonly AuditFile[];
  readonly corrections: readonly AuditCorrectionRecord[];
  readonly questions: readonly Question[];
  /** The same corrections as they were proposed, to report when the group cannot be written. */
  readonly asDropped: (why: string) => Dropped[];
}

export interface AuditPlanned {
  readonly groups: readonly AuditGroup[];
  readonly dropped: readonly Dropped[];
  readonly suggestions: readonly Suggestion[];
  /** Questions that were recorded before. */
  readonly known: readonly Question[];
  readonly notes: readonly string[];
  /** Documents and rules in force once every group is written. */
  readonly after: { readonly documents: number; readonly rules: number };
}

function changesOf(w: Work): DocumentChange {
  const meta = w.doc?.document.meta;
  const newPaths = JSON.stringify(meta?.paths ?? []) !== JSON.stringify(w.paths);
  const newLinks = JSON.stringify((w.doc?.document.links ?? []).map((l) => [l.rel, l.target])) !== JSON.stringify(w.links.map((l) => [l.rel, l.target]));
  const steps: ChangeStep[] = [
    ...w.out,
    ...w.rewrites,
    ...w.adds,
    ...w.tags,
    ...(w.create === null && (newPaths || newLinks) ? [{ operation: { op: "set-meta" as const, ...(newPaths ? { paths: w.paths } : {}), ...(newLinks ? { links: w.links } : {}) } }] : []),
    ...[...w.prose].map(([heading, body]) => ({ operation: { op: "set-section" as const, heading, body } })),
  ];
  const create = w.create === null ? {} : { create: { id: w.id, kind: w.create.kind as DocumentKind, title: w.create.title, paths: w.paths, links: w.links, intent: w.create.intent } };
  return { path: w.path, ...create, steps, ...(w.reject.length > 0 ? { reject: w.reject } : {}) };
}

interface Simulated {
  readonly files: Map<string, AuditFile>;
  readonly documents: SpecDocument[];
  /** Spec paths that could not be planned, with why. */
  readonly problems: Map<string, string>;
}

/** Plans every write from the bytes that were read, as the write path will. */
function simulate(built: Built, spec: AuditSpec): Simulated {
  const files = new Map<string, AuditFile>();
  const problems = new Map<string, string>();
  const context = { actor: "person" as const, commit: spec.commit, time: spec.time };
  const documents = new Map(spec.set.documents.map((d) => [d.path, d]));
  for (const w of built.works.values()) {
    const first = planDocument(changesOf(w), spec.file(w.path), spec.file, context);
    if (!first.ok || first.plan.skippedRules.length > 0) {
      problems.set(w.path, first.ok ? first.plan.skippedRules[0]!.message : first.message);
      continue;
    }
    let { next, evidenceNext } = first.plan;
    documents.set(w.path, first.plan.document);
    if (built.deleted.has(w.id)) {
      const last = planDocument({ path: w.path, delete: true }, next, (path) => (path === first.plan.evidenceFile ? first.plan.evidenceNext : spec.file(path)), context);
      if (!last.ok) {
        problems.set(w.path, last.message);
        continue;
      }
      ({ next, evidenceNext } = last.plan);
      documents.delete(w.path);
    }
    files.set(w.path, { path: w.path, area: "spec", base: first.plan.base, middle: first.plan.next, next });
    files.set(first.plan.evidenceFile, { path: first.plan.evidenceFile, area: "state", base: first.plan.evidenceBase, middle: first.plan.evidenceNext, next: evidenceNext });
  }
  const list = [...documents.values()];
  if (problems.size === 0) {
    const key = (d: { path: string; code: string; message: string }): string => `${d.path}|${d.code}|${d.message.replace(/\bline \d+/g, "line N")}`;
    const known = new Set(spec.set.diagnostics.map(key));
    for (const d of buildSpecSet(list).diagnostics) if (d.severity === "error" && !known.has(key(d))) problems.set(d.path, `the document would be invalid: ${d.message}`);
  }
  return { files, documents: list, problems };
}

/**
 * The last check, on the outcome itself and not on the way there: no rule and
 * no citation is lost but by a listed removal, and no decision has changed.
 * A failure here is a mistake in this file, so it stops the audit.
 */
function assertNothingLost(built: Built, accepted: readonly Accepted[], simulated: Simulated, spec: AuditSpec): void {
  const removed = new Set(accepted.flatMap((a) => (a.kind === "remove" ? [a.rule.address] : [])));
  const intoDecided = new Set(accepted.flatMap((a) => (a.kind === "merge" && decided(a.survivor) ? a.others.map((o) => o.address) : [])));
  const after = new Map<string, { item: SpecItem; examples: string; entry: RuleEvidence | null }>();
  for (const d of simulated.documents) {
    if (d.id === null) continue;
    const path = evidencePath(d.id);
    const bytes = simulated.files.has(path) ? simulated.files.get(path)!.next : spec.file(path);
    const parsed = bytes === null ? null : parseEvidence(bytes, d.id);
    for (const item of activeRules(d)) if (item.id !== null) after.set(formatAddress(d.id, item.id), { item, examples: JSON.stringify(examplesFor(d, item).map((e) => e.text)), entry: parsed?.ok ? (parsed.file.rules[item.id] ?? null) : null });
  }
  const broken = (address: string, what: string): never => {
    throw new Error(`the audit was stopped before anything was written, because its plan ${what} ${address}; this is a fault in SpecKeeper`);
  };
  const place = (s: SourceReference): string => JSON.stringify([s.path, s.quote ?? s.lines]);
  for (const r of spec.rules.values()) {
    if (removed.has(r.address)) continue;
    const now = after.get(built.renamed.get(r.address) ?? r.address) ?? broken(r.address, "loses");
    if (decided(r) && (now.item.text !== r.item.text || now.item.label !== r.item.label || now.examples !== JSON.stringify(r.examples) || JSON.stringify(now.entry) !== JSON.stringify(r.entry))) broken(r.address, "changes");
    if (intoDecided.has(r.address)) continue;
    const [sources, tests] = [new Set((now.entry?.sources ?? []).map(place)), new Set((now.entry?.tests ?? []).map(testKey))];
    if ((r.entry?.sources ?? []).some((s) => !sources.has(place(s))) || (r.entry?.tests ?? []).some((t) => !tests.has(testKey(t)))) broken(r.address, "loses a citation of");
  }
}

/** Checks a model's answer and plans what of it can be carried out. */
export function planAudit(answer: AuditResponse, spec: AuditSpec): AuditPlanned {
  const checked = check(answer, spec);
  const dropped = [...checked.dropped];
  let accepted = checked.accepted;
  for (;;) {
    const built = build(accepted, checked.declared, spec);
    const bad = new Map(built.failed);
    const blame = (path: string, why: string): boolean => {
      const by = [...built.touches].filter(([, paths]) => paths.has(path));
      for (const [i] of by) if (!bad.has(i)) bad.set(i, `${path}: ${why}`);
      return by.length > 0;
    };
    let simulated: Simulated | null = null;
    if (bad.size === 0) {
      // A file that cannot be written takes along the corrections that need it, whole, and no others.
      for (const w of built.works.values()) {
        const why = spec.blocked(w.path);
        if (why !== null) blame(w.path, why);
      }
    }
    if (bad.size === 0) {
      simulated = simulate(built, spec);
      for (const [path, why] of simulated.problems) {
        if (blame(path, why)) continue;
        // A document nothing was written to is invalid now: only links that were joined by combining documents reach that far.
        const combining = accepted.filter((a) => a.kind === "combine");
        if (combining.length === 0) throw new Error(`the audit cannot plan ${path}: ${why}`);
        for (const a of combining) bad.set(a.at, `${path}: ${why}`);
      }
    }
    if (bad.size > 0) {
      // A question may only be in the way because of a correction that goes now: it gets another try.
      const questions = accepted.filter((a) => a.kind === "question" && bad.has(a.at));
      if (questions.length < bad.size) for (const q of questions) bad.delete(q.at);
      dropped.push(...accepted.filter((a) => bad.has(a.at)).map((a) => dropOf(a.proposed, bad.get(a.at)!)));
      accepted = accepted.filter((a) => !bad.has(a.at));
      continue;
    }
    assertNothingLost(built, accepted, simulated!, spec);
    return {
      groups: groupsOf(built, accepted, simulated!),
      dropped,
      suggestions: [...checked.suggestions, ...built.suggestions],
      known: checked.questions,
      notes: [...built.notes, ...staleMentions(built, simulated!)],
      after: { documents: simulated!.documents.length, rules: simulated!.documents.reduce((n, d) => n + activeRules(d).length, 0) },
    };
  }
}

/** Corrections that share a file, and everything they touch. */
function groupsOf(built: Built, accepted: readonly Accepted[], simulated: Simulated): AuditGroup[] {
  const parent = new Map<string, string>();
  const root = (path: string): string => {
    const up = parent.get(path) ?? path;
    return up === path ? path : root(up);
  };
  for (const paths of built.touches.values()) {
    const [first, ...rest] = paths;
    for (const path of rest) if (root(path) !== root(first!)) parent.set(root(path), root(first!));
  }
  const groups = new Map<string, Work[]>();
  for (const w of [...built.works.values()].sort((a, b) => (a.path < b.path ? -1 : 1))) groups.set(root(w.path), [...(groups.get(root(w.path)) ?? []), w]);
  return [...groups.values()].flatMap((works): AuditGroup[] => {
    const paths = new Set(works.map((w) => w.path));
    const mine = accepted.filter((a) => [...built.touches.get(a.at)!].some((p) => paths.has(p)));
    const files = works.flatMap((w) => [simulated.files.get(w.path)!, simulated.files.get(evidencePath(w.id))!]);
    const same = (a: Uint8Array | null, b: Uint8Array | null): boolean => (a === null || b === null ? a === b : Buffer.compare(a, b) === 0);
    if (mine.length === 0) return [];
    return [{
      changes: works.map(changesOf),
      deletions: works.filter((w) => built.deleted.has(w.id)).map((w) => ({ path: w.path, delete: true })),
      files: files.filter((f) => !same(f.base, f.next) || !same(f.base, f.middle)),
      corrections: mine.flatMap((a) => built.corrections.get(a.at) ?? []),
      questions: mine.flatMap((a) => built.questions.get(a.at) ?? []),
      asDropped: (why) => mine.map((a) => dropOf(a.proposed, why)),
    }];
  });
}

/** Prose and rule text is a person's or says what it says: an old name in it is reported, not changed. */
function staleMentions(built: Built, simulated: Simulated): string[] {
  const out: string[] = [];
  for (const d of simulated.documents) {
    const text = Buffer.from(d.bytes).toString("utf8");
    for (const a of new Set(text.match(ADDRESS) ?? [])) if (built.renamed.has(a)) out.push(`${d.id ?? d.path} still names ${a} in its text; it is ${built.renamed.get(a)} now`);
    const words = new Set((text.match(/[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+(?!#)/g) ?? []).filter((w) => built.deleted.has(w)));
    for (const id of words) out.push(`${d.id ?? d.path} still names the document ${id} in its text; it is part of ${built.deleted.get(id)} now`);
  }
  return out;
}
