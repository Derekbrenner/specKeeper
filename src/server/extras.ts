/**
 * What the spec files alone cannot say, read from beside them: evidence and
 * dispute details per rule (`.speckeeper/evidence/`), the cited source lines
 * (Git), the lists of `status` and the review mode (`project.toml`).
 *
 * The reader's model is built from spec files (snapshot.ts), which calls every
 * lookup of an `Extras`. `loadExtras` reads what the lookups answer from. It
 * only reads: nothing here writes or calls a model.
 *
 * The runs that touched each rule, and the `runId` of its evidence and its
 * dispute, come from the run records (`RunHistory`, runs.ts). A record that
 * was purged leaves them empty and null: the rule stays, its history goes.
 */
import { resolve } from "node:path";
import { describeDomain } from "../authoring/index.ts";
import type { DomainListing } from "../authoring/index.ts";
import { formatAddress } from "../documents/index.ts";
import type { SpecDocument, SpecItem, SpecLocation, SpecSet } from "../documents/index.ts";
import { UNKNOWN_REVISION } from "../git/index.ts";
import { loadEvidence, readCitedLines, ruleProvenance as provenanceOf } from "../evidence/index.ts";
import type { CitedLines, EvidenceMap, RuleEvidence as EvidenceEntry, SourceReference } from "../evidence/index.ts";
import { DEFAULT_REVIEW_MODE, loadProject } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { STATUS_TAGS, buildRequirements, citedPaths, readWorkingTree, statusPhrase } from "../requirements/index.ts";
import type { Requirement } from "../requirements/index.ts";
import { loadReview } from "../review/index.ts";
import { sessionReader } from "../sessions/index.ts";
import type { ReviewModel } from "../review/index.ts";
import { NO_HISTORY, disputingRun, writingRun } from "./run-history.ts";
import type { RunHistory } from "./run-history.ts";
import type { Attention, Implementation, ProjectSummary, Rule, RuleEvidence, RuleRef, SourceExcerpt, StatusInfo } from "./shared/model.ts";

/** Per rule: `evidence` and `dispute` from the evidence file, `runs` from the run records, `implementation` from the requirements model. */
export type RuleProvenance = Pick<Rule, "evidence" | "dispute" | "runs" | "implementation">;

/** The status tags of the registry and any other a rule has, each with how it reads beside a rule. */
export function statusInfo(inUse: Iterable<string> = []): StatusInfo[] {
  const known: { tag: string; meaning: string }[] = [...STATUS_TAGS];
  const others = [...new Set(inUse)].filter((t) => !known.some((s) => s.tag === t)).sort();
  return [...known, ...others.map((tag) => ({ tag, meaning: "" }))].map((s) => ({ ...s, phrase: statusPhrase(s.tag) }));
}

/** A requirement as the reader shows it beside a rule. */
export function implementationOf(r: Requirement): Implementation {
  return {
    status: r.status,
    phrase: statusPhrase(r.status, r.marked),
    tags: Object.fromEntries(Object.entries(r.tags).map(([k, v]) => [k, [...v]])),
    origin: r.origin,
    entered: r.entered,
    code: r.code.map((c) => ({ ...c, lines: [c.lines[0], c.lines[1]], now: c.now === null ? null : [c.now[0], c.now[1]] })),
    tests: [...r.tests],
    implemented: r.implemented,
    commit: r.commit,
    sessions: r.sessions.map((s) => ({ ...s, bytes: [s.bytes[0], s.bytes[1]] })),
    notes: [...r.notes],
  };
}

/** The project lists of REV-01 that need evidence files. */
export type AttentionExtras = Pick<Attention, "regressions" | "worthConfirming" | "handEdited">;

/** Review mode from project.toml. Gate 2: uncovered paths and the last synced commit. */
export type ProjectExtras = Pick<ProjectSummary, "uncoveredPaths" | "reviewMode" | "lastSyncedCommit">;

export interface Extras {
  /** Called once per rule, archived rules included. Must not throw. */
  readonly ruleProvenance: (document: SpecDocument, rule: SpecItem) => RuleProvenance;
  /** `ref` gives a rule of the snapshot by address, or null when it has none. */
  readonly attention: (ref: (address: string) => RuleRef | null) => AttentionExtras;
  readonly project: () => ProjectExtras;
  /** What `speckeeper status --json` prints, read with the rest. Null with `problem` set when it could not be read. */
  readonly review: ReviewModel | null;
  /** Why `review` is null, in words for the page. */
  readonly problem: string | null;
  /**
   * The domain model with the code it cites compared with the working tree, and the cited lines by
   * `domainExcerptKey`. Left out when they could not be read: the snapshot then shows the model without cited code.
   */
  readonly domain?: { readonly listing: DomainListing; readonly excerpts: ReadonlyMap<string, SourceExcerpt> };
}

/** The key of the lines cited for a concept or a transition of the domain model: its kind, slug and place among the entry's sources. */
export const domainExcerptKey = (kind: "concepts" | "transitions", slug: string, index: number): string => `${kind}:${slug}#${index}`;

