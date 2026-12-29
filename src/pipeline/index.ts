/**
 * Pipelines: the commands that call a model, as functions the CLI and the
 * workspace server share (README, "Language and stack").
 *
 * `documentCode` is `speckeeper document`. A server starts it without
 * awaiting it, learns the run's ID from the `started` event, answers the
 * `approve` hook when the person has seen the preview, follows the run record
 * with `watchRuns` and stops it with `requestCancel`.
 *
 * `syncCommits` is `speckeeper sync`, started, approved, watched and stopped
 * the same way. For an automatic sync (UI-09) a server calls it with
 * `trigger: "automatic"` when HEAD has moved, and its `approve` hook may
 * answer `{ pause: reason }` to record the run as paused instead of sending.
 *
 * `importSession` is `speckeeper session` and takes the same hooks. It resolves
 * without a `started` event, and without a run, when the export is invalid or
 * matches no commit.
 */
export { OFFLINE_REASON, documentCode } from "./document.ts";
export type { ApprovalRequest, DocumentEvent, DocumentHooks, DocumentOptions, DocumentOutcome, DocumentPlan, DocumentReport, DocumentResult } from "./document.ts";
export { PICK_MODEL, pickFolders } from "./pick.ts";
export type { PickHooks, PickOptions, PickReport } from "./pick.ts";
export { pathsFor } from "./paths.ts";
export { DEFAULT_BUDGET_BYTES, classifyFile, planDocuments, selectFiles } from "./plan.ts";
export type { FileClass, PlannedDocument } from "./plan.ts";
export { normalizeRoot, surveyFiles } from "./survey.ts";
export type { Survey, SurveyProject } from "./survey.ts";
export { normalizeRuleText, sortProposals } from "./match.ts";
export type { MatchKind, MatchedProposal, SortedProposals, SuppressedProposal } from "./match.ts";
export { documentCommandFor, syncCommits } from "./sync.ts";
export type { SyncApprovalRequest, SyncDocumentResult, SyncEvent, SyncHooks, SyncOptions, SyncOutcome, SyncPlan, SyncReport } from "./sync.ts";
export { decideOutcomes } from "./outcomes.ts";
export type { DisputeNote, OutcomeContext, Outcomes } from "./outcomes.ts";
export { MAX_HUNK_LINES, hunkText, hunkTouches, splitHunks } from "./hunks.ts";
export type { Hunk } from "./hunks.ts";
export { importSession } from "./session.ts";
export type { SessionApprovalRequest, SessionHooks, SessionImport, SessionOptions, SessionOutcome, SessionPlan, SessionProgress, SessionReport } from "./session.ts";
export { WINDOW_AFTER_MS, matchSession, namesPath, namesRule, wroteQuote } from "./session-match.ts";
export type { MatchInput, MatchResult, MatchedCommit, SessionMatch } from "./session-match.ts";
export { decideSession, notExplicit } from "./session-outcomes.ts";
export type { DecisionContext, ProposedRationale, SessionDecisions, SessionUse, UnusedStatement } from "./session-outcomes.ts";
