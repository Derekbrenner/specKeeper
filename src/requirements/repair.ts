/**
 * Citation repair (CITE-01 to CITE-03): a citation follows code that only
 * moved. Everything is worked out from the files and Git, never by a model:
 *
 * - a quote that is elsewhere in its file gets the lines it is at now;
 * - a quote that is gone from its file gets the one other file that holds it,
 *   among those Git reports as added, changed or renamed since the citation
 *   was recorded. With several holders nothing is guessed: they are named.
 *
 * Rules in force and the entries of the domain model are repaired alike. Only
 * evidence is written, in one run, and nothing when nothing moved. A file
 * project.toml excludes or Git ignores is never read (PRV-01), so a quote
 * that went into one stays stale.
 */
import { formatAddress, loadSpecSet } from "../documents/index.ts";
import { loadEvidence, sourceLines } from "../evidence/index.ts";
import type { DomainEvidence, SourceReference } from "../evidence/index.ts";
import { UNKNOWN_REVISION, changedSince, fileStates, headCommit, matchedByIgnore, openRepository, readBlobs, resolveCommit } from "../git/index.ts";
import type { GitRepository } from "../git/index.ts";
import { STATE_DIR, isExcluded, relativePathProblem } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import type { ActionOptions } from "../review/actions.ts";
import { addressedRules } from "../review/model.ts";
import { applyAsRun, withRun } from "../runs/index.ts";
import type { DocumentChange, EvidenceUpdate, WriteSummary } from "../write/index.ts";
import { findQuote } from "../model/verify.ts";
import { readWorkingTree } from "./load.ts";
import { checkCode, locateQuote } from "./status.ts";
import type { CitedCode, SourceReader } from "./status.ts";

export interface CitationRepair {
  /** The rule's address, or the domain entry as `app.domain concept laser`. */
  readonly address: string;
  /** The place before and after, as `src/a.ts:20-21`. */
  readonly from: string;
  readonly to: string;
}

/** A quote that is gone from its file and is in several others: it stays stale until someone cites one of them. */
export interface AmbiguousCitation {
  readonly address: string;
  readonly from: string;
  readonly files: readonly string[];
}

/** What a result carries of the repair made beside it (CITE-03). */
export interface CarriedRepairs {
  readonly repaired: readonly CitationRepair[];
  readonly ambiguous: readonly AmbiguousCitation[];
  /** Why citations that could be repaired were not; null when there is nothing to say. */
  readonly repairNote: string | null;
}

export interface RepairReport extends CarriedRepairs {
  /** Evidence files only; empty for a dry run. */
  readonly filesWritten: readonly string[];
}

export interface RepairOptions extends ActionOptions {
  /** What the run is recorded as. Default `repair`. */
  readonly command?: string | undefined;
}

export const NO_REPAIRS: RepairReport = { repaired: [], ambiguous: [], repairNote: null, filesWritten: [] };

const place = (s: { readonly path: string; readonly lines: readonly [number, number] }): string => `${s.path}:${s.lines[0]}-${s.lines[1]}`;
const sameSources = (a: readonly SourceReference[], b: readonly SourceReference[]): boolean => JSON.stringify(a) === JSON.stringify(b);
const flat = (text: string): string => text.split("\n").map((l) => l.trim()).join("\n");

/** One evidence entry that cites code: a rule's, or one of the domain model's. */
interface Citing {
  readonly path: string;
  readonly address: string;
  readonly commit: string;
  readonly sources: readonly SourceReference[];
  readonly at: { readonly rule: string } | { readonly kind: "concepts" | "transitions"; readonly slug: string };
}

interface Plan {
  readonly documents: readonly DocumentChange[];
  /** With the spec file whose evidence each belongs to. */
  readonly repaired: readonly (CitationRepair & { readonly path: string })[];
  readonly ambiguous: readonly AmbiguousCitation[];
}

/**
 * Rewrites every citation whose code only moved, as one run that writes
 * evidence and nothing else. With nothing to repair it writes nothing, takes
 * no lock and leaves no record. Throws `LockHeldError` when another command
 * is writing; `repairBeside` is for a caller that must go on regardless.
 */
