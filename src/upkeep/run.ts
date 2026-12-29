/**
 * One upkeep run (UPKEEP-01 to UPKEEP-08, UPKEEP-10): fetch the followed
 * branch, audit what is due in a worktree of its own, renew stale citations,
 * push one commit with the result, and bring the developer's copy of the
 * branch along when that is safe.
 *
 * The steps between fetching and pushing are `audit` below. What each may
 * spend is asked of one `Budget`, so a caller's limit holds for the whole run.
 *
 * The audited commit in upkeep's state moves only at the two places where all
 * of a range is settled: it was pushed, or there was nothing to push. Every
 * other end leaves the commits due and says why. An audit that was finished
 * but not taken by the remote is kept as `pending`, so that the next run
 * pushes it, with what was added meanwhile, instead of paying for it again.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { branchCommits, isAncestor, openRepository, readBlobs, resolveCommit } from "../git/index.ts";
import type { GitRepository } from "../git/index.ts";
import { commitFilesOnly, fastForward, fetchBranch, filesBetween, holdCommit, openUpkeepGit, pushCommit, remoteAddress, resetWorktree, withoutCredentials } from "../git/upkeep.ts";
import type { LocalCopy, UpkeepGit } from "../git/upkeep.ts";
import { REPLAY_VARIABLE } from "../model/index.ts";
import { VERIFIED, syncCommits } from "../pipeline/sync.ts";
import { renewCitations } from "../pipeline/renew.ts";
import { CONFIG_PATH, EVIDENCE_DIR, STATE_DIR, parseProjectConfig } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import type { OutboundPreview, RunUsage } from "../runs/index.ts";
import { LockHeldError, acquireLock } from "../write/index.ts";
import { UpkeepStore, addressDigest } from "./store.ts";
import type { PendingAudit, UpkeepOutcome, UpkeepSettings, UpkeepState } from "./store.ts";
import { bringRunsHome, makeWorktree, removeLeftover } from "./worktree.ts";
import type { UpkeepWorktree } from "./worktree.ts";

/** How often a run starts over because the branch moved while it worked (UPKEEP-05). */
export const MAX_PUSHES = 5;
/** Commits looked through to see whether any changed code. A longer range is taken to have some. */
const MAX_COMMITS = 1000;

export type UpkeepStep = "fetch" | "audit" | "renew" | "push" | "fast-forward";

export interface UpkeepOptions {
  /** What this run may still spend, in dollars; a request that would pass it is not sent and the run ends as paused. Default: no limit. */
  readonly spendLimitUsd?: number | undefined;
  /** Abort it to stop the run: nothing more is sent or pushed, and the worktree is removed. */
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
  /** Called as each step begins. `attempt` counts from 1 and rises when the branch moved. */
  readonly progress?: ((event: { readonly step: UpkeepStep; readonly attempt: number }) => void) | undefined;
}

export interface UpkeepReport {
  readonly command: "upkeep";
  /** False when commits stayed due. */
  readonly ok: boolean;
  readonly outcome: UpkeepOutcome;
  readonly reason: string | null;
  readonly remote: string | null;
  readonly branch: string | null;
  /** The commits audited or to be audited; null when none were due. */
  readonly range: { readonly from: string; readonly to: string } | null;
  /** The commit pushed. */
  readonly commit: string | null;
  /** The recorded runs of this upkeep, oldest first. */
  readonly runs: readonly string[];
  /** What the pushed commit, or the one waiting to be pushed, disputes and changes. */
  readonly disputes: readonly string[];
  readonly files: readonly string[];
  readonly renewed: readonly string[];
  readonly notAnalyzed: readonly { readonly what: string; readonly reason: string }[];
  /** What is still to do afterwards. */
  readonly due: { readonly commits: number; readonly renewal: boolean };
  /** Known spend; `unknown` when some request did not say what it cost. */
  readonly spent: { readonly usd: number; readonly unknown: boolean };
  readonly local: LocalCopy | null;
}

