/**
 * Review: what asks for a decision, and the decisions (REV-01 to REV-08,
 * NEW-06, NEW-08, NEW-10). `loadReview` is behind `status` and the workspace
 * inbox; `confirmRules`, `editAndConfirmRule` (`confirm --text`), `rejectRule`,
 * `resolveDispute` (GIT-06) and `setReviewMode` (`review`) are behind the
 * commands and buttons of those names. `loadSyncState` is what `sync` left for
 * `status`: the last synced commit and the code no document covers.
 */
export * from "./schema.ts";
export { MAX_WORTH_CONFIRMING, addressedRules, buildReview, reviewRule, strictFailures } from "./model.ts";
export type { AddressedRule, ReviewInput } from "./model.ts";
export { loadReview } from "./load.ts";
export { DETACHED_BRANCH, SYNC_STATE_PATH, loadSyncState, readSyncFile, syncStart, writeBranchState } from "./sync-state.ts";
export type { BranchSyncState, SyncFile, SyncStart, SyncState } from "./sync-state.ts";
export { resolveDispute } from "./resolve.ts";
export type { Resolution, ResolveReport, ResolveTarget } from "./resolve.ts";
export { confirmRules, rejectRule } from "./actions.ts";
export type { ActionOptions, ActionTarget, ConfirmOutcome, ConfirmReport, RejectReport } from "./actions.ts";
export { editAndConfirmRule } from "./edit.ts";
export type { EditConfirmReport, EditTarget } from "./edit.ts";
export { setReviewMode } from "./mode.ts";
export type { ReviewModeReport } from "./mode.ts";
