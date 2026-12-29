/**
 * `speckeeper copy`: a project's requirements, carried into another folder
 * as a new tracked project. The decisions travel; what the source knew about
 * its own code does not.
 *
 * - Documents are copied byte for byte: IDs, examples, custom sections and
 *   History, so an archived ID is never used again. `paths` globs stay as hints.
 * - Every rule arrives confirmed. Choosing to carry an observed rule over is
 *   the decision. A disputed rule is held back and listed, unless the caller
 *   says which side to take.
 * - No evidence is copied, so every rule arrives unimplemented. Each gets a
 *   new entry saying that it was imported, from which project and commit, and
 *   the label it had there.
 * - Rejections, dismissals, run records, checkpoints and everything under
 *   `.speckeeper/local/` stay behind. Of a rejection only the ID arrives, as
 *   spent, so that it is never given to another rule (DOC-11).
 *
 * The source is only read. The destination is written through the run
 * lifecycle, so the copy is one run record there, and nothing is committed.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { activeRules, examplesFor, formatAddress, isBarePrefix, loadSpecSet } from "../documents/index.ts";
import type { SpecDocument, SpecLocation, SpecSet } from "../documents/index.ts";
import { digestText, loadEvidence, spentIds } from "../evidence/index.ts";
import type { Entry, RejectedRule } from "../evidence/index.ts";
import { headCommit, openRepository } from "../git/index.ts";
import { CONFIG_PATH, findConfiguredRoot, loadProject } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { initProject, projectIdFrom } from "../project/init.ts";
import type { ActionOptions } from "../review/actions.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { ChangeStep, DocumentChange, EvidenceDraft, EvidenceUpdate, WriteSummary } from "../write/index.ts";

/** What becomes of a disputed rule: held back, taken as written, or replaced by what the dispute proposes. */
export const DISPUTED_SIDES = ["hold", "as-written", "proposed"] as const;
export type DisputedSide = (typeof DISPUTED_SIDES)[number];

export interface CopyTarget {
  /** The destination folder, absolute or relative to `cwd`. Created when it does not exist. */
  readonly to: string;
  readonly cwd?: string | undefined;
  /** Default `hold`. */
  readonly disputed?: DisputedSide | undefined;
}

export interface CopiedDocument {
  readonly id: string | null;
  /** In the source and in the destination, each relative to its project root. */
  readonly from: string;
  readonly to: string;
  readonly state: "copied" | "skipped";
  /** Why it was skipped; null when it was copied. */
  readonly reason: string | null;
  /** Rules in force that arrived, as addresses. All confirmed and unimplemented. */
  readonly rules: readonly string[];
  /** Those of them that were observed in the source. */
  readonly wasObserved: readonly string[];
}

export interface HeldRule {
  readonly address: string;
  readonly text: string;
  readonly reason: string;
}

export interface CopyReport {
  readonly command: "copy";
  /** False when it was refused, a document was skipped or a file could not be written. */
  readonly ok: boolean;
  /** For a dry run `dry-run`: nothing was written anywhere. */
  readonly outcome: "copied" | "dry-run" | "nothing-to-copy" | "declined" | "refused";
  readonly message: string | null;
  readonly source: { readonly projectId: string; readonly commit: string };
  readonly destination: {
    readonly projectRoot: string;
    readonly projectId: string | null;
    readonly specRoot: string;
    /** True when `init` set the project up (or, in a dry run, would). */
    readonly initialized: boolean;
    /** Files `init` wrote: project.toml and .gitignore. */
    readonly initFiles: readonly string[];
  };
  readonly documents: readonly CopiedDocument[];
  /** Disputed rules that were left behind. */
  readonly held: readonly HeldRule[];
  /** Disputed rules taken as the dispute proposes: the old address and the replacement's. */
  readonly replaced: readonly { readonly from: string; readonly to: string }[];
  readonly write: WriteSummary;
}

const inside = (parent: string, child: string): boolean => {
  const path = relative(parent, child);
  return path === "" || (!isAbsolute(path) && path.split(sep)[0] !== "..");
};
const real = (path: string): string => {
  // The nearest folder that exists, resolved, with the rest appended.
  for (let at = path, rest = ""; ; ) {
    try {
      return join(realpathSync(at), rest);
    } catch {
      const parent = dirname(at);
      if (parent === at) return path;
      rest = join(basename(at), rest);
      at = parent;
    }
  }
};