const OK: ReadonlySet<UpkeepOutcome> = new Set(["off", "busy", "nothing-due", "pushed", "verified", "unchanged"]);
const short = (commit: string): string => commit.slice(0, 12);
const below = (root: string, file: string): boolean => file === root || file.startsWith(`${root}/`);
const messageOf = (e: unknown): string => withoutCredentials(e instanceof Error ? e.message : String(e));

/** Ends a run with its commits still due. */
class Stop extends Error {
  readonly outcome: UpkeepOutcome;
  constructor(outcome: UpkeepOutcome, reason: string) {
    super(reason);
    this.outcome = outcome;
  }
}

/** The spend of one upkeep run against the caller's limit. */
class Budget {
  usd = 0;
  unknown = false;
  readonly #limit: number | undefined;
  /** Answers come from a recording, which has no price and costs nothing. */
  readonly #recorded: boolean;
  constructor(limit: number | undefined, recorded: boolean) {
    this.#limit = limit;
    this.#recorded = recorded;
  }

  /** Why the previewed request may not be sent; null when it may. */
  refusal(preview: OutboundPreview): string | null {
    if (this.#limit === undefined) return null;
    const limit = `the spend limit of $${this.#limit.toFixed(2)} for this run`;
    if (this.usd >= this.#limit) return `${limit} is reached`;
    const estimate = preview.estimatedCostUsd;
    if (estimate === null) return this.#recorded ? null : `the price of what would be sent next is not known, so ${limit} could not be kept`;
    return this.usd + estimate > this.#limit ? `what would be sent next is estimated at $${estimate.toFixed(2)}, which would pass ${limit}` : null;
  }

  /** A request whose cost is not known counts as what was estimated for it. */
  add(usage: RunUsage | null, preview: OutboundPreview | null): void {
    if (usage === null || usage.requests === 0) return;
    if (usage.costUsd !== null) this.usd += usage.costUsd;
    else {
      this.usd += Math.max(usage.costAtLeastUsd ?? 0, preview?.estimatedCostUsd ?? 0);
      this.unknown = true;
    }
  }
}

/** Where the specs are at a commit of the branch, which need not be where the checkout has them. */
async function specRootAt(repo: GitRepository, commit: string): Promise<string> {
  const [config] = await readBlobs(repo, [{ commit, path: CONFIG_PATH }]);
  if (!config) throw new Stop("failed", `the followed branch has no ${CONFIG_PATH} at ${short(commit)}`);
  return parseProjectConfig(config.toString("utf8")).spec_root;
}

/** How many commits after `from` changed anything but the specs and SpecKeeper's own files (UPKEEP-08). */
export async function codeCommits(repo: GitRepository, from: string, to: string): Promise<number> {
  if (from === to) return 0;
  const specRoot = await specRootAt(repo, to);
  const commits = await branchCommits(repo, to, { from, limit: MAX_COMMITS });
  const code = commits.filter((c) => c.files.some((f) => !below(specRoot, f) && !below(STATE_DIR, f))).length;
  return code === 0 && commits.length === MAX_COMMITS ? MAX_COMMITS : code;
}

/** The message of upkeep's commit: the range, the runs and any dispute (UPKEEP-04). Nothing the model wrote is in it. */
function commitMessage(from: string, to: string, runs: readonly string[], disputes: readonly string[]): string {
  // Without new commits it is a renewal an earlier run could not do.
  const audited = from !== to;
  return [
    audited ? `Update the spec for ${short(from)}..${short(to)}` : `Renew citations of the spec at ${short(to)}`,
    "",
    `SpecKeeper upkeep ${audited ? "audited these commits against the spec" : "renewed stale citations"}. This commit holds only spec and evidence files.`,
    "",
    ...(audited ? [`Commits: ${from}..${to}`] : []),
    ...runs.map((r) => `Run: ${r}`),
    ...disputes.map((d) => `Disputed: ${d}`),
    "",
  ].join("\n");
}

export async function runUpkeep(project: Project, options: UpkeepOptions = {}): Promise<UpkeepReport> {
  const store = new UpkeepStore(project, options.env);
  const settings = store.settings();
  const nothing: UpkeepReport = {
    command: "upkeep", ok: true, outcome: "off", reason: "upkeep is off for this project; `speckeeper upkeep --on <branch>` turns it on", remote: null, branch: null, range: null, commit: null,
    runs: [], disputes: [], files: [], renewed: [], notAnalyzed: [], due: { commits: 0, renewal: false }, spent: { usd: 0, unknown: false }, local: null,
  };
  if (settings === null) return nothing;
  const repo = await openRepository(project.projectRoot);
  if (repo === null) throw new Error("this folder is not in a Git repository any more");
  let lock;
  try {
    lock = store.lock();
  } catch (e) {
    if (!(e instanceof LockHeldError)) throw e;
    return { ...nothing, outcome: "busy", reason: `another upkeep of this project is at work${e.pid === null ? "" : `, process ${e.pid}`}`, remote: settings.remote, branch: settings.branch };
  }
  try {
    return await new UpkeepRun(project, store, settings, await openUpkeepGit(repo), options).run();
  } finally {
    lock.release();
  }
}

class UpkeepRun {
  readonly #project: Project;
  readonly #store: UpkeepStore;
  readonly #settings: UpkeepSettings;
  readonly #git: UpkeepGit;
  readonly #options: UpkeepOptions;
  readonly #budget: Budget;
  #state: UpkeepState;
  #worktree: UpkeepWorktree | null = null;
  #attempt = 1;
  #range: UpkeepReport["range"] = null;
  /** Every run this upkeep recorded; `#work.runs` holds those behind the commit. */
  readonly #runs: string[] = [];
  readonly #renewed = new Set<string>();
  #notAnalyzed: { what: string; reason: string }[] = [];
  #commit: string | null = null;
  #work: Omit<PendingAudit, "commit" | "base"> = { files: [], runs: [], disputes: [], renewalDue: false };

  constructor(project: Project, store: UpkeepStore, settings: UpkeepSettings, git: UpkeepGit, options: UpkeepOptions) {
    this.#project = project;
    this.#store = store;
    this.#settings = settings;
    this.#git = git;
    this.#options = options;
    this.#budget = new Budget(options.spendLimitUsd, Boolean((options.env ?? process.env)[REPLAY_VARIABLE]));
    this.#state = store.state(settings);
  }

  async run(): Promise<UpkeepReport> {
    let outcome: UpkeepOutcome;
    let reason: string | null = null;
    let local: LocalCopy | null = null;
    try {
      [outcome, reason] = await this.#audited();
    } catch (e) {
      if (this.#options.signal?.aborted) [outcome, reason] = ["cancelled", "stopped on request"];
      else [outcome, reason] = [e instanceof Stop ? e.outcome : "failed", messageOf(e)];
    }
    try {
      await this.#worktree?.remove();
    } catch (e) {
      const why = `the temporary worktree could not be removed: ${messageOf(e)}`;
      if (OK.has(outcome)) [outcome, reason] = ["failed", why];
      else reason = `${reason}; ${why}`;
    }
    if (!this.#options.signal?.aborted && this.#store.stands(this.#settings)) {
      try {
        this.#step("fast-forward");
        local = await this.#bringLocalAlong();
      } catch (e) {
        local = { kind: "left", reason: messageOf(e), suggest: "git pull --rebase" };
      }
    }
    this.#state = { ...this.#state, lastAttempt: { at: this.#time(), outcome, reason, runs: [...this.#runs], commit: this.#commit, local } };
    this.#store.saveState(this.#settings, this.#state);
    const { audited, tip, renewalDue } = this.#state;
    return {
      command: "upkeep", ok: OK.has(outcome), outcome, reason, remote: this.#settings.remote, branch: this.#settings.branch, range: this.#range, commit: this.#commit,
      runs: this.#runs, disputes: this.#work.disputes, files: this.#work.files, renewed: [...this.#renewed].sort(), notAnalyzed: this.#notAnalyzed,
      due: { commits: OK.has(outcome) ? 0 : await codeCommits(this.#git.repo, audited, tip).catch(() => 1), renewal: renewalDue },
      spent: { usd: this.#budget.usd, unknown: this.#budget.unknown },
      local,
    };
  }

  #time(): string {
    return (this.#options.now?.() ?? new Date()).toISOString();
  }

  #step(step: UpkeepStep): void {
    this.#options.progress?.({ step, attempt: this.#attempt });
  }

  #check(): void {
    if (this.#options.signal?.aborted) throw new Stop("cancelled", "stopped on request");
    if (!this.#store.stands(this.#settings)) throw new Stop("cancelled", "upkeep was turned off or changed while it ran, so nothing was pushed");
  }

  async #fetch(): Promise<string> {
    const tip = await fetchBranch(this.#git, this.#settings.remote, this.#settings.branch, this.#store.refs.tip, this.#options.signal);
    this.#state = { ...this.#state, tip };
    return tip;
  }

  /** All of the branch up to `commit` is settled. */
  async #settle(commit: string, renewalDue: boolean): Promise<void> {
    this.#state = { ...this.#state, audited: commit, auditedAt: this.#time(), renewalDue, pending: null };
    this.#store.saveState(this.#settings, this.#state);
    await holdCommit(this.#git, this.#store.refs.pending, null);
  }

  async #keepPending(pending: PendingAudit): Promise<void> {
    await holdCommit(this.#git, this.#store.refs.pending, pending.commit);
    this.#state = { ...this.#state, pending };
    this.#store.saveState(this.#settings, this.#state);
  }

  /** The finished audit an earlier run could not push, when it still fits the branch. */
  async #earlier(tip: string): Promise<PendingAudit | null> {
    const { pending } = this.#state;
    if (pending === null) return null;
    const { repo } = this.#git;
    if ((await resolveCommit(repo, pending.commit)) === null) return null;
    if (await isAncestor(repo, pending.commit, tip)) {
      // It did arrive, and only the answer was lost.
      await this.#settle(pending.commit, pending.renewalDue);
      return null;
    }
    return (await isAncestor(repo, pending.base, tip)) ? pending : null;
  }

  /** Lets go of what was audited so far, so that all of the range is audited again. The runs stay recorded and paid for. */
  #startOver(): null {
    this.#work = { files: [], runs: [], disputes: [], renewalDue: false };
    this.#renewed.clear();
    this.#notAnalyzed = [];
    return null;
  }

  async #audited(): Promise<[UpkeepOutcome, string | null]> {
    const { repo } = this.#git;
    const { remote, branch } = this.#settings;
    await removeLeftover(this.#git, this.#store, this.#project);
    const address = await remoteAddress(repo, remote);
    if (address === null) throw new Stop("failed", `there is no remote ${remote} any more`);
    if (addressDigest(address) !== this.#settings.address) throw new Stop("failed", `the address of ${remote} has changed since upkeep was turned on, so it would push somewhere else than was agreed to; turn it off and on again`);

    this.#check();
    this.#step("fetch");
    let tip = await this.#fetch();
    let carried = await this.#earlier(tip);
    const from = this.#state.audited;
    if (carried !== null) this.#work = carried;

    for (; ; this.#attempt += 1) {
      this.#check();
      if (!(await isAncestor(repo, from, tip))) {
        throw new Stop("gap", `the last audited commit ${short(from)} is no longer part of ${branch} on ${remote}, as after a force-push, so what changed since cannot be told; turn upkeep off and on to start from the branch as it is now`);
      }
      // Commits this audit covered were taken off the branch while it worked: what it wrote is about code that is gone.
      if (carried !== null && !(await isAncestor(repo, carried.base, tip))) carried = this.#startOver();
      if (carried === null && !this.#state.renewalDue && (await codeCommits(repo, from, tip)) === 0) {
        // Upkeep's own commits and other spec-only ones are passed over without a run (UPKEEP-08).
        await this.#settle(tip, false);
        return ["nothing-due", from === tip ? "the branch has no commit since the last audit" : "only spec files changed since the last audit"];
      }
      this.#range = from === tip ? null : { from, to: tip };
      let base = carried?.base ?? from;
      if (carried !== null && base !== tip) {
        // What was added is audited with the changes so far in place, unless somebody edited the same files: then all of it again.
        const added = new Set(await filesBetween(repo, base, tip));
        if (added.has(CONFIG_PATH) || carried.files.some((f) => added.has(f))) {
          carried = this.#startOver();
          base = from;
        }
      }
      let clean = true;
      let commit = carried?.commit ?? null;
      if (carried === null || base !== tip) {
        this.#worktree ??= await makeWorktree(this.#git, this.#store, this.#project, tip, this.#options.signal);
        await resetWorktree(this.#git, this.#worktree.repo.root, tip, carried);
        clean = await this.#audit(this.#worktree, base, tip);
        commit = await commitFilesOnly(this.#git, this.#worktree.repo, this.#work.files, commitMessage(from, tip, this.#work.runs, this.#work.disputes));
      }
      const { renewalDue } = this.#work;
      if (commit === null) {
        this.#work = { ...this.#work, files: [] };
        await this.#settle(tip, renewalDue);
        return clean ? ["verified", VERIFIED] : ["unchanged", "nothing had to change, but some of the range could not be looked at"];
      }

      carried = { ...this.#work, commit, base: tip };
      this.#check();
      // Kept before the push as well: a run killed during it finds out next time whether the commit arrived.
      await this.#keepPending(carried);
      this.#step("push");
      const pushed = await pushCommit(this.#git, remote, commit, branch, tip);
      let reason = pushed.kind === "refused" ? pushed.reason : `${branch} kept moving while upkeep worked`;
      let arrived = pushed.kind === "pushed";
      if (!arrived) {
        const before = tip;
        try {
          tip = await this.#fetch();
          arrived = await isAncestor(repo, commit, tip);
        } catch (e) {
          reason = messageOf(e);
        }
        if (!arrived && pushed.kind === "moved" && tip !== before && this.#attempt < MAX_PUSHES) continue;
      } else this.#state = { ...this.#state, tip: commit };
      if (!arrived) throw new Stop("refused", `${remote} did not take the push to ${branch}: ${reason}`);
      this.#commit = commit;
      await this.#settle(commit, renewalDue);
      return ["pushed", null];
    }
  }

  /**
   * The steps between the fetch and the commit, in the worktree at `tip`, for
   * what came after `base`. Returns whether all of it was looked at.
   */
  async #audit(worktree: UpkeepWorktree, base: string, tip: string): Promise<boolean> {
    const at = await worktree.project();
    const allow = (preview: OutboundPreview): true | { pause: string } => {
      if (!this.#store.stands(this.#settings)) return { pause: "upkeep was turned off before this was sent" };
      const refusal = this.#budget.refusal(preview);
      return refusal === null ? true : { pause: refusal };
    };
    const common = { trigger: "automatic" as const, signal: this.#options.signal, env: this.#options.env, now: this.#options.now };
    const did = (runId: string | null, files: readonly string[], disputes: readonly string[]): void => {
      if (runId !== null) this.#runs.push(runId);
      const add = (list: readonly string[], more: readonly string[]): string[] => [...new Set([...list, ...more])].sort();
      this.#work = { ...this.#work, files: add(this.#work.files, files), disputes: add(this.#work.disputes, disputes), runs: runId === null ? this.#work.runs : [...this.#work.runs, runId] };
    };
    let clean = true;
    const audits = (await codeCommits(this.#git.repo, base, tip)) > 0;
    try {
      if (audits) {
        this.#step("audit");
        // The worktree holds nothing a person typed, only what an earlier attempt of this audit wrote.
        const report = await syncCommits(at, { ...common, from: base, allowDirty: true, args: [`--from=${base}`], upkeep: { branch: this.#settings.branch } }, { approve: async ({ preview }) => allow(preview) });
        this.#budget.add(report.usage, report.preview);
        did(report.runId, report.write.filesWritten, report.documents.flatMap((d) => [...d.disputed, ...d.updated].map((x) => x.address)));
        this.#notAnalyzed = [...this.#notAnalyzed, ...report.notAnalyzed, ...report.uncovered.map((what) => ({ what, reason: "no document covers it" }))];
        if (report.outcome !== "written" && report.outcome !== "unchanged") {
          const outcome = report.outcome === "paused" || report.outcome === "cancelled" || report.outcome === "not-analyzed" ? report.outcome : "failed";
          throw new Stop(outcome, report.reason ?? report.errors[0]?.message ?? "the audit did not finish; its run says why");
        }
        clean = report.reason === VERIFIED || (report.outcome === "written" && report.notAnalyzed.length === 0 && report.uncovered.length === 0);
      }

      // Rechecks of the tests this range affected go here (Flow, step 3; keeper.checks#CHECK-06): after the
      // rules are what the code does, before their citations are renewed. Like the two steps around it: ask
      // `allow` before sending, `#budget.add` and `did` afterwards, and leave to a later run what did not finish.

      if (audits || this.#state.renewalDue || this.#work.renewalDue) {
        this.#check();
        this.#step("renew");
        const renewal = await renewCitations(at, { ...common, command: "upkeep", args: ["renew"] }, { approve: async ({ preview }) => allow(preview) });
        this.#budget.add(renewal.usage, renewal.preview);
        did(renewal.runId, renewal.filesWritten, []);
        for (const r of renewal.results) if (r.result === "renewed") this.#renewed.add(r.address);
        if (renewal.outcome === "cancelled") throw new Stop("cancelled", "stopped on request");
        // The audit stands without it: it is pushed, and the citations are renewed by the next run. Where nothing could be asked, asking again would not help.
        const due = !renewal.ok && !(renewal.outcome === "not-analyzed" && renewal.usage === null);
        this.#work = { ...this.#work, renewalDue: due };
        if (due) this.#notAnalyzed = [...this.#notAnalyzed, { what: "stale citations", reason: renewal.reason ?? renewal.errors[0]?.message ?? "they could not be renewed" }];
        clean &&= !due;
      }
    } finally {
      bringRunsHome(at.projectRoot, this.#project);
    }
    const strange = this.#work.files.find((f) => !(below(at.specRoot, f) && f.endsWith(".md")) && !below(EVIDENCE_DIR, f));
    if (strange !== undefined) throw new Stop("failed", `${strange} is neither a spec nor an evidence file, so nothing was committed`);
    return clean;
  }

  /** UPKEEP-10. In a checkout it holds the project's lock, so that no command there is reading or writing specs meanwhile. */
  #bringLocalAlong(): Promise<LocalCopy> {
    const { remote, branch } = this.#settings;
    return fastForward(this.#git, remote, branch, this.#state.audited, async (checkout, move) => {
      const root = join(checkout, this.#git.repo.prefix);
      if (!existsSync(join(root, STATE_DIR))) return move();
      let lock;
      try {
        lock = acquireLock({ projectRoot: root, specRoot: this.#project.specRoot }, "upkeep");
      } catch (e) {
        if (!(e instanceof LockHeldError)) throw e;
        return { kind: "left", reason: `${e.message}; the next upkeep tries again`, suggest: "git pull --rebase" };
      }
      try {
        return await move();
      } finally {
        lock.release();
      }
    });
  }
}
