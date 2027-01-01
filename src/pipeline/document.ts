/**
 * `speckeeper document` as a function (NEW-02 to NEW-06): survey, plan, the
 * outbound preview and its approval, then per request the evidence check,
 * matching against what is there and the write. The CLI and the workspace
 * both call it; neither does any of this itself.
 *
 * Without a feature map a document is a folder, and each request over its
 * files answers with rules. With one (NEW-12 to NEW-15) a document is a
 * feature: requests over its files answer with findings, one more request
 * writes the rules from all of them, and after the last feature another one
 * writes the implementation document from the exact values found anywhere.
 * Such an import ends with two more steps in the same
 * run, lock and approval: one request for the product document and the
 * decisions (NEW-17), and the audit of the whole specification (NEW-19). What
 * goes wrong in either is reported and costs none of the documented features.
 *
 * It all happens inside one run record, so whoever watches the record sees the
 * step, each document's state and the preview waiting for an answer, and can
 * stop it between requests with `requestCancel` (UI-06, UI-08).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { RecordDomainSchema, decisionsOf, recordDecisions, recordDomain, writeDocument } from "../authoring/index.ts";
import type { AuthoringOptions, RecordDomainInput } from "../authoring/index.ts";
import { MAX_DOMAIN_ENTRIES } from "../authoring/schema.ts";
import { activeRules, examplesFor, findSection, formatAddress, loadSpecSet, parseAddress, resolveName, vocabularyKey } from "../documents/index.ts";
import type { SetDomain, SpecDocument, SpecSet } from "../documents/index.ts";
import { digestText, loadEvidence, readInside } from "../evidence/index.ts";
import type { EvidenceFile, EvidenceMap } from "../evidence/index.ts";
import { UNKNOWN_REVISION, fileStates, openRepository, readBlobs } from "../git/index.ts";
import {
  ModelError,
  NOT_RECORDED,
  auditRequest,
  blockedPaths,
  canonicalWording,
  checkedReason,
  checksFor,
  composeRules,
  documentRequest,
  domainRequest,
  estimate,
  explainUnreadable,
  fitRules,
  limitRules,
  openModel,
  overviewRequest,
  productSections,
  readSources,
  readingRequest,
  sendInRun,
  verifyDocumentResponse,
  verifyDomain,
  verifyReading,
  writingRequest,
} from "../model/index.ts";
import type { CheckedFinding, ComposedRule, DocumentResponse, DomainFinding, DomainInput, DomainResponse, DroppedDomain, DroppedTest, VerifiedDomain, FeatureLine, KnownRule, Model, ModelAnswer, OutboundItem, OverviewDocument, OverviewResponse, OverviewRule, PreparedRequest, ReadingResponse, SourceMap, VerifiedRule, WritingInput, WritingResponse } from "../model/index.ts";
// Not from the index: the grouping of rules into sub-sections (NEW-27) is exported by these two files only, and where a quote is by the domain model's.
import { quoteLines } from "../model/domain.ts";
import type { WrittenGroup } from "../model/schema.ts";
import { groupRules } from "../model/verify.ts";
import type { Placement } from "../model/verify.ts";
import { DEFAULT_EXCLUDE, matchesAnyGlob } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { loadReview } from "../review/index.ts";
import type { ConfirmCandidate } from "../review/index.ts";
import { RunCancelledError, withRun } from "../runs/index.ts";
import type { AuditRecord, ImportClosing, ImportStep, OutboundPreview, Run, RunDocument, RunRecord, RunTrigger, RunUsage } from "../runs/index.ts";
import { PathRejectedError, acquireLock, checkWritePath } from "../write/index.ts";
import type { ChangeStep, DocumentChange, EvidenceDraft, EvidenceRejection, WriteSummary } from "../write/index.ts";
import { checkCode, documentPathFor, readWorkingTree } from "../requirements/index.ts";
import { AUDIT_BUDGET_BYTES, auditSpec, completeAudit, refuseInterrupted } from "./audit.ts";
import { completeRecord } from "./audit-undo.ts";
import { normalizeRuleText, sortProposals } from "./match.ts";
import type { MatchedProposal, SuppressedProposal } from "./match.ts";
import { DEFAULT_BUDGET_BYTES, batchFiles, checkFeatureMap, planDocuments, setAsideForeign } from "./plan.ts";
import type { MappedFeature, PlannedDocument, SetAside } from "./plan.ts";
import { surveyFiles } from "./survey.ts";
import type { Survey } from "./survey.ts";

export interface DocumentOptions {
  /** What to document, relative to the project root. Empty for the whole project. */
  readonly paths?: readonly string[];
  /**
   * The project's features (NEW-12): each becomes one document, and files under
   * `paths` that are in none are left out. Plain data, checked before the run
   * starts; it groups what the survey finds and cannot add to it. Without it
   * documents follow folders.
   */
  readonly features?: readonly MappedFeature[] | undefined;
  /** What the feature map says the project is. Tells the product document what the rules do not say, such as that it runs in a browser. */
  readonly about?: string | undefined;
  /** False leaves out the audit an import of mapped features ends with (NEW-19). Without `features` there is none. */
  readonly audit?: boolean | undefined;
  /** Send and, without Git, write without asking. */
  readonly yes?: boolean | undefined;
  /** Ask the model, show the diff and write nothing to the specs or the evidence. */
  readonly dryRun?: boolean | undefined;
  /** Send nothing (PRV-02): the run ends after the plan and the preview. */
  readonly offline?: boolean | undefined;
  /** Write to spec files with uncommitted changes too (APP-04). */
  readonly allowDirty?: boolean | undefined;
  /** Instead of the model in project.toml. */
  readonly model?: string | undefined;
  /** Rules added per document in this run. Without it there is no limit, and the model is given no number (NEW-03). */
  readonly maxRules?: number | undefined;
  /** What one request may hold of the project, in bytes. Default `DEFAULT_BUDGET_BYTES`. */
  readonly budgetBytes?: number | undefined;
  /** The command line as typed, for the run record. */
  readonly args?: readonly string[] | undefined;
  readonly trigger?: RunTrigger | undefined;
  /** Abort it to stop the run, as Ctrl-C does. `requestCancel` with the run's ID does the same from anywhere. */
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
}

/** What a person is shown before anything is sent (NEW-02). */
export interface DocumentPlan {
  /** The commit analyzed, or "unknown". */
  readonly revision: string;
  /** False in a folder without Git. */
  readonly tracked: boolean;
  readonly roots: readonly string[];
  /** Files left out before reading. */
  readonly leftOut: Survey["leftOut"];
  /** Code the project did not write, licenses, asset metadata and fixtures (NEW-18), and with a map the folders in no feature. */
  readonly setAside: readonly SetAside[];
  /** Where rules with exact values go (NEW-14); null without a map. It is created when there is the first such rule. */
  readonly implementation: { readonly id: string; readonly path: string; readonly existing: boolean; readonly uncommitted: boolean } | null;
  /** The last steps of an import (NEW-17, NEW-19); null without a map. What writing the documents takes is in the preview's `steps` as well. */
  readonly closing: {
    /** The product document there is, or the one to be written. */
    readonly product: { readonly id: string | null; readonly path: string; readonly existing: boolean };
    /** Decisions recorded already. */
    readonly decisions: number;
    /** Why a step is not made; null when it is. */
    readonly overviewLeftOut: string | null;
    readonly auditLeftOut: string | null;
  } | null;
  readonly documents: readonly {
    readonly key: string;
    /** The mapped feature it is about; null without a map. */
    readonly feature: string | null;
    readonly existing: PlannedDocument["existing"];
    readonly paths: readonly string[];
    /** The files that go to the model, in the order sent, each once. */
    readonly files: readonly string[];
    /** Over how many requests they are sent (NEW-15). With a map the one that writes the document comes on top. */
    readonly requests: number;
    /** Files of this document that do not go, each reported as not analyzed. */
    readonly filesLeftOut: number;
    /** Rules the document has, told to the model so that it reports only what is new. */
    readonly knownRules: number;
    /** Why nothing is sent for it; null when something is. */
    readonly skipped: string | null;
    /** True when the spec file has uncommitted changes, so new rules for it are skipped without `allowDirty`. */
    readonly uncommitted: boolean;
  }[];
}

export interface ApprovalRequest {
  readonly runId: string;
  readonly plan: DocumentPlan;
  /** Every file that would go and the estimate; the same as the run record's `preview`. */
  readonly preview: OutboundPreview;
  /** Aborted when the run is cancelled while the question is open. */
  readonly signal: AbortSignal;
}

export type DocumentEvent =
  /** The run exists and holds the lock. */
  | { readonly type: "started"; readonly runId: string; readonly notices: readonly string[] }
  | { readonly type: "step"; readonly step: string }
  | { readonly type: "plan"; readonly plan: DocumentPlan; readonly preview: OutboundPreview }
  /** A document was taken up (`running`) or dealt with (any other state). */
  | { readonly type: "document"; readonly index: number; readonly total: number; readonly document: DocumentResult };

export interface DocumentHooks {
  /**
   * Decides whether the previewed files may be sent. Not called with `yes` or
   * `offline`. Without it, and without `yes`, nothing is sent. It may take as
   * long as a person needs: the run waits, with the preview recorded as pending.
   */
  readonly approve?: (request: ApprovalRequest) => Promise<boolean>;
  /** Without Git: asked with the diff before each write, unless `yes` (APP-04). */
  readonly confirmWrite?: (diff: string) => Promise<boolean>;
  readonly progress?: (event: DocumentEvent) => void;
}

/** What became of one planned document. */
export interface DocumentResult {
  readonly key: string;
  /** Null for a new document until the model has named it. */
  readonly id: string | null;
  readonly path: string | null;
  /** True when this run created the file, or in a dry run would have. */
  readonly created: boolean;
  readonly state: RunDocument["state"];
  readonly message: string | null;
  /** Files sent for it. */
  readonly files: number;
  /** Addresses of the rules added. */
  readonly added: readonly string[];
  /** Proposals the document already had, or with `doc` the document of that ID; nothing was changed for them. */
  readonly matched: readonly (MatchedProposal & { readonly doc?: string })[];
  /** Proposals held back because a person rejected them (DOC-11). */
  readonly suppressed: readonly SuppressedProposal[];
  /** Proposals dropped because their evidence does not exist (NEW-04). */
  readonly rejected: readonly EvidenceRejection[];
  /** Test references dropped from rules that were kept. */
  readonly droppedTests: readonly DroppedTest[];
  /** Findings the document was written from, those with a citation that failed left out; null when it was not made from findings. */
  readonly findings: number | null;
  /** Citations and tests of findings that its new rules do not carry, because one rule can only carry so many. */
  readonly citationsLeftOut: number;
  /** Verified new rules beyond the limit for one run; they were not written. */
  readonly overLimit: readonly { readonly prefix: string; readonly text: string }[];
}

/**
 * - `written`, `unchanged`: the run did its work; `unchanged` means there was nothing new.
 * - `dry-run`: `write.diff` is what would be written.
 * - `declined`: sending, or without Git the write, was not approved.
 * - `offline`: `--offline` was given, so the run stopped before the first request.
 * - `not-analyzed`: the model could not be asked or gave no usable answer for some document.
 * - `failed`: something else went wrong; `errors` says what.
 * - `cancelled`: stopped on request. What was written before stays.
 */
export type DocumentOutcome = "written" | "unchanged" | "dry-run" | "declined" | "offline" | "not-analyzed" | "failed" | "cancelled";

export interface DocumentReport {
  readonly command: "document";
  readonly ok: boolean;
  readonly outcome: DocumentOutcome;
  readonly reason: string | null;
  readonly runId: string;
  readonly revision: string;
  readonly provider: string;
  readonly model: string;
  /** Null when nothing was sent. A null cost is unknown, not zero. */
  readonly usage: RunUsage | null;
  readonly notices: readonly string[];
  readonly plan: DocumentPlan | null;
  readonly preview: OutboundPreview | null;
  readonly documents: readonly DocumentResult[];
  /** How the last steps of an import ended (NEW-17, NEW-19); null without a map. The figures of both steps are in `preview.steps`. */
  readonly closing: ImportClosing | null;
  /** What the closing audit found and did; null when there was none or it did not get that far. */
  readonly audit: AuditRecord | null;
  /** Everything the run wrote, or in a dry run would, with its diff (REV-04). */
  readonly write: WriteSummary;
  readonly notAnalyzed: readonly { readonly what: string; readonly reason: string }[];
  /** How much of the chosen source was read (NEW-16). Null when nothing was sent, so that there is nothing to say about reading. */
  readonly coverage: SourceCoverage | null;
  readonly errors: readonly { readonly message: string; readonly subject: string | null }[];
  /** At most ten, in the order `status` lists them, for the documents of this run (NEW-06). Empty for a dry run. */
  readonly worthConfirming: readonly ConfirmCandidate[];
}

/**
 * What a run read of the source it was to document (NEW-16). `files` are
 * those of the planned documents: what was chosen, after the exclusions and
 * without what the plan sets aside. A file counts as read when every request
 * that carried it, or a part of it, was answered.
 */
export interface SourceCoverage {
  readonly files: number;
  readonly read: number;
  /** Every chosen file that was not read, or not whole, with the reason, in path order. */
  readonly unread: readonly { readonly path: string; readonly reason: string }[];
}

/** Said of a file that was read: it is no reason to count it as unread. */
const ABOUT_A_READ_FILE = /^(?:read and left out: |not read for the product document: |for the product document only )/;

/**
 * Works out the coverage from what the run recorded. `chosen` gives each
 * file's document by the plan's key, `answered` the files of every request
 * that got an answer.
 */
export function coverageOf(
  chosen: ReadonlyMap<string, string>,
  answered: ReadonlySet<string>,
  notAnalyzed: readonly { readonly what: string; readonly reason: string }[],
  documents: readonly Pick<DocumentResult, "key" | "state" | "message">[],
): SourceCoverage {
  const said = new Map<string, string>();
  for (const { what, reason } of notAnalyzed) if (chosen.has(what) && !said.has(what) && !ABOUT_A_READ_FILE.test(reason)) said.set(what, reason);
  const unread: { path: string; reason: string }[] = [];
  for (const [path, key] of [...chosen].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const reason = said.get(path);
    if (reason !== undefined) unread.push({ path, reason });
    else if (!answered.has(path)) {
      const document = documents.find((d) => d.key === key);
      const why = document?.state === "cancelled" ? "not sent, because the run was stopped first" : document?.message != null && document.state !== "written" && document.state !== "unchanged" ? document.message : "not sent before the run ended";
      unread.push({ path, reason: why });
    }
  }
  return { files: chosen.size, read: chosen.size - unread.length, unread };
}