export async function repairCitations(project: Project, options: RepairOptions = {}): Promise<RepairReport> {
  const command = options.command ?? "repair";
  const planned = await planRepairs(project);
  if (planned.repaired.length === 0) return { ...NO_REPAIRS, ambiguous: planned.ambiguous };
  const write = { actor: "person" as const, allowDirty: true, yes: options.yes === true, ...(options.confirm ? { confirm: options.confirm } : {}), ...(options.observe ? { observe: options.observe } : {}) };
  if (options.dryRun) return reportOf(planned, await applyAsRun(project, { documents: planned.documents }, { ...write, command, dryRun: true }));
  return withRun(project, { command, args: [...(command === "repair" ? [] : ["repair"]), ...new Set(planned.repaired.map((r) => r.address))], lock: options.lock, now: options.now }, async (run) => {
    // Once more under the lock: another command may have written since, and the domain's citations are replaced as a whole.
    const plan = await planRepairs(project);
    return reportOf(plan, await run.apply({ documents: plan.documents }, write));
  });
}

function reportOf(plan: Plan, summary: WriteSummary): RepairReport {
  const skipped = new Map(summary.filesSkipped.map((f) => [f.path, f.message]));
  const declined = summary.outcome === "declined";
  const notes = [...(declined ? ["the change was not confirmed: this folder is not in a Git repository, so it needs --yes"] : []), ...[...skipped].map(([path, message]) => `${path}: ${message}`)];
  return {
    repaired: declined ? [] : plan.repaired.filter((r) => !skipped.has(r.path)).map(({ address, from, to }) => ({ address, from, to })),
    ambiguous: plan.ambiguous,
    repairNote: notes.length === 0 ? null : `citations that moved were not repaired: ${notes.join("; ")}`,
    filesWritten: summary.outcome === "written" ? summary.filesWritten : [],
  };
}

