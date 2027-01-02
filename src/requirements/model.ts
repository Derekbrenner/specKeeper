/**
 * The requirements model: every rule in force with its trust label, its
 * implementation status, where it came from and the code and tests it cites.
 * It stands beside the review model (`status --json`), which it does not
 * change. Pure: `loadRequirements` gathers the input.
 */
import { examplesFor, formatAddress, tagsFor } from "../documents/index.ts";
import type { SpecDocument, SpecSet, Tags } from "../documents/index.ts";
import { evidencePath } from "../evidence/index.ts";
import type { Entry, EvidenceMap, Implementation, RuleEvidence } from "../evidence/index.ts";
import { globsCover, isExcluded } from "../project/index.ts";
import type { Project, TagDimension } from "../project/index.ts";
import { addressedRules } from "../review/model.ts";
import type { AddressedRule } from "../review/model.ts";
import { uncheckedSession } from "../sessions/index.ts";
import type { CitedSession, SessionReader } from "../sessions/index.ts";
import { STATUS_TAGS, checkCode, checkTest, evidenceInForce, ruleStatus, statusFilter } from "./status.ts";
import type { CitedCode, CitedTest, RequirementStatus, SourceReader } from "./status.ts";
import { dimensionsInUse, documentTags, matchesTags } from "./tags.ts";
import type { DimensionInUse, TagFilter } from "./tags.ts";

/**
 * Where a rule came from. The four origins an evidence file records, and two
 * read from its `entered` record: `agent` (added through an MCP tool at a
 * person's request) and `import` (copied from another project). An open set.
 */
export type RequirementOrigin = "hand" | "document" | "sync" | "session" | "agent" | "import" | (string & {});
export type RequirementLabel = "confirmed" | "observed" | "disputed";

/**
 * How a requirement that is not implemented yet came to be on the work list
 * (PLAN-04): `new`, no code was ever cited for it; `changed`, its wording
 * took the place of one that code was written for.
 */
export type RequirementChange = "new" | "changed";

/** The wording a rule's present wording replaced, and the code that wording cited: how the rule is implemented today (PLAN-01). */
export interface ReplacedWording {
  /** The address the old wording had: the rule's own when it was reworded in place, otherwise a superseded rule in History. */
  readonly address: string;
  /** Null when the old words are not known. */
  readonly text: string | null;
  readonly code: readonly CitedCode[];
  readonly tests: readonly CitedTest[];
  readonly time: string;
}

/** A rule a person removed while the code it cited is still there: code to remove (PLAN-03). */
export interface RemovedRequirement {
  /** The address the rule had. */
  readonly address: string;
  readonly documentId: string;
  readonly ruleId: string;
  /** The spec file it was in; the evidence file when the document is gone. */
  readonly path: string;
  /** Null when the words are not known. */
  readonly text: string | null;
  readonly tags: Tags;
  /** The code it cited, and whether each quote is still there. At least one is. */
  readonly code: readonly CitedCode[];
  readonly tests: readonly CitedTest[];
  /** When it was removed, and through what. */
  readonly removed: { readonly time: string; readonly via: "cli" | "agent"; readonly tool: string; readonly client?: string | undefined; readonly note?: string | undefined };
}

export interface Requirement {
  /** `combat.weapons#LASER-01` */
  readonly address: string;
  readonly documentId: string;
  readonly ruleId: string;
  /** The spec file, relative to the project root, and the rule's line in it. */
  readonly path: string;
  readonly line: number;
  /** The trust label, as written in the Markdown. */
  readonly label: RequirementLabel;
  /** The implementation status. See `STATUS_TAGS`; treat an unknown tag as a string to show. */
  readonly status: RequirementStatus;
  readonly text: string;
  readonly examples: readonly string[];
  /** Values by dimension, those the document gives all its rules included. Every list has at least one value. */
  readonly tags: Tags;
  readonly origin: RequirementOrigin;
  /** How it was added, when a tool added it for a person: the audit trail. Null otherwise. */
  readonly entered: Entry | null;
  readonly code: readonly CitedCode[];
  /** Tests named for the rule. `found` says the test exists, never that it passes (REV-05). */
  readonly tests: readonly CitedTest[];
  /** Who cited the code and whether it was committed then. Null when nobody marked it. */
  readonly implemented: Implementation | null;
  /** The commit the citations were read from; "unknown" for the working tree or no Git; null with no evidence. */
  readonly commit: string | null;
  /** Coding sessions cited for the rule, by event and byte offsets, and whether their text is on this machine. Never the text. */
  readonly sessions: readonly CitedSession[];
  /** Why the status is what it is, when that needs saying. */
  readonly notes: readonly string[];
  /** True when it is implemented on someone's word: marked without citing code, so nothing is compared with the code (MARK-02). `implemented` says who and when. */
  readonly marked: boolean;
  /** For an unimplemented rule: whether it is new or a changed one. Null for any other status. */
  readonly change: RequirementChange | null;
  /** What the present wording replaced, when a person reworded the rule. Kept after the new wording is implemented, as history. */
  readonly replaces: ReplacedWording | null;
}

