import { stat } from "node:fs/promises";
import { join } from "node:path";
import { formatAddress, loadSpecSet, parseAddress } from "../documents/index.ts";
import { loadEvidence, readInside } from "../evidence/index.ts";
import type { EvidenceMap } from "../evidence/index.ts";
import { fileStates, notIgnored, openRepository } from "../git/index.ts";
import { isExcluded, relativePathProblem } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { addressedRules } from "../review/model.ts";
import { sessionReader } from "../sessions/index.ts";
import { buildRequirements, toRequirement } from "./model.ts";
import type { CoveredPath, Requirement, RequirementsFilter, RequirementsModel } from "./model.ts";
import type { SourceReader, SourceText } from "./status.ts";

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
}

/** The requirement at an address; null when there is no such rule in force. */
export async function loadRequirement(project: Project, address: string): Promise<RequirementDetail | null> {
  const parsed = parseAddress(address);
  if (!parsed || parsed.localId === null) return null;
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const item = addressedRules(set, evidence).find((r) => formatAddress(r.documentId, r.ruleId) === formatAddress(parsed.documentId, parsed.localId!));
  if (!item) return null;
  const was = item.entry?.replaces;
  const cited = [...(item.entry?.sources ?? []), ...(item.entry?.tests ?? []), ...(was?.sources ?? []), ...(was?.tests ?? [])].map((r) => r.path);
  const requirement = toRequirement(item, await readWorkingTree(project, cited), sessionReader(project));
  const codePaths = [...new Set(requirement.code.map((c) => c.path))];
  let codeState: RequirementDetail["codeState"] = null;
  if (codePaths.length > 0) {
    const repository = await openRepository(project.projectRoot);
    if (repository === null) codeState = "unknown";
    else codeState = [...(await fileStates(repository, codePaths)).values()].every((s) => s === "clean") ? "committed" : "working-tree";
  }
  const dispute = requirement.label === "disputed" ? item.entry?.dispute : undefined;
  return { ...requirement, codeState, dispute: dispute ? { status: dispute.status, commit: dispute.commit, after: dispute.after } : null };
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