/** `repairCitations` beside another action (CITE-03): whatever goes wrong is a note, never the action's failure. */
export async function repairBeside(project: Project, options: RepairOptions = {}): Promise<RepairReport> {
  try {
    return await repairCitations(project, options);
  } catch (e) {
    return { ...NO_REPAIRS, repairNote: `citations were not repaired: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** The lines a command prints about repairs; none when there is nothing to say. */
export function formatRepairs(carried: CarriedRepairs, dryRun = false): string[] {
  return [
    ...(carried.repaired.length > 0 ? [`${dryRun ? "Citations that would be repaired" : "Citations repaired"}, because the code only moved:`, ...carried.repaired.map((r) => `  ${r.address}: ${r.from} -> ${r.to}`)] : []),
    ...(carried.ambiguous.length > 0 ? ["Citations left stale, because several files hold the quote:", ...carried.ambiguous.map((a) => `  ${a.address}: ${a.from} is in ${a.files.join(", ")}`)] : []),
    ...(carried.repairNote === null ? [] : [`Note: ${carried.repairNote}.`]),
  ];
}

async function planRepairs(project: Project): Promise<Plan> {
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const entries: Citing[] = addressedRules(set, evidence).flatMap((r) => (r.entry === null ? [] : [{ path: r.document.path, address: formatAddress(r.documentId, r.ruleId), commit: r.entry.commit, sources: r.entry.sources, at: { rule: r.ruleId } }]));
  const domains = new Map<string, DomainEvidence>();
  for (const document of set.documents) {
    const parsed = document.id === null || set.byId.get(document.id)!.length > 1 ? undefined : evidence.get(document.id);
    if (!parsed?.ok || parsed.file.domain === undefined) continue;
    domains.set(document.path, parsed.file.domain);
    for (const [kind, name] of [["concepts", "concept"], ["transitions", "transition"]] as const) {
      for (const [slug, entry] of Object.entries(parsed.file.domain[kind])) entries.push({ path: document.path, address: `${document.id} ${name} ${slug}`, commit: entry.commit, sources: entry.sources, at: { kind, slug } });
    }
  }
  const citing = entries.filter((e) => e.sources.length > 0 && !set.readOnlyPaths.has(e.path));
  const readSource = await readWorkingTree(project, citing.flatMap((e) => e.sources.map((s) => s.path)));
  const checked = citing.map((entry) => ({ entry, code: entry.sources.map((s) => checkCode(s, readSource)) })).filter(({ code }) => code.some((c) => c.quote !== null && (c.state === "moved" || c.state === "missing")));
  if (checked.length === 0) return { documents: [], repaired: [], ambiguous: [] };

  const repository = await openRepository(project.projectRoot);
  const head = await headCommit(repository);
  const commits = new Map<string, string | null>();
  for (const commit of new Set(checked.map(({ entry }) => entry.commit))) commits.set(commit, repository === null || commit === UNKNOWN_REVISION ? null : await resolveCommit(repository, commit));

  // CITE-02: who holds a quote that is gone, among the files that changed since it was cited.
  const wherever = repository === null ? null : await changedFilesReader(project, repository, head, new Set(checked.filter(({ code }) => code.some((c) => c.state === "missing" && c.quote !== null)).map(({ entry }) => commits.get(entry.commit) ?? null)));
  const ambiguous: AmbiguousCitation[] = [];
  const moves: { entry: Citing; index: number; path: string; lines: readonly [number, number]; text: string }[] = [];
  for (const { entry, code } of checked) {
    for (const [index, c] of code.entries()) {
      if (c.quote === null) continue;
      if (c.state === "moved") {
        const file = readSource(c.path);
        if (file.ok) moves.push({ entry, index, path: c.path, lines: c.now!, text: file.text });
      } else if (c.state === "missing" && wherever !== null) {
        const holders = wherever(commits.get(entry.commit) ?? null, c);
        if (holders.length === 1) moves.push({ entry, index, ...holders[0]! });
        else if (holders.length > 1) ambiguous.push({ address: entry.address, from: place(c), files: holders.map((h) => h.path) });
      }
    }
  }
  if (moves.length === 0) return { documents: [], repaired: [], ambiguous };

  const before = await citedBefore(project, repository, head, moves.map(({ entry, index }) => ({ commit: commits.get(entry.commit) ?? null, source: entry.sources[index]! })));
  const repaired: (CitationRepair & { path: string })[] = [];
  const next = new Map<Citing, SourceReference[]>();
  moves.forEach(({ entry, index, path, lines, text }, i) => {
    const was = entry.sources[index]!;
    // The quote as the file has it: its lines may have been indented otherwise on the way.
    const quote = findQuote((sourceLines(text, lines) ?? "").replace(/\r\n?/g, "\n"), was.quote!) ?? was.quote!;
    const now: SourceReference = { path, lines: wholeBlock(was, before[i]!, text, lines), quote };
    const sources = next.get(entry) ?? [...entry.sources];
    sources[index] = now;
    next.set(entry, sources);
    repaired.push({ path: entry.path, address: entry.address, from: place(was), to: place(now) });
  });

  // The commit recorded is the one the lines are read at, as when code is cited.
  const states = repository === null || head === UNKNOWN_REVISION ? null : await fileStates(repository, [...new Set([...next.values()].flat().map((s) => s.path))]);
  const rules = new Map<string, Record<string, EvidenceUpdate>>();
  const models = new Map<string, DomainEvidence>();
  for (const [entry, all] of next) {
    const sources = all.filter((s, i) => all.findIndex((o) => JSON.stringify(o) === JSON.stringify(s)) === i);
    const left = checked.find((c) => c.entry === entry)!.code.some((c, i) => c.state === "missing" && sameSources([all[i]!], [entry.sources[i]!]));
    // While another of its quotes is gone, the commit it was recorded at is what that one is looked up by (CITE-02, CITE-04).
    const commit = left ? entry.commit : states !== null && sources.every((s) => states.get(s.path) === "clean") ? head : UNKNOWN_REVISION;
    const { at } = entry;
    if ("rule" in at) {
      const update: EvidenceUpdate = (current) => (current !== null && sameSources(current.sources, entry.sources) ? { ...current, commit, sources } : current);
      rules.set(entry.path, { ...rules.get(entry.path), [at.rule]: update });
    } else {
      const model = models.get(entry.path) ?? domains.get(entry.path)!;
      models.set(entry.path, { ...model, [at.kind]: { ...model[at.kind], [at.slug]: { ...model[at.kind][at.slug]!, commit, sources } } });
    }
  }
  const documents = [...new Set([...rules.keys(), ...models.keys()])].map((path): DocumentChange => ({ path, ...(rules.has(path) ? { evidence: rules.get(path)! } : {}), ...(models.has(path) ? { domain: models.get(path)! } : {}) }));
  return { documents, repaired, ambiguous };
}

type Holder = { readonly path: string; readonly lines: readonly [number, number]; readonly text: string };

/**
 * Reads the files that changed since each of these commits, once, and answers
 * which of them hold a quote. Null, a commit that is not known, counts from
 * HEAD. SpecKeeper's own state repeats every quote and a spec document may,
 * so neither is a place code moved to.
 */
async function changedFilesReader(project: Project, repository: GitRepository, head: string, since: ReadonlySet<string | null>): Promise<(commit: string | null, cited: CitedCode) => Holder[]> {
  const own = (path: string): boolean => [STATE_DIR, project.specRoot].some((root) => path.startsWith(`${root}/`));
  const changed = new Map<string | null, string[]>();
  for (const commit of since) changed.set(commit, (await changedSince(repository, commit ?? (head === UNKNOWN_REVISION ? null : head))).filter((p) => !own(p)));
  const paths = [...new Set([...changed.values()].flat())];
  // In parts: the paths are arguments of a command.
  const readers = new Map<string, SourceReader>();
  for (let i = 0; i < paths.length; i += 500) {
    const part = paths.slice(i, i + 500);
    const read = await readWorkingTree(project, part);
    for (const path of part) readers.set(path, read);
  }
  return (commit, cited) =>
    (changed.get(commit) ?? []).flatMap((path): Holder[] => {
      const file = path === cited.path ? null : readers.get(path)!(path);
      const lines = file?.ok && !file.text.includes("\0") ? locateQuote(file.text, cited.quote!) : null;
      return lines === null ? [] : [{ path, lines, text: (file as { text: string }).text }];
    });
}

/** The lines each citation was made for, from its commit or else HEAD; null where neither has the quote in them. */
async function citedBefore(project: Project, repository: GitRepository | null, head: string, cited: readonly { readonly commit: string | null; readonly source: SourceReference }[]): Promise<(string | null)[]> {
  if (repository === null) return cited.map(() => null);
  // A file that is gone was not looked at by the reader: what may be read of it is asked here (PRV-01).
  const open = [...new Set(cited.map((c) => c.source.path))].filter((p) => relativePathProblem(p) === null && !isExcluded(project, p) && !/[\r\n]/.test(p));
  const ignored = await matchedByIgnore(repository, open);
  const wanted = cited.flatMap(({ commit, source }, i) => (!open.includes(source.path) || ignored.has(source.path) ? [] : [...new Set([commit, head === UNKNOWN_REVISION ? null : head])].flatMap((c) => (c === null ? [] : [{ i, commit: c, path: source.path }]))));
  const blobs = await readBlobs(repository, wanted);
  const out: (string | null)[] = cited.map(() => null);
  wanted.forEach(({ i }, n) => {
    const blob = blobs[n];
    const { source } = cited[i]!;
    const lines = blob ? sourceLines(blob.toString("utf8"), source.lines) : null;
    if (out[i] === null && lines !== null && locateQuote(lines, source.quote!) !== null) out[i] = lines;
  });
  return out;
}

/** The lines to cite now: all that were cited when they moved together, otherwise those of the quote. */
function wholeBlock(was: SourceReference, before: string | null, text: string, quote: readonly [number, number]): [number, number] {
  const alone: [number, number] = [quote[0], quote[1]];
  const inside = before === null ? null : locateQuote(before, was.quote!);
  if (inside === null) return alone;
  const from = quote[0] - inside[0] + 1;
  const block: [number, number] = [from, from + was.lines[1] - was.lines[0]];
  const now = from < 1 ? null : sourceLines(text, block);
  return now !== null && flat(now.replace(/\r\n?/g, "\n")) === flat(before!.replace(/\r\n?/g, "\n")) ? block : alone;
}
