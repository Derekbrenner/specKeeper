/**
 * `speckeeper renew` as a function (RENEW-01 to RENEW-06): citations whose
 * quote was edited away are renewed when the code still does what the rule
 * says. Which rules are stale is worked out without a model, from the working
 * tree, as `list_requirements` does. For those a small model is asked, and
 * what it cites is checked twice: against the text it was sent, and against
 * the files themselves. Before anything is asked, citations of code that
 * only moved are repaired without a model (CITE-03).
 *
 * Only evidence is written, and only the citations in it. A rule the code no
 * longer follows stays stale: disputing or rewriting it is for sync, which
 * sees the change, or for a person.
 */
import { loadSpecSet, resolveRule } from "../documents/index.ts";
import { loadEvidence } from "../evidence/index.ts";
import type { SourceReference } from "../evidence/index.ts";
import { UNKNOWN_REVISION } from "../git/index.ts";
import { ModelError, checkEvidence, explainUnreadable, openModel, readSources, sendInRun } from "../model/index.ts";
import type { Model, OutboundItem, PreparedRequest } from "../model/index.ts";
import { renewRequest } from "../model/renew.ts";
import type { RenewAnswer, RenewResponse, StaleRule } from "../model/renew.ts";
import { DEFAULT_EXCLUDE, matchesAnyGlob } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { checkCitations } from "../requirements/actions.ts";
import { loadRequirements } from "../requirements/load.ts";
import type { Requirement } from "../requirements/model.ts";
import { repairBeside } from "../requirements/repair.ts";
import type { CarriedRepairs, RepairReport } from "../requirements/repair.ts";
import { RunCancelledError, withRun } from "../runs/index.ts";
import type { OutboundPreview, Run, RunTrigger, RunUsage } from "../runs/index.ts";
import type { EvidenceUpdate, WriteSummary } from "../write/index.ts";
import { OFFLINE_REASON, isCancel } from "./document.ts";
import { DEFAULT_BUDGET_BYTES, classifyFile, selectFiles } from "./plan.ts";
import { surveyFiles } from "./survey.ts";

/** The question is small and its answer is checked, so a smaller model than the project's own does (RENEW-05). */
export const RENEW_MODEL = "sonnet";
/** Rules asked about in one request. */
const MAX_RULES = 20;

export interface RenewOptions {
  /** Addresses to look at. Default: every stale rule. */
  readonly rules?: readonly string[] | undefined;
  readonly yes?: boolean | undefined;
  /** Ask the model and check its answers, but write nothing. */
  readonly dryRun?: boolean | undefined;
  readonly offline?: boolean | undefined;
  /** Default `RENEW_MODEL`, whatever project.toml names. */
  readonly model?: string | undefined;
  readonly budgetBytes?: number | undefined;
  readonly args?: readonly string[] | undefined;
  readonly trigger?: RunTrigger | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
  /** What the run is recorded as. Default `renew`; upkeep, which renews after its audit (RENEW-07), records it as its own. */
  readonly command?: string | undefined;
}

export interface RenewPlan {
  /** The stale rules asked about. */
  readonly rules: readonly string[];
  readonly requests: number;
}

export interface RenewHooks {
  /** Decides whether the previewed material may be sent. Not called with `yes` or `offline`; without it nothing is sent. `{ pause }` ends the run as paused with that reason, for upkeep at its spend limit. */
  readonly approve?: (request: { readonly runId: string; readonly plan: RenewPlan; readonly preview: OutboundPreview; readonly signal: AbortSignal }) => Promise<boolean | { readonly pause: string }>;
  readonly progress?: (event: { readonly type: "started"; readonly runId: string; readonly notices: readonly string[] } | { readonly type: "plan"; readonly plan: RenewPlan; readonly preview: OutboundPreview }) => void;
  /** Without Git a write has to be confirmed, as for every command. */
  readonly confirmWrite?: (diff: string) => Promise<boolean>;
}

/**
 * - `renewed`: the code still does it, and the new citation holds (for a dry run: would be recorded).
 * - `no-longer`, `cannot-tell`: the model's judgement. The rule stays stale.
 * - `rejected`: the model said it holds, but what it cited does not. The rule stays stale.
 * - `not-looked-at`: nothing was asked or answered about it, or it changed meanwhile.
 */