interface Planned {
  readonly change: DocumentChange;
  readonly document: CopiedDocument;
  readonly held: HeldRule[];
}

/** One source document as a change to the destination; a string when it cannot be copied. */
function planCopy(doc: SpecDocument, set: SpecSet, target: string, side: DisputedSide, disputes: (id: string) => { text: string; example?: string | undefined } | null | undefined, entry: (label: "confirmed" | "observed" | "disputed") => EvidenceDraft, time: string, spent: readonly string[] = []): Planned | string {
  if (doc.id === null || doc.meta === null) return "the source document has no readable ID or front matter; run `speckeeper check` in the source";
  if ((set.byId.get(doc.id) ?? []).length > 1) return `several source files use the document ID ${doc.id}; run \`speckeeper check\` in the source`;
  if (!doc.writable || set.readOnlyPaths.has(doc.path)) return "the source document has errors; run `speckeeper check` in the source";
  const documentId = doc.id;
  const steps: ChangeStep[] = [];
  const evidence: Record<string, EvidenceUpdate> = {};
  const reject: RejectedRule[] = [];
  const held: HeldRule[] = [];
  const rules: string[] = [];
  const wasObserved: string[] = [];
  for (const rule of activeRules(doc)) {
    const id = rule.id;
    // A rule tagged with a bare prefix is hand-written and confirmed; it gets its number, and its evidence, from `check --fix`.
    if (id === null || isBarePrefix(id) || doc.rules.filter((r) => r.id === id).length > 1) continue;
    const address = formatAddress(documentId, id);
    const needsExample = doc.status === "accepted" && examplesFor(doc, rule).length === 0;
    if (rule.label === "confirmed") {
      evidence[id] = entry("confirmed");
      rules.push(address);
    } else if (rule.label === "observed") {
      if (needsExample) return `the document is accepted and observed rule [${id}] has no example, so it cannot arrive as confirmed; add an example in the source first`;
      steps.push({ operation: { op: "set-marker", id, label: "confirmed", expectLabel: "observed" }, evidence: entry("observed"), expectText: rule.text });
      rules.push(address);
      wasObserved.push(address);
    } else if (rule.label === "disputed") {
      const hold = (reason: string): void => {
        // Nothing of a held rule arrives, and its ID is spent so that it never names another rule here.
        steps.push({ operation: { op: "set-marker", id, label: "observed", expectLabel: "disputed" } }, { operation: { op: "remove", id, expectLabel: "observed" } });
        reject.push({ id, digest: digestText(`held back by copy: ${address}`), sources: [], reason: "held back by copy: disputed in the source project", time });
        held.push({ address, text: rule.text, reason });
      };
      const proposed = disputes(id);
      if (side === "hold") hold("it is disputed in the source; pass --disputed as-written or --disputed proposed to carry a side over");
      else if (side === "as-written") {
        if (needsExample) return `the document is accepted and disputed rule [${id}] has no example, so it cannot arrive as confirmed`;
        steps.push({ operation: { op: "set-marker", id, label: "confirmed", expectLabel: "disputed" }, evidence: entry("disputed"), expectText: rule.text });
        rules.push(address);
      } else if (proposed === undefined) hold("it is disputed in the source and nothing is recorded about what the code does instead");
      else if (proposed === null) {
        // The code dropped the behavior, and that side was taken: the rule arrives retired.
        steps.push({ operation: { op: "retire", id, expectLabel: "disputed" }, expectText: rule.text });
      } else {
        steps.push({
          operation: { op: "supersede", id, text: proposed.text, ...(proposed.example === undefined ? {} : { example: proposed.example }), expectLabel: "disputed" },
          evidence: entry("disputed"),
          expectText: rule.text,
        });
      }
    }
  }
  // An ID the source spent on a rejected rule is spent here too (DOC-11), so one address never names two rules.
  // Only the ID travels: what was rejected, where it was cited and why stay behind.
  const taken = new Set([...doc.sections.flatMap((x) => x.items).map((i) => i.id), ...reject.map((r) => r.id)]);
  for (const id of new Set(spent)) {
    if (taken.has(id)) continue;
    reject.push({ id, digest: digestText(`rejected in the source: ${formatAddress(documentId, id)}`), sources: [], reason: "rejected in the source project", time });
  }
  return {
    change: { path: target, createFrom: doc.bytes, steps, evidence, ...(reject.length > 0 ? { reject } : {}) },
    document: { id: documentId, from: doc.path, to: target, state: "copied", reason: null, rules, wasObserved },
    held,
  };
}

