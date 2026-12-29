/**
 * EXPERIMENTAL: `speckeeper extract` as a function. The opposite direction of
 * `document`: a person writes prose, and this reads one document's prose with
 * the code it covers, asks the model once for the checkable claims in it, and
 * then checks mechanically what can be checked: that each claim's source text
 * is in the document (and where), that each citation is in the code, and that
 * each existing rule it names exists.
 *
 * It writes nothing to the specs or the evidence, with or without `dryRun`:
 * writes are designed (`wouldWrite`) and not built. Like a dry run of
 * `document` it is a recorded run, so it leaves a run record under
 * `.speckeeper/local/runs/` and nothing else.
 */
import { activeRules, examplesFor, loadSpecSet, parseAddress, resolveAddress } from "../documents/index.ts";
import type { SpecDocument, SpecSet } from "../documents/index.ts";
import { ItemTextSchema, PrefixSchema } from "../edits/index.ts";
import type { SourceReference } from "../evidence/index.ts";
import { ModelError, checkEvidence, explainUnreadable, openModel, outboundItem, readSources, sendInRun } from "../model/index.ts";
import type { KnownRule, Model, OutboundItem, SourceMap } from "../model/index.ts";
import { extractRequest } from "../model/extract.ts";
import type { ClaimKind, ExtractClaim, ExtractVerdict } from "../model/extract.ts";
import { DEFAULT_EXCLUDE, matchesAnyGlob } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { RunCancelledError, withRun } from "../runs/index.ts";
import type { OutboundPreview, Run, RunRecord, RunTrigger, RunUsage } from "../runs/index.ts";
import { OFFLINE_REASON, isCancel } from "./document.ts";
import { anchorSpan, coverageOf, proseSections, proseUnits } from "./extract-anchor.ts";
import type { Coverage, TableAnchor } from "./extract-anchor.ts";
import { DEFAULT_BUDGET_BYTES, selectFiles } from "./plan.ts";
import { surveyFiles } from "./survey.ts";
import type { Survey } from "./survey.ts";

export const EXPERIMENTAL_NOTICE = "EXPERIMENTAL: speckeeper extract derives checkable claims from a document's prose. It writes nothing, and its output and options may change.";

export interface ExtractOptions {
  /** The document: its ID, such as `app.product`, or its spec file relative to the project root. */
  readonly document: string;
  readonly yes?: boolean | undefined;
  /** Without it the run does the same and says that writes are not built. */
  readonly dryRun?: boolean | undefined;
  /** Send nothing: the run ends after the preview. */
  readonly offline?: boolean | undefined;
  readonly model?: string | undefined;
  readonly budgetBytes?: number | undefined;
  readonly args?: readonly string[] | undefined;
  readonly trigger?: RunTrigger | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
}

/** What goes out, and what was chosen and left out, shown before anything is sent. */
export interface ExtractPlan {
  readonly revision: string;
  readonly tracked: boolean;
  readonly document: { readonly id: string; readonly path: string; readonly title: string; readonly kind: string };
  /** The prose sections sent, with their lines in the file. */
  readonly sections: readonly { readonly name: string; readonly lines: readonly [number, number]; readonly bytes: number }[];
  readonly code: {
    /** `paths`: the document's own globs. `survey`: the document has none, so the project was surveyed as `document` would. */
    readonly basis: "paths" | "survey";
    readonly globs: readonly string[];
    readonly budgetBytes: number;
    /** In the order sent: tests, then files with exported interfaces, then the rest. */
    readonly sent: readonly { readonly path: string; readonly bytes: number; readonly redactions: number }[];
    readonly leftOut: readonly { readonly path: string; readonly reason: string }[];
    /** Files never read, by reason, as `document` counts them. */
    readonly neverRead: Survey["leftOut"];
  };
  /** Existing rules of the whole spec set, told to the model so that it can say which a claim repeats. */
  readonly knownRules: number;
}