export type RenewResultKind = "renewed" | "no-longer" | "cannot-tell" | "rejected" | "not-looked-at";
export interface RenewResult {
  readonly address: string;
  readonly result: RenewResultKind;
  readonly reason: string;
  /** The citations now recorded; empty unless `renewed`. */
  readonly code: readonly SourceReference[];
}

export type RenewOutcome = "nothing-stale" | "renewed" | "dry-run" | "declined" | "offline" | "paused" | "not-analyzed" | "failed" | "cancelled";
export interface RenewReport extends CarriedRepairs {
  readonly command: "renew";
  readonly ok: boolean;
  readonly outcome: RenewOutcome;
  readonly reason: string | null;
  /** Null when no rule was stale: nothing was run. */
  readonly runId: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  /** Null when nothing was sent. */
  readonly usage: RunUsage | null;
  readonly plan: RenewPlan | null;
  readonly preview: OutboundPreview | null;
  readonly results: readonly RenewResult[];
  /** Those of the repair included. */
  readonly filesWritten: readonly string[];
  readonly errors: readonly { readonly message: string; readonly subject: string | null }[];
}

interface Batch {
  readonly rules: Requirement[];
  readonly files: Map<string, OutboundItem>;
}

/**
 * What each request asks about and shows: a rule's cited files, and when one
 * of them is gone, other code its document covers, where the behavior may
 * have moved. A rule that cannot be judged on that is not asked about.
 */
async function plannedBatches(project: Project, source: { readonly projectRoot: string; readonly specRoot: string; readonly exclude: readonly string[] }, stale: readonly Requirement[], budget: number, model: Model, leave: (address: string, reason: string) => void): Promise<Batch[]> {
  const pathsOf = (r: Requirement): string[] => [...new Set(r.code.map((c) => c.path))];
  const cited = await readSources(source, UNKNOWN_REVISION, stale.flatMap(pathsOf), model.redactor);
  const gone = (path: string): boolean => {
    const file = cited.get(path);
    return file?.ok === false && file.reason === "not-found";
  };
  const covered = new Map<string, OutboundItem[]>();
  const homeless = stale.filter((r) => pathsOf(r).some(gone));
  if (homeless.length > 0) {
    const set = await loadSpecSet(project);
    const survey = await surveyFiles(source, []);
    for (const id of new Set(homeless.map((r) => r.documentId))) {
      const globs = set.byId.get(id)?.[0]?.meta?.paths ?? [];
      const found = await readSources(source, UNKNOWN_REVISION, survey.files.filter((f) => matchesAnyGlob(globs, f)), model.redactor);
      covered.set(id, [...found.values()].flatMap((f) => (f.ok && classifyFile(f.item.path, f.item.text) !== "test" ? [f.item] : [])));
    }
  }

  const batches: Batch[] = [];
  const size = (items: Iterable<OutboundItem>): number => [...items].reduce((sum, i) => sum + i.bytes, 0);
  for (const rule of stale) {
    const files = new Map<string, OutboundItem>();
    let unreadable: string | null = null;
    for (const path of pathsOf(rule)) {
      const file = cited.get(path)!;
      if (file.ok) files.set(path, file.item);
      else if (file.reason !== "not-found") unreadable ??= `${path} cannot be read: ${explainUnreadable(file.reason)}`;
    }
    if (unreadable === null && size(files.values()) > budget) unreadable = `the files it cites are larger than the ${budget} bytes one request may hold`;
    if (unreadable === null && pathsOf(rule).some(gone)) {
      const others = (covered.get(rule.documentId) ?? []).filter((i) => !files.has(i.path));
      for (const item of selectFiles(others, budget - size(files.values())).sent) files.set(item.path, item);
      if (files.size === 0) unreadable = "the file it cites is gone, and its document covers no other code";
    }
    if (unreadable !== null) {
      leave(rule.address, unreadable);
      continue;
    }
    const last = batches.at(-1);
    if (last && last.rules.length < MAX_RULES && size(new Map([...last.files, ...files]).values()) <= budget) {
      last.rules.push(rule);
      for (const [path, item] of files) last.files.set(path, item);
    } else batches.push({ rules: [rule], files });
  }
  return batches;
}

