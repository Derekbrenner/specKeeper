/** Opening a model for a command: which provider answers, and sending exactly what was shown. */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs"; // TEMP-TRACE
import { isAbsolute } from "node:path";
import { describeIssues } from "../edits/index.ts";
import { ModelNameSchema } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { createRedactor } from "../redact/index.ts";
import type { Redactor } from "../redact/index.ts";
import type { OutboundPreview, Run, UsageReport } from "../runs/index.ts";
import { claudeCodeProvider, ignoredBillingVariables } from "./claude.ts";
import { estimate } from "./outbound.ts";
import type { OutboundItem } from "./outbound.ts";
import { ModelError } from "./provider.ts";
import type { ModelProvider, ProviderRequest, RequestType } from "./provider.ts";
import { replayProvider } from "./replay.ts";
import { responseJsonSchema } from "./schema.ts";

/**
 * Names a recorded response to answer from instead of a model, by absolute
 * path. Set it for one command, in a test. No setting in project.toml does
 * the same, a relative path is refused, and every use is announced in
 * `notices` and recorded as provider `replay`.
 */
export const REPLAY_VARIABLE = "SPECKEEPER_REPLAY";

export interface OpenModelOptions {
  /** `--model`: replaces the name in project.toml. */
  readonly model?: string | undefined;
  /** `--offline`: nothing is ever sent (PRV-02). Wins over replay. */
  readonly offline?: boolean | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

/** A request ready to go: what is previewed is what is sent, byte for byte. */
export interface PreparedRequest<Output> {
  readonly request: ProviderRequest;
  readonly items: readonly OutboundItem[];
  readonly type: RequestType<never, Output>;
}

export interface ModelAnswer<Output> {
  readonly response: Output;
  readonly usage: UsageReport;
  readonly provider: string;
  /** The model that answered, or the name asked for when the provider does not say. For evidence and the run record. */
  readonly model: string;
}

export interface Model {
  readonly provider: string;
  readonly model: string;
  /** Give `redactor.text` to `withRun` as `redact`. */
  readonly redactor: Redactor;
  /** What the person should know, for stderr: a replay, ignored API keys, secrets not configured. */
  readonly notices: readonly string[];
  readonly prepare: <Input, Output>(type: RequestType<Input, Output>, input: Input) => PreparedRequest<Output>;
  /** What the requests would send, in the shape `run.preview` takes. */
  readonly preview: (requests: readonly PreparedRequest<unknown>[], approval?: OutboundPreview["approval"]) => OutboundPreview;
  /** Fails with `ModelError` only. Within a run use `sendInRun`. */
  readonly send: <Output>(prepared: PreparedRequest<Output>, options?: { readonly signal?: AbortSignal | undefined }) => Promise<ModelAnswer<Output>>;
}

const offlineProvider = (model: string): ModelProvider => ({
  name: "offline",
  model,
  send: () => Promise.reject(new ModelError("offline", "--offline was given, so nothing was sent to a model and nothing was analyzed")),
});

/** Throws `ConfigError`, or an `Error` for a wrong option. Contacts nothing. */
export function openModel(project: Pick<Project, "projectRoot" | "model" | "redact">, options: OpenModelOptions = {}): Model {
  const env = options.env ?? process.env;
  const redactor = createRedactor(project.redact, env);
  const notices = redactor.unset.map((name) => `project.toml says to redact the value of ${name}, which is not set.`);
  const name = ModelNameSchema.safeParse(options.model ?? project.model.name);
  if (!name.success) throw new Error(`--model ${name.error.issues[0]!.message}`);

  const recording = env[REPLAY_VARIABLE];
  let provider: ModelProvider;
  if (options.offline) {
    provider = offlineProvider(name.data);
  } else if (recording !== undefined && recording !== "") {
    if (!isAbsolute(recording)) throw new Error(`${REPLAY_VARIABLE} must be an absolute path to a recorded response; unset it to use a model`);
    provider = replayProvider(recording);
    notices.push(`${REPLAY_VARIABLE} is set: answers come from a recorded file and no model is asked.`);
  } else {
    provider = claudeCodeProvider({ model: name.data, timeoutMs: project.model.timeoutSeconds * 1000, projectRoot: project.projectRoot, env });
    const ignored = ignoredBillingVariables(env);
    if (ignored.length > 0) notices.push(`Ignoring ${ignored.join(", ")}, so that usage stays on your Claude plan.`);
  }

  return {
    provider: provider.name,
    model: provider.model,
    redactor,
    notices,
    prepare: (type, input) => {
      // TEMP-TRACE: for tuning prompts against a recorded import. Remove before committing.
      if (env["SPECKEEPER_TRACE"]) {
        mkdirSync(env["SPECKEEPER_TRACE"], { recursive: true });
        writeFileSync(`${env["SPECKEEPER_TRACE"]}/${Date.now()}-${randomBytes(3).toString("hex")}-${type.name}.input.json`, JSON.stringify(input));
      }
      const { system, prompt } = type.render(input, randomBytes(12).toString("hex"));
      return {
        // Once more over the whole, for rules, titles and commit messages, which are not outbound items.
        request: { name: type.name, system, prompt: redactor.text(prompt), jsonSchema: responseJsonSchema(type.schema) },
        items: type.items(input),
        type,
      };
    },
    preview: (requests, approval = "pending") => {
      const { inputTokens, costUsd } = estimate(
        requests.map(({ request: r }) => Buffer.byteLength(r.system + r.prompt + JSON.stringify(r.jsonSchema))),
        provider.model,
      );
      return {
        items: requests.flatMap((r) => r.items.map(({ path, kind, lines, bytes, redactions }) => ({ path, kind, lines: lines === null ? null : [lines[0], lines[1]] as [number, number], bytes, redactions }))),
        estimatedTokens: inputTokens,
        estimatedCostUsd: costUsd,
        approval,
      };
    },
    send: async (prepared, { signal } = {}) => {
      try {
        const { output, usage, model } = await provider.send(prepared.request, { signal });
        if (env["SPECKEEPER_TRACE"]) writeFileSync(`${env["SPECKEEPER_TRACE"]}/${Date.now()}-${randomBytes(3).toString("hex")}-${prepared.request.name}.output.json`, JSON.stringify(output)); // TEMP-TRACE
        const parsed = prepared.type.schema.safeParse(output);
        if (!parsed.success) {
          const problems = describeIssues(parsed.error);
          throw new ModelError("invalid-output", `the response is not valid: ${problems.length > 1000 ? `${problems.slice(0, 1000)}...` : problems}`, usage);
        }
        return { response: parsed.data, usage, provider: provider.name, model: model ?? provider.model };
      } catch (e) {
        if (e instanceof ModelError) throw new ModelError(e.kind, redactor.text(e.message), e.usage);
        throw e;
      }
    },
  };
}

/**
 * Sends one request as part of a run: refuses unless the outbound list was
 * recorded and not left pending or declined (PRV-02), stops when the run is
 * cancelled, and records the model and what was used, also on failure.
 * Report a `ModelError` other than `cancelled` with `run.notAnalyzed`.
 */
export async function sendInRun<Output>(run: Run, model: Model, prepared: PreparedRequest<Output>): Promise<ModelAnswer<Output>> {
  const approval = run.record.preview?.approval;
  if (approval !== "approved" && approval !== "not-required") throw new Error("nothing may be sent before the outbound preview is recorded and approved");
  run.throwIfCancelled();
  run.model(model.provider, model.model);
  try {
    const answer = await model.send(prepared, { signal: run.signal });
    run.addUsage(answer.usage);
    run.model(answer.provider, answer.model);
    return answer;
  } catch (e) {
    if (e instanceof ModelError) run.addUsage(e.usage);
    throw e;
  }
}
