/**
 * `speckeeper domain` (ONT-03 to ONT-05): gives a project that has a
 * specification its domain `Model`, or refreshes the one it has, from the
 * rules as written and the code lines they cite. No source tree is surveyed,
 * nothing is imported, and no rule is reworded, moved or removed: the only
 * file written is the domain document, with its evidence file, through
 * `writeModel` and so through `recordDomain`.
 *
 * Nobody approves a result. What is shown before anything is sent is what
 * would be sent and what it is estimated to cost, as for an audit; after
 * that every entry the model proposes is checked by a program, what does not
 * hold is dropped and named, and the rest is written.
 */
import { join } from "node:path";
import { loadSpecSet } from "../documents/index.ts";
import { loadEvidence } from "../evidence/index.ts";
import { ModelError, blockedPaths, checksFor, domainRequest, openModel, sendInRun, verifyDomain } from "../model/index.ts";
import type { DomainDocument, DomainInput, DomainResponse, DroppedDomain, PreparedRequest } from "../model/index.ts";
import { DEFAULT_EXCLUDE } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { RunCancelledError, RunRecordSchema, withRun } from "../runs/index.ts";
import type { DomainRecord, OutboundPreview, Run, RunRecord, RunTrigger, RunUsage } from "../runs/index.ts";
import { scrubber } from "../runs/scrub.ts";
import { saveRecord } from "../runs/store.ts";
import { acquireLock, readIfExists } from "../write/index.ts";
import type { ProjectLock, WriteObserver } from "../write/index.ts";
import { DOMAIN_BUDGET_BYTES, OFFLINE_REASON, domainInputOf, isCancel, writeModel } from "./document.ts";

export interface DomainOptions {
  /** Send without waiting for approval of what would be sent. */
  readonly yes?: boolean | undefined;
  /** Ask the model, show the Model that would be written, and write nothing. */
  readonly dryRun?: boolean | undefined;
  readonly offline?: boolean | undefined;
  readonly model?: string | undefined;
  /** As typed, for the run record. */
  readonly args?: readonly string[] | undefined;
  readonly trigger?: RunTrigger | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
  /** What one request may hold of the rules and their cited lines. Default `DOMAIN_BUDGET_BYTES`. */
  readonly budgetBytes?: number | undefined;
  readonly observe?: WriteObserver | undefined;
}

export interface DomainPlan {
  /** The documents whose rules go out, by ID. */
  readonly documents: readonly string[];
  readonly rules: number;
  /** How many of those rules go with lines of code they cite. */
  readonly cited: number;
  readonly requests: number;
  /** True when the project has a Model, which goes along so that its slugs stay. */
  readonly refresh: boolean;
}

export interface DomainHooks {
  readonly progress?: (event: { readonly type: "started"; readonly runId: string; readonly notices: readonly string[] } | { readonly type: "plan"; readonly plan: DomainPlan; readonly preview: OutboundPreview }) => void;
  /** Whether what the preview shows may be sent. Not about any result: nothing the run writes waits for an answer. */
  readonly approve?: (asked: { readonly runId: string; readonly plan: DomainPlan; readonly preview: OutboundPreview; readonly signal: AbortSignal }) => Promise<boolean | { readonly pause: string }>;
  /** Without Git a write has to be confirmed, as for every command (APP-04). */
  readonly confirmWrite?: (diff: string) => Promise<boolean>;
}

export type DomainOutcome = "written" | "unchanged" | "empty" | "dry-run" | "declined" | "offline" | "paused" | "not-analyzed" | "failed" | "cancelled";

export interface DomainReport {
  readonly command: "domain";
  readonly ok: boolean;
  readonly outcome: DomainOutcome;
  readonly reason: string | null;
  /** Null when the specification has no rule, so that there was no run. */
  readonly runId: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly usage: RunUsage | null;
  readonly plan: DomainPlan | null;
  readonly preview: OutboundPreview | null;
  /** The entries written and dropped, as the run record keeps them. Null when it did not come to that. */
  readonly domain: DomainRecord | null;
  /** The YAML of the Model as written, or in a dry run as it would be. Null when nothing was or would be written. */
  readonly yaml: string | null;
  readonly filesWritten: readonly string[];
  readonly diff: string;
  readonly errors: RunRecord["errors"];
}