export const OFFLINE_REASON = "--offline was given, so nothing was sent to a model and nothing was analyzed";

interface Prepared {
  readonly planned: PlannedDocument;
  /** What a new document of a feature is called; null for the others, where the model chooses or the document is there. */
  readonly target: { readonly id: string; readonly path: string } | null;
  /** Without a map: requests that answer with rules. */
  readonly batches: readonly {
    readonly sent: readonly OutboundItem[];
    /** As previewed. */
    readonly request: PreparedRequest<DocumentResponse>;
    /** The same with rules found since the preview. */
    readonly again: (found: readonly KnownRule[]) => PreparedRequest<DocumentResponse>;
  }[];
  /** With one: requests that answer with findings (NEW-15). */
  readonly reads: readonly { readonly sent: readonly OutboundItem[]; readonly request: PreparedRequest<ReadingResponse> }[];
}

/** Reading requests of one feature at work at the same time. They do not depend on each other. */
const MAX_READING = 4;

/** How many globs the write path takes for one document. */
const MAX_PATHS = 200;

/**
 * What the preview says of the rules later requests carry: they are not known
 * when it is shown, so they are listed without a size (PRV-02).
 */
export const FOUND_ITEM = "rules found by earlier requests of this run, sent with later ones";

const README = /^readme(?:\.(?:md|markdown|mdown|txt))?$/i;
/** The preview's items for what is sent after reading and nobody can list yet. */
export const WRITING_ITEM = "what is found in the files, for writing each document (estimated size)";
export const OVERVIEW_ITEM = "rules found by this run, for the product document and the decisions (estimated size)";
export const DOMAIN_ITEM = "the rules written with the lines they cite and what is found about types and states, for the domain model (estimated size)";
export const AUDIT_ITEM = "the whole specification with the lines it cites, for the closing audit (estimated size)";
/** What the request for the product document may hold of the rules, in bytes. */
const OVERVIEW_BUDGET_BYTES = 300_000;
/**
 * For estimating the steps after reading, whose size follows from what nobody
 * has found or written yet. Guesses to tune on real imports: how many rules a
 * document gets, how many findings a reading request gives and how many of
 * those are exact values, and what each takes in a request, in bytes. The
 * model is told none of these numbers (NEW-20).
 */
const ESTIMATED = { rules: 10, findings: 25, values: 5, finding: 450, toldRule: 200, overviewRule: 300, auditRule: 800, auditDocument: 400, domainRule: 500, domainFindings: 5 } as const;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const requestBytes = ({ request }: PreparedRequest<unknown>): number => Buffer.byteLength(request.system + request.prompt + JSON.stringify(request.jsonSchema));
const both = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);

/** The product document there is. One that cannot be read still counts by its name: a second one is never made (NEW-17). */
const productOf = (set: SpecSet): SpecDocument | undefined => set.documents.find((d) => d.meta?.kind === "product") ?? set.documents.find((d) => d.meta === null && /(?:^|\/)product\.md$/i.test(d.path));

/** A document rules are written to during the run, and what the run has put there so far. */
interface Destination {
  readonly id: string;
  readonly path: string;
  /** As it was when the run began; null when it did not exist. */
  readonly document: SpecDocument | null;
  readonly evidence: EvidenceFile | null;
  /** How to create it; null once it is there. */
  create: DocumentChange["create"] | null;
  /** What it covers, and whether that has grown since it was last written. */
  paths: readonly string[];
  widened: boolean;
  /** This run wrote it, so its uncommitted changes are this run's own (APP-04). */
  written: boolean;
  readonly found: VerifiedRule[];
  /** What a dry run would write, all at once at the end. */
  readonly pending: ChangeStep[];
}

/** The names of the sub-sections its Requirements are divided into (DOC-14). */
const subSectionsOf = (document: SpecDocument): string[] => (findSection(document, "requirements")?.subsections ?? []).map((s) => s.name);

const knownRules = (document: SpecDocument): KnownRule[] =>
  activeRules(document).flatMap((r) => (r.id === null ? [] : [{ doc: document.id!, id: r.id, text: r.text, examples: examplesFor(document, r).map((e) => e.text) }]));

const sameSentence = (a: { readonly text: string }, b: { readonly text: string }): boolean => normalizeRuleText(a.text) === normalizeRuleText(b.text);

/** Rules of this run as later requests are told them. Their numbers do not matter there, so only the prefix is given. */
const foundRules = (to: Destination | null): KnownRule[] => (to?.found ?? []).map((r) => ({ doc: to!.id, id: r.prefix, text: r.text, examples: [r.example] }));

/** Whether an earlier request of this run found the same: the same sentence, or the same prefix and quote. */
const foundBefore = (to: Destination, rule: VerifiedRule): boolean =>
  to.found.some(
    (f) =>
      sameSentence(f, rule) ||
      (f.prefix === rule.prefix && f.sources.some((a) => rule.sources.some((b) => a.path === b.path && a.quote !== undefined && a.quote === b.quote))),
  );

/**
 * What was sent, for checking citations against exactly that (NEW-04). Of a
 * file sent in part the lines that were not are blank, so the line numbers
 * are the file's own and no quote is found where nothing was shown.
 */
function asSent(sent: readonly OutboundItem[]): SourceMap {
  const parts = new Map<string, OutboundItem[]>();
  for (const item of sent) parts.set(item.path, [...(parts.get(item.path) ?? []), item]);
  return new Map(
    [...parts].map(([path, items]) => {
      if (items[0]!.lines === null) return [path, { ok: true, item: items[0]! }];
      const lines: string[] = [];
      for (const { lines: range, text } of items) text.split(/\r\n|\r|\n/).slice(0, range![1] - range![0] + 1).forEach((line, i) => (lines[range![0] - 1 + i] = line));
      return [path, { ok: true, item: { ...items[0]!, lines: null, text: Array.from(lines, (l) => l ?? "").join("\n") } }];
    }),
  );
}