const lostOf = (r: Requirement): StaleRule["lost"] => r.code.filter((c) => c.state === "missing").map(({ path, lines, quote }) => ({ path, lines, quote }));
const asked = (r: Requirement): StaleRule => ({ doc: r.documentId, id: r.ruleId, text: r.text, examples: r.examples, lost: lostOf(r) });
/** The citations that still hold, at the lines they are at now. */
const keptOf = (r: Requirement): SourceReference[] =>
  r.code.filter((c) => c.state !== "missing").map((c) => ({ path: c.path, lines: [...(c.now ?? c.lines)] as [number, number], ...(c.quote === null ? {} : { quote: c.quote }) }));

/**
 * The stale rules in force that renewal may touch. Throws for a named rule
 * that does not exist, is disputed or is not stale: the person expected
 * something of it. A rule is named by its address or its ID alone (ADDR-01).
 * One whose citation was just repaired is done, and is not asked about.
 */
async function staleRules(project: Project, named: readonly string[], { repaired }: CarriedRepairs): Promise<Requirement[]> {
  const [{ requirements }, set] = await Promise.all([loadRequirements(project), loadSpecSet(project)]);
  // After a dry run of the repair the evidence still has the places before.
  const places = new Set(repaired.map((r) => `${r.address} ${r.from}`));
  const stale = (r: Requirement): boolean => r.status === "stale" && r.code.some((c) => c.state === "missing" && !places.has(`${r.address} ${c.path}:${c.lines[0]}-${c.lines[1]}`));
  const renewable = (r: Requirement): boolean => stale(r) && r.label !== "disputed";
  if (named.length === 0) return requirements.filter(renewable);
  const addresses = named.map((given) => {
    const rule = resolveRule(set, given);
    if (!rule.ok && rule.candidates.length > 0) throw new Error(rule.message);
    return rule.ok ? rule.address : given;
  });
  return [...new Set(addresses)].flatMap((address) => {
    const found = requirements.find((r) => r.address === address);
    if (!found) throw new Error(`there is no rule in force at ${address}`);
    if (found.label === "disputed") throw new Error(`${address} is disputed; settle it with \`speckeeper resolve ${address}\``);
    if (renewable(found)) return [found];
    if (repaired.some((r) => r.address === address)) return [];
    throw new Error(`${address} is not stale: it is ${found.status}`);
  });
}

/**
 * Renews stale citations, as one recorded run. Resolves with a report
 * whatever the outcome; with nothing stale there is no run at all. Throws an
 * `Error` for a named rule it cannot look at and `LockHeldError` when another
 * command is writing.
 */
