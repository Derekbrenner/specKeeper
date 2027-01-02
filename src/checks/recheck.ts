/**
 * `speckeeper recheck` as a function (CHECK-03 to CHECK-05): a small model
 * reads rules with tests cited for them and says whether each test still
 * checks its rule. The lines it quotes are looked up in what it was sent, and
 * an answer whose quote is not there is dropped, which leaves the pair as it
 * was. Nothing runs a test, and only the record of the comparison is written:
 * no rule, label, test or code.
 *
 * The record holds digests of what was compared, not of what is there when
 * the answer arrives. A rule or test edited meanwhile therefore needs a
 * recheck again by itself.
 */
import { loadSpecSet, parseRuleReference, resolveRule } from "../documents/index.ts";
import { scrubber } from "../runs/scrub.ts";
import { sourceLines } from "../evidence/index.ts";
import type { CheckResult, RuleEvidence, TestCheck } from "../evidence/index.ts";
import { UNKNOWN_REVISION } from "../git/index.ts";
import { ModelError, estimate, explainUnreadable, findQuote, openModel, outboundItem, readSources, sendInRun } from "../model/index.ts";
import type { Model, OutboundItem, PreparedRequest } from "../model/index.ts";
import { recheckRequest } from "../model/recheck.ts";
import type { RecheckAnswer, RecheckResponse } from "../model/recheck.ts";
import { OFFLINE_REASON, isCancel } from "../pipeline/document.ts";
import { DEFAULT_BUDGET_BYTES } from "../pipeline/plan.ts";
import { DEFAULT_EXCLUDE } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { RunCancelledError, withRun } from "../runs/index.ts";
import type { OutboundPreview, Run, RunTrigger, RunUsage } from "../runs/index.ts";
import type { EvidenceUpdate, WriteSummary } from "../write/index.ts";
import { loadTestPairs, samePair } from "./pairs.ts";
import type { PairRef, TestPair } from "./pairs.ts";

/** The question is small and its answer is checked, so a smaller model than the project's own does, as for renewal. */
export const RECHECK_MODEL = "sonnet";
/** Pairs asked about in one request. */
const MAX_PAIRS = 20;

export interface RecheckOptions {
  /**
   * Rules by address, or whole documents by ID: every test they cite is
   * compared, whatever is known of it. Default, with `pairs` left out as
   * well: the pairs that need a recheck, never one that was never checked
   * (CHECK-07).
   */
  readonly targets?: readonly string[] | undefined;
  /** Exactly these pairs, as upkeep gives them. One the project does not have is reported as not looked at. */
  readonly pairs?: readonly PairRef[] | undefined;
  readonly yes?: boolean | undefined;
  /** Ask the model and check its answers, but write nothing. */
  readonly dryRun?: boolean | undefined;
  readonly offline?: boolean | undefined;
  /** Default `RECHECK_MODEL`, whatever project.toml names. */
  readonly model?: string | undefined;
  readonly budgetBytes?: number | undefined;
  /** No request is sent that could take this run above it, by what was used and the estimate of the next one. */
  readonly spendLimitUsd?: number | undefined;
  readonly args?: readonly string[] | undefined;
  readonly trigger?: RunTrigger | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
  /** What the run is recorded as. Default `recheck`. */
  readonly command?: string | undefined;
}

export interface RecheckPlan {
  readonly pairs: readonly PairRef[];
  readonly requests: number;
}

export interface RecheckHooks {
  /** Decides whether the previewed material may be sent. Not called with `yes` or `offline`; without it nothing is sent. `{ pause }` ends the run as paused with that reason. */
  readonly approve?: (request: { readonly runId: string; readonly plan: RecheckPlan; readonly preview: OutboundPreview; readonly signal: AbortSignal }) => Promise<boolean | { readonly pause: string }>;
  readonly progress?: (event: { readonly type: "started"; readonly runId: string; readonly notices: readonly string[] } | { readonly type: "plan"; readonly plan: RecheckPlan; readonly preview: OutboundPreview }) => void;
  /** Without Git a write has to be confirmed, as for every command. */
  readonly confirmWrite?: (diff: string) => Promise<boolean>;
}