export type ExtractEvent =
  | { readonly type: "started"; readonly runId: string; readonly notices: readonly string[] }
  | { readonly type: "step"; readonly step: string }
  | { readonly type: "plan"; readonly plan: ExtractPlan; readonly preview: OutboundPreview };

export interface ExtractHooks {
  /** Decides whether the previewed material may be sent. Not called with `yes` or `offline`; without it nothing is sent. */
  readonly approve?: (request: { readonly runId: string; readonly plan: ExtractPlan; readonly preview: OutboundPreview; readonly signal: AbortSignal }) => Promise<boolean>;
  readonly progress?: (event: ExtractEvent) => void;
}

/**
 * - `supported`, `contradicted`, `not-found`: as the model judged, with every citation checked.
 * - `unverified`: the model said supported or contradicted, and a citation failed the mechanical check or was missing. `downgraded` says why.
 */
export type ClaimVerdict = ExtractVerdict | "unverified";

export interface ExtractedClaim {
  /** 1-based, in the order the model reported them. */
  readonly index: number;
  readonly source: {
    /** As the model quoted it. */
    readonly text: string;
    /** Where it is in the document; for a claim that is not anchored, where the model said it was. */
    readonly line: number;
    readonly endLine: number | null;
    readonly column: number | null;
    /** UTF-8 byte range in the spec file, end exclusive. */
    readonly bytes: readonly [number, number] | null;
    readonly section: string | null;
    /** Row and cell, when the text is in a table. */
    readonly table: TableAnchor | null;
    /** Times the text is in the prose; above one the line decided which is meant. */
    readonly occurrences: number;
  };
  /** False when the quoted text is not in the document's prose. Such a claim is reported apart and counts for nothing. */
  readonly anchored: boolean;
  readonly kind: ClaimKind;
  /** False for intent, purpose and rationale: never a rule. */
  readonly checkable: boolean;
  readonly rule: { readonly prefix: string; readonly text: string } | null;
  /** Why the proposed rule could not be written as it is; null when it could. */
  readonly ruleProblem: string | null;
  /** Null for a claim that is not checkable. */
  readonly verdict: ClaimVerdict | null;
  readonly modelVerdict: ExtractVerdict | null;
  readonly downgraded: string | null;
  /** Citations that passed the mechanical check, with the source's own text as quote. */
  readonly citations: readonly SourceReference[];
  readonly rejectedCitations: readonly { readonly path: string; readonly lines: readonly [number, number]; readonly quote: string; readonly reason: string }[];
  /** contradicted: how the code differs. */
  readonly difference: string | null;
  /** Existing rules that state the claim or conflict with it; each address was resolved. */
  readonly existing: readonly { readonly address: string; readonly relation: "states" | "conflicts"; readonly text: string; readonly label: string }[];
  /** Addresses the model named that are not active rules of the spec set. */
  readonly droppedExisting: readonly { readonly address: string; readonly reason: string }[];
}

/** What a writing version would do with a claim. Designed, not built. */
export type WouldWrite =
  | { readonly action: "add-rule"; readonly claim: number; readonly document: string; readonly prefix: string; readonly text: string; readonly label: "observed"; readonly anchor: { readonly line: number; readonly bytes: readonly [number, number] }; readonly sources: readonly SourceReference[] }
  | { readonly action: "link-rule"; readonly claim: number; readonly address: string; readonly anchor: { readonly line: number; readonly bytes: readonly [number, number] } }
  | { readonly action: "dispute"; readonly claim: number; readonly what: "prose-against-code" | "prose-against-rule"; readonly address: string | null; readonly note: string };

export interface ExtractTotals {
  readonly claims: number;
  readonly supported: number;
  readonly contradicted: number;
  readonly notFound: number;
  readonly unverified: number;
  readonly notCheckable: number;
  readonly notAnchored: number;
  /** Checkable, anchored claims an existing rule already states. */
  readonly alreadyStated: number;
  /** Claims an existing rule conflicts with. */
  readonly conflicting: number;
}