/** The first part of the project's document IDs, the most common one: `app` in `app.search`. */
function namespaceOf(set: SpecSet): string {
  const counts = new Map<string, number>();
  for (const { id } of set.documents) if (id?.includes(".")) counts.set(id.split(".")[0]!, (counts.get(id.split(".")[0]!) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "app";
}

/** Names the project's own documents have, which a feature of the same name must not take. */
const RESERVED = new Set(["product", "architecture", "implementation", "decisions", "domain"]);

/** A feature's name as part of an ID and a file name. */
function slugOf(name: string): string {
  const slug = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-|-$/g, "");
  return slug === "" ? "feature" : RESERVED.has(slug) ? `${slug}-feature` : slug;
}

/** Documents that describe behavior and are not part of this run, as features the others leave their behavior to (NEW-13). */
function otherFeatures(set: SpecSet, planned: readonly PlannedDocument[], features: readonly MappedFeature[]): FeatureLine[] {
  const names = new Set(features.map((f) => f.name.toLowerCase()));
  return set.documents.flatMap((d) => {
    if (d.meta?.kind !== "behavior" || planned.some((p) => p.existing?.path === d.path) || names.has(d.meta.title.toLowerCase())) return [];
    const intent = findSection(d, "intent");
    return [{ name: d.meta.title, scope: intent && d.source ? d.source.slice(intent.bodySpan).replace(/\s+/g, " ").trim().slice(0, 300) : "" }];
  });
}

export const isCancel = (run: Run, e: unknown): boolean => e instanceof RunCancelledError || (run.signal.aborted && e instanceof Error && e.name === "AbortError");

/** Files as they are in the analyzed commit, unredacted, for digests only: none of this is sent. */
export async function readRaw(project: { readonly projectRoot: string; readonly exclude: readonly string[] }, revision: string, paths: readonly string[]): Promise<Map<string, string>> {
  const blocked = await blockedPaths(project, paths);
  const allowed = paths.filter((p) => !blocked.has(p));
  const repository = revision === UNKNOWN_REVISION ? null : await openRepository(project.projectRoot);
  const blobs = repository ? await readBlobs(repository, allowed.map((path) => ({ commit: revision, path }))) : await Promise.all(allowed.map((p) => readInside(project.projectRoot, p)));
  return new Map(allowed.flatMap((path, i): [string, string][] => (blobs[i] ? [[path, blobs[i].toString("utf8")]] : [])));
}

/**
 * Why the model's choice for a new document cannot be used; null when it can.
 * The rule: the path is a Markdown file under the spec root that the write
 * path would accept (APP-01) and that does not exist, and the ID is free.
 * `paths` is never the model's to choose: the plan's globs are written.
 */
function newTargetProblem(project: Project, set: SpecSet, taken: { readonly ids: Set<string>; readonly paths: Set<string> }, id: string, path: string): string | null {
  if (!path.startsWith(`${project.specRoot}/`)) return `the model named ${JSON.stringify(path)} as the document, which is not under ${project.specRoot}/; nothing was written`;
  try {
    checkWritePath(project, path, "spec");
  } catch (e) {
    if (!(e instanceof PathRejectedError)) throw e;
    return `${e.message}; nothing was written`;
  }
  if (taken.paths.has(path) || set.documents.some((d) => d.path === path) || existsSync(join(project.projectRoot, path))) {
    return `the model named ${path} as the document, which exists and covers other code; nothing was written`;
  }
  if (taken.ids.has(id) || set.byId.has(id)) return `the model chose the ID ${id}, which another document has; nothing was written`;
  return null;
}

export const emptySummary = (revision: string): WriteSummary => ({
  outcome: "unchanged",
  revision,
  filesWritten: [],
  filesSkipped: [],
  rules: { added: [], rewritten: [], retired: [], removed: [], superseded: [], confirmed: [], disputed: [], observed: [], allocated: [], skipped: [] },
  evidenceRejected: [],
  evidenceRepaired: [],
  diff: "",
});

/** Several writes as one summary. What a declined write lists was not written, and is left out. */
export function mergeWrites(parts: readonly WriteSummary[], revision: string, dryRun: boolean, evidenceRejected: readonly EvidenceRejection[]): WriteSummary {
  const total = emptySummary(revision);
  const done = parts.filter((p) => p.outcome !== "declined");
  const each = <T>(pick: (s: WriteSummary) => readonly T[], from: readonly WriteSummary[] = done): T[] => from.flatMap(pick);
  const filesWritten = each((s) => s.filesWritten);
  const declined = parts.some((p) => p.outcome === "declined");
  return {
    ...total,
    outcome: filesWritten.length > 0 ? (dryRun ? "dry-run" : "written") : declined ? "declined" : "unchanged",
    filesWritten,
    filesSkipped: each((s) => s.filesSkipped, parts),
    rules: {
      added: each((s) => s.rules.added),
      rewritten: each((s) => s.rules.rewritten),
      retired: each((s) => s.rules.retired),
      removed: each((s) => s.rules.removed),
      superseded: each((s) => s.rules.superseded),
      confirmed: each((s) => s.rules.confirmed),
      disputed: each((s) => s.rules.disputed),
      observed: each((s) => s.rules.observed),
      allocated: each((s) => s.rules.allocated),
      skipped: each((s) => s.rules.skipped, parts),
    },
    evidenceRejected,
    evidenceRepaired: each((s) => s.evidenceRepaired),
    diff: done.map((s) => s.diff).join(""),
  };
}

// ---------------------------------------------------------------------------
// The domain model (ONT-02): shared by `document`, `sync`, `audit` and `speckeeper domain`
// ---------------------------------------------------------------------------

/** What a domain request may hold of the rules and their cited lines, in bytes. */
export const DOMAIN_BUDGET_BYTES = 600_000;
const DOMAIN_CITES = 3;
const DOMAIN_QUOTE = 400;
/**
 * Kinds whose rules the Model does not point to: decisions are no rules, and
 * the Model is no rule of itself. The product document stays in: its rules are
 * the ones that hold across features, which is what an invariant is.
 */
const NOT_POINTED_TO = new Set(["decision", "domain"]);

/**
 * What a domain request is made from, for the specification as it is on
 * disk: every rule in force with up to three of the lines it cites, and the
 * Model there is. `findings` are what an import read about types and states;
 * `speckeeper domain` has none. Over the budget, documents lose their cited
 * lines from the last one backwards, and `withoutCites` names them.
 */
export function domainInputOf(set: SpecSet, evidence: EvidenceMap, findings: readonly DomainFinding[] = [], budget: number = DOMAIN_BUDGET_BYTES): { readonly input: DomainInput; readonly withoutCites: string[] } {
  const documents = set.documents.flatMap((d) => {
    if (d.id === null || d.meta === null || NOT_POINTED_TO.has(d.meta.kind) || set.byId.get(d.id)!.length !== 1) return [];
    const entries = evidenceOf(evidence, d.id)?.rules ?? {};
    const rules = activeRules(d).flatMap((r) => (r.id === null ? [] : [{
      address: formatAddress(d.id!, r.id),
      text: r.text,
      cites: (entries[r.id]?.sources ?? []).filter((c) => c.quote !== undefined).slice(0, DOMAIN_CITES).map((c) => ({ ...c, quote: c.quote!.slice(0, DOMAIN_QUOTE) })),
    }]));
    return rules.length === 0 ? [] : [{ id: d.id, kind: d.meta.kind as string, title: d.meta.title, rules }];
  });
  const size = (d: (typeof documents)[number]): number => d.rules.reduce((n, r) => n + r.text.length + r.cites.reduce((m, c) => m + c.quote.length + c.path.length + 20, 0), 0);
  let total = documents.reduce((n, d) => n + size(d), 0);
  const withoutCites: string[] = [];
  for (let i = documents.length - 1; i >= 0 && total > budget; i -= 1) {
    const bare = { ...documents[i]!, rules: documents[i]!.rules.map((r) => ({ ...r, cites: [] })) };
    total -= size(documents[i]!) - size(bare);
    documents[i] = bare;
    withoutCites.push(bare.id);
  }
  return { input: { documents, findings, existing: set.domain?.document.modelBlock?.yaml ?? null }, withoutCites };
}

export interface ModelWritten {
  /** The domain document, when there is or would be one. */
  readonly document: string | null;
  readonly path: string | null;
  readonly created: boolean;
  /** Entries that were written, or in a dry run would be, with what became of each. */
  readonly entries: readonly { readonly type: "concept" | "actor" | "transition"; readonly slug: string; readonly outcome: string }[];
  /** Entries the write refused, each with the reason. The others went ahead. */
  readonly dropped: readonly DroppedDomain[];
  readonly notes: readonly string[];
  /** Every write made, for the caller's summary. */
  readonly writes: readonly WriteSummary[];
}

type EntryType = "concept" | "actor" | "transition";
/** An entry on its way into the Model, or the removal of one. What the write reports is taken out of `fields` until it holds. */
interface Draft {
  readonly type: EntryType;
  readonly slug: string;
  readonly remove: boolean;
  readonly fields: Record<string, unknown>;
}
/** Something to take out of a draft: one item of a list, one key of a mapping, a whole field or, without `field`, the draft itself. */
interface Cut {
  readonly draft: Draft;
  readonly field?: string;
  readonly item?: string | number;
  readonly reason: string;
}
type Citation = { path: string; lines: [number, number]; quote: string };

const SECTIONS_OF = { concept: "concepts", actor: "actors", transition: "transitions" } as const;
const labelOf = (d: Draft): string => `${d.type} ${d.slug}${d.remove ? ", removal" : ""}`;
const listOf = (d: Draft, field: string): readonly unknown[] => (Array.isArray(d.fields[field]) ? (d.fields[field] as unknown[]) : []);
const placeOf = (c: Citation): string => `${c.path}:${c.lines[0]}-${c.lines[1]}`;

/** How a dropped part is named in a report, in the words `verifyDomain` uses. */
function partLabel({ draft, field, item }: Cut): string {
  if (field === undefined) return labelOf(draft);
  const value = typeof item === "number" ? listOf(draft, field)[item] : (item ?? draft.fields[field]);
  const named: Record<string, string> = { relations: "relation", state: "state axis", derived: "derived property", invariants: "pointer to", rules: "pointer to", actors: "actor", touches: "touched concept", axis: "axis" };
  const part = item === undefined && field !== "axis" && field !== "to" && field !== "name" ? field
    : field === "sources" ? `citation of ${placeOf(value as Citation)}`
    : field === "aliases" || field === "name" ? `${field === "name" ? "name" : "alias"} ${JSON.stringify(value)}`
    : field === "from" || field === "to" ? `state value ${JSON.stringify(value)}`
    : `${named[field] ?? field} ${String(value)}`;
  return `${labelOf(draft)}, ${part}`;
}

/** What `RecordDomainSchema` finds wrong with the drafts, as the parts to take out. `sections` holds them in the order they were given. */
function cutsOfIssues(issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[], sections: Readonly<Record<string, readonly Draft[]>>): Cut[] {
  return issues.flatMap(({ path, message }): Cut[] => {
    const drafts = sections[String(path[0])] ?? [];
    // More entries than one write takes: the last ones by slug, whatever their order.
    if (path.length < 2) return [...drafts].sort((a, b) => (a.slug < b.slug ? -1 : 1)).slice(MAX_DOMAIN_ENTRIES).map((draft) => ({ draft, reason: `one write takes at most ${MAX_DOMAIN_ENTRIES} entries of a kind` }));
    const draft = drafts[Number(path[1])]!;
    const [field, item] = [path[2], path[3]];
    if (typeof field !== "string" || !(field in draft.fields) || field === "kind" || field === "concept") return [{ draft, reason: message }];
    return [{ draft, field, ...(typeof item === "string" || typeof item === "number" ? { item } : {}), reason: message }];
  });
}

/**
 * The parts of the drafts one problem of `recordDomain` is about; empty when
 * it names none of them, such as an error the Model had before. `had` is the
 * Model as it is on disk.
 */
function cutsOfProblem(problem: string, drafts: ReadonlyMap<string, Draft>, had: SetDomain | null): Cut[] {
  const cut = (draft: Draft | undefined, field: string, at: string | number | undefined, reason: string): Cut[] => {
    if (!draft) return [];
    const there = typeof at === "number" ? at >= 0 && at < listOf(draft, field).length : field in draft.fields && (at === undefined || Object.hasOwn(draft.fields[field] as object, at));
    // The part comes from the entry as the Model has it: the draft cannot be written onto that.
    return there ? [{ draft, field, ...(at === undefined ? {} : { item: at }), reason }] : [{ draft, reason }];
  };
  const removal = (type: EntryType, slug: string, reason: string): Cut[] => {
    const draft = drafts.get(`${type} ${slug}, removal`);
    return draft ? [{ draft, reason }] : [];
  };

  const about = /^(concept|actor|transition) ([a-z][a-z0-9_-]*): (.*)$/s.exec(problem);
  if (about) {
    const draft = drafts.get(`${about[1]} ${about[2]}`);
    if (!draft) return [];
    const reason = about[3]!;
    const cited = (listOf(draft, "sources") as Citation[]).flatMap((c, item) => (reason.startsWith(`${placeOf(c)}: `) ? [{ draft, field: "sources", item, reason: reason.slice(placeOf(c).length + 2) }] : []));
    return cited.length > 0 ? cited : [{ draft, reason }];
  }

  const reason = problem.replace(/^(?:.*? )?line \d+: /s, "");
  const relation = /^relation ([a-z][a-z0-9_-]*)\.(\S+) names concept `([^`]*)`/.exec(reason);
  if (relation) {
    const draft = drafts.get(`concept ${relation[1]}`);
    return draft && Object.hasOwn((draft.fields["relations"] as object | undefined) ?? {}, relation[2]!) ? cut(draft, "relations", relation[2]!, reason) : [...removal("concept", relation[3]!, reason), ...removal("actor", relation[3]!, reason)];
  }
  const pointer = /^(?:invariant of (concept)|(transition)) ([a-z][a-z0-9_-]*) points to (.+?), /.exec(reason);
  if (pointer) {
    const field = pointer[1] ? "invariants" : "rules";
    const draft = drafts.get(`${pointer[1] ?? pointer[2]} ${pointer[3]}`);
    const item = draft ? listOf(draft, field).indexOf(pointer[4]!) : -1;
    return draft && item >= 0 ? [{ draft, field, item, reason }] : [];
  }
  const stateless = /^transition ([a-z][a-z0-9_-]*) gives a state value and no `axis`/.exec(reason);
  if (stateless) {
    const draft = drafts.get(`transition ${stateless[1]}`);
    return draft ? ["from", "to"].filter((f) => f in draft.fields).flatMap((f) => cut(draft, f, undefined, reason)) : [];
  }
  const named = /^transition ([a-z][a-z0-9_-]*) names (concept|actor|axis|state) `(.*?)`(?:, which axis `([^`]*)` of concept (\S+))?/.exec(reason);
  if (named) {
    const [, slug, what, value, axis, concept] = named;
    const draft = drafts.get(`transition ${slug}`);
    if (what === "concept" || what === "actor") {
      if (!draft || (draft.fields["concept"] !== value && ![...listOf(draft, "touches"), ...listOf(draft, "actors")].includes(value))) return removal(what, value!, reason);
      if (what === "concept" && draft.fields["concept"] === value) return [{ draft, reason }];
      const field = what === "actor" ? "actors" : "touches";
      return cut(draft, field, listOf(draft, field).indexOf(value), reason);
    }
    if (what === "axis") return draft ? (["axis", "from", "to"].some((f) => f in draft.fields) ? ["axis", "from", "to"].filter((f) => f in draft.fields).flatMap((f) => cut(draft, f, undefined, reason)) : [{ draft, reason }]) : [];
    const places = draft ? [...(listOf(draft, "from").includes(value) ? cut(draft, "from", listOf(draft, "from").indexOf(value), reason) : []), ...(draft.fields["to"] === value ? cut(draft, "to", undefined, reason) : [])] : [];
    if (places.length > 0) return places;
    // The transition is as the Model has it, and the values its concept would get leave its own out.
    const owner = drafts.get(`concept ${concept}`);
    return owner && Object.hasOwn((owner.fields["state"] as object | undefined) ?? {}, axis!) ? cut(owner, "state", axis!, reason) : draft ? [{ draft, reason }] : [];
  }
  const twice = /^(slug|name|alias) "(.*)" of (concept|actor) ([a-z][a-z0-9_-]*) is already the (slug|name|alias) of (concept|actor) ([a-z][a-z0-9_-]*) \(/.exec(reason);
  if (twice) {
    // Of the two claims, one the Model does not have yet gives way: an alias before a name before a slug, then the later slug.
    const claims = [[twice[1]!, twice[3]!, twice[4]!], [twice[5]!, twice[6]!, twice[7]!]] as const;
    const key = vocabularyKey(twice[2]!);
    const [first] = claims.flatMap(([as, type, slug]) => {
      const draft = drafts.get(`${type} ${slug}`);
      const old = [...(had?.model.concepts ?? []), ...(had?.model.actors ?? [])].find((e) => e.type === type && e.slug === slug);
      if (!draft) return [];
      if (as === "slug") return old ? [] : [{ rank: 2, slug, type, cut: { draft } as Omit<Cut, "reason"> }];
      if (as === "name") return "name" in draft.fields && old?.declaredName?.value !== draft.fields["name"] ? [{ rank: 1, slug, type, cut: { draft, field: "name" } }] : [];
      const item = listOf(draft, "aliases").findIndex((a) => vocabularyKey(String(a)) === key);
      return item >= 0 && !old?.aliases.some((a) => vocabularyKey(a.value) === key) ? [{ rank: 0, slug, type, cut: { draft, field: "aliases", item } }] : [];
    }).sort((a, b) => a.rank - b.rank || (a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : a.type < b.type ? -1 : 1));
    return first ? [{ ...first.cut, reason }] : [];
  }
  const unnamed = /mentions \[\[(.+?)\]\], which is not a concept or actor/.exec(reason);
  const entry = unnamed && had ? resolveName(had.vocabulary, unnamed[1]!)?.entry : undefined;
  if (entry) {
    // A rule names it: it stays, under the name it has.
    const gone = removal(entry.type, entry.slug, reason);
    const draft = drafts.get(`${entry.type} ${entry.slug}`);
    return gone.length > 0 ? gone : draft && "name" in draft.fields ? cut(draft, "name", undefined, reason) : [];
  }
  return [];
}

/** The drafts with the lines of each citation where its quote is in the code now: what a rule cited may have moved since. */
async function citedWhereTheyAre(project: Project, drafts: readonly Draft[]): Promise<Draft[]> {
  const readSource = await readWorkingTree(project, drafts.flatMap((d) => (listOf(d, "sources") as Citation[]).map((c) => c.path)));
  return drafts.map((d) => {
    if (!("sources" in d.fields)) return d;
    const sources = new Map<string, Citation>();
    for (const c of listOf(d, "sources") as Citation[]) {
      const file = readSource(c.path);
      const lines = file.ok && checkCode(c, readSource).state === "moved" ? quoteLines(file.text, c.quote, c.lines[0]) : null;
      const now = lines === null ? c : { ...c, lines };
      sources.set(JSON.stringify([now.path, now.lines, now.quote]), now);
    }
    return { ...d, fields: { ...d.fields, sources: [...sources.values()] } };
  });
}

/**
 * Writes checked entries to the `Model` through `recordDomain`, the one
 * writer the Model has. That validates the whole model and checks every
 * citation against the code. When it refuses, what its problems name is
 * taken out and named in `dropped`: a citation, a pointer, a relation, a
 * state value, or an entry that is itself wrong, with what refers to it.
 * Then all that is left is tried again, until it is written or nothing is
 * left, so entries may refer to each other in any order. Nobody is asked:
 * the Model has no labels and no gate. Pass `options.run` to make the write
 * part of a run.
 */
export async function writeModel(project: Project, kept: Pick<VerifiedDomain, "concepts" | "actors" | "transitions"> & { readonly removed?: VerifiedDomain["removed"] }, options: AuthoringOptions = {}): Promise<ModelWritten> {
  const out = { document: null as string | null, path: null as string | null, created: false, entries: [] as { type: EntryType; slug: string; outcome: string }[], dropped: [] as DroppedDomain[], notes: [] as string[], writes: [] as WriteSummary[] };
  const draftOf = (type: EntryType) => ({ slug, ...fields }: { readonly slug: string }): Draft => ({ type, slug, remove: false, fields });
  const given = [
    ...(await citedWhereTheyAre(project, [...kept.concepts.map(draftOf("concept")), ...kept.actors.map(draftOf("actor")), ...kept.transitions.map(draftOf("transition"))])),
    ...(kept.removed ?? []).map((r): Draft => ({ type: r.type, slug: r.slug, remove: true, fields: { remove: true } })),
  ];
  if (given.length === 0) return out;
  const drafts = new Map(given.map((d) => [labelOf(d), d]));
  const had = (await loadSpecSet(project)).domain;
  const isNew = (type: EntryType, slug: string): boolean => !(had?.model[SECTIONS_OF[type]] ?? []).some((e) => e.slug === slug);

  /** Takes the parts out of the drafts, and after them every reference to an entry that will not be there. */
  const take = (first: readonly Cut[]): void => {
    for (let cuts = first; cuts.length > 0; ) {
      const gone = new Set<string>();
      const leave = (draft: Draft, reason: string): void => {
        if (!drafts.delete(labelOf(draft))) return;
        out.dropped.push({ what: labelOf(draft), reason });
        if (!draft.remove && isNew(draft.type, draft.slug)) gone.add(`${draft.type} ${draft.slug}`);
      };
      for (const draft of new Set(cuts.map((c) => c.draft))) {
        const mine = cuts.filter((c) => c.draft === draft);
        const whole = mine.find((c) => c.field === undefined);
        if (whole) {
          leave(draft, whole.reason);
          continue;
        }
        const fields = { ...draft.fields };
        for (const field of new Set(mine.map((c) => c.field!))) {
          const parts = new Map<string | number | undefined, Cut>();
          for (const c of mine) if (c.field === field && !parts.has(c.item)) parts.set(c.item, c);
          for (const c of parts.values()) out.dropped.push({ what: partLabel(c), reason: c.reason });
          const value = fields[field];
          const left = parts.has(undefined) ? [] : Array.isArray(value) ? value.filter((_, i) => !parts.has(i)) : Object.fromEntries(Object.entries(value as object).filter(([k]) => !parts.has(k)));
          // Left out, not emptied: an empty list would take out what the Model has.
          if (Object.keys(left).length === 0) delete fields[field];
          else fields[field] = left;
        }
        if (draft.type === "transition" && "axis" in fields && !("from" in fields) && !("to" in fields)) delete fields["axis"];
        const next: Draft = { ...draft, fields };
        drafts.set(labelOf(draft), next);
        const stood = mine.some((c) => c.field === "sources" || c.field === "invariants" || c.field === "rules");
        if (stood && isNew(draft.type, draft.slug) && !["sources", "invariants", "rules"].some((f) => f in fields)) leave(next, "none of its citations and pointers holds");
      }
      cuts = [...drafts.values()].flatMap((draft): Cut[] => {
        const lost = (type: EntryType, slug: unknown): boolean => gone.has(`${type} ${String(slug)}`);
        const because = (type: EntryType, slug: unknown): string => `${type} ${String(slug)} was dropped`;
        if (draft.type === "transition" && lost("concept", draft.fields["concept"])) return [{ draft, reason: because("concept", draft.fields["concept"]) }];
        return [
          ...Object.entries((draft.fields["relations"] as Record<string, { to: string }> | undefined) ?? {}).flatMap(([item, r]) => (lost("concept", r.to) ? [{ draft, field: "relations", item, reason: because("concept", r.to) }] : [])),
          ...listOf(draft, "touches").flatMap((slug, item) => (lost("concept", slug) ? [{ draft, field: "touches", item, reason: because("concept", slug) }] : [])),
          ...listOf(draft, "actors").flatMap((slug, item) => (lost("actor", slug) ? [{ draft, field: "actors", item, reason: because("actor", slug) }] : [])),
        ];
      });
    }
  };

  // Every round takes something out, so it ends.
  while (drafts.size > 0) {
    const of = (type: EntryType): Draft[] => [...drafts.values()].filter((d) => d.type === type);
    const sections = { concepts: of("concept"), actors: of("actor"), transitions: of("transition") };
    const input = Object.fromEntries(Object.entries(sections).flatMap(([name, list]) => (list.length > 0 ? [[name, list.map((d) => ({ slug: d.slug, ...d.fields }))]] : [])));
    const shape = RecordDomainSchema.safeParse(input);
    if (!shape.success) {
      const wrong = cutsOfIssues(shape.error.issues, sections);
      take(wrong.length > 0 ? wrong : [...drafts.values()].map((draft) => ({ draft, reason: shape.error.message })));
      continue;
    }
    const report = await recordDomain(project, input as RecordDomainInput, options);
    const unwritable = report.write.filesSkipped.length > 0 || report.write.outcome === "declined";
    if (report.ok || unwritable) out.writes.push(report.write);
    if (report.ok) {
      out.document = report.document;
      out.path = report.path;
      out.created = report.documentCreated;
      out.entries.push(...report.results.map((r) => ({ type: r.type, slug: r.renamedTo ?? r.slug, outcome: r.outcome })));
      out.notes.push(...report.notes);
      break;
    }
    const cuts = unwritable ? [] : report.problems.flatMap((p) => cutsOfProblem(p, drafts, had));
    if (cuts.length > 0) {
      take(cuts);
      continue;
    }
    // Nothing that is proposed is named. A removal may still be the cause; without one the document cannot be written at all.
    const reason = report.message ?? "the domain document could not be written";
    const removals = unwritable ? [] : [...drafts.values()].filter((d) => d.remove);
    take((removals.length > 0 ? removals : [...drafts.values()]).map((draft) => ({ draft, reason })));
  }
  return out;
}

/**
 * Rewrites of observed rules, in the tool's own wording, that call a concept
 * or an actor by an alias where the Model declares a canonical name (ONT-02
 * of `document`, ONT-01 of `audit`). A rule a person confirmed, disputed or
 * worded is never touched: those come back in `left`, to be suggested. Only
 * rules for which `only` holds are looked at. Pure.
 */
export function wordingChanges(set: SpecSet, evidence: EvidenceMap, only: (address: string) => boolean = () => true): { readonly changes: DocumentChange[]; readonly reworded: { readonly address: string; readonly from: string; readonly to: string; readonly replaced: readonly { readonly alias: string; readonly canonical: string }[] }[]; readonly left: { readonly address: string; readonly alias: string; readonly canonical: string; readonly why: string }[] } {
  const changes: DocumentChange[] = [];
  const reworded: { address: string; from: string; to: string; replaced: readonly { alias: string; canonical: string }[] }[] = [];
  const left: { address: string; alias: string; canonical: string; why: string }[] = [];
  const vocabulary = set.domain?.vocabulary;
  if (!vocabulary) return { changes, reworded, left };
  for (const d of set.documents) {
    if (d.id === null || d.meta === null || set.byId.get(d.id)!.length !== 1) continue;
    const entries = evidenceOf(evidence, d.id)?.rules ?? {};
    const steps: ChangeStep[] = [];
    for (const r of activeRules(d)) {
      if (r.id === null || !only(formatAddress(d.id, r.id))) continue;
      const fixed = canonicalWording(r.text, vocabulary);
      if (fixed === null) continue;
      const address = formatAddress(d.id, r.id);
      const entry = entries[r.id];
      const why = r.label !== "observed" ? `it is ${r.label}` : entry === undefined || entry.digest !== digestText(r.text) ? "it was worded by a person" : !d.writable || set.readOnlyPaths.has(d.path) ? "its document cannot be written to" : null;
      if (why !== null) {
        left.push(...fixed.replaced.map((p) => ({ address, ...p, why })));
        continue;
      }
      steps.push({ operation: { op: "rewrite", id: r.id, text: fixed.text, expectLabel: "observed" }, expectText: r.text, evidence: { ...entry!, digest: digestText(fixed.text) } as EvidenceDraft });
      reworded.push({ address, from: r.text, to: fixed.text, replaced: fixed.replaced });
    }
    if (steps.length > 0) changes.push({ path: d.path, steps });
  }
  return { changes, reworded, left };
}

/**
 * Documents code: writes observed rules with evidence for the files under
 * `options.paths`, as one recorded run. Resolves with a report whatever the
 * outcome, cancellation included. Throws `LockHeldError` when another command
 * is writing, and an `Error` for a wrong option or when an earlier audit has to
 * be undone before the closing one, before any run exists; throws what went wrong unexpectedly, after recording the run as failed.
 */
export async function documentCode(project: Project, options: DocumentOptions = {}, hooks: DocumentHooks = {}): Promise<DocumentReport> {
  const { maxRules } = options;
  if (maxRules !== undefined && (!Number.isSafeInteger(maxRules) || maxRules < 1)) throw new Error("the rule limit must be a whole number from 1");
  const features = options.features === undefined ? undefined : checkFeatureMap(options.features);
  const budget = options.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  // Without project.toml the exclusions `init` would write apply (PRV-01).
  const source = { projectRoot: project.projectRoot, specRoot: project.specRoot, exclude: project.configured ? project.exclude : DEFAULT_EXCLUDE };
  const model: Model = openModel(project, { model: options.model, offline: options.offline, env: options.env });
  const dryRun = options.dryRun === true;
  const emit = (event: DocumentEvent): void => hooks.progress?.(event);

  let plan: DocumentPlan | null = null;
  let offline = false;
  let reason: string | null = null;
  const results: DocumentResult[] = [];
  const writes: WriteSummary[] = [];
  let started: Run | undefined;
  let completed: RunRecord | undefined;
  /** For the coverage (NEW-16): each chosen file with its document, and the files of every request that was answered. */
  let chosen: ReadonlyMap<string, string> | null = null;
  const answered = new Set<string>();
  const auditing = features !== undefined && options.audit !== false && !dryRun;
  const closing: ImportClosing | null = features
    ? {
        overview: { outcome: "not-run", reason: null },
        product: null,
        decisions: [],
        decisionsDocument: null,
        audit: { outcome: "not-run", reason: options.audit === false ? "it was left out on request" : dryRun ? "a dry run writes nothing, so there is nothing to audit" : null },
      }
    : null;

  // An import holds the lock until its record is complete, which is after the run has ended.
  const lock = features ? acquireLock(project, "document") : undefined;
  /** Keeps what was read in the record (NEW-16), while the run can still be written to. Nothing to say before anything was sent. */
  const noteCoverage = (run: Run): void => {
    const approval = run.record.preview?.approval;
    if (run.finished || run.record.coverage !== undefined || chosen === null || (approval !== "approved" && approval !== "not-required")) return;
    const states = results.map((r) => (r.state === "pending" || r.state === "running" ? { ...r, state: run.record.documents.find((d) => d.path === (r.path ?? r.key))?.state ?? r.state } : r));
    run.coverage(coverageOf(chosen, answered, run.record.notAnalyzed, states));
  };
  const work = async (run: Run): Promise<void> => {
    started = run;
    const stop = (): void => {
      if (!run.finished) run.cancel();
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
      if (options.signal?.aborted) stop();
      emit({ type: "started", runId: run.id, notices: model.notices });
      const step = (name: string, more: Parameters<Run["step"]>[1] = {}): void => {
        run.step(name, more);
        emit({ type: "step", step: name });
      };
      const end = (outcome: Parameters<Run["finish"]>[0], why: string | null = null): void => {
        reason = why;
        noteCoverage(run);
        run.finish(outcome, why);
      };
      const revision = run.record.revision;

      // Survey and plan (NEW-02). Nothing is opened before the exclusions have had their say (PRV-01).
      step("Surveying files");
      const survey = await surveyFiles(source, options.paths ?? []);
      const everything = survey.roots.join(", ");
      if (survey.files.length === 0) {
        run.error(`there are no ${survey.tracked ? "tracked " : ""}files to document under ${everything}${survey.tracked ? "; a new file counts once it is added to Git" : ""}`);
        return;
      }
      run.notAnalyzedAll(survey.empty.map((root) => ({ what: root, reason: `no ${survey.tracked ? "tracked " : ""}files are there` })));
      const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
      // A document that covers such code was somebody's decision to describe it, as naming it is (NEW-18).
      const { files, aside } = setAsideForeign(survey.files, [...(features ?? []).flatMap((f) => f.paths), ...(features ? [] : survey.roots), ...set.documents.flatMap((d) => d.meta?.paths ?? [])]);
      const planned = planDocuments(set, files, survey.roots, features);
      const inPlan = new Set(planned.flatMap((p) => p.files));
      chosen = new Map(planned.flatMap((p) => p.files.map((file): [string, string] => [file, p.key])));
      const setAside: SetAside[] = [...aside];
      for (const file of files) {
        if (inPlan.has(file)) continue;
        const folder = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : file;
        const at = setAside.findIndex((a) => a.path === folder);
        if (at < 0) setAside.push({ path: folder, files: 1, reason: "in none of the features" });
        else setAside[at] = { ...setAside[at]!, files: setAside[at]!.files + 1 };
      }
      run.notAnalyzedAll(setAside.map((a) => ({ what: a.path, reason: a.reason })));
      if (planned.length === 0) {
        run.error(`every file under ${everything} was left out: ${setAside.map((a) => `${a.path} (${a.reason})`).slice(0, 5).join(", ")}`);
        return;
      }
      if (features) run.notAnalyzedAll(features.filter((f) => !files.some((file) => matchesAnyGlob(f.paths, file))).map((f) => ({ what: f.name, reason: `no ${survey.tracked ? "tracked " : ""}files are in this feature` })));

      step("Reading files", { total: inPlan.size });
      const sources = await readSources(source, revision, [...inPlan], model.redactor);
      const repository = await openRepository(project.projectRoot);
      const taken = { ids: new Set<string>(), paths: new Set<string>() };
      const namespace = namespaceOf(set);
      /** A free ID and path for a document this run names itself. */
      const freeTarget = (name: string, pathOf: (name: string) => string): { id: string; path: string } => {
        for (let n = 1; ; n += 1) {
          const numbered = n === 1 ? name : `${name}-${n}`;
          const [id, path] = [`${namespace}.${numbered}`, pathOf(numbered)];
          if (newTargetProblem(project, set, taken, id, path) !== null) continue;
          taken.ids.add(id);
          taken.paths.add(path);
          return { id, path };
        }
      };
      const destination = (document: SpecDocument | null, id: string, path: string, create: Destination["create"] = null): Destination => ({
        id,
        path,
        document,
        evidence: evidenceOf(evidence, id),
        create,
        paths: document?.meta?.paths ?? create?.paths ?? [],
        widened: false,
        written: false,
        found: [],
        pending: [],
      });
      // The one implementation document (NEW-14): the one there is, else one at the top of the spec folder. A change is
      // reported to the first document in path order that covers the code, and that has to be the feature's.
      let implementation: Destination | null = null;
      if (features) {
        const all = set.documents.filter((d) => d.id !== null && d.meta?.kind === "implementation" && set.byId.get(d.id)!.length === 1);
        const there = all.find((d) => d.writable) ?? all[0];
        if (there) implementation = destination(there, there.id!, there.path);
        else {
          const { id, path } = freeTarget("implementation", (name) => `${project.specRoot}/${name}.md`);
          implementation = destination(null, id, path, { id, kind: "implementation", title: "Implementation", paths: [], intent: "Today's exact values, such as ports, setting names and file locations. A rebuild may change all of them." });
        }
      }
      const dirty = repository
        ? await fileStates(repository, [...planned.flatMap((p) => (p.existing ? [p.existing.path] : [])), ...(implementation?.document ? [implementation.path] : [])])
        : new Map<string, string>();
      const uncommitted = (path: string): boolean => (dirty.get(path) ?? "clean") !== "clean";
      const featureLines: FeatureLine[] = features ? [...features.map(({ name, scope }) => ({ name, scope })), ...otherFeatures(set, planned, features)] : [];
      const named = features ? [] : survey.roots.filter((root) => root !== ".");
      const prepared: Prepared[] = [];
      const everyDestination: Destination[] = [];
      const unread: { what: string; reason: string }[] = [];
      const planDocumentsShown: DocumentPlan["documents"][number][] = [];
      for (const p of planned) {
        const readable: OutboundItem[] = [];
        for (const path of p.files) {
          const file = sources.get(path)!;
          if (file.ok) readable.push(file.item);
          else unread.push({ what: path, reason: explainUnreadable(file.reason) });
        }
        const parts = batchFiles(readable, budget);
        const sent = [...new Set(parts.flat().map((f) => f.path))];
        const document = p.existing ? set.documents.find((d) => d.path === p.existing!.path)! : null;
        const known = document ? knownRules(document) : [];
        const skipped = p.blocked ?? (sent.length === 0 ? "none of its files can be sent" : null);
        if (skipped === null) {
          const target = features && !p.existing ? freeTarget(slugOf(p.feature!.name), (name) => documentPathFor(project.specRoot, `${namespace}.${name}`)) : null;
          const numbered = parts.map((files, i) => ({ files, ...(parts.length > 1 ? { part: { number: i + 1, of: parts.length } } : {}) }));
          if (p.feature) {
            const feature = { name: p.feature.name, scope: p.feature.scope };
            prepared.push({ planned: p, target, batches: [], reads: numbered.map((input) => ({ sent: input.files, request: model.prepare(readingRequest, { ...input, feature, features: featureLines }) })) });
          } else {
            const base = { target: p.existing ? { id: p.existing.id, path: p.existing.path, title: p.existing.title, paths: p.paths } : { paths: p.paths }, specRoot: project.specRoot, maxRules, named };
            const batches = numbered.map((input) => {
              const again = (found: readonly KnownRule[]): PreparedRequest<DocumentResponse> => model.prepare(documentRequest, { ...base, ...input, existing: [...known, ...found] });
              return { sent: input.files, request: again([]), again };
            });
            prepared.push({ planned: p, target, batches, reads: [] });
          }
        } else if (p.blocked !== null) unread.push(...sent.map((path) => ({ what: path, reason: `${p.key}: ${p.blocked}` })));
        planDocumentsShown.push({
          key: p.key,
          feature: p.feature?.name ?? null,
          existing: p.existing,
          paths: p.paths,
          files: skipped === null ? sent : [],
          requests: skipped === null ? parts.length : 0,
          filesLeftOut: p.files.length - (skipped === null ? sent.length : 0),
          knownRules: known.length,
          skipped,
          uncommitted: p.existing !== null && uncommitted(p.existing.path),
        });
      }
      run.notAnalyzedAll(unread);

      const documentOf = (p: PlannedDocument): SpecDocument | null => (p.existing ? set.documents.find((d) => d.path === p.existing!.path)! : null);
      /** Asks for a feature's rules, or with null for those of the implementation document, from what was found. */
      const writingOf = (about: PlannedDocument | null, findings: readonly CheckedFinding[]): PreparedRequest<WritingResponse> => {
        const document = about ? documentOf(about) : (implementation?.document ?? null);
        const path = about ? (about.existing?.path ?? null) : implementation!.path;
        // What the documents of this import said before it, and what it has written to them since.
        const said = [...new Set([...prepared.map((o) => documentOf(o.planned)), implementation?.document ?? null])].filter((d) => d !== null && d !== document).flatMap((d) => knownRules(d!));
        const since = [...everyDestination, ...(implementation ? [implementation] : [])].filter((d) => d.path !== path).flatMap(foundRules);
        const input: WritingInput = { feature: about ? { name: about.feature!.name, scope: about.feature!.scope } : null, features: featureLines, findings, own: document ? knownRules(document) : [], others: [...said, ...since], maxRules, ...(about && document ? { subsections: subSectionsOf(document) } : {}) };
        return model.prepare(writingRequest, input);
      };

      // The last steps of an import. What they are about is not written yet, so the requests are made again when it is.
      const productTarget = features ? freeTarget("product", (name) => documentPathFor(project.specRoot, `${namespace}.${name}`)) : null;
      const readme = features ? await readmeOf(source, revision, budget, model, run) : null;
      const overviewOf = (now: SpecSet, evidenceNow: EvidenceMap, found: readonly Destination[]): { request: PreparedRequest<OverviewResponse>; documents: OverviewDocument[]; rules: OverviewRule[] } => {
        const documents = now.documents.flatMap((d) => (d.id === null || d.meta === null || d.meta.kind === "product" ? [] : [{ id: d.id, kind: d.meta.kind as string, title: d.meta.title }]));
        for (const d of found) if (!documents.some((o) => o.id === d.id)) documents.push({ id: d.id, kind: d.create?.kind ?? "behavior", title: d.create?.title ?? d.id });
        const rules = [
          ...now.documents.flatMap((d) => (d.id === null ? [] : activeRules(d).flatMap((r) => (r.id === null ? [] : [{ address: formatAddress(d.id!, r.id), document: d.id!, text: r.text, paths: [...new Set((evidenceOf(evidenceNow, d.id!)?.rules[r.id]?.sources ?? []).map((s) => s.path))] }])))),
          ...found.flatMap((d) => d.found.map((r) => ({ address: `${d.id} [${r.prefix}]`, document: d.id, text: r.text, paths: [...new Set(r.sources.map((s) => s.path))] }))),
        ];
        const fitting = fitRules(rules, OVERVIEW_BUDGET_BYTES);
        const input = { readme, about: options.about?.trim() || null, features: featureLines, documents, rules: fitting, rulesLeftOut: rules.length - fitting.length, wantsProduct: productOf(now) === undefined, decisions: decisionsOf(now).decisions };
        return { request: model.prepare(overviewRequest, input), documents, rules };
      };
      /** Nothing is left for the overview to do when there are a product document and decisions: a second import changes neither. */
      const overviewDone = (now: SpecSet): boolean => productOf(now) !== undefined && decisionsOf(now).decisions.length > 0;
      const existingProduct = productOf(set);
      const steps: ImportStep[] = [];
      let writingItems: OutboundPreview["items"] = [];
      let overviewItems: OutboundPreview["items"] = [];
      let auditItems: OutboundPreview["items"] = [];
      if (features && prepared.length > 0) {
        const sized = (path: string, bytes: number): OutboundPreview["items"][number] => ({ path, kind: "hunk", lines: null, bytes, redactions: 0 });
        // Of a document that exists at least the rules it has are expected again.
        const expect = (there: number): number => Math.max(there, Math.min(maxRules === undefined ? Infinity : there + maxRules, ESTIMATED.rules));
        const each = prepared.map(({ planned: p }) => expect(planDocumentsShown.find((d) => d.key === p.key)!.knownRules));
        const values = expect(implementation?.document ? knownRules(implementation.document).length : 0);
        const expected = each.reduce((n, r) => n + r, values);
        const others = set.documents.filter((d) => d !== implementation?.document && !prepared.some((p) => p.planned.existing?.path === d.path));
        const rules = expected + others.reduce((n, d) => n + activeRules(d).length, 0);
        const documents = prepared.length + 1 + others.length;
        const basis = `about ${rules} rules in ${documents} documents, a guess until the code is read`;

        // One request a feature, which is told what was found for it and what the documents before it say, and one for the values.
        const requests = [...prepared.map((p) => writingOf(p.planned, [])), writingOf(null, [])];
        const reads = prepared.map((p) => p.reads.length);
        const found = [...reads.map((n) => n * (ESTIMATED.findings - ESTIMATED.values)), reads.reduce((n, m) => n + m, 0) * ESTIMATED.values].map((n) => n * ESTIMATED.finding);
        const told = requests.map((_, i) => each.slice(0, i).reduce((n, r) => n + r, 0) * ESTIMATED.toldRule);
        // One more request writes the domain model (ONT-02) from the rules there are by then and what was found about types and
        // states. No source file is sent again for it. It counts with the writing: the run record has no step of its own for it.
        const domainNow = model.prepare(domainRequest, domainInputOf(set, evidence).input);
        const domainBytes = expected * ESTIMATED.domainRule + reads.reduce((n, m) => n + m, 0) * ESTIMATED.domainFindings * ESTIMATED.finding;
        const writing = estimate([...requests.map((r, i) => requestBytes(r) + found[i]! + told[i]!), requestBytes(domainNow) + domainBytes], model.model);
        const recorded = model.preview([...requests, domainNow]).items.filter((i) => (i.path.startsWith("rules of ") || i.path === "the domain model there is") && (i.bytes ?? 0) > 0);
        writingItems = [...new Map(recorded.map((i) => [i.path, i])).values(), sized(WRITING_ITEM, [...found, ...told].reduce((n, b) => n + b, 0)), sized(DOMAIN_ITEM, domainBytes)];
        steps.push({ name: "writing", basis: `about ${ESTIMATED.findings} findings from each request that reads files, a guess until they are read; the last request writes the domain model`, requests: requests.length + 1, estimatedTokens: writing.inputTokens, estimatedCostUsd: writing.costUsd, actual: null });
        if (!overviewDone(set)) {
          const { request } = overviewOf(set, evidence, []);
          const bytes = Math.min(OVERVIEW_BUDGET_BYTES, expected * ESTIMATED.overviewRule);
          const { inputTokens, costUsd } = estimate([requestBytes(request) + bytes], model.model);
          overviewItems = [...model.preview([request]).items, sized(OVERVIEW_ITEM, bytes)];
          steps.push({ name: "overview", basis, requests: 1, estimatedTokens: inputTokens, estimatedCostUsd: costUsd, actual: null });
        }
        if (auditing) {
          const bytes = rules * ESTIMATED.auditRule + documents * ESTIMATED.auditDocument;
          const requests = Math.max(1, Math.ceil(bytes / AUDIT_BUDGET_BYTES));
          const empty = requestBytes(model.prepare(auditRequest, { documents: [], outline: [], questions: [], part: [1, requests], items: [] }));
          const { inputTokens, costUsd } = estimate(Array.from({ length: requests }, () => empty + Math.ceil(bytes / requests)), model.model);
          auditItems = [sized(AUDIT_ITEM, bytes)];
          steps.push({ name: "audit", basis, requests, estimatedTokens: inputTokens, estimatedCostUsd: costUsd, actual: null });
        }
      }
      const overviewLeftOut = overviewDone(set) ? "the project has a product document and decisions, which stay as they are" : null;

      plan = {
        revision,
        tracked: survey.tracked,
        roots: survey.roots,
        leftOut: survey.leftOut,
        setAside,
        implementation: implementation && { id: implementation.id, path: implementation.path, existing: implementation.document !== null, uncommitted: implementation.document !== null && uncommitted(implementation.path) },
        closing: closing && {
          product: existingProduct ? { id: existingProduct.id, path: existingProduct.path, existing: true } : { ...productTarget!, existing: false },
          decisions: decisionsOf(set).decisions.length,
          overviewLeftOut,
          auditLeftOut: auditing ? null : closing.audit.reason,
        },
        documents: planDocumentsShown,
      };
      const nothingYet = { created: false, added: [], matched: [], suppressed: [], rejected: [], droppedTests: [], findings: null, citationsLeftOut: 0, overLimit: [] };
      for (const d of planDocumentsShown) {
        results.push({ key: d.key, id: d.existing?.id ?? null, path: d.existing?.path ?? null, state: d.skipped === null ? "pending" : "skipped", message: d.skipped, files: d.files.length, ...nothingYet });
      }
      const count = (n: number): string => `${n} ${n === 1 ? "file" : "files"}`;
      run.documents(...planDocumentsShown.map((d) => ({ path: d.key, id: d.existing?.id ?? null, state: d.skipped === null ? ("pending" as const) : ("skipped" as const), message: d.skipped ?? `${d.feature === null ? "" : `${d.feature}: `}${d.existing ? "" : "new document, "}${count(d.files.length)}${d.requests > 1 ? ` in ${d.requests} requests` : ""}` })));
      const update = (key: string, change: Partial<DocumentResult>): DocumentResult => {
        const at = results.findIndex((r) => r.key === key);
        return (results[at] = { ...results[at]!, ...change });
      };

      // The outbound preview and its approval (PRV-02, UI-08). Requests are prepared first: what is shown is what is sent.
      // Only what is found on the way cannot be shown yet, and the list says that it goes.
      let preview = model.preview(prepared.flatMap((p) => [...p.batches, ...p.reads].map((b) => b.request)));
      if (prepared.some((p) => p.batches.length > 1)) preview = { ...preview, items: [...preview.items, { path: FOUND_ITEM, kind: "hunk", lines: null, bytes: null, redactions: 0 }] };
      const ofFiles = preview;
      /** The whole preview as known now: a step whose request has been made counts with that, the others as estimated. */
      const withSteps = (approval: OutboundPreview["approval"], leaveOut: ImportStep["name"] | null = null): OutboundPreview => {
        const counted = steps.filter((s) => s.name !== leaveOut).map((s) => s.actual ?? s);
        return {
          items: [...ofFiles.items, ...writingItems, ...overviewItems, ...(leaveOut === "audit" ? [] : auditItems)],
          estimatedTokens: counted.reduce((n, s) => both(n, s.estimatedTokens), ofFiles.estimatedTokens),
          estimatedCostUsd: counted.reduce((n, s) => both(n, s.estimatedCostUsd), ofFiles.estimatedCostUsd),
          approval,
          steps: [...steps],
        };
      };
      const setStep = (name: ImportStep["name"], actual: NonNullable<ImportStep["actual"]>): void => {
        const at = steps.findIndex((s) => s.name === name);
        if (at >= 0) steps[at] = { ...steps[at]!, actual };
      };
      if (steps.length > 0) preview = withSteps(preview.approval);
      run.preview(preview);
      emit({ type: "plan", plan, preview });
      if (prepared.length === 0) {
        run.error(`nothing under ${everything} can be sent to a model`);
        return;
      }
      const settle = (approval: OutboundPreview["approval"]): void => {
        preview = { ...preview, approval };
        run.preview(preview);
      };
      if (options.offline) {
        offline = true;
        settle("declined");
        return end("declined", OFFLINE_REASON);
      }
      if (!dryRun && !survey.tracked && !options.yes && !hooks.confirmWrite) {
        settle("declined");
        return end("declined", "this folder is not in a Git repository, so a write cannot be undone, and nobody can be asked to confirm one");
      }
      if (options.yes) settle("not-required");
      else {
        step("Waiting for approval to send files");
        run.throwIfCancelled();
        const cancelled = new Promise<never>((_, reject) => run.signal.addEventListener("abort", () => reject(new RunCancelledError()), { once: true }));
        cancelled.catch(() => {});
        const agreed = hooks.approve ? await Promise.race([hooks.approve({ runId: run.id, plan, preview, signal: run.signal }), cancelled]) : false;
        settle(agreed ? "approved" : "declined");
        if (!agreed) return end("declined", "what would be sent was not approved");
      }

      // Each document is written as soon as its rules are there, so that stopping leaves whole documents (UI-06) and keeps what was paid for.
      const allowDirty = options.allowDirty === true;
      const rawFiles = new Map<string, string>();
      /** Files that rejections of these documents cite, to see whether the lines are still the same (DOC-11). */
      const readRejected = async (...to: (Destination | null)[]): Promise<void> => {
        const cited = to.flatMap((d) => (d?.evidence?.rejected ?? []).flatMap((r) => r.sources.map((s) => s.path))).filter((path) => !rawFiles.has(path));
        if (cited.length > 0) for (const [path, text] of await readRaw(source, revision, [...new Set(cited)])) rawFiles.set(path, text);
      };
      /** What is new for `to`, given what it, the documents `others` and this run have already. */
      const sortFor = <R extends VerifiedRule>(rules: readonly R[], to: Destination, others: readonly Destination[]): { fresh: R[]; matched: (MatchedProposal & { doc: string })[]; suppressed: SuppressedProposal[] } => {
        const sorted = { fresh: rules.filter((r) => !foundBefore(to, r) && !others.some((o) => o.found.some((f) => sameSentence(f, r)))), matched: [] as (MatchedProposal & { doc: string })[], suppressed: [] as SuppressedProposal[] };
        // A rerun may call a rule behavior that was filed as a value before, or the other way round: it stays where it is (NEW-05).
        for (const d of [to, ...others]) {
          const { fresh, matched, suppressed } = sortProposals(sorted.fresh, d.document, d.evidence, (path) => rawFiles.get(path) ?? null);
          sorted.fresh = fresh as R[];
          sorted.matched.push(...matched.map((m) => ({ ...m, doc: d.id })));
          sorted.suppressed.push(...suppressed);
        }
        return sorted;
      };
      /** Adds rules to a document, creating it first when it is not there. Null in a dry run, which writes everything at the end. */
      const write = async (to: Destination, rules: readonly (VerifiedRule & Placement)[], answeredBy: string): Promise<WriteSummary | null> => {
        const time = (options.now?.() ?? new Date()).toISOString();
        to.pending.push(
          ...rules.map((rule): ChangeStep => ({
            // A rule with a sub-section named goes to the end of it, and the first such rule creates it with its description (NEW-27, DOC-15).
            operation: { op: "add", prefix: rule.prefix, label: "observed", text: rule.text, example: rule.example, ...(rule.subsection === undefined ? {} : { subsection: rule.subsection, ...(rule.description === undefined ? {} : { description: rule.description }) }) },
            evidence: evidenceFor(rule, revision, time, answeredBy),
          })),
        );
        to.found.push(...rules);
        return dryRun ? null : flush(to);
      };
      const flush = async (to: Destination): Promise<WriteSummary> => {
        const steps: ChangeStep[] = [...(to.widened && !to.create ? [{ operation: { op: "set-meta" as const, paths: [...to.paths] } }] : []), ...to.pending];
        const change: DocumentChange = { path: to.path, ...(to.create ? { create: { ...to.create, paths: [...to.paths] } } : {}), steps };
        const summary = dryRun
          ? await run.wouldApply({ documents: [change] }, { allowDirty })
          : await run.apply({ documents: [change] }, { yes: options.yes === true, allowDirty, ownWritesAreClean: to.written, ...(hooks.confirmWrite ? { confirm: hooks.confirmWrite } : {}) });
        writes.push(summary);
        to.pending.length = 0;
        if (summary.outcome !== "declined" && !summary.filesSkipped.some((f) => f.path === to.path)) {
          to.create = null;
          to.widened = false;
          to.written = true;
        }
        return summary;
      };
      const rulesOf = (n: number): string => `${n} ${n === 1 ? "rule" : "rules"}`;
      const findingsOf = (n: number): string => `${n} ${n === 1 ? "finding" : "findings"}`;
      type Got = { -readonly [K in "added" | "matched" | "suppressed" | "rejected" | "droppedTests" | "overLimit"]: DocumentResult[K][number][] };
      const gotNothing = (): Got => ({ added: [], matched: [], suppressed: [], rejected: [], droppedTests: [], overLimit: [] });
      /** Which verified rules are new for a document, within the developer's limit. What became of the others goes to `got`. */
      const choose = async <R extends VerifiedRule>(candidates: readonly R[], to: Destination, others: readonly Destination[], label: string, got: Got): Promise<R[]> => {
        await readRejected(to, ...others);
        const sorted = sortFor(candidates, to, others);
        const { kept, over } = limitRules(sorted.fresh, maxRules === undefined ? Infinity : Math.max(0, maxRules - to.found.length));
        if (over.length > 0) run.notAnalyzed(label, `${over.length} more new ${over.length === 1 ? "rule was" : "rules were"} proposed than the ${maxRules} one run adds to a document; run document again for the rest`);
        got.matched.push(...sorted.matched.map(({ doc, ...m }) => (doc === to.id ? m : { ...m, doc })));
        got.suppressed.push(...sorted.suppressed);
        got.overLimit.push(...over.map(({ prefix, text }) => ({ prefix, text })));
        return kept;
      };
      /** Why a write left a document as it was; null when it did not. */
      const refused = (to: Destination, summary: WriteSummary): { readonly state: "skipped" | "failed"; readonly message: string } | null => {
        const skipped = summary.filesSkipped.find((f) => f.path === to.path);
        if (skipped) return { state: skipped.reason === "uncommitted-changes" ? "skipped" : "failed", message: skipped.message };
        return summary.outcome === "declined" ? { state: "skipped", message: "the change was not confirmed" } : null;
      };

      /** Documents the model gave no usable answer for, out of how many it was asked about. */
      let unanswered = 0;
      let asked = prepared.length;
      /** What went wrong with a part of a document that was written all the same. */
      const partly: string[] = [];
      let unavailable = false;
      const giveUp = (index: number): void => {
        unavailable = true;
        for (const rest of prepared.slice(index + 1)) update(rest.planned.key, { state: "not-analyzed", message: "the model could not be asked" });
        unanswered += prepared.length - index - 1;
      };
      /** Takes up a document, and what both ways of documenting do with it. */
      const takeUp = (index: number, p: PlannedDocument) => {
        run.throwIfCancelled();
        const total = prepared.length;
        const existing = p.existing ? destination(documentOf(p), p.existing.id, p.existing.path) : null;
        if (existing && p.addedPaths.length > 0) Object.assign(existing, { paths: p.paths, widened: true });
        emit({ type: "document", index, total, document: update(p.key, { state: "running" }) });
        const task = {
          own: existing,
          got: gotNothing(),
          created: false,
          /** Why nothing more is done for this document. */
          stopped: null as { readonly state: RunDocument["state"]; readonly message: string } | null,
          shownAs: (): string => task.own?.path ?? p.key,
          collect: (more: Partial<DocumentResult> = {}): void => void update(p.key, { ...task.got, created: task.created && !dryRun, ...more }),
          settled: (state: RunDocument["state"], message: string | null): void => {
            run.documents({ path: task.shownAs(), state, message });
            emit({ type: "document", index, total, document: update(p.key, { state, message }) });
          },
          /** Settles on the document to create. */
          name: (create: NonNullable<Destination["create"]>, path: string): void => {
            taken.ids.add(create.id);
            taken.paths.add(path);
            run.renameDocument(p.key, path);
            task.own = destination(null, create.id, path, create);
            run.documents({ path, id: create.id });
            update(p.key, { id: create.id, path });
          },
          write: async (rules: readonly (VerifiedRule & Placement)[], answeredBy: string): Promise<void> => {
            const to = task.own!;
            const isNew = to.create !== null;
            const summary = await write(to, rules, answeredBy);
            if (summary) {
              task.stopped = refused(to, summary);
              if (task.stopped === null) task.created ||= isNew;
              if (summary.outcome !== "declined") task.got.added.push(...summary.rules.added);
            }
            task.collect();
          },
          /** In a dry run what would be written is worked out once, when everything is there. */
          finish: async (): Promise<void> => {
            const to = task.own;
            if (to === null) return;
            if (dryRun && (to.pending.length > 0 || to.widened) && task.stopped === null) {
              const isNew = to.create !== null;
              const summary = await flush(to);
              task.stopped = refused(to, summary);
              task.got.added.push(...summary.rules.added);
              task.created = isNew && task.stopped === null;
              if (task.stopped?.state === "failed") run.error(task.stopped.message, to.path);
            }
            everyDestination.push(to);
            task.collect({ created: task.created });
          },
          wrote: (): boolean => task.own !== null && (task.own.written || (dryRun && task.got.added.length > 0)),
        };
        return task;
      };

      /** Without a map: every request over a folder's files answers with rules for its document. */
      const documentFolder = async (index: number, { planned: p, batches }: Prepared): Promise<void> => {
        const task = takeUp(index, p);
        const { got } = task;
        const total = prepared.length;
        const many = batches.length > 1;
        const unreadFrom = (n: number, why: string): void => run.notAnalyzedAll([...new Set(batches.slice(n).flatMap((b) => b.sent.map((f) => f.path)))].map((what) => ({ what, reason: why })));
        let failures = 0;
        let lastFailure = "";
        let described = false;

        for (const [n, batch] of batches.entries()) {
          run.throwIfCancelled();
          const of = many ? `request ${n + 1} of ${batches.length}` : "";
          if (maxRules !== undefined && task.own !== null && task.own.found.length >= maxRules) {
            unreadFrom(n, `not sent for ${p.key}, which has the ${maxRules} new ${maxRules === 1 ? "rule" : "rules"} one run may add to a document`);
            break;
          }
          step("Documenting", { detail: `${p.existing?.id ?? p.key}${many ? `, ${of}` : ""}`, done: index, total });
          run.documents({ path: task.shownAs(), state: "running", ...(many ? { message: of } : {}) });

          let answer;
          try {
            const found = foundRules(task.own);
            answer = await sendInRun(run, model, found.length === 0 ? batch.request : batch.again(found));
          } catch (e) {
            if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
            failures += 1;
            lastFailure = e.message;
            if (many) run.notAnalyzedAll(batch.sent.map((f) => ({ what: f.path, reason: `${of} for ${p.key} got no usable answer: ${e.message}` })));
            else run.notAnalyzed(p.key, e.message);
            // A provider that is not there will not be there for the next request either.
            if (e.kind !== "unavailable" && e.kind !== "offline") continue;
            if (n + 1 < batches.length) unreadFrom(n + 1, "the model could not be asked");
            giveUp(index);
            break;
          }

          const sent = new Set(batch.sent.map((f) => f.path));
          for (const path of sent) answered.add(path);
          run.notAnalyzedAll((answer.response.left_out ?? []).filter((f) => sent.has(f.path)).map((f) => ({ what: f.path, reason: `read and left out: ${f.reason}` })));
          const [proposed, ...extra] = answer.response.documents;
          if (extra.length > 0) run.notAnalyzed(p.key, `the model answered with ${extra.length + 1} documents where one was asked for; only the first was used`);
          described ||= proposed !== undefined;
          if (!proposed) continue;
          if (task.own === null) {
            const { id, path, kind, title, intent } = proposed;
            const problem = newTargetProblem(project, set, taken, id, path);
            if (problem !== null) {
              run.error(problem, p.key);
              task.stopped = { state: "failed", message: problem };
              if (n + 1 < batches.length) unreadFrom(n + 1, `not sent, because the document for ${p.key} could not be created`);
              break;
            }
            task.name({ id, kind, title, paths: [...p.paths], intent }, path);
          }
          const to = task.own!;

          // Evidence is checked against exactly what was sent (NEW-04): a citation of anything else is not one.
          const verified = verifyDocumentResponse({ documents: [{ ...proposed, id: to.id }] }, asSent(batch.sent));
          const rejected = verified.rejected.map(({ rule, reason: why }) => ({ rule, reason: why }));
          run.rejectEvidence(rejected);
          got.rejected.push(...rejected);
          const kept = await choose(verified.documents[0]?.rules ?? [], to, [], p.key, got);
          // Only of rules that are written: a test dropped from a rule that is not, is of no interest.
          const names = new Set(kept.map((r) => `${to.id} [${r.prefix}] ${r.text}`));
          got.droppedTests.push(...verified.droppedTests.filter((t) => names.has(t.rule)));
          task.collect();
          if (kept.length > 0) await task.write(kept, answer.model);
          if (task.stopped) {
            if (n + 1 < batches.length) unreadFrom(n + 1, `not sent, because ${task.shownAs()} could not be written`);
            break;
          }
        }

        if (failures > 0) unanswered += 1;
        await task.finish();
        if (task.stopped) task.settled(task.stopped.state, task.stopped.message);
        else if (failures === batches.length) task.settled("not-analyzed", lastFailure);
        else if (failures > 0) task.settled("not-analyzed", `${failures} of its ${batches.length} requests got no usable answer: ${lastFailure}${got.added.length > 0 && !dryRun ? "; the rules the others found were written" : ""}`);
        else if (dryRun && task.wrote()) task.settled("unchanged", `dry run: ${rulesOf(got.added.length)} would be added`);
        else if (task.wrote()) task.settled("written", null);
        else if (!described) task.settled("unchanged", "the model found no behavior to record");
        else task.settled("unchanged", p.existing ? null : "no rule could be recorded, so the document was not created");
      };

      /**
       * Sends a feature's reading requests, a few at a time, and waits for all
       * of them, so that none reports to a run that has moved on. Null is a
       * request that was not made, because the model is not there.
       */
      const readAll = async (reads: Prepared["reads"], answered: (done: number) => void): Promise<(ModelAnswer<ReadingResponse> | ModelError | null)[]> => {
        const answers = reads.map((): ModelAnswer<ReadingResponse> | ModelError | null => null);
        let next = 0;
        let done = 0;
        let [gone, reached] = [false, false];
        const thrown: unknown[] = [];
        const worker = async (): Promise<void> => {
          while (next < reads.length && thrown.length === 0 && (reached || !gone)) {
            const n = next++;
            try {
              answers[n] = await sendInRun(run, model, reads[n]!.request);
              reached = true;
            } catch (e) {
              if (!(e instanceof ModelError) || e.kind === "cancelled") return void thrown.push(e);
              answers[n] = e;
              // One that ran out of time while others are answered says nothing about the provider.
              gone ||= e.kind === "unavailable" || e.kind === "offline";
            }
            done += 1;
            if (thrown.length === 0) answered(done);
          }
        };
        const ended = await Promise.allSettled(Array.from({ length: Math.min(MAX_READING, reads.length) }, worker));
        thrown.push(...ended.flatMap((w) => (w.status === "rejected" ? [w.reason] : [])));
        if (thrown.length > 0) throw thrown[0];
        return answers;
      };

      /** Exact values found in any feature, for the implementation document (NEW-14). */
      const values: CheckedFinding[] = [];
      /** What any feature's code defines of the things the product keeps, for the domain model (ONT-02). */
      const domainFound: CheckedFinding[] = [];
      /** Of all findings; reported for those a written rule rests on. */
      const droppedTests: DroppedTest[] = [];
      const droppedFrom = (rules: readonly ComposedRule[], findings: readonly CheckedFinding[]): DroppedTest[] => {
        const used = new Set(rules.flatMap((r) => r.findings.map((n) => findings[n - 1]!.statement)));
        return droppedTests.filter((t) => used.has(t.rule));
      };
      /** The writing requests made, for the figures that take the estimate's place. */
      const written: PreparedRequest<WritingResponse | DomainResponse>[] = [];
      /** Asks for a document's rules and gives them their citations (NEW-21). A string says why there are none to use. */
      const askForRules = async (about: PlannedDocument | null, findings: readonly CheckedFinding[], id: string, got: Got): Promise<{ readonly rules: ComposedRule[]; readonly groups: readonly WrittenGroup[]; readonly intent: string; readonly model: string } | string> => {
        const request = writingOf(about, findings);
        written.push(request);
        let answer: ModelAnswer<WritingResponse>;
        try {
          answer = await sendInRun(run, model, request);
        } catch (e) {
          if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
          return e.message;
        }
        const { rules, groups, rejected } = composeRules(answer.response, findings, id);
        const dropped = rejected.map(({ rule, reason: why }) => ({ rule, reason: why }));
        run.rejectEvidence(dropped);
        got.rejected.push(...dropped);
        if (rules.length === 0 && dropped.length > 0) return `none of the ${rulesOf(dropped.length)} it gave can be used; the first was dropped because ${dropped[0]!.reason}`;
        return { rules, groups, intent: answer.response.intent, model: answer.model };
      };
      const leftOutOf = (rules: readonly ComposedRule[]): number => rules.reduce((n, r) => n + r.citationsLeftOut, 0);
      /** How many findings became how many rules, for people. */
      const cameTo = (findings: number, rules: number, citations: number): string =>
        [
          dryRun ? `dry run: ${rulesOf(rules)} would be added from ${findingsOf(findings)}` : `${rulesOf(rules)} from ${findingsOf(findings)}`,
          ...(citations > 0 ? [`${citations} of their citations left out, because a rule carries only so many`] : []),
        ].join("; ");

      /** With a map: a feature is read whole, and one request then writes its document (NEW-15). */
      const documentFeature = async (index: number, { planned: p, target, reads }: Prepared): Promise<void> => {
        const task = takeUp(index, p);
        const { got } = task;
        const { name } = p.feature!;
        const id = p.existing?.id ?? target!.id;
        const total = prepared.length;
        const many = reads.length > 1;
        const reading = (done: number): void => step("Reading the code", { detail: `${name}${many ? `, ${done} of ${reads.length} requests answered` : ""}`, done: index, total });
        reading(0);
        run.documents({ path: task.shownAs(), state: "running" });
        const answers = await readAll(reads, reading);

        const behavior: CheckedFinding[] = [];
        const failures: ModelError[] = [];
        for (const [n, answer] of answers.entries()) {
          const { sent } = reads[n]!;
          if (answer === null || answer instanceof ModelError) {
            if (answer) failures.push(answer);
            const why = answer === null ? "not sent, because the model could not be asked" : `request ${n + 1} of ${reads.length} for ${p.key} got no usable answer: ${answer.message}`;
            if (many) run.notAnalyzedAll([...new Set(sent.map((f) => f.path))].map((what) => ({ what, reason: why })));
            else run.notAnalyzed(p.key, answer!.message);
            continue;
          }
          const paths = new Set(sent.map((f) => f.path));
          for (const path of paths) answered.add(path);
          run.notAnalyzedAll(answer.response.left_out.filter((f) => paths.has(f.path)).map((f) => ({ what: f.path, reason: `read and left out: ${f.reason}` })));
          // Evidence is checked against exactly what was sent (NEW-04): a citation of anything else is not one.
          const verified = verifyReading(answer.response, asSent(sent), id);
          const rejected = verified.rejected.map(({ rule, reason: why }) => ({ rule, reason: why }));
          run.rejectEvidence(rejected);
          got.rejected.push(...rejected);
          droppedTests.push(...verified.droppedTests);
          behavior.push(...verified.findings.filter((f) => f.level === "behavior"));
          values.push(...verified.findings.filter((f) => f.level === "implementation"));
          domainFound.push(...verified.findings.filter((f) => f.level === "domain"));
        }
        task.collect({ findings: behavior.length });
        const unread = answers.filter((a) => a === null || a instanceof ModelError).length;
        const notAnswered = (message: string): void => {
          unanswered += 1;
          task.settled("not-analyzed", message);
        };
        if (unread === reads.length) {
          notAnswered(failures.at(-1)!.message);
          if (failures.some((e) => e.kind === "unavailable" || e.kind === "offline")) giveUp(index);
          return;
        }
        const missing = unread === 0 ? "" : `${unread} of the ${reads.length} requests that read its files got no usable answer: ${failures.at(-1)!.message}`;

        if (behavior.length > 0) {
          run.throwIfCancelled();
          step("Writing the document", { detail: `${name}, from ${findingsOf(behavior.length)}`, done: index, total });
          const answer = await askForRules(p, behavior, id, got);
          if (typeof answer === "string") {
            const why = `its ${findingsOf(behavior.length)} were not written as rules: ${answer}`;
            run.notAnalyzed(p.key, why);
            task.collect();
            return notAnswered(missing === "" ? why : `${why}; ${missing}`);
          }
          // A feature's name and place were settled with the plan.
          const to = task.own ?? destination(null, id, target!.path, { id, kind: "behavior", title: name, paths: [...p.paths], intent: answer.intent });
          const kept = await choose(answer.rules, to, implementation ? [implementation] : [], p.key, got);
          got.droppedTests.push(...droppedFrom(kept, behavior).filter((t) => t.doc === id));
          task.collect({ citationsLeftOut: leftOutOf(kept) });
          if (kept.length > 0) {
            if (task.own === null) task.name(to.create!, to.path);
            // Which of the model's groups become sub-sections is decided here, over the rules that are written (NEW-27).
            const placed = groupRules(kept, answer.groups, behavior, id, { rules: to.document ? activeRules(to.document).length : 0, subsections: to.document ? subSectionsOf(to.document) : [] });
            const ungrouped = placed.rejected.map(({ rule, reason: why }) => ({ rule, reason: why }));
            run.rejectEvidence(ungrouped);
            got.rejected.push(...ungrouped);
            await task.write(placed.rules, answer.model);
          }
        }
        // The rest of a feature joins its document, whether or not there is something to say about it.
        if (!dryRun && task.own?.widened && task.stopped === null) await task.write([], model.model);
        await task.finish();

        const { citationsLeftOut } = results.find((r) => r.key === p.key)!;
        const outcome = cameTo(behavior.length, got.added.length, citationsLeftOut);
        if (task.stopped) task.settled(task.stopped.state, task.stopped.message);
        else if (task.wrote()) task.settled(dryRun ? "unchanged" : "written", missing === "" ? outcome : `${outcome}; ${missing}`);
        else if (missing !== "") task.settled("not-analyzed", missing);
        else if (behavior.length === 0) task.settled("unchanged", "the model found no behavior to record");
        else task.settled("unchanged", p.existing ? `no new rule from ${findingsOf(behavior.length)}` : `no rule came of ${findingsOf(behavior.length)}, so the document was not created`);
        if (missing !== "") partly.push(`${name}: ${missing}`);
      };

      /** After the last feature: one rule per topic for the exact values found in all of them (NEW-14). Without any there is no document. */
      const documentValues = async (to: Destination): Promise<void> => {
        run.throwIfCancelled();
        asked += 1;
        step("Writing the implementation document", { detail: `from ${findingsOf(values.length)}`, done: prepared.length, total: prepared.length });
        const got = gotNothing();
        const isNew = to.document === null;
        const settled = (state: RunDocument["state"], message: string | null, more: Partial<DocumentResult> = {}): void => {
          results.push({ key: to.path, id: to.id, path: to.path, state, message, files: 0, ...nothingYet, findings: values.length, ...got, ...more });
          run.documents({ path: to.path, id: to.id, state, message });
        };
        const answer = await askForRules(null, values, to.id, got);
        if (typeof answer === "string") {
          const why = `${findingsOf(values.length)} with exact values were not written as rules: ${answer}`;
          run.notAnalyzed(to.path, why);
          unanswered += 1;
          return settled("not-analyzed", why);
        }
        const kept = await choose(answer.rules, to, everyDestination, to.path, got);
        got.droppedTests.push(...droppedFrom(kept, values));
        if (kept.length === 0) {
          if (!isNew) settled("unchanged", `no new rule from ${findingsOf(values.length)}`);
          return;
        }
        // It covers the code its values were read in, so that a change there is held against them.
        const covers = prepared.flatMap((p) => p.planned.paths).filter((g) => !to.paths.includes(g) && kept.some((r) => r.sources.some((s) => matchesAnyGlob([g], s.path))));
        const paths = [...new Set([...to.paths, ...covers])].slice(0, Math.max(MAX_PATHS, to.paths.length));
        if (paths.length > to.paths.length) Object.assign(to, { paths, widened: true });
        const summary = (await write(to, kept, answer.model)) ?? (await flush(to));
        const stopped = refused(to, summary);
        if (stopped === null) got.added.push(...summary.rules.added);
        else if (stopped.state === "failed" && dryRun) run.error(stopped.message, to.path);
        const citationsLeftOut = leftOutOf(kept);
        settled(stopped?.state ?? (dryRun ? "unchanged" : "written"), stopped?.message ?? cameTo(values.length, got.added.length, citationsLeftOut), { created: isNew && stopped === null, citationsLeftOut });
      };

      for (const [index, item] of prepared.entries()) {
        if (unavailable) break;
        await (features ? documentFeature : documentFolder)(index, item);
      }
      if (implementation !== null && values.length > 0) {
        if (unavailable) run.notAnalyzed(implementation.path, `${findingsOf(values.length)} with exact values were not written, because the model could not be asked`);
        else await documentValues(implementation);
      }
      /**
       * The domain model (ONT-02), once the features have their rules: one request over the rules as written, each with
       * the lines it cites, and what the reading requests found about types and states. Everything it proposes is
       * checked by a program and written through `recordDomain`; what does not hold is dropped and reported, and nobody
       * is asked. Rules this run wrote that call a concept by an alias are then given its canonical name.
       */
      const describeDomain = async (): Promise<void> => {
        run.throwIfCancelled();
        const [now, evidenceNow] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
        const findings = domainFound.map((f) => ({ statement: f.statement, cites: f.sources }));
        const { input, withoutCites } = domainInputOf(now, evidenceNow, findings);
        if (input.documents.length === 0 && findings.length === 0) return;
        step("Writing the domain model", { detail: `from ${rulesOf(input.documents.reduce((n, d) => n + d.rules.length, 0))} and ${findingsOf(findings.length)}`, done: prepared.length, total: prepared.length });
        const what = "the domain model";
        if (withoutCites.length > 0) run.notAnalyzed(what, `the rules of ${withoutCites.join(", ")} were sent without the lines they cite, because the request would have been too large`);
        const request = model.prepare(domainRequest, input);
        written.push(request);
        let answer: ModelAnswer<DomainResponse>;
        try {
          answer = await sendInRun(run, model, request);
        } catch (e) {
          if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
          run.notAnalyzed(what, e.message);
          partly.push(`the domain model was not written: ${e.message}`);
          return;
        }
        const verified = verifyDomain(answer.response, checksFor(input, now.domain?.model ?? null));
        const writing: AuthoringOptions = { run, dryRun, yes: options.yes === true, allowDirty, ownWritesAreClean: true, ...(options.now ? { now: options.now } : {}), ...(hooks.confirmWrite ? { confirm: hooks.confirmWrite } : {}) };
        const model_ = await writeModel(project, verified, writing);
        writes.push(...model_.writes);
        // Named with the run like a rule whose evidence did not hold (ONT-05): the rest went ahead.
        run.rejectEvidence([...verified.dropped, ...model_.dropped].map((d) => ({ rule: `${what}, ${d.what}`, reason: d.reason })));
        if (dryRun || model_.entries.length === 0) return;

        // Feature documents use the Model's canonical names: only rules this run wrote, which are the tool's own words.
        const mine = new Set(writes.flatMap((w) => w.rules.added));
        const [after, evidenceAfter] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
        const { changes } = wordingChanges(after, evidenceAfter, (address) => mine.has(address));
        if (changes.length > 0) writes.push(await run.apply({ documents: changes }, { yes: options.yes === true, allowDirty, ownWritesAreClean: true, ...(hooks.confirmWrite ? { confirm: hooks.confirmWrite } : {}) }));
      };
      if (features && !unavailable) {
        try {
          await describeDomain();
        } catch (e) {
          if (isCancel(run, e)) throw e;
          run.error(errorText(e), "the domain model");
          partly.push(`writing the domain model failed: ${errorText(e)}`);
        }
      }
      if (features) {
        const { items, estimatedTokens, estimatedCostUsd } = model.preview(written);
        writingItems = items;
        setStep("writing", { requests: written.length, estimatedTokens, estimatedCostUsd });
        run.preview(withSteps(run.record.preview!.approval));
      }

      const problems = [...(unanswered > 0 ? [`the model gave no usable answer for ${unanswered} of ${asked} ${asked === 1 ? "document" : "documents"}`] : []), ...partly];
      if (closing) {
        const problem = (what: string, why: string): void => void problems.push(`${what}: ${why}`);
        /** The product document and the decisions, through the functions the agent tools use (NEW-17). */
        const describeProduct = async (): Promise<void> => {
          const [now, evidenceNow] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
          const there = productOf(now);
          if (there) closing.product = { id: there.id, path: there.path, state: "existing", message: null };
          if (overviewDone(now)) {
            closing.overview = { outcome: "unchanged", reason: "the project has a product document and decisions, which stay as they are" };
            return;
          }
          // In a dry run what was found is on no disk.
          const found = dryRun ? [...everyDestination, ...(implementation ? [implementation] : [])].filter((d) => d.found.length > 0) : [];
          const { request, documents, rules } = overviewOf(now, evidenceNow, found);
          if (rules.length === 0) {
            closing.overview = { outcome: "not-run", reason: "no rule is recorded, so there is nothing to describe" };
            return;
          }
          run.throwIfCancelled();
          step("Writing the product document and the decisions");
          const real = model.preview([request]);
          overviewItems = real.items;
          setStep("overview", { requests: 1, estimatedTokens: real.estimatedTokens, estimatedCostUsd: real.estimatedCostUsd });
          run.preview(withSteps(run.record.preview!.approval));
          let answer: OverviewResponse;
          try {
            answer = (await sendInRun(run, model, request)).response;
          } catch (e) {
            if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
            run.notAnalyzed("the product document and the decisions", e.message);
            closing.overview = { outcome: "not-analyzed", reason: e.message };
            return problem("the product document and the decisions were not written", e.message);
          }

          const writing: AuthoringOptions = { run, dryRun, yes: options.yes === true, allowDirty, ownWritesAreClean: true, ...(options.now ? { now: options.now } : {}), ...(hooks.confirmWrite ? { confirm: hooks.confirmWrite } : {}) };
          type State = "written" | "dry-run" | "skipped" | "failed";
          /** What became of one write. A file that is a person's to settle is no failure, as for a feature's document. */
          const settledAs = (what: string, report: { readonly ok: boolean; readonly message: string | null; readonly write: WriteSummary }): { state: State; message: string | null } => {
            writes.push(report.write);
            if (report.ok) return { state: dryRun ? "dry-run" : "written", message: report.message };
            const message = report.message ?? "it could not be written";
            const skipped = report.write.filesSkipped[0];
            if (report.write.outcome === "declined") return { state: "skipped", message: "the change was not confirmed" };
            if (skipped?.reason === "uncommitted-changes") return { state: "skipped", message };
            if (!skipped || dryRun) run.error(message, what);
            problem(`${what} could not be written`, message);
            return { state: "failed", message };
          };
          // Read again: the model took its time, and what somebody wrote meanwhile is theirs.
          const latest = await loadSpecSet(project);
          const recorded = decisionsOf(latest);
          const known = new Set(latest.documents.flatMap((d) => (d.id === null ? [] : activeRules(d).flatMap((r) => (r.id === null ? [] : [formatAddress(d.id!, r.id)])))));
          const files = new Set(rules.flatMap((r) => r.paths));
          const titles = new Map(recorded.decisions.map((d) => [d.title.trim().toLowerCase(), d]));
          const fresh: { title: string; choice: string; why: string; depends_on: string; change_in: string; rules: string[] }[] = [];
          for (const d of answer.decisions) {
            const key = d.title.toLowerCase();
            const old = titles.get(key);
            if (old) closing.decisions.push({ title: old.title, why: old.why, state: "existing", message: null });
            else if (!fresh.some((o) => o.title.toLowerCase() === key)) {
              const change_in = [...new Set(d.change_in)].filter((f) => files.has(f)).join(", ");
              fresh.push({ title: d.title, choice: d.choice, why: checkedReason(d.why, readme), depends_on: d.depends_on, change_in: change_in === "" || change_in.length > 1000 ? NOT_RECORDED : change_in, rules: [...new Set(d.rules)].filter((a) => known.has(a)) });
            }
          }

          const meanwhile = productOf(latest);
          if (meanwhile) closing.product = { id: meanwhile.id, path: meanwhile.path, state: "existing", message: null };
          else if (answer.product === null) {
            closing.product = { ...productTarget!, state: "failed", message: "the model gave none" };
            run.notAnalyzed("the product document", "the model gave none");
            problem("the product document was not written", "the model gave none");
          } else {
            const home = recorded.document;
            const decisionsId = home ?? (fresh.length > 0 ? `${namespace}.decisions` : null);
            const listed = decisionsId === null || documents.some((d) => d.id === decisionsId) ? documents : [...documents, { id: decisionsId, kind: "decision", title: "Decisions" }];
            const report = await writeDocument(project, { id: productTarget!.id, kind: "product", title: answer.product.title, ...productSections(answer.product, listed) }, writing);
            closing.product = { ...productTarget!, ...settledAs("the product document", report) };
          }
          if (fresh.length > 0) {
            const report = await recordDecisions(project, { decisions: fresh, ...(recorded.document === null ? { document: `${namespace}.decisions` } : {}) }, writing);
            const became = settledAs("the decisions", report);
            closing.decisions.push(...fresh.map((d) => ({ title: d.title, why: d.why, ...became })));
            if (report.ok) closing.decisionsDocument = report.document;
          }
          const states = [closing.product?.state, ...closing.decisions.map((d) => d.state)];
          const outcome = states.includes("failed") ? "failed" : states.includes("written") ? "written" : states.includes("dry-run") ? "dry-run" : "unchanged";
          closing.overview = { outcome, reason: closing.product?.message ?? closing.decisions.find((d) => d.message !== null)?.message ?? null };
        };

        /** The audit of everything, in this run and under the approval it has (NEW-19). */
        const auditAll = async (): Promise<void> => {
          run.throwIfCancelled();
          step("Auditing the specification");
          const approval = run.record.preview!.approval;
          const errors = run.record.errors.length;
          // Its real preview is about to be added, so the estimate that stood for it goes.
          run.preview(withSteps(approval, "audit"));
          try {
            const { outcome, reason: why, plan: read, preview: real } = await auditSpec(
              project,
              { run, yes: options.yes === true, model: options.model, allowDirty, env: options.env, now: options.now },
              { approve: async () => true, ...(hooks.confirmWrite ? { confirmWrite: hooks.confirmWrite } : {}) },
            );
            closing.audit = { outcome, reason: why };
            if (read && real) setStep("audit", { requests: read.requests, estimatedTokens: real.estimatedTokens, estimatedCostUsd: real.estimatedCostUsd });
            if (outcome === "not-analyzed" || outcome === "failed") problem("the closing audit could not be carried out", why ?? "no reason was given");
            else if (run.record.errors.length > errors) problem("the closing audit is not complete", run.record.errors.at(-1)!.message);
          } finally {
            run.preview({ ...run.record.preview!, approval, steps: [...steps] });
          }
        };

        /** Runs a last step so that whatever it throws costs neither the features nor the step after it. */
        const lastStep = async (name: "overview" | "audit", what: string, act: () => Promise<void>): Promise<void> => {
          try {
            await act();
          } catch (e) {
            closing[name] = isCancel(run, e) ? { outcome: "cancelled", reason: "stopped on request" } : { outcome: "failed", reason: errorText(e) };
            if (isCancel(run, e)) throw e;
            run.error(errorText(e), what);
            problem(`${what} failed`, errorText(e));
          }
        };
        if (unavailable) {
          closing.overview = { outcome: "not-run", reason: "the model could not be asked" };
          if (auditing) closing.audit = { outcome: "not-run", reason: "the model could not be asked" };
        } else {
          await lastStep("overview", "writing the product document and the decisions", describeProduct);
          if (auditing) await lastStep("audit", "the closing audit", auditAll);
        }
      }

      run.step("Finished", { done: prepared.length, total: prepared.length });
      const kept = !dryRun && run.record.write.filesWritten.length > 0 && problems.length > (unanswered > 0 ? 1 : 0) ? "; what was written stays" : "";
      if (problems.length > 0) end(unanswered > 0 || run.record.errors.length === 0 ? "not-analyzed" : "failed", `${problems.join("; ")}${kept}`);
      else if (dryRun && run.record.errors.length === 0) end("succeeded", `dry run: nothing was written${features && options.audit !== false ? ", so there was nothing to audit" : ""}`);
    } catch (e) {
      if (!isCancel(run, e)) throw e;
      results.forEach((r, i) => {
        if (r.state === "pending" || r.state === "running") results[i] = { ...r, state: "cancelled", ...(r.added.length > 0 ? { message: "stopped between two of its requests; the rules written before stay" } : {}) };
      });
      reason = "stopped on request";
      noteCoverage(run);
      if (!run.finished) run.finish("cancelled", reason);
    } finally {
      // A run that ends by itself, or on an error, has not said yet what it read.
      noteCoverage(run);
      options.signal?.removeEventListener("abort", stop);
    }
  };
  try {
    if (lock && auditing && !options.offline) refuseInterrupted(project);
    try {
      await withRun(project, { command: "document", args: options.args ?? options.paths ?? [], trigger: options.trigger, lock, redact: model.redactor.text, now: options.now }, work);
    } finally {
      if (closing && started?.finished) {
        const why = started.record.outcome === "cancelled" ? "the import was stopped before it" : (started.record.outcomeReason ?? "the import ended before it");
        for (const name of ["overview", "audit"] as const) if (closing[name].outcome === "not-run" && closing[name].reason === null) closing[name] = { outcome: "not-run", reason: why };
        // Both ways to complete a record start from the run's own, so what the audit adds is handed on.
        const { audit, write, touched, diff, pendingWrite } = completeAudit(project, started, options.env);
        const patch = { ...(audit ? { audit } : {}), write, touched, diff, pendingWrite, closing };
        completed = completeRecord(project, started, patch, options.env);
      }
    }
  } finally {
    lock?.release();
  }

  const final: RunRecord = completed ?? started!.record;
  const merged = mergeWrites(writes, final.revision, dryRun, final.write.evidenceRejected);
  // An audit writes, and takes back, in ways only the record knows.
  const write: WriteSummary = final.audit && !dryRun ? { ...merged, ...(final.write as Omit<WriteSummary, "outcome" | "revision" | "diff">), diff: final.diff, outcome: final.write.filesWritten.length > 0 ? "written" : merged.outcome } : merged;
  const outcome: DocumentOutcome =
    final.outcome === "succeeded"
      ? dryRun
        ? "dry-run"
        : write.filesWritten.length > 0
          ? "written"
          : "unchanged"
      : final.outcome === "declined"
        ? offline
          ? "offline"
          : "declined"
        : final.outcome === "cancelled" || final.outcome === "not-analyzed"
          ? final.outcome
          : "failed";
  // Documents the run never got to read as the record has them.
  const documents = results.map((r) => (r.state === "pending" || r.state === "running" ? { ...r, state: final.documents.find((d) => d.path === (r.path ?? r.key))?.state ?? r.state } : r));
  return {
    command: "document",
    ok: outcome === "written" || outcome === "unchanged" || outcome === "dry-run" || outcome === "offline",
    outcome,
    reason: final.outcomeReason ?? reason,
    runId: final.id,
    revision: final.revision,
    provider: final.provider ?? model.provider,
    model: final.model ?? model.model,
    usage: final.usage,
    notices: model.notices,
    plan,
    preview: final.preview,
    documents,
    closing: final.closing ?? null,
    audit: final.audit ?? null,
    write,
    notAnalyzed: final.notAnalyzed,
    coverage: final.coverage ?? null,
    errors: final.errors,
    worthConfirming: dryRun ? [] : await worthConfirming(project, documents, closing ? final : null),
  };
}

/** The README at the top of the project, read as every source is: after the exclusions, as committed, redacted and within the size limits. */
async function readmeOf(source: { readonly projectRoot: string; readonly specRoot: string; readonly exclude: readonly string[] }, revision: string, budget: number, model: Model, run: Run): Promise<OutboundItem | null> {
  const path = (await surveyFiles(source, [])).files.find((f) => README.test(f));
  if (path === undefined) return null;
  const file = (await readSources(source, revision, [path], model.redactor)).get(path)!;
  if (!file.ok) {
    run.notAnalyzed(path, `not read for the product document: ${explainUnreadable(file.reason)}`);
    return null;
  }
  const parts = batchFiles([file.item], budget).flat();
  if (parts.length > 1) run.notAnalyzed(path, `for the product document only lines ${parts[0]!.lines![0]} to ${parts[0]!.lines![1]} are read, because it is too large`);
  return parts[0] ?? null;
}

export function evidenceOf(evidence: EvidenceMap, id: string): EvidenceFile | null {
  const parsed = evidence.get(id);
  return parsed?.ok ? parsed.file : null;
}

/** What the evidence file records for a rule this run adds (DOC-07). The write path adds the digest of the text. */
function evidenceFor(rule: VerifiedRule, commit: string, time: string, model: string): EvidenceDraft {
  return {
    origin: "document",
    commit,
    time,
    model,
    sources: rule.sources,
    tests: rule.tests,
    ...(rule.confirm_hint === null ? {} : { confirm_hint: rule.confirm_hint }),
  };
}

/** The part of `status`'s list that is about this run's documents, in its order (NEW-06). */
async function worthConfirming(project: Project, documents: readonly DocumentResult[], record: RunRecord | null): Promise<ConfirmCandidate[]> {
  // An audit may have moved this run's rules to other documents.
  const ids = new Set([...documents.flatMap((d) => (d.id === null ? [] : [d.id])), ...(record?.touched ?? []).flatMap((t) => parseAddress(t.address)?.documentId ?? [])]);
  if (ids.size === 0) return [];
  try {
    return (await loadReview(project)).worthConfirming.filter((c) => ids.has(c.documentId));
  } catch {
    // The run is done and recorded; `status` will say what is wrong with the specs.
    return [];
  }
}