/**
 * - `still-checks`: recorded; nobody is asked.
 * - `no-longer`, `cannot-tell`: recorded, and waiting for a person.
 * - `rejected`: the answer did not hold up. The pair is as it was.
 * - `not-looked-at`: nothing was asked or answered about it. The pair is as it was.
 */
export type RecheckResultKind = CheckResult | "rejected" | "not-looked-at";
export interface RecheckResult extends PairRef {
  readonly result: RecheckResultKind;
  readonly reason: string;
}

export type RecheckOutcome = "nothing-to-check" | "rechecked" | "dry-run" | "declined" | "offline" | "paused" | "not-analyzed" | "failed" | "cancelled";
export interface RecheckReport {
  readonly command: "recheck";
  readonly ok: boolean;
  readonly outcome: RecheckOutcome;
  readonly reason: string | null;
  /** Null when there was nothing to compare: nothing was run. */
  readonly runId: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  /** Null when nothing was sent. */
  readonly usage: RunUsage | null;
  readonly plan: RecheckPlan | null;
  readonly preview: OutboundPreview | null;
  readonly results: readonly RecheckResult[];
  /** One sentence for each rule whose address is not the one given (ADDR-02). */
  readonly taken: readonly string[];
  /** Pairs of the project that were never compared and were not asked about. */
  readonly neverChecked: number;
  readonly filesWritten: readonly string[];
  readonly errors: readonly { readonly message: string; readonly subject: string | null }[];
}

interface Asked {
  readonly pair: TestPair;
  /** The test's lines as sent. */
  readonly test: readonly OutboundItem[];
}

const key = (p: PairRef): string => JSON.stringify([p.address, p.path, p.name]);
const refOf = ({ address, path, name }: PairRef): PairRef => ({ address, path, name });
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The rules and documents named, each rule by the address taken for it (ADDR-01, ADDR-02). Throws for an ID several rules in force share (ADDR-03). */
async function named(project: Project, given: readonly string[]): Promise<{ readonly targets: readonly string[]; readonly taken: readonly string[] }> {
  if (!given.some((t) => parseRuleReference(t) !== null)) return { targets: given, taken: [] };
  const set = await loadSpecSet(project);
  const taken: string[] = [];
  const targets = given.map((target) => {
    const found = parseRuleReference(target) === null ? null : resolveRule(set, target);
    if (found?.ok === false && found.candidates.length > 0) throw new Error(found.message);
    if (found?.ok && found.taken !== null) taken.push(found.taken);
    return found?.ok ? found.address : target;
  });
  return { targets, taken };
}

/** The pairs to ask about. Throws for a named rule or document that has none: the person expected something of it. */
function chosen(all: readonly TestPair[], options: RecheckOptions, targets: readonly string[]): TestPair[] {
  if (options.pairs !== undefined) return all.filter((p) => options.pairs!.some((r) => samePair(r, p)));
  if (targets.length === 0) return all.filter((p) => p.state === "needs-recheck");
  for (const target of targets) {
    if (!all.some((p) => p.address === target || p.documentId === target)) throw new Error(`no rule in force at ${target} cites a test`);
  }
  return all.filter((p) => targets.includes(p.address) || targets.includes(p.documentId));
}