export async function renewCitations(project: Project, options: RenewOptions = {}, hooks: RenewHooks = {}): Promise<RenewReport> {
  const model: Model = openModel(project, { model: options.model ?? RENEW_MODEL, offline: options.offline, env: options.env });
  // What only moved needs no model (CITE-03).
  const repair: RepairReport = await repairBeside(project, { dryRun: options.dryRun, yes: options.yes, confirm: hooks.confirmWrite, now: options.now, command: options.command });
  const { repaired, ambiguous, repairNote } = repair;
  const before = await loadEvidence(project.projectRoot);
  const stale = await staleRules(project, options.rules ?? [], repair);
  if (stale.length === 0) {
    return { command: "renew", ok: true, outcome: "nothing-stale", reason: "no citation is stale", runId: null, provider: null, model: null, usage: null, plan: null, preview: null, results: [], repaired, ambiguous, repairNote, filesWritten: repair.filesWritten, errors: [] };
  }

  const budget = options.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  const source = { projectRoot: project.projectRoot, specRoot: project.specRoot, exclude: project.configured ? project.exclude : DEFAULT_EXCLUDE };
  /** The evidence as it was when the rules were read, to tell when one was changed meanwhile. */
  const entryOf = (r: Requirement): string => {
    const file = before.get(r.documentId);
    return JSON.stringify(file?.ok ? (file.file.rules[r.ruleId] ?? null) : null);
  };
  const results = new Map<string, RenewResult>();
  const settle = (address: string, result: RenewResultKind, reason: string, code: readonly SourceReference[] = []): void => void results.set(address, { address, result, reason, code });
  const filesWritten = new Set<string>(repair.filesWritten);
  let plan: RenewPlan | null = null;
  let offline = false;
  let started: Run | undefined;

  await withRun(project, { command: options.command ?? "renew", args: options.args ?? options.rules ?? [], trigger: options.trigger, redact: model.redactor.text, now: options.now }, async (run) => {
    started = run;
    const stop = (): void => {
      if (!run.finished) run.cancel();
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
      if (options.signal?.aborted) stop();
      hooks.progress?.({ type: "started", runId: run.id, notices: model.notices });

      run.step("Reading the cited files");
      const batches = await plannedBatches(project, source, stale, budget, model, (address, reason) => settle(address, "not-looked-at", reason));
      run.notAnalyzedAll([...results.values()].map((r) => ({ what: r.address, reason: r.reason })));
      const requests = batches.map((b): PreparedRequest<RenewResponse> => model.prepare(renewRequest, { rules: b.rules.map(asked), files: [...b.files.values()] }));
      plan = { rules: batches.flatMap((b) => b.rules.map((r) => r.address)), requests: requests.length };
      let preview = model.preview(requests);
      run.preview(preview);
      hooks.progress?.({ type: "plan", plan, preview });
      const approval = (answer: OutboundPreview["approval"]): void => {
        preview = { ...preview, approval: answer };
        run.preview(preview);
      };
      if (options.offline) {
        offline = true;
        approval("declined");
        return run.finish("declined", OFFLINE_REASON);
      }
      if (requests.length === 0) {
        approval("not-required");
        return run.finish("not-analyzed", "none of the stale rules could be looked at");
      }
      if (options.yes) approval("not-required");
      else {
        run.step("Waiting for approval to send files");
        run.throwIfCancelled();
        const cancelled = new Promise<never>((_, reject) => run.signal.addEventListener("abort", () => reject(new RunCancelledError()), { once: true }));
        cancelled.catch(() => {});
        const agreed = hooks.approve ? await Promise.race([hooks.approve({ runId: run.id, plan, preview, signal: run.signal }), cancelled]) : false;
        approval(agreed === true ? "approved" : "declined");
        if (typeof agreed === "object") return run.finish("paused", agreed.pause);
        if (!agreed) return run.finish("declined", "what would be sent was not approved");
      }

      let answered = 0;
      let failure: string | null = null;
      for (const [i, batch] of batches.entries()) {
        run.throwIfCancelled();
        run.step(requests.length === 1 ? "Checking the rules against the code" : `Checking the rules against the code (${i + 1} of ${requests.length})`);
        let answers: readonly RenewAnswer[];
        try {
          answers = (await sendInRun(run, model, requests[i]!)).response.answers;
        } catch (e) {
          if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
          failure = e.message;
          for (const r of batch.rules) settle(r.address, "not-looked-at", e.message);
          run.notAnalyzedAll(batch.rules.map((r) => ({ what: r.address, reason: e.message })));
          continue;
        }
        answered += 1;
        await settleBatch(run, batch, answers);
      }
      if (answered === 0) return run.finish("not-analyzed", failure);
      if (options.dryRun) run.finish("succeeded", "dry run: nothing was written");
      else run.finish();
    } catch (e) {
      if (!isCancel(run, e)) throw e;
      if (!run.finished) run.finish("cancelled", "stopped on request");
    } finally {
      options.signal?.removeEventListener("abort", stop);
    }
  });

  /** Checks one request's answers and records the citations that hold, one write per document. */
  async function settleBatch(run: Run, batch: Batch, answers: readonly RenewAnswer[]): Promise<void> {
    const sent = new Map([...batch.files].map(([path, item]) => [path, { ok: true as const, item }]));
    const renewed = new Map<string, { rule: Requirement; sources: SourceReference[]; commit: string | null; reason: string }[]>();
    for (const rule of batch.rules) {
      const mine = answers.filter((a) => a.address === rule.address);
      const answer = mine[0];
      if (answer === undefined || mine.length > 1) {
        settle(rule.address, "not-looked-at", answer === undefined ? "the model gave no answer for it" : "the model gave more than one answer for it");
        continue;
      }
      if (answer.verdict !== "holds") {
        settle(rule.address, answer.verdict, answer.reason);
        continue;
      }
      const reject = (why: string): void => {
        settle(rule.address, "rejected", `the model said that the code still does it, but ${why}`);
        run.rejectEvidence([{ rule: rule.address, reason: why }]);
      };
      const cited: SourceReference[] = [];
      let problem: string | null = answer.evidence.length === 0 ? "it cites no code" : null;
      for (const e of answer.evidence) {
        const checked = checkEvidence(sent, e);
        if ("code" in checked) problem ??= checked.reason;
        else if (classifyFile(checked.path, "") === "test") problem ??= `${checked.path} is a test, not the code`;
        else cited.push(checked);
      }
      if (problem !== null) {
        reject(problem);
        continue;
      }
      const sources = [...keptOf(rule), ...cited].filter((s, i, all) => all.findIndex((o) => JSON.stringify(o) === JSON.stringify(s)) === i);
      // Once more against the files as they are now, unredacted: this is what the status is worked out from.
      const now = await checkCitations(project, sources, []);
      if (now.problems.length > 0) {
        reject(now.problems[0]!.reason);
        continue;
      }
      renewed.set(rule.path, [...(renewed.get(rule.path) ?? []), { rule, sources: now.sources, commit: now.commit, reason: answer.reason }]);
    }

    for (const [path, rules] of renewed) {
      const overtaken = new Set<string>();
      const evidence = Object.fromEntries(
        rules.map(({ rule, sources, commit }): [string, EvidenceUpdate] => [
          rule.ruleId,
          (current, item) => {
            // The rule or its citations changed while the model was asked: the answer is about something else.
            const same = JSON.stringify(current) === entryOf(rule) && item.text === rule.text && item.label === rule.label;
            if (current === null || !same) {
              overtaken.add(rule.address);
              return current;
            }
            overtaken.delete(rule.address);
            const time = (options.now?.() ?? new Date()).toISOString();
            return {
              ...current,
              commit: commit ?? UNKNOWN_REVISION,
              sources,
              ...(current.implemented === undefined ? {} : { implemented: { commit, by: "sync" as const, tool: "renew", time, note: `${run.record.model} found that the edited code still does what the rule says` } }),
            };
          },
        ]),
      );
      const request = { documents: [{ path, evidence }] };
      const summary: WriteSummary = options.dryRun
        ? await run.wouldApply(request, { allowDirty: true })
        : await run.apply(request, { yes: options.yes === true, allowDirty: true, ...(hooks.confirmWrite ? { confirm: hooks.confirmWrite } : {}) });
      const skipped = summary.filesSkipped[0]?.message ?? (summary.outcome === "declined" ? "the change was not confirmed" : null);
      if (!options.dryRun) for (const file of summary.filesWritten) filesWritten.add(file);
      for (const { rule, sources, reason } of rules) {
        if (skipped !== null) settle(rule.address, "not-looked-at", `the citation was not written: ${skipped}`);
        else if (overtaken.has(rule.address)) settle(rule.address, "not-looked-at", "the rule or its citation changed while the model was asked");
        else settle(rule.address, "renewed", reason, sources);
      }
    }
  }

  const final = started!.record;
  const outcome: RenewOutcome =
    final.outcome === "succeeded" ? (options.dryRun ? "dry-run" : "renewed") : final.outcome === "declined" ? (offline ? "offline" : "declined") : final.outcome === "cancelled" || final.outcome === "paused" || final.outcome === "not-analyzed" ? final.outcome : "failed";
  return {
    command: "renew",
    ok: outcome === "renewed" || outcome === "dry-run" || outcome === "offline",
    outcome,
    reason: final.outcomeReason,
    runId: final.id,
    provider: final.provider ?? model.provider,
    model: final.model ?? model.model,
    usage: final.usage,
    plan,
    preview: final.preview,
    results: stale.map((r) => results.get(r.address) ?? { address: r.address, result: "not-looked-at", reason: final.outcomeReason ?? "the run ended before it", code: [] }),
    repaired,
    ambiguous,
    repairNote,
    filesWritten: [...filesWritten],
    errors: final.errors,
  };
}
