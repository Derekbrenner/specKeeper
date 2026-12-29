/** Answers from a recorded file. Never contacts anything (README, acceptance tests). */
import { readFile } from "node:fs/promises";
import { ModelError } from "./provider.ts";
import type { ModelProvider } from "./provider.ts";

/**
 * The file holds one response, or an array of them for a run that asks more
 * than once. Each answers one request, in order. Asking for more than was
 * recorded fails, rather than giving the same answer to another question.
 */
export function replayProvider(file: string): ModelProvider {
  let recorded: Promise<unknown[]> | undefined;
  let next = 0;
  const load = async (): Promise<unknown[]> => {
    try {
      const value: unknown = JSON.parse(await readFile(file, "utf8"));
      return Array.isArray(value) ? value : [value];
    } catch (e) {
      throw new ModelError("unavailable", `cannot read the recorded response ${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    name: "replay",
    model: "replay",
    send: async (_request, { signal }) => {
      const index = next++;
      const responses = await (recorded ??= load());
      if (signal?.aborted) throw new ModelError("cancelled", "stopped on request");
      if (index >= responses.length) throw new ModelError("unavailable", `the recording ${file} has ${responses.length} responses and request ${index + 1} needs another`);
      return { output: responses[index], usage: { requests: 0 }, model: null };
    },
  };
}