/** What is wrong with an answer's quotes, or the quotes as the test has them. */
function checkQuotes({ pair, test }: Asked, answer: RecheckAnswer): { readonly problem: string } | { readonly quotes: NonNullable<TestCheck["quotes"]> } {
  const quotes: NonNullable<TestCheck["quotes"]> = [];
  for (const { lines, quote } of answer.evidence) {
    const at = `${pair.path}:${lines[0]}-${lines[1]}`;
    const item = test.find((t) => lines[0] >= t.lines![0] && lines[1] <= t.lines![1]);
    if (!item || lines[0] > lines[1]) return { problem: `${at} is not a range of lines in the test` };
    const first = item.lines![0];
    const cited = sourceLines(item.text, [lines[0] - first + 1, lines[1] - first + 1]);
    const found = cited === null ? null : findQuote(cited, quote);
    if (found === null) return { problem: `the quote is not in ${at}` };
    quotes.push({ lines, quote: found });
  }
  if (quotes.length === 0) return { problem: "it quotes no line of the test" };
  if (answer.verdict === "still-checks" && quotes.every((q) => pair.name.includes(q.quote))) return { problem: "it quotes only the test's name, which checks nothing" };
  return { quotes };
}

/** The record of one comparison. */
function recordFor(pair: TestPair, result: CheckResult, details: { readonly model: string; readonly day: string; readonly reason: string; readonly quotes: NonNullable<TestCheck["quotes"]> }): TestCheck {
  const { record, digests } = pair;
  // A finding a person dismissed is a test a person accepted.
  const agreed = record === null ? undefined : record.result === "still-checks" || record.dismissed ? record.test : record.agreed;
  return {
    path: pair.path,
    name: pair.name,
    rule: digests.rule,
    examples: digests.examples,
    test: digests.test!,
    day: details.day,
    model: details.model,
    result,
    ...(result === "still-checks" ? {} : { reason: details.reason, quotes: details.quotes, ...(agreed === undefined ? {} : { agreed }) }),
  };
}

/** The entry with these comparisons in place of earlier ones, in the order of its tests. Those of tests it no longer cites go. */
export function withChecks(entry: RuleEvidence, checks: readonly TestCheck[]): RuleEvidence {
  const all = [...checks, ...(entry.checks ?? [])];
  const kept = entry.tests.flatMap((t) => all.find((c) => c.path === t.path && c.name === t.name) ?? []);
  const { checks: _, ...rest } = entry;
  return kept.length === 0 ? rest : { ...rest, checks: kept.filter((c, i) => kept.indexOf(c) === i) };
}

/**
 * Compares rules with their tests, as one recorded run. Resolves with a
 * report whatever the outcome; with nothing to compare there is no run at
 * all. Throws an `Error` for a target that cites no test and `LockHeldError`
 * when another command is writing.
 */
