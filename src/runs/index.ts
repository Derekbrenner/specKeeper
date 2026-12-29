/**
 * Runs: every command that writes does so as a run, and leaves a record of it
 * in `.speckeeper/local/runs/` (REV-07, SEE-01).
 *
 * - `withRun` and `Run`: for a command that does its work in steps.
 * - `applyAsRun`: for a command that is one write.
 * - `listRuns`, `getRun`, `watchRuns`, `requestCancel`, `ruleHistory`: for
 *   `speckeeper runs` and the workspace.
 */
export * from "./schema.ts";
export { Run, RunCancelledError, applyAsRun, touchedRules, withRun } from "./run.ts";
export type { EndOutcome, RecordedWrite, RunStart, RunWriteOptions, UsageReport } from "./run.ts";
export { RUNS_DIR, getRun, listRuns, matchesRun, requestCancel, watchRuns } from "./store.ts";
export type { RunEvent, RunFilter, RunPage, RunQuery, RunWatch, UnreadableRun } from "./store.ts";
export { localContents, purgeLocal } from "./purge.ts";
export type { LocalContents } from "./purge.ts";
