/**
 * The rules an agent should read before touching some code (NEW-09, READ-01).
 * Intent and behavior are kept apart: a confirmed rule is what somebody
 * decided, an observed one is what the code did at a commit, and a test is
 * named without a word on whether it passes (REV-05). Calls no model.
 */
import { realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { loadSpecSet, tagsFor } from "../documents/index.ts";
import type { SpecDocument, SpecSet, Tags } from "../documents/index.ts";
import { loadEvidence } from "../evidence/index.ts";
import type { EvidenceMap, SourceReference, TestReference } from "../evidence/index.ts";
import { globReachesInto, isExcluded, matchesAnyGlob } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { requirementOrigin } from "../requirements/model.ts";
import type { RequirementOrigin } from "../requirements/model.ts";
import { evidenceInForce, ruleStatus } from "../requirements/status.ts";
import type { RequirementStatus, SourceReader } from "../requirements/status.ts";
import { readWorkingTree } from "../requirements/load.ts";
import { sessionReader, uncheckedSession } from "../sessions/index.ts";
import type { CitedSession, SessionReader } from "../sessions/index.ts";
import { addressedRules, reviewRule } from "../review/index.ts";

/** A path asked about, relative to the project root; empty for the root itself. */
export interface PathInput {
  readonly path: string;
  /** Asks about everything below it: a directory, or a path that does not exist and could be one. */
  readonly tree: boolean;
}

export interface ContextRequest {
  readonly paths: readonly PathInput[];
  /** Words that must all occur in a rule, its examples, its address or its document's title. Null for none. */
  readonly text: string | null;
}

/**
 * - `intent`: confirmed. A person decided this.
 * - `behavior`: observed. The code did this at `commit`. Nobody decided on it.
 * - `disputed`: a person decided this and the code does otherwise.
 */
export type RuleStanding = "intent" | "behavior" | "disputed";

export interface ContextRule {
  readonly address: string;
  readonly path: string;
  readonly line: number;
  readonly label: "confirmed" | "observed" | "disputed";
  readonly standing: RuleStanding;
  readonly text: string;
  readonly examples: readonly string[];
  /** Where the behavior was read from: a commit ID, "unknown", or null when no evidence is recorded. */
  readonly commit: string | null;
  /** True for an observed rule a person has reworded since. */
  readonly handEdited: boolean;
  readonly sources: readonly SourceReference[];
  /** Tests said to cover the rule. Not run, and no claim that they pass. */
  readonly tests: readonly TestReference[];
  /** For a disputed rule with a recorded cause: what the code does instead, and since when. */
  readonly dispute: { readonly status: "open" | "regression"; readonly commit: string; readonly after: string } | null;
  /**
   * How far the code is known to carry the rule out: `unimplemented`,
   * `implemented`, `verified` (a named test exists; never that it passes) or
   * `stale`. A second axis beside `label`, and an open set of tags.
   */
  readonly status: RequirementStatus;
  /** Where the rule came from: `hand`, `document`, `sync`, `session`, `agent` or `import`. */
  readonly origin: RequirementOrigin;
  /** Planning tags by dimension, those of the document included. */
  readonly tags: Tags;
  /** Coding sessions cited for the rule, by event and byte offsets, and whether their text is on this machine. Never the text. */
  readonly sessions: readonly CitedSession[];
}

export interface ContextReport {
  readonly command: "context";
  readonly ok: true;
  /** How the arguments were read. */
  readonly request: ContextRequest;
  readonly documents: readonly { readonly id: string; readonly title: string; readonly path: string; readonly rules: readonly ContextRule[] }[];
  /** Paths no document covers, excluded paths and files that could not be read. */
  readonly notes: readonly string[];
}

/** Whether a document speaks about a path: through its `paths` globs, or because it is that spec file. */
function covers(document: SpecDocument, { path, tree }: PathInput): boolean {
  if (path === "" || document.path === path || (tree && document.path.startsWith(`${path}/`))) return true;
  const globs = document.meta?.paths ?? [];
  return matchesAnyGlob(globs, path) || (tree && globs.some((g) => globReachesInto(g, path)));
}

const folded = (s: string): string => s.normalize("NFC").toLowerCase();

/** Picks the rules. Pure. `readSource` gives cited files as they are now; without it status is the record alone. */
export function selectContext(
  project: Pick<Project, "exclude">,
  set: SpecSet,
  evidence: EvidenceMap,
  request: ContextRequest,
  readSource: SourceReader | null = null,
  readSession: SessionReader = uncheckedSession,
): ContextReport {
  const notes: string[] = [];
  const paths = request.paths.filter((p) => {
    // A directory is excluded when anything in it would be.
    const excluded = p.path !== "" && (isExcluded(project, p.path) || (p.tree && isExcluded(project, `${p.path}/_`)));
    if (excluded) notes.push(`${p.path} is excluded in project.toml`);
    else if (!set.documents.some((d) => covers(d, p))) notes.push(`no document covers ${p.path}`);
    return !excluded;
  });
  const words = folded(request.text ?? "").split(/\s+/).filter((w) => w !== "");

  const documents = new Map<string, { id: string; title: string; path: string; rules: ContextRule[] }>();
  for (const item of addressedRules(set, evidence)) {
    const { document, documentId, entry } = item;
    const rule = reviewRule(item);
    const title = document.meta!.title;
    const matches = (): boolean => {
      const all = folded([rule.address, title, rule.text, ...rule.examples].join("\n"));
      return words.length > 0 && words.every((w) => all.includes(w));
    };
    if (!paths.some((p) => covers(document, p)) && !matches()) continue;
    const into = documents.get(documentId) ?? { id: documentId, title, path: document.path, rules: [] };
    documents.set(documentId, into);
    const dispute = rule.label === "disputed" ? entry?.dispute : undefined;
    into.rules.push({
      address: rule.address,
      path: rule.path,
      line: rule.line,
      label: rule.label,
      standing: rule.label === "confirmed" ? "intent" : rule.label === "observed" ? "behavior" : "disputed",
      text: rule.text,
      examples: rule.examples,
      commit: rule.evidence?.commit ?? null,
      handEdited: rule.provenance === "hand-edited",
      sources: rule.evidence?.sources ?? [],
      tests: rule.evidence?.tests ?? [],
      dispute: dispute ? { status: dispute.status, commit: dispute.commit, after: dispute.after } : null,
      status: ruleStatus(evidenceInForce(item.rule, entry), readSource).status,
      origin: requirementOrigin(entry),
      tags: tagsFor(document, item.ruleId),
      sessions: (entry?.sessions ?? []).map(readSession),
    });
  }

  const unread = new Set(set.diagnostics.filter((d) => d.severity === "error" && d.blocksWrites).map((d) => d.path));
  for (const path of unread) notes.push(`${path} has errors and may be missing rules here; run \`speckeeper check\``);
  for (const [id, parsed] of evidence) if (!parsed.ok) notes.push(`the evidence of ${id} cannot be read; run \`speckeeper check\``);
  return { command: "context", ok: true, request, documents: [...documents.values()], notes };
}

/** A path outside the project, which no document can cover. */
export class OutsideProjectError extends Error {}

/**
 * Reads command-line arguments as paths and words. An argument is a path when
 * it names something on disk, relative to `cwd`, or has a slash and no space.
 * All the others together are one query.
 */
export async function parseContextRequest(project: Pick<Project, "projectRoot">, cwd: string, args: readonly string[]): Promise<ContextRequest> {
  const paths: PathInput[] = [];
  const words: string[] = [];
  for (const arg of args) {
    if (arg.trim() === "") continue;
    const at = resolve(cwd, arg);
    const found = await stat(at).catch(() => null);
    if (!found && (!arg.includes("/") || /\s/.test(arg))) {
      words.push(arg.trim());
      continue;
    }
    const inside = below(project.projectRoot, at);
    if (inside === null) throw new OutsideProjectError(`${arg} is outside the project ${project.projectRoot}`);
    paths.push({ path: inside, tree: found === null || found.isDirectory() });
  }
  return { paths, text: words.length > 0 ? words.join(" ") : null };
}

function below(root: string, at: string): string | null {
  const from = (a: string, b: string): string | null => {
    const path = relative(a, b);
    return isAbsolute(path) || path.split(sep)[0] === ".." ? null : path.split(sep).join("/");
  };
  const direct = from(root, at);
  if (direct !== null) return direct;
  try {
    // The same folder by another name, as /tmp and /private/tmp are.
    return from(realpathSync(root), realpathSync(at));
  } catch {
    return null;
  }
}

export async function loadContext(project: Project, request: ContextRequest): Promise<ContextReport> {
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  // Only the files the chosen rules cite are read, to see whether their citations still hold.
  const sessions = sessionReader(project);
  const chosen = selectContext(project, set, evidence, request, null, sessions);
  const cited = chosen.documents.flatMap((d) => d.rules.flatMap((r) => [...r.sources.map((s) => s.path), ...r.tests.map((t) => t.path)]));
  return cited.length === 0 ? chosen : selectContext(project, set, evidence, request, await readWorkingTree(project, cited), sessions);
}
