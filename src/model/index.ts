/**
 * The model: one interface over a live provider (headless Claude Code) and
 * recorded responses, with what goes out under control and what comes back
 * checked (NEW-03, NEW-04, GIT-04, GIT-08, PRV-01 to PRV-03).
 *
 * A command, inside `withRun(project, { ..., redact: model.redactor.text }, ...)`:
 * `openModel`, `readSources`, `model.prepare`, `model.preview` to `run.preview`,
 * consent, `sendInRun`, `readSources` of `citedPaths`, `verify...Response`.
 * Verified items then become edit operations for `run.apply`; there is no other
 * way from a response to a file.
 */
export * from "./schema.ts";
export { ModelError } from "./provider.ts";
export type { ModelFailure, ModelProvider, ProviderRequest, ProviderResponse, RenderedPrompt, RequestType } from "./provider.ts";
export { REPLAY_VARIABLE, openModel, sendInRun } from "./model.ts";
export type { Model, ModelAnswer, OpenModelOptions, PreparedRequest } from "./model.ts";
export { KIND_GUIDE, MODEL_GUIDE, documentRequest, syncRequest } from "./prompts.ts";
export { readingRequest, writingRequest } from "./findings.ts";
export type { ReadingInput, WritingInput } from "./findings.ts";
export type { DocumentInput, FeatureLine, KnownRule, SyncInput } from "./prompts.ts";
export { canonicalWording, checksFor, citesInFiles, citesInMaterial, domainEntries, domainRequest, verifyDomain } from "./domain.ts";
export type { DomainChecks, DomainDocument, DomainFinding, DomainInput, DomainRule, DroppedDomain, KeptActor, KeptConcept, KeptTransition, VerifiedDomain } from "./domain.ts";
export { AuditResponseSchema, REMOVAL_CATEGORIES, auditRequest } from "./audit.ts";
export type { AuditInput, AuditResponse, AuditedDocument, AuditedRule, ProposedCorrection, ProposedNewDocument, RemovalCategory } from "./audit.ts";
export { NOT_RECORDED, OverviewResponseSchema, checkedReason, fitRules, organization, overviewRequest, productSections } from "./overview.ts";
export type { OverviewDocument, OverviewInput, OverviewResponse, OverviewRule } from "./overview.ts";
export { MAX_STATEMENTS, ProposedCitationSchema, SessionResponseSchema, SessionStatementSchema, isAfter, segments, sessionRequest, verifySessionResponse } from "./session.ts";
export type { ProposedCitation, RejectedStatement, SessionInput, SessionResponse, SessionStatement, VerifiedCitation, VerifiedStatement } from "./session.ts";
export { MAX_FILE_BYTES, blockedPaths, estimate, explainUnreadable, formatPreview, outboundItem, readSources, splitSources } from "./outbound.ts";
export type { Estimate, OutboundItem, ReadableProject, SourceFile, SourceMap, UnreadableReason } from "./outbound.ts";
export { checkEvidence, citedPaths, composeRules, findQuote, numbersIn, verifyDocumentResponse, verifyReading, verifySyncResponse } from "./verify.ts";
export type { CheckedFinding, ComposedRule, DroppedTest, Rejected, RejectionCode, SyncContext, Verified, VerifiedDocument, VerifiedFinding, VerifiedRule } from "./verify.ts";
export { MAX_PROMPT_BYTES, MAX_TURNS, checkClaudeLogin, claudeArguments, claudeCodeProvider, claudeEnvironment, findClaude, ignoredBillingVariables, isInside, outsidePath } from "./claude.ts";
export { replayProvider } from "./replay.ts";
