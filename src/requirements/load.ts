import { stat } from "node:fs/promises";
import { join } from "node:path";
import { formatAddress, loadSpecSet, resolveRule } from "../documents/index.ts";
import { loadEvidence, readInside, sourceLines } from "../evidence/index.ts";
import type { EvidenceMap } from "../evidence/index.ts";
import { UNKNOWN_REVISION, fileStates, matchedByIgnore, notIgnored, openRepository, readBlobs, resolveCommit, workingTreeDiff } from "../git/index.ts";
import type { GitRepository } from "../git/index.ts";
import { isExcluded, relativePathProblem } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { createRedactor } from "../redact/index.ts";
import { addressedRules } from "../review/model.ts";
import { sessionReader } from "../sessions/index.ts";
import { buildRequirements, toRequirement } from "./model.ts";
import type { CoveredPath, Requirement, RequirementsFilter, RequirementsModel } from "./model.ts";
import { locateQuote } from "./status.ts";
import type { CitedCode, SourceReader, SourceText } from "./status.ts";

/** A cited file larger than this is not read; its citations then count as the record has them. */
const MAX_CITED_BYTES = 4 * 1024 * 1024;

type ReadableProject = Pick<Project, "projectRoot" | "exclude">;

/**
 * Reads the present text of files, from the working tree, each once. A file
 * project.toml excludes or Git ignores is not opened (PRV-01), and neither is
 * one reached through a link that leaves the project. One `git` process for
 * all of them; none when there is nothing to read.
 */
export async function readWorkingTree(project: ReadableProject, paths: readonly string[]): Promise<SourceReader> {
  const texts = new Map<string, SourceText>();
  const wanted = [...new Set(paths)];
  const allowed = new Set(wanted.filter((p) => relativePathProblem(p) === null && !isExcluded(project, p)));
  const repository = allowed.size > 0 ? await openRepository(project.projectRoot) : null;
  const visible = repository ? await notIgnored(repository, [...allowed]) : allowed;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(16, wanted.length) }, async () => {
      while (next < wanted.length) {
        const path = wanted[next++]!;
        if (!allowed.has(path)) texts.set(path, { ok: false, reason: relativePathProblem(path) === null ? "excluded" : "missing" });
        else if (!visible.has(path) && (await exists(project.projectRoot, path))) texts.set(path, { ok: false, reason: "excluded" });
        else {
          const bytes = await readInside(project.projectRoot, path);
          if (bytes === null) texts.set(path, { ok: false, reason: "missing" });
          else if (bytes.length > MAX_CITED_BYTES) texts.set(path, { ok: false, reason: "excluded" });
          else texts.set(path, { ok: true, text: bytes.toString("utf8") });
        }
      }
    }),
  );
  return (path) => texts.get(path) ?? { ok: false, reason: "missing" };
}

async function exists(root: string, path: string): Promise<boolean> {
  return (await stat(join(root, path)).catch(() => null)) !== null;
}

/** Every path the evidence of these documents cites, as code or as a test. */
export function citedPaths(evidence: EvidenceMap): string[] {
  const paths = new Set<string>();
  for (const parsed of evidence.values()) {
    if (!parsed.ok) continue;
    for (const entry of Object.values(parsed.file.rules)) {
      for (const s of [...entry.sources, ...(entry.replaces?.sources ?? [])]) paths.add(s.path);
      for (const t of [...entry.tests, ...(entry.replaces?.tests ?? [])]) paths.add(t.path);
    }
    for (const r of parsed.file.removed ?? []) {
      for (const s of r.sources) paths.add(s.path);
      for (const t of r.tests) paths.add(t.path);
    }
  }
  return [...paths];
}

export interface LoadRequirementsOptions {
  readonly filter?: RequirementsFilter | undefined;
  /**
   * Compare every citation with the working tree, so that `stale` and moved
   * citations show. Default true. It reads each cited file once and runs one
   * `git` process; false reads the spec and its evidence only.
   */
  readonly check?: boolean | undefined;
}

/**
 * The project's requirements with their status as of the working tree. Only
 * reads, and calls no model.
 */
export async function loadRequirements(project: Project, options: LoadRequirementsOptions = {}): Promise<RequirementsModel> {
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const readSource = options.check === false ? null : await readWorkingTree(project, citedPaths(evidence));
  return buildRequirements({ projectId: project.id, exclude: project.exclude, tagDimensions: project.tagDimensions, set, evidence, readSource, readSession: options.check === false ? undefined : sessionReader(project), filter: options.filter });
}