export const NO_EXTRAS: Extras = {
  ruleProvenance: () => ({ evidence: null, dispute: null, runs: null, implementation: null }),
  attention: () => ({ regressions: null, worthConfirming: null, handEdited: null }),
  project: () => ({ uncoveredPaths: null, reviewMode: null, lastSyncedCommit: null }),
  review: null,
  problem: null,
};

/** The most of one citation that is sent to the page. */
export const MAX_EXCERPT_LINES = 200;
export const MAX_EXCERPT_LINE_LENGTH = 2000;

/**
 * Cited lines as the page shows them. `quoteLines` are the file lines the
 * recorded quote covers, found by its text, whatever its line endings.
 */
export function excerptOf(source: SourceReference, cited: CitedLines): SourceExcerpt {
  const text = cited.text.replace(/\r\n?/g, "\n");
  const all = text.split("\n");
  const startLine = source.lines[0];
  const quoteLines: number[] = [];
  const quote = source.quote?.replace(/\r\n?/g, "\n").trim();
  if (quote !== undefined && quote !== "") {
    const at = text.indexOf(quote);
    if (at >= 0) {
      const first = text.slice(0, at).split("\n").length - 1;
      const count = quote.split("\n").length;
      for (let i = first; i < first + count && i < MAX_EXCERPT_LINES; i += 1) quoteLines.push(startLine + i);
    }
  }
  const lines = all.slice(0, MAX_EXCERPT_LINES).map((l) => (l.length > MAX_EXCERPT_LINE_LENGTH ? l.slice(0, MAX_EXCERPT_LINE_LENGTH) : l));
  return {
    startLine,
    lines,
    quoteLines,
    readFrom: cited.commit === null ? "working-tree" : "commit",
    truncated: all.length > MAX_EXCERPT_LINES || all.some((l) => l.length > MAX_EXCERPT_LINE_LENGTH),
  };
}