export type ExtractOutcome = "dry-run" | "analyzed" | "declined" | "offline" | "not-analyzed" | "failed" | "cancelled";

export interface ExtractReport {
  readonly command: "extract";
  readonly experimental: true;
  readonly ok: boolean;
  /** `analyzed`: `dryRun` was not given; the run did the same as a dry run, because writes are not built. */
  readonly outcome: ExtractOutcome;
  readonly reason: string | null;
  readonly runId: string;
  readonly revision: string;
  readonly provider: string;
  readonly model: string;
  /** Null when nothing was sent. A null cost is unknown, not zero. */
  readonly usage: RunUsage | null;
  readonly notices: readonly string[];
  readonly plan: ExtractPlan | null;
  readonly preview: OutboundPreview | null;
  readonly claims: readonly ExtractedClaim[];
  readonly totals: ExtractTotals;
  readonly coverage: Coverage | null;
  readonly wouldWrite: readonly WouldWrite[];
  /** Always empty: nothing is written. */
  readonly filesWritten: readonly string[];
  readonly notAnalyzed: readonly { readonly what: string; readonly reason: string }[];
  readonly errors: readonly { readonly message: string; readonly subject: string | null }[];
}

/** The document an ID or a spec path names. Throws when there is none, or when it cannot be read as one. */
export function findDocument(set: SpecSet, given: string): SpecDocument {
  const byId = set.byId.get(given);
  if (byId && byId.length > 1) throw new Error(`${byId.length} documents have the ID ${given}; name the file instead`);
  const document = byId?.[0] ?? set.documents.find((d) => d.path === given);
  if (!document) throw new Error(`there is no document with the ID or path ${given}`);
  if (document.source === null) throw new Error(`${document.path} is not UTF-8 and cannot be read`);
  if (document.id === null || document.meta === null) throw new Error(`${document.path} has no valid front matter; run \`speckeeper check\``);
  return document;
}

const count = (claims: readonly ExtractedClaim[], test: (c: ExtractedClaim) => boolean): number => claims.filter(test).length;
/** A claim that counts: anchored and checkable. */
const counts = (c: ExtractedClaim): boolean => c.anchored && c.checkable;

export function totalsOf(claims: readonly ExtractedClaim[]): ExtractTotals {
  return {
    claims: claims.length,
    supported: count(claims, (c) => counts(c) && c.verdict === "supported"),
    contradicted: count(claims, (c) => counts(c) && c.verdict === "contradicted"),
    notFound: count(claims, (c) => counts(c) && c.verdict === "not-found"),
    unverified: count(claims, (c) => counts(c) && c.verdict === "unverified"),
    notCheckable: count(claims, (c) => c.anchored && !c.checkable),
    notAnchored: count(claims, (c) => !c.anchored),
    alreadyStated: count(claims, (c) => counts(c) && c.existing.some((e) => e.relation === "states")),
    conflicting: count(claims, (c) => counts(c) && c.existing.some((e) => e.relation === "conflicts")),
  };
}

/** The rule as it could be written, or why it could not. */
function checkRule(rule: ExtractClaim["rule"]): Pick<ExtractedClaim, "rule" | "ruleProblem"> {
  if (rule === null) return { rule: null, ruleProblem: "the model proposed no rule" };
  const prefix = PrefixSchema.safeParse(rule.prefix.trim().toUpperCase().replace(/[\s.]+/g, "-"));
  const text = ItemTextSchema.safeParse(rule.text);
  const problems = [...(prefix.success ? [] : [`prefix ${JSON.stringify(rule.prefix)} ${prefix.error.issues[0]!.message}`]), ...(text.success ? [] : [`text ${text.error.issues[0]!.message}`])];
  return { rule: { prefix: prefix.success ? prefix.data : rule.prefix, text: text.success ? text.data : rule.text }, ruleProblem: problems.length > 0 ? problems.join("; ") : null };
}

/**
 * Checks one claim of the model's answer: anchors its source text, verifies
 * its citations against exactly what was sent, and resolves the rules it
 * names. Nothing the model says about a claim is kept unchecked except its
 * judgement, which is what was asked for.
 */
