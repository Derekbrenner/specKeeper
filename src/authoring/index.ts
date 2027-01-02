/**
 * Authoring: what it takes to write a project's specification through tools
 * alone, without editing a spec or evidence file by hand.
 *
 * - `listDocuments`, `getDocument`: what is there, with its prose.
 * - `writeDocument`, `removeDocument`: create a document, write its prose
 *   sections, title, paths and links, and delete one with no rule left.
 * - `addRequirements`: several rules in one write, observed with checked
 *   citations (basis `code`) or confirmed and unimplemented (basis `request`).
 * - `moveRequirements`: rules to another document, with all that is theirs.
 * - `listDecisions`, `recordDecisions`: the decisions document.
 * - `listDomain`, `recordDomain`, `inspectConcept`, `checkImpact`,
 *   `loadWorld`: the domain model, which agents keep and nothing but validation holds back.
 * - `adoptEdits`: the reconcile step after spec files were edited directly.
 * - `checkProject`: `check`, and what the playbook expects and is missing.
 *
 * Every write goes through the run lifecycle. None calls a model.
 */
export { REFINES } from "./common.ts";
export type { AuthoringOptions } from "./common.ts";
export { getDocument, listDocuments, removeDocument, writeDocument } from "./documents.ts";
export type { DocumentDetail, DocumentOutline, DocumentRule, RemoveDocumentReport, WriteDocumentReport } from "./documents.ts";
export { addRequirements, moveRequirements } from "./rules.ts";
export type { AddRequirementsReport, AddedRequirement, MoveRequirementsReport } from "./rules.ts";
export { DECISIONS_HEADING, QUESTIONS_HEADING, decisionsOf, defaultDecisionsId, listDecisions, recordDecisions, splitEntries } from "./decisions.ts";
export type { Decision, DecisionRecord, OpenQuestion, RecordDecisionsReport, RecordedEntry } from "./decisions.ts";
export { DOMAIN_INTENT, DOMAIN_TITLE, checkImpact, defaultDomainId, describeDomain, inspectConcept, listDomain, loadWorld, outlineDomain, recordDomain } from "./domain.ts";
export type {
  ConceptInspection,
  DomainActor,
  DomainCitations,
  DomainConcept,
  DomainEntryType,
  DomainListing,
  DomainOutline,
  DomainRule,
  DomainTransition,
  ImpactReport,
  ImpactRule,
  MentioningRule,
  OutlineActor,
  OutlineConcept,
  OutlineTransition,
  RecordDomainReport,
  RecordedDomainEntry,
  TouchingTransition,
  TransitionRole,
  WorldReport,
} from "./domain.ts";
export { AdoptSchema, adoptEdits } from "./adopt.ts";
export type { AdoptInput, AdoptReport, LabelChange, Unreconciled } from "./adopt.ts";
export { adviseProject, adviseSet, checkProject, implementationNames } from "./advice.ts";
export type { Advice, AdviceCode, ProjectCheck } from "./advice.ts";
export {
  AddRequirementsSchema,
  CheckImpactSchema,
  DecisionSchema,
  DomainActorSchema,
  DomainConceptSchema,
  DomainTransitionSchema,
  InspectConceptSchema,
  LoadWorldSchema,
  MAX_DETAIL_CHARS,
  MAX_DOMAIN_ENTRIES,
  MAX_ENTRIES,
  MAX_FIELD_CHARS,
  MAX_MOVED,
  MAX_REQUIREMENTS,
  MAX_SECTIONS,
  MAX_SECTION_CHARS,
  MAX_WORLD_DEPTH,
  MoveRequirementsSchema,
  NewRequirementSchema,
  QuestionSchema,
  RecordDecisionsSchema,
  RecordDomainSchema,
  RemoveDocumentSchema,
  WORLD_RULES,
  WriteDocumentSchema,
} from "./schema.ts";
export type {
  AddRequirementsInput,
  CheckImpactInput,
  DomainActorInput,
  DomainConceptInput,
  DomainTransitionInput,
  InspectConceptInput,
  LoadWorldInput,
  MoveRequirementsInput,
  NewRequirementInput,
  RecordDecisionsInput,
  RecordDomainInput,
  RemoveDocumentInput,
  WriteDocumentInput,
} from "./schema.ts";
