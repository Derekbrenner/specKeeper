/**
 * Evidence: provenance per rule, kept beside the Markdown and never above it
 * (DOC-07, DOC-08, DOC-11). Reading and pure functions only. Evidence is
 * written by `applyChanges` in src/write.
 */
export * from "./schema.ts";
export {
  digestText,
  emptyEvidence,
  evidencePath,
  examplesDigest,
  isEmptyEvidence,
  isMarkedUncited,
  loadEvidence,
  parseEvidence,
  sameEvidence,
  serializeEvidence,
  spentIds,
  supplant,
} from "./file.ts";
export type { EvidenceMap, EvidenceParse } from "./file.ts";
export { everyDocumentRead, inspectEvidence, mayRewrite, repairEvidence, ruleProvenance } from "./inspect.ts";
export type { EvidenceFinding, EvidenceFindingCode, EvidenceRepair, RepairContext, RuleProvenance } from "./inspect.ts";
export { readCitedLines, readInside } from "./cited.ts";
export type { CitedLines, CitedReference } from "./cited.ts";
export { changeDigest } from "./change.ts";
export { findRejection, sourceLines } from "./rejection.ts";
export type { Rejection, RuleProposal } from "./rejection.ts";
