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
import { sourceLines } from "../evidence/index.ts";
import type { SourceReference, TestReference } from "../evidence/index.ts";
import type { EvidenceRejection } from "../write/index.ts";
import { explainUnreadable } from "./outbound.ts";
import type { SourceMap } from "./outbound.ts";
import type { DocumentResponse, Finding, ProposedDocument, ProposedEvidence, ProposedRule, ProposedTest, SyncResponse } from "./schema.ts";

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
  | "not-removed";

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
