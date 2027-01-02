/**
 * The safe write path (APP-02 to APP-06, APP-08). Every command that changes a spec
 * file or its evidence builds a `WriteRequest` and hands it to a run
 * (src/runs/), which calls `applyChanges` and records what it did (SEE-01).
 */
export { applyChanges } from "./apply.ts";
export type { PlannedDocument, WriteOptions, WriteRequest } from "./apply.ts";
export type {
  Actor,
  ChangeStep,
  DocumentChange,
  EvidenceDraft,
  EvidenceUpdate,
  SkipReason,
  SkippedRule,
} from "./plan.ts";
export { formatWriteSummary, writeFailed } from "./summary.ts";
export type { EvidenceRejection, SkippedFile, WriteOutcome, WriteSummary } from "./summary.ts";
export { LOCK_PATH, LockHeldError, acquireLock, adoptLock, isLockLive, withProjectLock } from "./lock.ts";
export type { ProjectLock } from "./lock.ts";
export { PathRejectedError, checkWritePath } from "./paths.ts";
export type { WriteArea } from "./paths.ts";
export { readIfExists, replaceFile, swapFile } from "./atomic.ts";
export type { WriteObserver, WriteStep } from "./atomic.ts";
export { unifiedDiff } from "./diff.ts";
export { noteOwnWrites, ownRules, ownWrites, sameAsOwn } from "./own.ts";
export type { OwnRule, OwnRules } from "./own.ts";
