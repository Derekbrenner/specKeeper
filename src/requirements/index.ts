/**
 * Requirements: every rule with its implementation status beside its trust
 * label, and what a person or an agent acting for one does about them.
 *
 * - `loadRequirements`, `buildRequirements`: the list, with filters. Behind
 *   `speckeeper requirements` and the MCP tool `list_requirements`.
 * - `addRequirement`, `markImplemented`, `clearImplementation`: behind
 *   `speckeeper add`, `speckeeper implement` and the MCP tools.
 * - `tagRules`, `groupRequirements`: tags on rules and documents, and counts per tag.
 * - `repairCitations`: citations follow code that only moved.
 * - `copyRequirements`: behind `speckeeper copy`.
 *
 * Status is worked out from evidence and the cited files (`ruleStatus`); it
 * is never written in the Markdown and is not part of the review model.
 */
export { STATUS_TAGS, checkCode, checkTest, evidenceInForce, isKnownStatus, locateQuote, ruleStatus, statusFilter, statusPhrase, testNamed } from "./status.ts";
export type { CitationState, CitedCode, CitedTest, KnownStatus, RequirementStatus, SourceReader, SourceText, StatusReport } from "./status.ts";
export { buildRequirements, documentCovers, removedRequirements, requirementOrigin, toRequirement } from "./model.ts";
export type {
  CoveredPath,
  RemovedRequirement,
  ReplacedWording,
  Requirement,
  RequirementChange,
  RequirementCounts,
  RequirementLabel,
  RequirementOrigin,
  RequirementsFilter,
  RequirementsInput,
  RequirementsModel,
} from "./model.ts";
export { citedPaths, coveredPaths, findRequirement, loadRequirement, loadRequirements, readWorkingTree } from "./load.ts";
export type { LoadRequirementsOptions, LostQuote, RequirementDetail } from "./load.ts";
export {
  AddRequirementSchema,
  AddressSchema,
  ClearImplementationSchema,
  CodeReferenceSchema,
  DocumentIdSchema,
  MAX_EXAMPLES,
  MAX_NOTE_CHARS,
  MAX_QUOTE_CHARS,
  MAX_REFERENCES,
  MAX_TEXT_CHARS,
  MAX_TAG_TARGETS,
  MarkImplementedSchema,
  MarkUncitedSchema,
  RemoveRequirementSchema,
  RewordRequirementSchema,
  TagRulesSchema,
  TestReferenceInputSchema,
} from "./schema.ts";
export type { AddRequirementInput, ClearImplementationInput, CodeReference, MarkImplementedInput, MarkUncitedInput, RemoveRequirementInput, RewordRequirementInput, TagRulesInput, TestReferenceInput } from "./schema.ts";
export { addRequirement, checkCitations, clearImplementation, defaultPrefix, documentPathFor, markImplemented } from "./actions.ts";
export type { Acting, AddRequirementReport, CheckedCitations, CitationProblem, ImplementReport, RequirementActionOptions } from "./actions.ts";
export { formatRepairs, repairBeside, repairCitations } from "./repair.ts";
export type { AmbiguousCitation, CarriedRepairs, CitationRepair, RepairOptions, RepairReport } from "./repair.ts";
export { dismissRemoval, removeRequirement, rewordRequirement } from "./planning.ts";
export type { RemoveReport, RewordReport } from "./planning.ts";
export { markUncited } from "./mark.ts";
export type { MarkUncitedReport } from "./mark.ts";
export { tagRules } from "./tag-rules.ts";
export type { TagReport, TagResult } from "./tag-rules.ts";
export { dimensionsInUse, groupRequirements, inspectTags, matchesTags, tagFilters } from "./tags.ts";
export type { DimensionInUse, GroupCounts, RequirementGroup, RequirementGroups, TagFilter, TagFinding, TagFindingCode } from "./tags.ts";
export { DISPUTED_SIDES, copyRequirements } from "./copy.ts";
export type { CopiedDocument, CopyReport, CopyTarget, DisputedSide, HeldRule } from "./copy.ts";
