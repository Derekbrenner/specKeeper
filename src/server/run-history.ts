/**
 * What the run records say about each rule (UI-07): which run added, rewrote,
 * confirmed or disputed it. Read through the store of src/runs, never written.
 * The routes over runs are in runs.ts.
 */
import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { SpecLocation } from "../documents/index.ts";
import { RUNS_DIR, RUN_ID_PATTERN, getRun } from "../runs/index.ts";
import type { RunDetail, TouchedRule } from "../runs/index.ts";
import type { RuleRun } from "./shared/model.ts";

/** The rule history of every record that can be read, as of one moment. */
export interface RunHistory {
  /**
   * Changes when the history does, and only then: a run that moves a step on
   * leaves it alone. Empty when no record touches a rule.
   */
  readonly revision: string;
  /** Per rule address, newest run first. */
  readonly byRule: ReadonlyMap<string, readonly RuleRun[]>;
  /** Every command a readable record names, sorted: `document`, `sync`, `add`, `mcp.add_requirement` and so on. */
  readonly commands: readonly string[];
}

export const NO_HISTORY: RunHistory = { revision: "", byRule: new Map(), commands: [] };

/** The changes that write a rule's wording, and so its evidence entry. */
const WRITES: readonly RuleRun["change"][] = ["added", "rewritten", "replacement"];

/** The newest run that wrote the rule, of a history as `RunHistory.byRule` holds it. */
export function writingRun(runs: readonly RuleRun[] | null | undefined): string | null {
  return runs?.find((r) => !r.uncertain && WRITES.includes(r.change))?.runId ?? null;
}

/** The newest run that raised a dispute on the rule. */
export function disputingRun(runs: readonly RuleRun[] | null | undefined): string | null {
  return runs?.find((r) => !r.uncertain && r.change === "disputed")?.runId ?? null;
}

interface Entry {
  readonly run: Pick<RunDetail, "id" | "command" | "trigger" | "startedAt" | "outcome">;
  readonly touched: readonly TouchedRule[];
  /** Of a write the run was in the middle of. */
  readonly pending: readonly TouchedRule[];
}

export interface RunIndex {
  /** The history as the records on disk have it now. Reads only records that are new or may have changed. Never throws. */
  readonly history: () => Promise<RunHistory>;
}

/**
 * Keeps the rule history of the run records without reading every record on
 * every request: a finished record never changes, so it is read once.
 */
export function openRunIndex(location: SpecLocation): RunIndex {
  /** Per run ID: what its file looked like when read, and what it said. Null: it cannot be read. */
  const cache = new Map<string, { stamp: string; entry: Entry | null }>();
  let current = NO_HISTORY;
  let working: Promise<RunHistory> | null = null;

  const refresh = async (): Promise<RunHistory> => {
    const dir = join(location.projectRoot, RUNS_DIR);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      names = [];
    }
    const ids = names.flatMap((n) => (n.endsWith(".json") && RUN_ID_PATTERN.test(n.slice(0, -5)) ? [n.slice(0, -5)] : [])).sort();
    let changed = false;
    const present = new Set(ids);
    for (const id of [...cache.keys()]) if (!present.has(id) && cache.delete(id)) changed = true;
    for (const id of ids) {
      let stamp: string;
      try {
        const s = await stat(join(dir, `${id}.json`));
        stamp = `${s.size}:${s.mtimeMs}:${s.ino}`;
      } catch {
        if (cache.delete(id)) changed = true;
        continue;
      }
      const known = cache.get(id);
      // A running record is read again: whether its process still lives is not in the file.
      if (known && known.stamp === stamp && known.entry?.run.outcome !== "running") continue;
      let entry: Entry | null = null;
      try {
        const run = await getRun(location, id);
        if (run === null) {
          if (cache.delete(id)) changed = true;
          continue;
        }
        entry = {
          run: { id: run.id, command: run.command, trigger: run.trigger, startedAt: run.startedAt, outcome: run.outcome },
          touched: run.touched,
          pending: run.pendingWrite?.touched ?? [],
        };
      } catch {
        entry = null; // Damaged, or of a newer version. The activity view says so.
      }
      if (!known || JSON.stringify(known.entry) !== JSON.stringify(entry)) changed = true;
      cache.set(id, { stamp, entry });
    }
    if (!changed) return current;

    const byRule = new Map<string, RuleRun[]>();
    const hash = createHash("sha256");
    for (const id of ids.reverse()) {
      const entry = cache.get(id)?.entry;
      if (!entry || entry.touched.length + entry.pending.length === 0) continue;
      hash.update(JSON.stringify(entry));
      const { run } = entry;
      const add = (list: readonly TouchedRule[], uncertain: boolean): void => {
        for (const { address, change, other } of list) {
          const runs = byRule.get(address) ?? [];
          runs.push({ runId: run.id, command: run.command, trigger: run.trigger, startedAt: run.startedAt, outcome: run.outcome, change, other, uncertain });
          byRule.set(address, runs);
        }
      };
      add(entry.touched, false);
      add(entry.pending, true);
    }
    const commands = [...new Set([...cache.values()].flatMap((c) => (c.entry ? [c.entry.run.command] : [])))].sort();
    current = { revision: byRule.size === 0 ? "" : hash.digest("hex").slice(0, 12), byRule, commands };
    return current;
  };

  return {
    history: () => {
      working ??= refresh()
        .catch(() => current)
        .finally(() => {
          working = null;
        });
      return working;
    },
  };
}
