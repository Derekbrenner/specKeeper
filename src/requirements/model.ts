/**
 * The requirements model: every rule in force with its trust label, its
 * implementation status, where it came from and the code and tests it cites.
 * It stands beside the review model (`status --json`), which it does not
 * change. Pure: `loadRequirements` gathers the input.
 */
import { examplesFor, formatAddress, tagsFor } from "../documents/index.ts";
import type { SpecDocument, SpecSet, Tags } from "../documents/index.ts";
import type { Entry, EvidenceMap, Implementation, RuleEvidence } from "../evidence/index.ts";
import { globReachesInto, isExcluded, matchesAnyGlob } from "../project/index.ts";
import type { Project, TagDimension } from "../project/index.ts";
import { addressedRules } from "../review/model.ts";
import type { AddressedRule } from "../review/model.ts";
import { uncheckedSession } from "../sessions/index.ts";
import type { CitedSession, SessionReader } from "../sessions/index.ts";
import { STATUS_TAGS, ruleStatus } from "./status.ts";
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
}

/** A path asked about, relative to the project root; empty for the root itself. */
export interface CoveredPath {
  readonly path: string;
  /** Asks about everything below it. */
  readonly tree: boolean;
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
export function documentCovers(document: SpecDocument, { path, tree }: CoveredPath): boolean {
  if (path === "" || document.path === path || (tree && document.path.startsWith(`${path}/`))) return true;
  const globs = document.meta?.paths ?? [];
  return matchesAnyGlob(globs, path) || (tree && globs.some((g) => globReachesInto(g, path)));
}

const folded = (s: string): string => s.normalize("NFC").toLowerCase();

export function toRequirement(item: AddressedRule, readSource: SourceReader | null, readSession: SessionReader = uncheckedSession): Requirement {
  const { document, documentId, ruleId, rule, entry } = item;
  const report = ruleStatus(entry, readSource);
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
  };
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

  const rules = addressedRules(set, evidence);
  const all = rules.map((item) => toRequirement(item, input.readSource, input.readSession));
  const requirements = all.filter((r, i) => {
    const { document } = rules[i]!;
    if (!any(filter.status, r.status) || !any(filter.label, r.label) || !any(filter.origin, r.origin) || !any(filter.document, r.documentId)) return false;
    if (filter.paths !== undefined && filter.paths.length > 0 && !paths.some((p) => documentCovers(document, p))) return false;
    if (!matchesTags(r.tags, filter.tags ?? [])) return false;
    if (words.length === 0) return true;
    const haystack = folded([r.address, document.meta!.title, r.text, ...r.examples].join("\n"));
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
    notes,
  };
}
