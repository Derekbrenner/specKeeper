/** The one interface to a model. A live and a replay provider implement it. */
import type { z } from "zod";
import type { UsageReport } from "../runs/index.ts";
import type { OutboundItem } from "./outbound.ts";

/** The text of a request. `system` is fixed text; everything from the project is in `prompt`. */
export interface RenderedPrompt {
  readonly system: string;
  readonly prompt: string;
}

/**
 * One kind of question: how it is put and what an answer looks like. `document`
 * and `sync` are in `prompts.ts`, `session` in `session.ts`. One more kind is
 * one more value of this type and needs no change here or in a provider.
 */
export interface RequestType<Input, Output> {
  readonly name: string;
  readonly schema: z.ZodType<Output>;
  readonly render: (input: Input, nonce: string) => RenderedPrompt;
  /** Everything from the project the prompt will hold, for the preview (PRV-02). */
  readonly items: (input: Input) => readonly OutboundItem[];
}

export interface ProviderRequest extends RenderedPrompt {
  readonly name: string;
  readonly jsonSchema: Record<string, unknown>;
}

export interface ProviderResponse {
  /** Not yet validated. */
  readonly output: unknown;
  readonly usage: UsageReport;
  /** The model that answered, when the provider says; it can differ from an alias asked for. */
  readonly model: string | null;
}

export interface ModelProvider {
  /** As recorded in runs: `claude-code` or `replay`. */
  readonly name: string;
  /** The model as asked for. */
  readonly model: string;
  /** Fails with `ModelError` only. */
  readonly send: (request: ProviderRequest, options: { readonly signal?: AbortSignal | undefined }) => Promise<ProviderResponse>;
}

/**
 * - `unavailable`: the provider could not be reached, is not set up or failed. Not analyzed (GIT-08).
 * - `invalid-output`: it answered with something that is not a valid response. Not analyzed.
 * - `too-large`: the request exceeds what can be sent. Not analyzed; ask about less.
 * - `offline`: `--offline` was given, so nothing was sent (PRV-02).
 * - `cancelled`: stopped on request. `withRun` records it as such.
 */
export type ModelFailure = "unavailable" | "invalid-output" | "too-large" | "offline" | "cancelled";

export class ModelError extends Error {
  readonly kind: ModelFailure;
  /** What the failed request used. */
  readonly usage: UsageReport;

  constructor(kind: ModelFailure, message: string, usage: UsageReport = { requests: 0 }) {
    super(message);
    this.kind = kind;
    this.usage = usage;
    // The name `withRun` takes for a cancellation once the run's signal is aborted.
    this.name = kind === "cancelled" ? "AbortError" : "ModelError";
  }
}