const sizeOf = (d: DomainDocument): number => d.rules.reduce((n, r) => n + r.address.length + r.text.length + r.cites.reduce((m, c) => m + (c.quote?.length ?? 0) + c.path.length + 20, 0), 0);

/**
 * Splits the documents of a domain request into as few parts as fit the
 * budget, as an audit is split (AUDIT-12). Documents stay in the order of
 * the specification, so that those of one namespace go together; one that
 * is too large by itself is split between its rules.
 */
export function splitForDomain(documents: readonly DomainDocument[], budget: number): DomainDocument[][] {
  if (documents.reduce((n, d) => n + sizeOf(d), 0) <= budget) return [[...documents]];
  const pieces = documents.flatMap((d): DomainDocument[] => {
    if (sizeOf(d) <= budget) return [d];
    const out: DomainDocument[] = [];
    let rules: DomainDocument["rules"][number][] = [];
    for (const r of d.rules) {
      if (rules.length > 0 && sizeOf({ ...d, rules: [...rules, r] }) > budget) {
        out.push({ ...d, rules });
        rules = [];
      }
      rules.push(r);
    }
    return [...out, { ...d, rules }];
  });
  const parts: DomainDocument[][] = [];
  let room = 0;
  for (const piece of pieces) {
    if (parts.length === 0 || sizeOf(piece) > room) {
      parts.push([]);
      room = budget;
    }
    parts.at(-1)!.push(piece);
    room -= sizeOf(piece);
  }
  return parts;
}

/** A file's text after a unified diff of it, as `unifiedDiff` writes one. */
function patched(base: string, diff: string): string {
  const old = base === "" ? [] : base.split(/(?<=\n)/);
  const out: string[] = [];
  let at = 0;
  const lines = diff.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line);
    if (hunk) {
      const start = hunk[2] === "0" ? Number(hunk[1]) : Number(hunk[1]) - 1;
      out.push(...old.slice(at, start));
      at = start;
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("+++ ") || line === "") continue;
    if (line.startsWith("\\")) {
      // The line before has no newline at its end.
      const before = lines[i - 1]!;
      if (before.startsWith("+") || before.startsWith(" ")) out[out.length - 1] = out.at(-1)!.replace(/\n$/, "");
      continue;
    }
    if (line.startsWith("+")) out.push(`${line.slice(1)}\n`);
    else {
      if (line.startsWith(" ")) out.push(old[at]!);
      at += 1;
    }
  }
  return [...out, ...old.slice(at)].join("");
}

