import { parseArgs } from "node:util";
import type { ParseArgsConfig } from "node:util";
import type { WriteOptions } from "../write/index.ts";
import { UsageError } from "./io.ts";
import type { CliIo } from "./io.ts";

/** Flags every writing command accepts, for `parseArgs`. */
export const WRITE_FLAGS = {
  json: { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
  yes: { type: "boolean", default: false },
  "allow-dirty": { type: "boolean", default: false },
} as const satisfies ParseArgsConfig["options"];

/** `parseArgs`, strict, with its complaints turned into usage errors. */
export function parseFlags<const T extends ParseArgsConfig>(config: T): ReturnType<typeof parseArgs<T>> {
  try {
    return parseArgs(config);
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
}

/**
 * The options for `applyChanges` that come from the command line. Without
 * Git the diff goes to stderr, followed by the question or, when nobody can
 * be asked, by the flag to use.
 */
export function writeOptions(
  io: CliIo,
  flags: { readonly "dry-run": boolean; readonly yes: boolean; readonly "allow-dirty": boolean },
): Pick<WriteOptions, "dryRun" | "yes" | "allowDirty" | "confirm"> {
  return {
    dryRun: flags["dry-run"],
    yes: flags.yes,
    allowDirty: flags["allow-dirty"],
    confirm: async (diff) => {
      io.stderr(`${diff}This folder is not in a Git repository, so the change cannot be undone with Git.\n`);
      if (io.ask) return io.ask("Write these changes?");
      io.stderr("Pass --yes to write it.\n");
      return false;
    },
  };
}