/** What became of a quote that is no longer in its file (CITE-04). */
export interface LostQuote {
  /** The place cited, as `src/a.ts:20-21`. */
  readonly cited: string;
  /** The change that removed it, between the commit it was recorded at and the working tree; null when it cannot be shown. */
  readonly change: {
    readonly commit: string;
    /** The first line shown of `removed`, at that commit. */
    readonly line: number;
    readonly removed: readonly string[];
    readonly added: readonly string[];
    /** True when the change is larger than what is shown. */
    readonly cut: boolean;
  } | null;
  /** Why there is no change to show, or that the whole file is gone; null otherwise. */
  readonly note: string | null;
}

/** One requirement in full, with what only a look at Git can say. */
export interface RequirementDetail extends Requirement {
  /**
   * Whether the cited code is committed now: `committed` when every cited
   * file is tracked and unchanged against HEAD, `working-tree` when one is
   * not, `unknown` without Git. Null when no code is cited.
   */
  readonly codeState: "committed" | "working-tree" | "unknown" | null;
  /** For a disputed rule with a recorded cause: what the code does instead. */
  readonly dispute: { readonly status: "open" | "regression"; readonly commit: string; readonly after: string } | null;
  /** For each cited quote that is gone, the change that removed it. Empty while every quote is there. */
  readonly lost: readonly LostQuote[];
}

/** The requirement that was named, by its address or its ID alone; null when there is no such rule in force, or several. */
export async function loadRequirement(project: Project, given: string): Promise<RequirementDetail | null> {
  const found = await findRequirement(project, given);
  return found.ok ? found.requirement : null;
}

/** As `loadRequirement`, with the sentence on an address that was taken instead of the one given, or why there is none (ADDR-01 to ADDR-03). */
export async function findRequirement(project: Project, given: string): Promise<{ readonly ok: true; readonly requirement: RequirementDetail; readonly taken: string | null } | { readonly ok: false; readonly message: string; readonly candidates: readonly string[] }> {
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const found = resolveRule(set, given);
  const item = found.ok ? addressedRules(set, evidence).find((r) => formatAddress(r.documentId, r.ruleId) === found.address) : undefined;
  if (!found.ok || !item) return { ok: false, message: found.ok || found.candidates.length === 0 ? `no rule in force has the address ${JSON.stringify(given)}` : found.message, candidates: found.ok ? [] : found.candidates };
  const was = item.entry?.replaces;
  const cited = [...(item.entry?.sources ?? []), ...(item.entry?.tests ?? []), ...(was?.sources ?? []), ...(was?.tests ?? [])].map((r) => r.path);
  const requirement = toRequirement(item, await readWorkingTree(project, cited), sessionReader(project));
  const codePaths = [...new Set(requirement.code.map((c) => c.path))];
  let codeState: RequirementDetail["codeState"] = null;
  let lost: LostQuote[] = [];
  if (codePaths.length > 0) {
    const repository = await openRepository(project.projectRoot);
    lost = await lostQuotes(project, repository, requirement.commit, requirement.code.filter((c) => c.state === "missing"));
    if (repository === null) codeState = "unknown";
    else codeState = [...(await fileStates(repository, codePaths)).values()].every((s) => s === "clean") ? "committed" : "working-tree";
  }
  const dispute = requirement.label === "disputed" ? item.entry?.dispute : undefined;
  return { ok: true, requirement: { ...requirement, codeState, dispute: dispute ? { status: dispute.status, commit: dispute.commit, after: dispute.after } : null, lost }, taken: found.taken };
}

/** Lines shown of either side of a change, and characters of each: enough to read it, not the file. */
const MAX_SHOWN_LINES = 20;
const MAX_SHOWN_CHARS = 400;

