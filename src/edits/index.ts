/**
 * Edits: pure functions from a document's bytes and typed operations to new
 * bytes, or a typed refusal (APP-02). No file system, Git or model. Writing
 * the bytes safely is the caller's job (APP-03).
 */
export {
  ACTIVE_LABELS,
  AddOperationSchema,
  AllocateIdsOperationSchema,
  CutOperationSchema,
  DropStaleTagsOperationSchema,
  EditOperationSchema,
  ItemTextSchema,
  NewRuleIdSchema,
  NewRuleSchema,
  PrefixSchema,
  RemoveOperationSchema,
  RetireOperationSchema,
  RewriteOperationSchema,
  RULE_SECTIONS,
  RuleIdSchema,
  SectionHeadingSchema,
  SetMarkerOperationSchema,
  SetMetaOperationSchema,
  SetSectionOperationSchema,
  SetSubSectionOperationSchema,
  SubSectionNameSchema,
  SubSectionProseSchema,
  isRuleSection,
  SupersedeOperationSchema,
  TagOperationSchema,
  TagsInputSchema,
  describeIssues,
  examplesOf,
} from "./operations.ts";
export type {
  ActiveLabel,
  AddOperation,
  AllocateIdsOperation,
  CutOperation,
  DropStaleTagsOperation,
  EditOperation,
  NewRule,
  RemoveOperation,
  RetireOperation,
  RewriteOperation,
  SetMarkerOperation,
  SetMetaOperation,
  SetSectionOperation,
  SetSubSectionOperation,
  SupersedeOperation,
  TagOperation,
  TagsInput,
} from "./operations.ts";

export type { EditEffect, EditFailure, EditFailureReason, EditResult, EditSuccess } from "./result.ts";

export { applyOperation, applyOperations, parseOperation, setSubSectionProse } from "./apply.ts";
export type { EditOptions } from "./apply.ts";

export { NewDocumentSchema, createDocument } from "./create.ts";
export type { NewDocument } from "./create.ts";
