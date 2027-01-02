/** Document IDs, local rule IDs, addresses and markers (DOC-01 to DOC-03). */

export const DOCUMENT_ID_PATTERN = /^[a-z][a-z0-9_.-]*$/;
export const LOCAL_ID_PATTERN = /^[A-Z][A-Z0-9_-]*$/;

export function isDocumentId(value: string): boolean {
  return DOCUMENT_ID_PATTERN.test(value);
}

export function isLocalId(value: string): boolean {
  return LOCAL_ID_PATTERN.test(value);
}

export interface LocalIdParts {
  /** `LASER` for `LASER-01`, and for the bare tag `LASER`. */
  readonly prefix: string;
  /** `1` for `LASER-01`; null for a bare prefix that has no number yet. */
  readonly number: number | null;
}

/**
 * Splits a local ID into prefix and number. An ID without a trailing
 * `-digits` part is a bare prefix waiting for `check --fix` to allocate it.
 */
export function parseLocalId(id: string): LocalIdParts {
  const m = /^(.+)-(\d+)$/.exec(id);
  if (m) return { prefix: m[1]!, number: Number(m[2]) };
  return { prefix: id, number: null };
}

/** True for a tag such as `SHIELD` that has no allocated number. */
export function isBarePrefix(id: string): boolean {
  return parseLocalId(id).number === null;
}

/**
 * The next ID for a prefix: one above every used ID with that prefix,
 * zero-padded to at least two digits. Pass every ID in the document, active
 * and archived, so an archived ID is never reused.
 */
export function nextLocalId(prefix: string, usedIds: Iterable<string>): string {
  let max = 0;
  for (const id of usedIds) {
    const parts = parseLocalId(id);
    if (parts.prefix === prefix && parts.number !== null && parts.number > max) max = parts.number;
  }
  return `${prefix}-${String(max + 1).padStart(2, "0")}`;
}

export interface Address {
  readonly documentId: string;
  /** Null when the address names a whole document. */
  readonly localId: string | null;
}

/** Parses `doc#ID` or a bare document ID. Returns null when it is neither. */
export function parseAddress(value: string): Address | null {
  const hash = value.indexOf("#");
  if (hash < 0) return isDocumentId(value) ? { documentId: value, localId: null } : null;
  const documentId = value.slice(0, hash);
  const localId = value.slice(hash + 1);
  if (!isDocumentId(documentId) || !isLocalId(localId)) return null;
  return { documentId, localId };
}

/**
 * Parses what names one rule: `doc#ID`, or the rule's ID alone, whose
 * document is then null (ADDR-01). A document ID is lower case and a rule's
 * upper case, so neither is taken for the other. Null when it names no rule.
 */
export function parseRuleReference(value: string): { readonly documentId: string | null; readonly localId: string } | null {
  if (isLocalId(value)) return { documentId: null, localId: value };
  const address = parseAddress(value);
  return address === null || address.localId === null ? null : { documentId: address.documentId, localId: address.localId };
}

export function formatAddress(documentId: string, localId: string): string {
  return `${documentId}#${localId}`;
}

export type MarkerKind = "observed" | "disputed" | "superseded" | "retired" | "unknown";

export interface MarkerValue {
  readonly kind: MarkerKind;
  /** The superseding ID for `{superseded ID}`, otherwise null. */
  readonly target: string | null;
}

/** Interprets the text between a marker's braces. */
export function parseMarker(inner: string): MarkerValue {
  if (inner === "observed") return { kind: "observed", target: null };
  if (inner === "disputed") return { kind: "disputed", target: null };
  if (inner === "retired") return { kind: "retired", target: null };
  const m = /^superseded[ \t]+(\S+)$/.exec(inner);
  if (m && isLocalId(m[1]!)) return { kind: "superseded", target: m[1]! };
  return { kind: "unknown", target: null };
}

/** How far to trust a rule. A rule with no marker is confirmed. */
export type RuleLabel = "observed" | "confirmed" | "disputed" | "superseded" | "retired" | "unknown";