/** The YAML in the `## Model` section of a domain document's text. */
function modelYaml(text: string): string | null {
  const section = /^## Model[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1];
  const block = section === undefined ? null : /^(`{3,}|~{3,})ya?ml[ \t]*\n([\s\S]*?)^\1[ \t]*$/m.exec(section);
  return block ? block[2]! : null;
}

/**
 * Writes or refreshes the domain model of a project that has a
 * specification, as one recorded run. Resolves with a report whatever the
 * outcome; with no rule to describe there is no run at all. Throws
 * `LockHeldError` when another command is writing.
 */
export async function describeDomain(project: Project, options: DomainOptions = {}, hooks: DomainHooks = {}): Promise<DomainReport> {
  const model = openModel(project, { model: options.model, offline: options.offline, env: options.env });
  const exclude = project.configured ? project.exclude : DEFAULT_EXCLUDE;
  const dryRun = options.dryRun === true;
  {
    const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
    if (domainInputOf(set, evidence).input.documents.length === 0) {
      return { command: "domain", ok: true, outcome: "empty", reason: "the specification has no rules to make a domain model from", runId: null, provider: null, model: null, usage: null, plan: null, preview: null, domain: null, yaml: null, filesWritten: [], diff: "", errors: [] };
    }
  }

  let plan: DomainPlan | null = null;
  let preview: OutboundPreview | null = null;
  let domain: DomainRecord | null = null;
  let yaml: string | null = null;
  let diff = "";
  let written: string[] = [];
  let ended: { outcome: DomainOutcome; reason: string | null } = { outcome: "failed", reason: null };

  const work = async (run: Run): Promise<void> => {
    const end = (outcome: DomainOutcome, reason: string | null = null): void => {
      ended = { outcome, reason };
      if (outcome === "written") run.finish();
      else run.finish(outcome === "offline" || outcome === "declined" ? "declined" : outcome === "paused" || outcome === "not-analyzed" || outcome === "cancelled" ? outcome : outcome === "failed" ? "failed" : "succeeded", reason);
    };
    const stop = (): void => {
      if (!run.finished) run.cancel();
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
      if (options.signal?.aborted) stop();
      hooks.progress?.({ type: "started", runId: run.id, notices: model.notices });

      // The rules as written and the lines their evidence quotes: no file of the source tree is opened for this.
      run.step("Reading the specification");
      const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
      const whole = domainInputOf(set, evidence, [], Number.POSITIVE_INFINITY).input;
      // Lines of a file that may not be sent stay here (PRV-01).
      const withheld = await blockedPaths({ projectRoot: project.projectRoot, exclude }, [...new Set(whole.documents.flatMap((d) => d.rules.flatMap((r) => r.cites.map((c) => c.path))))]);
      const input: DomainInput = { ...whole, documents: whole.documents.map((d) => ({ ...d, rules: d.rules.map((r) => ({ ...r, cites: r.cites.filter((c) => !withheld.has(c.path)) })) })) };
      const current = set.domain?.model ?? null;
      const parts = splitForDomain(input.documents, options.budgetBytes ?? DOMAIN_BUDGET_BYTES);
      // Every request carries the Model there is, so that a refresh keeps its slugs.
      const requests = parts.map((documents): PreparedRequest<DomainResponse> => model.prepare(domainRequest, { documents, findings: [], existing: input.existing }));
      const rules = input.documents.flatMap((d) => d.rules);
      plan = { documents: input.documents.map((d) => d.id), rules: rules.length, cited: rules.filter((r) => r.cites.length > 0).length, requests: requests.length, refresh: input.existing !== null };
      preview = model.preview(requests);
      run.preview(preview);
      hooks.progress?.({ type: "plan", plan, preview });
      const approval = (answer: OutboundPreview["approval"]): void => {
        preview = { ...preview!, approval: answer };
        run.preview(preview);
      };
      if (options.offline) {
        approval("declined");
        return end("offline", OFFLINE_REASON);
      }
      if (options.yes) approval("not-required");
      else {
        run.step("Waiting for approval to send the rules and the lines they cite");
        run.throwIfCancelled();
        const cancelled = new Promise<never>((_, reject) => run.signal.addEventListener("abort", () => reject(new RunCancelledError()), { once: true }));
        cancelled.catch(() => {});
        const agreed = hooks.approve ? await Promise.race([hooks.approve({ runId: run.id, plan, preview, signal: run.signal }), cancelled]) : false;
        approval(agreed === true ? "approved" : "declined");
        if (typeof agreed === "object") return end("paused", agreed.pause);
        if (!agreed) return end("declined", "what would be sent was not approved");
      }

      const answers: DomainResponse[] = [];
      let failure: string | null = null;
      for (const [i, part] of parts.entries()) {
        run.throwIfCancelled();
        run.step(parts.length === 1 ? "Describing the domain from the rules" : `Describing the domain from the rules (${i + 1} of ${parts.length})`, { done: i, total: parts.length });
        try {
          answers.push((await sendInRun(run, model, requests[i]!)).response);
        } catch (e) {
          if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
          failure = e.message;
          run.notAnalyzedAll(part.map((d) => ({ what: d.id, reason: e.message })));
        }
      }
      if (answers.length === 0) return end("not-analyzed", failure);

      // Every entry is checked before it is written (ONT-05): pointers against the rules sent, quotes against the lines sent.
      run.step("Checking the entries");
      const proposed: DomainResponse = { concepts: answers.flatMap((a) => a.concepts), actors: answers.flatMap((a) => a.actors), transitions: answers.flatMap((a) => a.transitions) };
      const verified = verifyDomain(proposed, checksFor(input, current));
      // Taking entries out is for a change of the code, which this command does not look at.
      const kept = { concepts: verified.concepts, actors: verified.actors, transitions: verified.transitions };

      run.step(dryRun ? "Working out the domain model" : "Writing the domain model");
      const wrote = await writeModel(project, kept, { run, dryRun, yes: options.yes === true, ownWritesAreClean: true, ...(options.now ? { now: options.now } : {}), ...(options.observe ? { observe: options.observe } : {}), ...(hooks.confirmWrite ? { confirm: hooks.confirmWrite } : {}) });
      const dropped: DroppedDomain[] = [...verified.dropped, ...wrote.dropped];
      // Named with the run like a rule whose evidence did not hold: the rest went ahead.
      run.rejectEvidence(dropped.map((d) => ({ rule: `the domain model, ${d.what}`, reason: d.reason })));
      const changed = wrote.entries.filter((e) => e.outcome !== "unchanged" && e.outcome !== "refused");
      domain = {
        document: wrote.document,
        path: wrote.path,
        created: wrote.created,
        refresh: input.existing !== null,
        dryRun,
        parts: parts.length,
        entries: wrote.entries.map((e) => ({ type: e.type, slug: e.slug, outcome: e.outcome })),
        dropped: dropped.map((d) => ({ what: d.what, reason: d.reason })),
        notes: [...wrote.notes],
      };
      if (failure !== null) run.error(`part of the specification could not be read for the domain model: ${failure}`);

      if (dryRun) {
        const last = wrote.writes.filter((w) => w.diff !== "").at(-1);
        diff = last?.diff ?? "";
        if (wrote.path !== null) {
          const base = readIfExists(join(project.projectRoot, wrote.path));
          const own = diff.split(/(?=^--- )/m).find((d) => d.includes(`b/${wrote.path}\n`) || d.includes(`b/${wrote.path}\t`)) ?? "";
          yaml = modelYaml(patched(base === null ? "" : new TextDecoder().decode(base), own));
        }
        return end("dry-run", "dry run: nothing was written");
      }
      written = [...new Set(wrote.writes.flatMap((w) => (w.outcome === "written" ? w.filesWritten : [])))];
      diff = wrote.writes.map((w) => w.diff).join("");
      yaml = (await loadSpecSet(project)).domain?.document.modelBlock?.yaml ?? null;
      const declined = wrote.writes.some((w) => w.outcome === "declined");
      if (declined && changed.length === 0) return end("declined", "the change was not confirmed");
      if (changed.length === 0) return end(failure !== null ? "not-analyzed" : "unchanged", failure !== null ? `part of the specification could not be read: ${failure}` : dropped.length > 0 ? "unchanged: nothing the model proposed could be written; see what was dropped" : "unchanged: the model proposed nothing new");
      end("written");
    } catch (e) {
      if (!isCancel(run, e)) throw e;
      ended = { outcome: "cancelled", reason: "stopped on request" };
      if (!run.finished) run.finish("cancelled", "stopped on request");
    } finally {
      options.signal?.removeEventListener("abort", stop);
    }
  };

  let final: RunRecord;
  const lock: ProjectLock = acquireLock(project, "domain");
  try {
    let mine: Run | undefined;
    try {
      await withRun(project, { command: "domain", args: options.args ?? [], trigger: options.trigger, lock, redact: model.redactor.text, now: options.now }, (run) => {
        mine = run;
        return work(run);
      });
    } finally {
      // The entries written and dropped go into the record of the run (ONT-05), once it has ended.
      if (mine?.finished && domain !== null) {
        const record = RunRecordSchema.parse({ ...mine.record, domain: scrubber(project.projectRoot, model.redactor.text).deep(domain) });
        saveRecord(project, record);
        final = record;
      }
    }
    final ??= mine!.record;
  } finally {
    lock.release();
  }
  const outcome: DomainOutcome = final.outcome === "failed" ? "failed" : (ended as { outcome: DomainOutcome }).outcome;
  return {
    command: "domain",
    ok: outcome === "written" || outcome === "unchanged" || outcome === "dry-run" || outcome === "offline",
    outcome,
    reason: (ended as { reason: string | null }).reason,
    runId: final.id,
    provider: final.provider ?? model.provider,
    model: final.model ?? model.model,
    usage: final.usage,
    plan,
    preview,
    domain,
    yaml,
    filesWritten: written,
    diff,
    errors: final.errors,
  };
}