export async function recheckTests(project: Project, options: RecheckOptions = {}, hooks: RecheckHooks = {}): Promise<RecheckReport> {
  const name = options.model ?? RECHECK_MODEL;
  const model: Model = openModel(project, { model: name, offline: options.offline, env: options.env });
  const all = await loadTestPairs(project);
  const { targets, taken } = await named(project, options.targets ?? []);
  const wanted = chosen(all, options, targets);
  const results = new Map<string, RecheckResult>();
  const settle = (pair: PairRef, result: RecheckResultKind, reason: string): void => void results.set(key(pair), { ...refOf(pair), result, reason });
  const unknown = (options.pairs ?? []).filter((r) => !all.some((p) => samePair(p, r))).map(refOf);
  for (const pair of unknown) settle(pair, "not-looked-at", "no rule in force cites this test");
  const neverChecked = all.filter((p) => p.state === "never-checked" && !wanted.includes(p)).length;
  if (wanted.length === 0) {
    return { command: "recheck", ok: true, outcome: "nothing-to-check", reason: "no test needs a recheck", runId: null, provider: null, model: null, usage: null, plan: null, preview: null, results: [...results.values()], taken, neverChecked, filesWritten: [], errors: [] };
  }

  const budget = options.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  const source = { projectRoot: project.projectRoot, exclude: project.configured ? project.exclude : DEFAULT_EXCLUDE };
  const clean = scrubber(project.projectRoot, model.redactor.text).text;
  const filesWritten = new Set<string>();
  let plan: RecheckPlan | null = null;
  let offline = false;
  let started: Run | undefined;

  await withRun(project, { command: options.command ?? "recheck", args: options.args ?? options.targets ?? [], trigger: options.trigger, redact: model.redactor.text, now: options.now }, async (run) => {
    started = run;
    const stop = (): void => {
      if (!run.finished) run.cancel();
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
      if (options.signal?.aborted) stop();
      hooks.progress?.({ type: "started", runId: run.id, notices: model.notices });

      run.step("Reading the tests");
      const batches = await plannedBatches();
      run.notAnalyzedAll([...results.values()].map((r) => ({ what: `${r.address}, ${r.path} "${r.name}"`, reason: r.reason })));
      const requests = batches.map(
        (batch): PreparedRequest<RecheckResponse> =>
          model.prepare(recheckRequest, { pairs: batch.map(({ pair, test }, i) => ({ number: i + 1, doc: pair.documentId, id: pair.ruleId, text: pair.text, examples: pair.examples, name: pair.name, test })) }),
      );
      plan = { pairs: batches.flat().map((a) => refOf(a.pair)), requests: requests.length };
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
        return run.finish("not-analyzed", "none of the tests could be looked at");
      }
      if (options.yes) approval("not-required");
      else {
        run.step("Waiting for approval to send tests");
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
      let spent = 0;
      const notAsked = (batch: readonly Asked[], why: string): void => {
        failure = why;
        for (const { pair } of batch) settle(pair, "not-looked-at", why);
        run.notAnalyzedAll(batch.map(({ pair }) => ({ what: `${pair.address}, ${pair.path} "${pair.name}"`, reason: why })));
      };
      for (const [i, batch] of batches.entries()) {
        run.throwIfCancelled();
        const { system, prompt, jsonSchema } = requests[i]!.request;
        const expected = estimate([Buffer.byteLength(system + prompt + JSON.stringify(jsonSchema))], name).costUsd;
        if (options.spendLimitUsd !== undefined && (expected === null || spent + expected > options.spendLimitUsd)) {
          notAsked(batches.slice(i).flat(), expected === null ? `the price of ${name} is not known, so the spend limit of $${options.spendLimitUsd} could not be kept` : `the spend limit of $${options.spendLimitUsd} would be exceeded`);
          break;
        }
        run.step(requests.length === 1 ? "Comparing the tests with their rules" : `Comparing the tests with their rules (${i + 1} of ${requests.length})`);
        try {
          const answer = await sendInRun(run, model, requests[i]!);
          spent += answer.usage.costUsd ?? expected ?? 0;
          answered += 1;
          await settleBatch(run, batch, answer.response.answers, answer.model);
        } catch (e) {
          if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
          spent += e.usage.costUsd ?? expected ?? 0;
          notAsked(batch, e.message);
        }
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

  /** What each request asks about: only the test's own lines go out, redacted. A pair that cannot be read is settled here. */
  async function plannedBatches(): Promise<Asked[][]> {
    // Read once more the way everything that is sent is, which refuses what may not be (PRV-01).
    const files = await readSources(source, UNKNOWN_REVISION, wanted.map((p) => p.path), model.redactor);
    const batches: Asked[][] = [];
    let size = 0;
    for (const pair of wanted) {
      const file = files.get(pair.path)!;
      if (!file.ok || pair.block === null) {
        settle(pair, "not-looked-at", file.ok ? `${pair.path} has no test of that name` : `${pair.path} cannot be read: ${file.reason === "not-found" ? "the file is gone" : explainUnreadable(file.reason)}`);
        continue;
      }
      const lines = pair.block.text.split("\n");
      let taken = 0;
      const test = pair.block.ranges.map(([from, to]) => outboundItem({ path: pair.path, kind: "file", lines: [from, to], text: lines.slice(taken, (taken += to - from + 1)).join("\n") }, model.redactor));
      const bytes = test.reduce((sum, t) => sum + t.bytes, 0);
      if (bytes > budget) {
        settle(pair, "not-looked-at", `the test is larger than the ${budget} bytes one request may hold`);
        continue;
      }
      const last = batches.at(-1);
      if (last && last.length < MAX_PAIRS && size + bytes <= budget) {
        last.push({ pair, test });
        size += bytes;
      } else {
        batches.push([{ pair, test }]);
        size = bytes;
      }
    }
    return batches;
  }

  /** Checks one request's answers and records those that hold up, one write per document. */
  async function settleBatch(run: Run, batch: readonly Asked[], answers: readonly RecheckAnswer[], by: string): Promise<void> {
    const day = (options.now?.() ?? new Date()).toISOString().slice(0, 10);
    const good = new Map<string, { pair: TestPair; check: TestCheck; reason: string }[]>();
    for (const [i, asked] of batch.entries()) {
      const { pair } = asked;
      const mine = answers.filter((a) => a.pair === i + 1);
      const answer = mine[0];
      if (answer === undefined || mine.length > 1) {
        settle(pair, "not-looked-at", answer === undefined ? "the model gave no answer for it" : "the model gave more than one answer for it");
        continue;
      }
      const checked = checkQuotes(asked, answer);
      if ("problem" in checked) {
        settle(pair, "rejected", `the answer was dropped: ${checked.problem}`);
        run.rejectEvidence([{ rule: pair.address, reason: checked.problem }]);
        continue;
      }
      const reason = oneLine(clean(answer.reason)) || "no reason was given";
      const quotes = checked.quotes.map((q) => ({ lines: q.lines, quote: clean(q.quote) }));
      good.set(pair.specPath, [...(good.get(pair.specPath) ?? []), { pair, reason, check: recordFor(pair, answer.verdict, { model: by, day, reason, quotes }) }]);
    }

    for (const [path, items] of good) {
      const lost = new Set<string>();
      const evidence: Record<string, EvidenceUpdate> = {};
      for (const ruleId of new Set(items.map((i) => i.pair.ruleId))) {
        const mine = items.filter((i) => i.pair.ruleId === ruleId);
        evidence[ruleId] = (current) => {
          for (const { pair } of mine) {
            if (current?.tests.some((t) => t.path === pair.path && t.name === pair.name)) lost.delete(key(pair));
            else lost.add(key(pair));
          }
          return current === null ? null : withChecks(current, mine.map((i) => i.check));
        };
      }
      const request = { documents: [{ path, evidence }] };
      const summary: WriteSummary = options.dryRun
        ? await run.wouldApply(request, { allowDirty: true })
        : await run.apply(request, { yes: options.yes === true, allowDirty: true, ...(hooks.confirmWrite ? { confirm: hooks.confirmWrite } : {}) });
      const skipped = summary.filesSkipped[0]?.message ?? (summary.outcome === "declined" ? "the change was not confirmed" : null);
      if (!options.dryRun) for (const file of summary.filesWritten) filesWritten.add(file);
      for (const { pair, check, reason } of items) {
        if (skipped !== null) settle(pair, "not-looked-at", `the comparison was not recorded: ${skipped}`);
        else if (lost.has(key(pair))) settle(pair, "not-looked-at", "the rule stopped citing this test while the model was asked");
        else settle(pair, check.result, reason);
      }
    }
  }

  const final = started!.record;
  const outcome: RecheckOutcome =
    final.outcome === "succeeded" ? (options.dryRun ? "dry-run" : "rechecked") : final.outcome === "declined" ? (offline ? "offline" : "declined") : final.outcome === "cancelled" || final.outcome === "paused" || final.outcome === "not-analyzed" ? final.outcome : "failed";
  return {
    command: "recheck",
    ok: outcome === "rechecked" || outcome === "dry-run" || outcome === "offline",
    outcome,
    reason: final.outcomeReason,
    runId: final.id,
    provider: final.provider ?? model.provider,
    model: final.model ?? model.model,
    usage: final.usage,
    plan,
    preview: final.preview,
    results: [...wanted, ...unknown].map((p) => results.get(key(p)) ?? { ...refOf(p), result: "not-looked-at", reason: final.outcomeReason ?? "the run ended before it" }),
    taken,
    neverChecked,
    filesWritten: [...filesWritten],
    errors: final.errors,
  };
}