/** The project the workspace is open on, with its settings as they are on disk now. Throws `ConfigError`. */
export async function currentProject(location: SpecLocation): Promise<Project> {
  const project = await loadProject(location.projectRoot);
  // Without project.toml here, a project found further up is not this one.
  if (project.projectRoot === resolve(location.projectRoot)) return project;
  return { ...project, projectRoot: location.projectRoot, specRoot: location.specRoot, configured: false, id: null, exclude: [], reviewMode: DEFAULT_REVIEW_MODE };
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Reads whatever the lookups need, once per snapshot. Never throws: what
 * cannot be read is left out, and `problem` says why.
 */
export async function loadExtras(location: SpecLocation, set: SpecSet, history: RunHistory = NO_HISTORY): Promise<Extras> {
  let project: Project;
  let review: ReviewModel | null = null;
  let problem: string | null = null;
  let evidence: EvidenceMap;
  try {
    project = await currentProject(location);
  } catch (e) {
    // Without valid settings the exclusions are unknown, so no source line is read (PRV-01).
    return { ...NO_EXTRAS, ruleProvenance: lookup(set, await loadEvidence(location.projectRoot).catch(() => new Map()), new Map(), null, history, null), problem: message(e) };
  }
  try {
    evidence = await loadEvidence(project.projectRoot);
    review = await loadReview(project);
  } catch (e) {
    return { ...NO_EXTRAS, ruleProvenance: lookup(set, new Map(), new Map(), null, history, null), project: () => ({ uncoveredPaths: null, reviewMode: project.reviewMode, lastSyncedCommit: null }), problem: message(e) };
  }

  // Every cited range of every rule, read in one pass.
  const wanted: { key: string; commit: string; source: SourceReference }[] = [];
  for (const document of set.documents) {
    const parsed = document.id === null ? undefined : evidence.get(document.id);
    if (!parsed?.ok || set.byId.get(document.id!)?.length !== 1) continue;
    for (const [ruleId, entry] of Object.entries(parsed.file.rules)) {
      entry.sources.forEach((source, i) => wanted.push({ key: `${document.id}#${ruleId}#${i}`, commit: entry.commit, source }));
    }
  }
  const excerpts = new Map<string, SourceExcerpt>();
  try {
    const cited = await readCitedLines(project, wanted.map((w) => ({ commit: w.commit, ...w.source })));
    wanted.forEach((w, i) => {
      const lines = cited[i];
      if (lines) excerpts.set(w.key, excerptOf(w.source, lines));
    });
  } catch (e) {
    problem = `the cited source lines could not be read: ${message(e)}`;
  }

  // Implementation status, worked out as `speckeeper requirements` does, from the working tree as it is now.
  let requirements: ReadonlyMap<string, Requirement> | null = null;
  try {
    const model = buildRequirements({ projectId: project.id, exclude: project.exclude, tagDimensions: project.tagDimensions, set, evidence, readSource: await readWorkingTree(project, citedPaths(evidence)), readSession: sessionReader(project) });
    requirements = new Map(model.requirements.map((r) => [r.address, r]));
  } catch (e) {
    problem ??= `the implementation status could not be worked out: ${message(e)}`;
  }

  // The domain model's cited code (ONT-02), read and compared as a rule's is.
  let domain: Extras["domain"];
  try {
    const id = set.domain?.document.id ?? null;
    const parsed = id === null ? undefined : evidence.get(id);
    const cited = parsed?.ok ? parsed.file.domain : undefined;
    const wantedDomain: { key: string; commit: string; source: SourceReference }[] = [];
    for (const kind of ["concepts", "transitions"] as const) {
      for (const [slug, entry] of Object.entries(cited?.[kind] ?? {})) entry.sources.forEach((source, i) => wantedDomain.push({ key: domainExcerptKey(kind, slug, i), commit: entry.commit, source }));
    }
    const listing = describeDomain(set, evidence, await readWorkingTree(project, wantedDomain.map((w) => w.source.path)));
    const lines = await readCitedLines(project, wantedDomain.map((w) => ({ commit: w.commit, ...w.source })));
    const domainExcerpts = new Map<string, SourceExcerpt>();
    wantedDomain.forEach((w, i) => {
      const read = lines[i];
      if (read) domainExcerpts.set(w.key, excerptOf(w.source, read));
    });
    domain = { listing, excerpts: domainExcerpts };
  } catch (e) {
    problem ??= `the code the domain model cites could not be read: ${message(e)}`;
  }

  const disputed = new Map([...review.disputes, ...review.regressions].map((r) => [r.address, r]));
  const refs = (list: readonly { readonly address: string }[], ref: (address: string) => RuleRef | null): RuleRef[] =>
    list.flatMap((r) => ref(r.address) ?? []);
  return {
    ruleProvenance: lookup(set, evidence, excerpts, disputed, history, requirements),
    attention: (ref) => ({
      regressions: refs(review.regressions, ref),
      worthConfirming: refs(review.worthConfirming, ref),
      handEdited: refs(review.handEdited, ref),
    }),
    project: () => ({ uncoveredPaths: review.uncoveredPaths, reviewMode: review.reviewMode, lastSyncedCommit: review.lastSyncedCommit }),
    review,
    problem,
    ...(domain ? { domain } : {}),
  };
}

function lookup(
  set: SpecSet,
  evidence: EvidenceMap,
  excerpts: ReadonlyMap<string, SourceExcerpt>,
  disputed: ReadonlyMap<string, ReviewModel["disputes"][number]> | null,
  history: RunHistory,
  requirements: ReadonlyMap<string, Requirement> | null,
): Extras["ruleProvenance"] {
  // A rule no address leads to has no history: run records name rules by address.
  const none: RuleProvenance = { evidence: null, dispute: null, runs: [], implementation: null };
  return (document, rule) => {
    const documentId = document.id;
    if (documentId === null || rule.id === null || set.byId.get(documentId)?.length !== 1) return none;
    // An address leads to the first rule with its ID, and so do its evidence entry and its history.
    if ([...document.rules, ...document.history].find((r) => r.id === rule.id) !== rule) return none;
    const runs = [...(history.byRule.get(formatAddress(documentId, rule.id)) ?? [])];
    // Only a rule in force has a status; the model holds no other.
    const requirement = rule.section === "history" ? undefined : requirements?.get(formatAddress(documentId, rule.id));
    const implementation = requirement ? implementationOf(requirement) : null;
    const parsed = evidence.get(documentId);
    const entry: EvidenceEntry | undefined = parsed?.ok ? parsed.file.rules[rule.id] : undefined;
    if (!entry) return { evidence: null, dispute: null, runs, implementation };
    const provenance = provenanceOf(rule, entry);
    const wire: RuleEvidence = {
      origin: entry.origin,
      commit: entry.commit === UNKNOWN_REVISION ? null : entry.commit,
      time: entry.time,
      model: entry.model,
      sources: entry.sources.map((s, i) => ({
        path: s.path,
        startLine: s.lines[0],
        endLine: s.lines[1],
        quote: s.quote ?? null,
        excerpt: excerpts.get(`${documentId}#${rule.id}#${i}`) ?? null,
      })),
      tests: entry.tests.map((t) => ({ path: t.path, name: t.name })),
      confirmHint: entry.confirm_hint ?? null,
      provenance,
      handEdited: provenance === "hand-edited",
      // An entry a person wrote was produced by no run.
      runId: entry.origin === "hand" ? null : writingRun(runs),
    };
    const d = rule.label === "disputed" ? entry.dispute : undefined;
    const proposed = disputed?.get(formatAddress(documentId, rule.id))?.dispute?.proposed;
    return {
      evidence: wire,
      dispute: d
        ? {
            status: d.status,
            kind: d.kind,
            before: d.before,
            after: d.after,
            commit: d.commit === UNKNOWN_REVISION ? null : d.commit,
            path: d.path,
            hunk: d.hunk === "" ? null : d.hunk,
            proposed: d.proposed ? { address: proposed?.address ?? null, text: d.proposed.text, example: d.proposed.example ?? null } : null,
            runId: disputingRun(runs),
          }
        : null,
      runs,
      implementation,
    };
  };
}