/**
 * Copies the project's requirements into `target.to`. Refused as a whole
 * when the destination is the source, lies inside it or inside another
 * project, or is not a folder. A document whose ID or path the destination
 * already has is skipped and named, and the others go ahead.
 */
export async function copyRequirements(source: Project, target: CopyTarget, options: Pick<ActionOptions, "dryRun" | "yes" | "confirm" | "now"> = {}): Promise<CopyReport> {
  const side = target.disputed ?? "hold";
  const dryRun = options.dryRun === true;
  const given = resolve(target.cwd ?? process.cwd(), target.to);
  const dest = real(given);
  const sourceRoot = real(source.projectRoot);
  const time = (options.now?.() ?? new Date()).toISOString();
  const sourceCommit = await headCommit(await openRepository(source.projectRoot));
  const sourceId = source.id ?? projectIdFrom(basename(source.projectRoot));
  const args = ["--to", target.to, ...(side === "hold" ? [] : ["--disputed", side])];

  const configuredRoot = findConfiguredRoot(dest);
  const configured = configuredRoot !== null && real(configuredRoot) === dest;
  const destProject: Project | null = configured ? await loadProject(dest) : null;
  const specRoot = destProject?.specRoot ?? source.specRoot;
  const empty = (location: SpecLocation): Promise<WriteSummary> => applyAsRun(location, { documents: [] }, { command: "copy", dryRun: true });
  const report = (write: WriteSummary, more: Partial<CopyReport>): CopyReport => ({
    command: "copy", ok: false, outcome: "refused", message: null,
    source: { projectId: sourceId, commit: sourceCommit },
    destination: { projectRoot: given, projectId: destProject?.id ?? null, specRoot, initialized: false, initFiles: [] },
    documents: [], held: [], replaced: [], write, ...more,
  });
  const refuse = async (message: string): Promise<CopyReport> => report(await empty(source), { message });

  if (dest === sourceRoot) return refuse("the destination is the project itself; name another folder");
  if (inside(sourceRoot, dest)) return refuse(`the destination ${given} is inside the project being copied; name a folder outside ${source.projectRoot}`);
  if (inside(dest, sourceRoot)) return refuse(`the project being copied is inside the destination ${given}; name another folder`);
  if (configuredRoot !== null && !configured) return refuse(`the destination ${given} is inside the project at ${configuredRoot}; name that folder, or one outside it`);
  const there = existsSync(dest);
  if (there && !statSync(dest).isDirectory()) return refuse(`the destination ${given} is not a folder`);

  // What the source has. It is only ever read.
  const [set, evidence] = await Promise.all([loadSpecSet(source), loadEvidence(source.projectRoot)]);
  const destination: SpecLocation = { projectRoot: dest, specRoot };
  const present = there ? await loadSpecSet(destination) : null;
  const destHead = there ? await headCommit(await openRepository(dest)) : "unknown";
  const entry = (label: "confirmed" | "observed" | "disputed"): EvidenceDraft => {
    const entered: Entry = { via: "import", tool: "copy", time, from: { project: sourceId, commit: sourceCommit, label } };
    return { origin: "hand", commit: destHead, time, model: null, sources: [], tests: [], entered };
  };

  const documents: CopiedDocument[] = [];
  const planned: Planned[] = [];
  for (const doc of set.documents) {
    const to = `${specRoot}${doc.path.slice(source.specRoot.length)}`;
    const skip = (reason: string): void => void documents.push({ id: doc.id, from: doc.path, to, state: "skipped", reason, rules: [], wasObserved: [] });
    const holder = doc.id === null ? undefined : present?.byId.get(doc.id)?.[0];
    if (holder) {
      skip(`the destination already has a document with the ID ${doc.id}, at ${holder.path}`);
      continue;
    }
    if (there && existsSync(join(dest, to))) {
      skip(`the destination already has a file at ${to}`);
      continue;
    }
    const file = doc.id === null ? undefined : evidence.get(doc.id);
    const disputes = (id: string): { text: string; example?: string | undefined } | null | undefined => {
      const dispute = file?.ok ? file.file.rules[id]?.dispute : undefined;
      return dispute === undefined ? undefined : dispute.proposed;
    };
    const spent = file?.ok ? spentIds(file.file) : [];
    const plan = planCopy(doc, set, to, side, disputes, entry, time, spent);
    if (typeof plan === "string") skip(plan);
    else {
      planned.push(plan);
      documents.push(plan.document);
    }
  }
  if (planned.length === 0) {
    const skipped = documents.length > 0;
    return report(await empty(source), {
      ok: !skipped,
      outcome: skipped ? "refused" : "nothing-to-copy",
      message: skipped ? "no document could be copied" : `there are no documents under ${source.specRoot}/ to copy`,
      documents,
    });
  }

  // Without Git around the destination the write needs a yes (APP-06). Setting the project up is part of that
  // write, so the question is asked before the folder is made or anything is put in it.
  let yes = options.yes;
  if (!dryRun && !yes && (!there || !configured)) {
    let nearest = dest;
    while (!existsSync(nearest)) nearest = dirname(nearest);
    if ((await openRepository(nearest)) === null) {
      const preview = await copyRequirements(source, target, { ...options, dryRun: true });
      if (!(options.confirm ? await options.confirm(preview.write.diff) : false)) {
        return {
          ...preview,
          ok: false,
          outcome: "declined",
          message: "nothing was copied: the destination is not in a Git repository, so the change needs --yes",
          documents: preview.documents.map((d) => (d.state === "skipped" ? d : { ...d, state: "skipped", reason: "the change was not confirmed", rules: [], wasObserved: [] })),
          held: [],
          replaced: [],
          write: { ...preview.write, outcome: "declined" },
        };
      }
      yes = true;
    }
  }

  // The destination becomes a project first, so that the copy is a run there.
  let standIn: string | null = null;
  let location: SpecLocation = destination;
  let initialized = false;
  let initFiles: readonly string[] = [];
  let projectId = destProject?.id ?? null;
  try {
    if (dryRun) {
      if (!there) {
        // Nothing may be created for a dry run, so the plan is worked out against an empty folder elsewhere.
        standIn = mkdtempSync(join(tmpdir(), "speckeeper-copy-"));
        location = { projectRoot: standIn, specRoot };
      }
      if (!configured) {
        initialized = true;
        initFiles = [CONFIG_PATH, ".gitignore"];
        projectId = projectIdFrom(basename(dest));
      }
    } else {
      if (!there) mkdirSync(dest, { recursive: true });
      if (!configured) {
        const result = await initProject(dest, { specRoot });
        initialized = result.created;
        initFiles = result.filesWritten;
        projectId = result.id;
      }
      location = await loadProject(dest);
    }

    const write = await applyAsRun(
      location,
      { documents: planned.map((p) => p.change) },
      { command: "copy", args, actor: "person", allowDirty: true, dryRun, yes, confirm: options.confirm, now: options.now },
    );
    const failed = new Map(write.filesSkipped.map((f) => [f.path, f.message]));
    const declined = write.outcome === "declined";
    const results = documents.map((d): CopiedDocument => {
      if (d.state === "skipped") return d;
      const reason = failed.get(d.to) ?? (declined ? "the change was not confirmed" : null);
      if (reason !== null) return { ...d, state: "skipped", reason, rules: [], wasObserved: [] };
      return { ...d, rules: [...d.rules, ...write.rules.superseded.map((r) => r.to).filter((a) => a.startsWith(`${d.id}#`))] };
    });
    const copied = new Set(results.filter((d) => d.state === "copied").map((d) => d.to));
    const held = planned.filter((p) => copied.has(p.change.path)).flatMap((p) => p.held);
    return report(write, {
      ok: !writeFailed(write) && results.every((d) => d.state === "copied"),
      outcome: declined ? "declined" : dryRun ? "dry-run" : copied.size > 0 ? "copied" : "refused",
      message: declined ? "nothing was copied: the destination is not in a Git repository, so the change needs --yes" : null,
      destination: { projectRoot: given, projectId, specRoot, initialized, initFiles },
      documents: results,
      held,
      replaced: write.rules.superseded,
    });
  } finally {
    if (standIn !== null) rmSync(standIn, { recursive: true, force: true });
  }
}
