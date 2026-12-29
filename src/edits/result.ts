import type { Diagnostic, SpecDocument } from "../documents/index.ts";
import type { ActiveLabel } from "./operations.ts";

/** Why an edit was refused. Nothing is produced when one is. */
export type EditFailureReason =
  /** The operation, or the input to `createDocument`, does not match its schema. */
  | "invalid-operation"
  /** The document cannot be written to: malformed, unknown schema or marker, duplicate IDs (DOC-06). */
  | "not-writable"
  /** No rule with that ID in the document. */
  | "unknown-rule"
  /** The rule is in History, or carries `{superseded}` or `{retired}`. */
  | "rule-archived"
  /** The ID for a new rule is already used by an active or archived item. */
  | "duplicate-id"
  /** The rule's label is not one the operation allows or its `expectLabel` names. */
  | "label-mismatch"
  /** The edited document has errors the original did not, or is no longer writable. */
  | "new-errors"
  /** The edited bytes did not parse to the rules and examples the operation should give. */
  | "unexpected-result";

export interface EditFailure {
  readonly reason: EditFailureReason;
  readonly message: string;
  /** Index of the refused operation in the sequence; null when the document itself was refused. */
  readonly operationIndex: number | null;
  /** The rule the operation named, when it named one. */
  readonly id: string | null;
  /** The diagnostics behind `not-writable` and `new-errors`. */
  readonly diagnostics: readonly Diagnostic[];
}

/** What one applied operation did. One per operation, in order. */
export type EditEffect =
  | { readonly op: "add"; readonly id: string; readonly label: "confirmed" | "observed"; readonly changed: true }
  | { readonly op: "rewrite"; readonly id: string; readonly changed: boolean }
  | { readonly op: "set-marker"; readonly id: string; readonly from: ActiveLabel; readonly to: ActiveLabel; readonly changed: boolean }
  | { readonly op: "retire"; readonly id: string; readonly changed: true }
  | { readonly op: "remove"; readonly id: string; readonly changed: true }
  | { readonly op: "supersede"; readonly id: string; readonly newId: string; readonly changed: true }
  | {
      readonly op: "allocate-ids";
      /** Each bare prefix and the ID it became, in file order. */
      readonly allocated: readonly { readonly from: string; readonly to: string }[];
      readonly changed: boolean;
    }
  /** Taken out to be added to another document. */
  | { readonly op: "cut"; readonly id: string; readonly changed: true }
  /** A prose section written, added or taken out. */
  | { readonly op: "section"; readonly heading: string; readonly changed: boolean }
  /** Title, paths or links in the front matter. */
  | { readonly op: "meta"; readonly changed: boolean }
  /** `id` is null for the document's own tags. */
  | { readonly op: "tag"; readonly id: string | null; readonly changed: boolean };

export interface EditSuccess {
  readonly ok: true;
  /** The new file contents. The input bytes themselves when nothing changed. */
  readonly bytes: Uint8Array;
  readonly changed: boolean;
  /** `bytes` parsed and validated. */
  readonly document: SpecDocument;
  readonly effects: readonly EditEffect[];
}

export type EditResult = EditSuccess | { readonly ok: false; readonly error: EditFailure };