/** A path asked about, relative to the project root; empty for the root itself. */
export interface CoveredPath {
  readonly path: string;
  /** Asks about everything below it. */
  readonly tree: boolean;
  /** Nothing is there: it could have been a file as well as a directory. */
  readonly missing?: boolean;
}

/** Each list keeps a requirement that matches any of its entries; the lists together must all match. */
export interface RequirementsFilter {
  readonly status?: readonly string[] | undefined;
  readonly label?: readonly string[] | undefined;
  readonly origin?: readonly string[] | undefined;
  /** Document IDs. */
  readonly document?: readonly string[] | undefined;
  /** Code or spec paths: keeps the rules of documents that cover one. */
  readonly paths?: readonly CoveredPath[] | undefined;
  /** One entry per dimension; every one must hold. See `tagFilters`. */
  readonly tags?: readonly TagFilter[] | undefined;
  /** Words that must all occur in the rule, its examples, its address or its document's title. */
  readonly text?: string | null | undefined;
}

export interface RequirementCounts {
  readonly total: number;
  /** By status tag; a tag with no rule is absent. */
  readonly status: Readonly<Record<string, number>>;
  readonly label: Readonly<Record<string, number>>;
  readonly origin: Readonly<Record<string, number>>;
}

export interface RequirementsModel {
  readonly projectId: string | null;
  /** True when cited files were read, so `stale` and moved citations are known. False: the record alone. */
  readonly checked: boolean;
  /** The tags a status can be today, with what each means. */
  readonly statuses: readonly { readonly tag: string; readonly meaning: string }[];
  /** Over every rule in force, whatever the filter. */
  readonly counts: RequirementCounts;
  /** Tag dimensions declared or in use, over every rule in force, whatever the filter. */
  readonly dimensions: readonly DimensionInUse[];
  /** How many matched the filter. */
  readonly matched: number;
  /** Those that matched, in path and file order. */
  readonly requirements: readonly Requirement[];
  /**
   * Removed rules whose cited code is still there, that match the filter:
   * code to remove. They are no rules in force, so they are in no count.
   * Left out by a filter on label or origin, and by one on status that does
   * not ask for `unimplemented`.
   */
  readonly toRemove: readonly RemovedRequirement[];
  /** Documents that could not be read in full, and paths no document covers. */
  readonly notes: readonly string[];
}

export interface RequirementsInput {
  readonly projectId: string | null;
  readonly exclude: Project["exclude"];
  /** The project's declared tag dimensions. */
  readonly tagDimensions?: readonly TagDimension[] | undefined;
  readonly set: SpecSet;
  readonly evidence: EvidenceMap;
  /** The present text of cited files. Null to work from the record alone. */
  readonly readSource: SourceReader | null;
  /** Looks up cited sessions; without it they are `unchecked`. */
  readonly readSession?: SessionReader | undefined;
  readonly filter?: RequirementsFilter | undefined;
}

export function requirementOrigin(entry: RuleEvidence | null): RequirementOrigin {
  if (entry === null) return "hand";
  const via = entry.entered?.via;
  return via === "agent" || via === "import" ? via : entry.origin;
}

/** Whether a document speaks about a path: through its `paths` globs, or because it is that spec file. */
export function documentCovers(document: SpecDocument, asked: CoveredPath): boolean {
  const { path, tree } = asked;
  if (path === "" || document.path === path || (tree && document.path.startsWith(`${path}/`))) return true;
  return globsCover(document.meta?.paths ?? [], asked);
}

const folded = (s: string): string => s.normalize("NFC").toLowerCase();

export function toRequirement(item: AddressedRule, readSource: SourceReader | null, readSession: SessionReader = uncheckedSession): Requirement {
  const { document, documentId, ruleId, rule } = item;
  const entry = evidenceInForce(rule, item.entry);
  const report = ruleStatus(entry, readSource);
  const was = entry?.replaces;
  const replaces: ReplacedWording | null = was
    ? { address: formatAddress(documentId, was.id), text: was.text, code: was.sources.map((s) => checkCode(s, readSource)), tests: was.tests.map((t) => checkTest(t, readSource)), time: was.time }
    : null;
  return {
    address: formatAddress(documentId, ruleId),
    documentId,
    ruleId,
    path: document.path,
    line: rule.line,
    label: rule.label as RequirementLabel,
    status: report.status,
    text: rule.text,
    examples: examplesFor(document, rule).map((e) => e.text),
    tags: tagsFor(document, ruleId),
    origin: requirementOrigin(entry),
    entered: entry?.entered ?? null,
    code: report.code,
    tests: report.tests,
    implemented: entry?.implemented ?? null,
    commit: entry?.commit ?? null,
    sessions: (entry?.sessions ?? []).map(readSession),
    notes: report.notes,
    // Only a rule that was built makes a changed one: a rule reworded before anything was cited or marked is still new.
    change: report.status === "unimplemented" ? (replaces !== null ? "changed" : "new") : null,
    marked: report.marked,
    replaces,
  };
}