export function checkClaim(claim: ExtractClaim, index: number, context: { readonly document: SpecDocument; readonly sections: ReturnType<typeof proseSections>; readonly sources: SourceMap; readonly set: SpecSet }): ExtractedClaim & { readonly range: { readonly start: number; readonly end: number } | null } {
  const anchor = anchorSpan(context.document, context.sections, claim.source.text, claim.source.line, claim.source.column);
  const checkable = claim.checkable && claim.kind !== "intent";

  const citations: SourceReference[] = [];
  const rejectedCitations: ExtractedClaim["rejectedCitations"][number][] = [];
  for (const e of checkable ? claim.evidence : []) {
    const checked = e.path === context.document.path ? { code: "path", reason: "the document cannot be evidence for itself" } : checkEvidence(context.sources, e);
    if ("code" in checked) rejectedCitations.push({ path: e.path, lines: e.lines, quote: e.quote, reason: checked.reason });
    else citations.push(checked);
  }
  const modelVerdict = checkable ? claim.verdict : null;
  let verdict: ClaimVerdict | null = modelVerdict;
  let downgraded: string | null = null;
  if (checkable && modelVerdict === null) {
    verdict = "unverified";
    downgraded = "the model gave no verdict";
  } else if (modelVerdict === "supported" || modelVerdict === "contradicted") {
    const why = rejectedCitations.length > 0 ? `a citation failed the check: ${rejectedCitations[0]!.reason}` : citations.length === 0 ? "it cites no source" : null;
    if (why !== null) {
      verdict = "unverified";
      downgraded = `the model said ${modelVerdict}, but ${why}`;
    }
  }

  const existing: ExtractedClaim["existing"][number][] = [];
  const droppedExisting: ExtractedClaim["droppedExisting"][number][] = [];
  for (const { address, relation } of claim.existing) {
    const parsed = parseAddress(address);
    const found = parsed === null || parsed.localId === null ? null : resolveAddress(context.set, parsed);
    if (!found || !found.ok || found.rule === null || !activeRules(found.document).includes(found.rule)) {
      droppedExisting.push({ address, reason: found === null ? "it is not the address of a rule" : !found.ok ? found.reason : "it is not an active rule" });
    } else if (!existing.some((e) => e.address === address)) existing.push({ address, relation, text: found.rule.text, label: found.rule.label ?? "confirmed" });
  }

  return {
    index,
    source: {
      text: claim.source.text,
      line: anchor?.line ?? claim.source.line,
      endLine: anchor?.endLine ?? null,
      column: anchor?.column ?? null,
      bytes: anchor?.bytes ?? null,
      section: anchor?.section ?? null,
      table: anchor?.table ?? null,
      occurrences: anchor?.occurrences ?? 0,
    },
    anchored: anchor !== null,
    kind: claim.kind,
    checkable,
    ...(checkable ? checkRule(claim.rule) : { rule: null, ruleProblem: null }),
    verdict,
    modelVerdict,
    downgraded,
    citations,
    rejectedCitations,
    difference: checkable && modelVerdict === "contradicted" ? claim.difference : null,
    existing,
    droppedExisting,
    range: anchor === null ? null : { start: anchor.start, end: anchor.end },
  };
}

/** What a writing version would do. See the command's help for what the format lacks to hold it. */
export function planWrites(documentId: string, claims: readonly ExtractedClaim[]): WouldWrite[] {
  return claims.flatMap((c): WouldWrite[] => {
    if (!counts(c) || c.source.bytes === null) return [];
    const anchor = { line: c.source.line, bytes: c.source.bytes };
    const out: WouldWrite[] = [];
    const stated = c.existing.filter((e) => e.relation === "states");
    for (const e of c.existing) if (e.relation === "conflicts") out.push({ action: "dispute", claim: c.index, what: "prose-against-rule", address: e.address, note: `the prose at line ${c.source.line} and ${e.address} cannot both be true` });
    if (c.verdict === "contradicted") out.push({ action: "dispute", claim: c.index, what: "prose-against-code", address: null, note: c.difference ?? "the code differs from the prose" });
    else if (stated.length > 0) out.push(...stated.map((e): WouldWrite => ({ action: "link-rule", claim: c.index, address: e.address, anchor })));
    else if (c.verdict === "supported" && c.rule !== null && c.ruleProblem === null) out.push({ action: "add-rule", claim: c.index, document: documentId, prefix: c.rule.prefix, text: c.rule.text, label: "observed", anchor, sources: c.citations });
    return out;
  });
}

