/**
 * Documents: read spec files from bytes into front matter, sections, rules,
 * examples and markers, each with exact UTF-8 byte spans, and validate them.
 * Nothing here writes, and nothing here serializes a document.
 */
export { SourceText, findInvalidUtf8, sliceBytes } from "./source.ts";
export type { LineEnd, LineEnding, Position, Span } from "./source.ts";

export {
  DOCUMENT_ID_PATTERN,
  LOCAL_ID_PATTERN,
  formatAddress,
  isBarePrefix,
  isDocumentId,
  isLocalId,
  nextLocalId,
  parseAddress,
  parseLocalId,
  parseMarker,
  parseRuleReference,
} from "./ids.ts";
export type { Address, LocalIdParts, MarkerKind, MarkerValue, RuleLabel } from "./ids.ts";

export { compareDiagnostics, hasErrors } from "./diagnostics.ts";
export type { Diagnostic, DiagnosticCode, Severity } from "./diagnostics.ts";

export {
  DOCUMENT_KINDS,
  DOCUMENT_STATUSES,
  FrontMatterSchema,
  LINK_RELS,
  SUPPORTED_SCHEMA,
} from "./frontmatter.ts";
export type {
  DocumentKind,
  DocumentLink,
  DocumentStatus,
  FrontMatter,
  FrontMatterData,
  FrontMatterField,
  LinkRel,
} from "./frontmatter.ts";

export {
  activeRules,
  allocateLocalId,
  archivedRules,
  examplesFor,
  findRule,
  findSection,
  findSubSection,
  parseDocument,
  ruleInForce,
  staleTagIds,
  subSectionKey,
  tagsFor,
  usedLocalIds,
} from "./document.ts";
export type { ItemSection, Marker, Section, SectionRole, SpecDocument, SpecItem, SubSection } from "./document.ts";

export {
  MAX_TAG_KEY_CHARS,
  MAX_TAG_VALUE_CHARS,
  TAG_KEY_PATTERN,
  TagKeySchema,
  TagValueSchema,
  formatTags,
  tagValues,
} from "./tags.ts";
export type { FrontMatterTags, RuleTagEntry, TagEntry, Tags } from "./tags.ts";

export {
  CARDINALITIES,
  CONCEPT_KINDS,
  MODEL_SECTION,
  ModelSchema,
  PROPERTY_NAME_PATTERN,
  SLUG_PATTERN,
  actingEntries,
  aliasDrift,
  buildVocabulary,
  checkModel,
  findMentions,
  isFormOf,
  isPlainWord,
  readModel,
  resolveName,
  unreachableStates,
  vocabularyKey,
} from "./domain.ts";
export type {
  Actor,
  AliasDrift,
  Cardinality,
  Concept,
  ConceptKind,
  DomainModel,
  Located,
  Mention,
  Mentions,
  ModelBlock,
  ModelData,
  ModelProblem,
  ModelRead,
  ModelSectionInput,
  ModelValue,
  Relation,
  StateAxis,
  Transition,
  UnknownReference,
  Vocabulary,
  VocabularyEntry,
  VocabularyTerm,
} from "./domain.ts";

export { buildSpecSet, resolveAddress, resolveRule } from "./set.ts";
export type { Resolution, RuleResolution, SetDomain, SpecSet } from "./set.ts";

export { GENERATED_MARKER, isGeneratedBook, renderBook } from "./book.ts";
export type { Book, BookEntry } from "./book.ts";

export { CHARACTERS_PER_TOKEN, ProjectSizeSchema, SIZE_PARTS, SpecSizeSchema, addSizes, documentSize, emptySize, estimateTokens, formatSize, projectSize } from "./sizes.ts";
export type { PartSize, ProjectSize, SizePart, SpecSize } from "./sizes.ts";

export { loadSpecSet } from "./load.ts";
export type { SpecLocation } from "./load.ts";