/** Removed rules whose cited code is still there (PLAN-03). One whose quotes are all gone is done and is not listed. */
export function removedRequirements(set: SpecSet, evidence: EvidenceMap, readSource: SourceReader | null): RemovedRequirement[] {
  const out: RemovedRequirement[] = [];
  for (const [documentId, parsed] of evidence) {
    if (!parsed.ok) continue;
    for (const r of parsed.file.removed ?? []) {
      const code = r.sources.map((s) => checkCode(s, readSource));
      if (!code.some((c) => c.state === "found" || c.state === "moved" || c.state === "unchecked")) continue;
      const { time, via, tool, client, note } = r;
      out.push({
        address: formatAddress(documentId, r.id),
        documentId,
        ruleId: r.id,
        path: set.byId.get(documentId)?.[0]?.path ?? evidencePath(documentId),
        text: r.text,
        tags: r.tags ?? {},
        code,
        tests: r.tests.map((t) => checkTest(t, readSource)),
        removed: { time, via, tool, ...(client === undefined ? {} : { client }), ...(note === undefined ? {} : { note }) },
      });
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.ruleId < b.ruleId ? -1 : 1));
}

function tally(items: readonly Requirement[], key: (r: Requirement) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
}

/** Builds the requirements model. Pure. */
export function buildRequirements(input: RequirementsInput): RequirementsModel {
  const { set, evidence, filter = {} } = input;
  const notes: string[] = [];
  const paths = (filter.paths ?? []).filter((p) => {
    const excluded = p.path !== "" && (isExcluded(input, p.path) || (p.tree && isExcluded(input, `${p.path}/_`)));
    if (excluded) notes.push(`${p.path} is excluded in project.toml`);
    else if (!set.documents.some((d) => documentCovers(d, p))) notes.push(`no document covers ${p.path}`);
    return !excluded;
  });
  const words = folded(filter.text ?? "").split(/\s+/).filter((w) => w !== "");
  const any = (list: readonly string[] | undefined, value: string): boolean => list === undefined || list.length === 0 || list.includes(value);

  const statuses = filter.status?.map(statusFilter);

  const rules = addressedRules(set, evidence);
  const all = rules.map((item) => toRequirement(item, input.readSource, input.readSession));
  const requirements = all.filter((r, i) => {
    const { document } = rules[i]!;
    if (!any(statuses, r.status) || !any(filter.label, r.label) || !any(filter.origin, r.origin) || !any(filter.document, r.documentId)) return false;
    if (filter.paths !== undefined && filter.paths.length > 0 && !paths.some((p) => documentCovers(document, p))) return false;
    if (!matchesTags(r.tags, filter.tags ?? [])) return false;
    if (words.length === 0) return true;
    const haystack = folded([r.address, document.meta!.title, r.text, ...r.examples].join("\n"));
    return words.every((w) => haystack.includes(w));
  });

  const only = (list: readonly string[] | undefined): boolean => list === undefined || list.length === 0;
  const toRemove =
    !only(filter.label) || !only(filter.origin) || !any(statuses, "unimplemented")
      ? []
      : removedRequirements(set, evidence, input.readSource).filter((r) => {
          const document = set.byId.get(r.documentId)?.[0];
          if (!any(filter.document, r.documentId)) return false;
          if (filter.paths !== undefined && filter.paths.length > 0 && !(document !== undefined && paths.some((p) => documentCovers(document, p)))) return false;
          if (!matchesTags(r.tags, filter.tags ?? [])) return false;
          if (words.length === 0) return true;
          const haystack = folded([r.address, document?.meta?.title ?? "", r.text ?? ""].join("\n"));
          return words.every((w) => haystack.includes(w));
        });

  const unread = new Set(set.diagnostics.filter((d) => d.severity === "error" && d.blocksWrites).map((d) => d.path));
  for (const path of unread) notes.push(`${path} has errors and may be missing rules here; run \`speckeeper check\``);
  for (const [id, parsed] of evidence) if (!parsed.ok) notes.push(`the evidence of ${id} cannot be read, so its rules show as unimplemented; run \`speckeeper check\``);

  return {
    projectId: input.projectId,
    checked: input.readSource !== null,
    statuses: STATUS_TAGS,
    counts: { total: all.length, status: tally(all, (r) => r.status), label: tally(all, (r) => r.label), origin: tally(all, (r) => r.origin) },
    dimensions: dimensionsInUse(all, input.tagDimensions, documentTags(set)),
    matched: requirements.length,
    requirements,
    toRemove,
    notes,
  };
}