/** CITE-04: for each quote that is gone, the lines that held it and what took their place. Files that may not be read are not looked at in Git either (PRV-01). */
async function lostQuotes(project: Pick<Project, "projectRoot" | "exclude" | "redact">, repository: GitRepository | null, recorded: string | null, gone: readonly CitedCode[]): Promise<LostQuote[]> {
  if (gone.length === 0) return [];
  const without = (c: CitedCode, note: string): LostQuote => ({ cited: `${c.path}:${c.lines[0]}-${c.lines[1]}`, change: null, note });
  if (repository === null) return gone.map((c) => without(c, "the project is not in a Git repository, so the change that removed the quote is not known"));
  if (recorded === null || recorded === UNKNOWN_REVISION) return gone.map((c) => without(c, "the code was cited before it was committed, so the change that removed the quote is not known"));
  const commit = await resolveCommit(repository, recorded);
  if (commit === null) return gone.map((c) => without(c, `the commit it was cited at, ${recorded.slice(0, 12)}, is not in this repository`));
  const open = gone.map((c) => c.path).filter((p) => relativePathProblem(p) === null && !isExcluded(project, p) && !/[\r\n]/.test(p));
  const ignored = await matchedByIgnore(repository, open);
  const redactor = createRedactor(project.redact);
  return Promise.all(gone.map(async (c): Promise<LostQuote> => {
    if (!open.includes(c.path) || ignored.has(c.path)) return without(c, `${c.path} is excluded or ignored by Git, so its history was not read`);
    const [blob] = await readBlobs(repository, [{ commit, path: c.path }]);
    const text = blob?.toString("utf8") ?? null;
    if (text === null) return without(c, `${c.path} is not in the commit it was cited at, ${commit.slice(0, 12)}`);
    const cited = sourceLines(text, c.lines);
    const inside = cited === null || c.quote === null ? null : locateQuote(cited, c.quote);
    const held = c.quote === null ? (cited === null ? null : c.lines) : inside !== null ? [inside[0] + c.lines[0] - 1, inside[1] + c.lines[0] - 1] as const : locateQuote(text, c.quote);
    if (held === null) return without(c, `${c.path} does not hold the quote at the commit it was cited at, ${commit.slice(0, 12)}`);
    const change = changeOf(await workingTreeDiff(repository, commit, c.path), held);
    if (change === null) return without(c, `Git shows no change to these lines since ${commit.slice(0, 12)}`);
    const shown = (lines: readonly string[]): string[] => lines.map((l) => redactor.text(l)).map((l) => (l.length > MAX_SHOWN_CHARS ? `${l.slice(0, MAX_SHOWN_CHARS)}…` : l));
    const there = (await stat(join(project.projectRoot, c.path)).catch(() => null)) !== null;
    return { cited: `${c.path}:${c.lines[0]}-${c.lines[1]}`, change: { commit, ...change, removed: shown(change.removed), added: shown(change.added) }, note: there ? null : `${c.path} is gone` };
  }));
}

/** The hunks of a diff without context that touch these lines of the old file, as one change. Of a long one, what is around the lines. */
function changeOf(diff: string, [from, to]: readonly [number, number]): { line: number; removed: string[]; added: string[]; cut: boolean } | null {
  const removed: { n: number; text: string }[] = [];
  const added: string[] = [];
  let wanted = false;
  let n = 0;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line);
    if (hunk) {
      n = Number(hunk[1]);
      const count = Number(hunk[2] ?? 1);
      // Lines only added go after line n: they part a quote of several lines when they fall inside it.
      wanted = count === 0 ? n >= from && n < to : n <= to && n + count - 1 >= from;
    } else if (wanted && line.startsWith("-")) removed.push({ n: n++, text: line.slice(1) });
    else if (wanted && line.startsWith("+")) added.push(line.slice(1));
  }
  if (removed.length + added.length === 0) return null;
  const near = Math.max(0, removed.findIndex((r) => r.n >= from));
  const start = removed.length <= MAX_SHOWN_LINES ? 0 : Math.min(Math.max(0, near - 3), removed.length - MAX_SHOWN_LINES);
  const kept = removed.slice(start, start + MAX_SHOWN_LINES);
  return { line: kept[0]?.n ?? from, removed: kept.map((r) => r.text), added: added.slice(0, MAX_SHOWN_LINES), cut: kept.length < removed.length || added.length > MAX_SHOWN_LINES };
}

/** Paths given as text, relative to the project root, as the filter takes them. Throws for one that is not inside the project. */
export async function coveredPaths(project: Pick<Project, "projectRoot">, paths: readonly string[]): Promise<CoveredPath[]> {
  const out: CoveredPath[] = [];
  for (const given of paths) {
    const path = given.replace(/^\.\//, "").replace(/\/+$/, "");
    if (path === "" || path === ".") {
      out.push({ path: "", tree: true });
      continue;
    }
    const problem = relativePathProblem(path);
    if (problem) throw new Error(`the path ${JSON.stringify(given)} ${problem}`);
    const found = await stat(join(project.projectRoot, path)).catch(() => null);
    out.push({ path, tree: found === null || found.isDirectory(), ...(found === null ? { missing: true } : {}) });
  }
  return out;
}
