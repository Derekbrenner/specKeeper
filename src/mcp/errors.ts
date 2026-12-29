import type { JsonObject } from "./protocol.ts";

/** Why a tool call did not do what was asked, for the agent to act on. */
export type ToolErrorKind = "invalid-input" | "not-a-project" | "locked" | "uncommitted-changes" | "refused" | "not-found" | "failed";

export class ToolError extends Error {
  readonly kind: ToolErrorKind;
  readonly detail: JsonObject;

  constructor(kind: ToolErrorKind, message: string, detail: JsonObject = {}) {
    super(message);
    this.kind = kind;
    this.detail = detail;
  }
}