const NO_TOTALS: ExtractTotals = totalsOf([]);

/**
 * Extracts the checkable claims of one document's prose, as one recorded run
 * with one model request. Resolves with a report whatever the outcome. Throws
 * an `Error` before any run exists when the document cannot be found, and
 * `LockHeldError` when another command is writing.
 */
export async function extractClaims(project: Project, options: ExtractOptions, hooks: ExtractHooks = {}): Promise<ExtractReport> {
  const budget = options.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  const source = { projectRoot: project.projectRoot, specRoot: project.specRoot, exclude: project.configured ? project.exclude : DEFAULT_EXCLUDE };
  const model: Model = openModel(project, { model: options.model, offline: options.offline, env: options.env });
  const set = await loadSpecSet(project);
  const document = findDocument(set, options.document);
  const sections = proseSections(document);
  if (sections.length === 0) throw new Error(`${document.path} has no prose outside Requirements, Examples and History`);
  const emit = (event: ExtractEvent): void => hooks.progress?.(event);

  let plan: ExtractPlan | null = null;
  let offline = false;
  let reason: string | null = null;
  let claims: ExtractedClaim[] = [];
  let coverage: Coverage | null = null;
  let started: Run | undefined;

  await withRun(project, { command: "extract", args: options.args ?? [options.document], trigger: options.trigger, redact: model.redactor.text, now: options.now }, async (run) => {
    started = run;
    const stop = (): void => {
      if (!run.finished) run.cancel();
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
      if (options.signal?.aborted) stop();
      emit({ type: "started", runId: run.id, notices: model.notices });
      const step = (name: string): void => {
        run.step(name);
        emit({ type: "step", step: name });
      };
      const end = (outcome: Parameters<Run["finish"]>[0], why: string | null = null): void => {
        reason = why;
        run.finish(outcome, why);
      };
      const revision = run.record.revision;
      run.documents({ path: document.path, id: document.id, state: "pending" });

      // The code: the document's own globs, or the survey `document` makes. Nothing is opened before the exclusions have had their say.
      step("Surveying files");
      const survey = await surveyFiles(source, []);
      const globs = document.meta!.paths ?? [];
      const basis = globs.length > 0 ? "paths" : "survey";
      const chosen = basis === "paths" ? survey.files.filter((f) => matchesAnyGlob(globs, f)) : survey.files;
      step("Reading files");
      const sources = await readSources(source, revision, chosen, model.redactor);
      const readable: OutboundItem[] = [];
      const leftOut: { path: string; reason: string }[] = [];
      for (const path of chosen) {
        const file = sources.get(path)!;
        if (file.ok) readable.push(file.item);
        else leftOut.push({ path, reason: explainUnreadable(file.reason) });
      }
      const selected = selectFiles(readable, budget);
      leftOut.push(...selected.leftOut.map((f) => ({ path: f.path, reason: `left out to keep the request within ${budget} bytes of source; tests and exported interfaces went first` })));
      run.notAnalyzedAll(leftOut.map((f) => ({ what: f.path, reason: f.reason })));
      if (basis === "paths" && chosen.length === 0) run.notAnalyzed(document.path, `its paths (${globs.join(", ")}) match no ${survey.tracked ? "tracked " : ""}file, so no code was sent and every claim is not-found`);

      const prose = sections.map((s) => outboundItem({ path: document.path, kind: "hunk", text: s.text, lines: [s.firstLine, s.lastLine] }, model.redactor));
      const known: KnownRule[] = set.documents.flatMap((d) =>
        d.id === null || set.byId.get(d.id)!.length !== 1 ? [] : activeRules(d).flatMap((r) => (r.id === null ? [] : [{ doc: d.id!, id: r.id, text: r.text, examples: examplesFor(d, r).map((e) => e.text) }])),
      );
      const request = model.prepare(extractRequest, { document: { id: document.id!, path: document.path, title: document.meta!.title, kind: document.meta!.kind }, prose, files: selected.sent, existing: known });

      plan = {
        revision,
        tracked: survey.tracked,
        document: { id: document.id!, path: document.path, title: document.meta!.title, kind: document.meta!.kind },
        sections: sections.map((s, i) => ({ name: s.name, lines: [s.firstLine, s.lastLine], bytes: prose[i]!.bytes })),
        code: { basis, globs, budgetBytes: budget, sent: selected.sent.map(({ path, bytes, redactions }) => ({ path, bytes, redactions })), leftOut, neverRead: survey.leftOut },
        knownRules: known.length,
      };

      // The outbound preview and its approval, as for `document`: what is shown is what is sent.
      let preview = model.preview([request]);
      run.preview(preview);
      emit({ type: "plan", plan, preview });
      const settle = (approval: OutboundPreview["approval"]): void => {
        preview = { ...preview, approval };
        run.preview(preview);
      };
      if (options.offline) {
        offline = true;
        settle("declined");
        return end("declined", OFFLINE_REASON);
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

      step("Extracting claims");
      run.documents({ path: document.path, state: "running" });
      let answer;
      try {
        answer = await sendInRun(run, model, request);
      } catch (e) {
        if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
        run.notAnalyzed(document.path, e.message);
        run.documents({ path: document.path, state: "not-analyzed", message: e.message });
        return end("not-analyzed", e.message);
      }

      step("Checking claims");
      // Citations are checked against exactly what was sent: a citation of anything else is not one.
      const cited: SourceMap = new Map(selected.sent.map((item) => [item.path, { ok: true, item }]));
      const checked = answer.response.claims.map((c, i) => checkClaim(c, i + 1, { document, sections, sources: cited, set }));
      coverage = coverageOf(document, proseUnits(sections), checked.flatMap((c) => (c.range === null ? [] : [{ ...c.range, checkable: c.checkable }])));
      claims = checked.map(({ range: _, ...claim }) => claim);
      const totals = totalsOf(claims);
      run.documents({ path: document.path, state: "unchanged", message: `${totals.claims} claims: ${totals.supported} supported, ${totals.contradicted} contradicted, ${totals.notFound} not found, ${totals.unverified} unverified; nothing was written` });
      end("succeeded", options.dryRun ? "dry run: nothing was written" : "experimental: writes are not built, so nothing was written");
    } catch (e) {
      if (!isCancel(run, e)) throw e;
      reason = "stopped on request";
      if (!run.finished) run.finish("cancelled", reason);
    } finally {
      options.signal?.removeEventListener("abort", stop);
    }
  });

  const final: RunRecord = started!.record;
  const outcome: ExtractOutcome =
    final.outcome === "succeeded"
      ? options.dryRun
        ? "dry-run"
        : "analyzed"
      : final.outcome === "declined"
        ? offline
          ? "offline"
          : "declined"
        : final.outcome === "cancelled" || final.outcome === "not-analyzed"
          ? final.outcome
          : "failed";
  return {
    command: "extract",
    experimental: true,
    ok: outcome === "dry-run" || outcome === "analyzed" || outcome === "offline",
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
    claims,
    totals: claims.length > 0 ? totalsOf(claims) : NO_TOTALS,
    coverage,
    wouldWrite: planWrites(document.id!, claims),
    filesWritten: [],
    notAnalyzed: final.notAnalyzed,
    errors: final.errors,
  };
}
