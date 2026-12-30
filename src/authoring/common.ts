import type { z } from "zod";
import type { Acting, RequirementActionOptions } from "../requirements/index.ts";
import type { RecordedWrite, Run } from "../runs/index.ts";

/**
 * The tag dimension that links an exact rule to the general rule it restates
 * with today's values: `refines: app.speech#SPEED-01` on the exact one. A tag
 * and no new syntax, so it lives in the front matter, survives every edit and
 * is listed and filtered like any other tag.
 */
export const REFINES = "refines";

export interface AuthoringOptions extends RequirementActionOptions {
  /** A run under way that the write joins instead of being a run of its own. */
  readonly run?: Run | undefined;
}

export const actingOf = (options: AuthoringOptions, command: string): Acting => options.acting ?? { via: "cli", tool: command };

/** What every authoring write passes to the run lifecycle. A person, or an agent acting for one, decided on it. */
export function runOptions(options: AuthoringOptions): Omit<RecordedWrite, "command" | "args"> {
  return {
    dryRun: options.dryRun,
    yes: options.yes,
    confirm: options.confirm,
    lock: options.lock,
    ...(options.run ? { run: options.run } : {}),
    now: options.now,
    observe: options.observe,
    actor: "person",
    allowDirty: options.allowDirty ?? true,
    ...(options.ownWritesAreClean ? { ownWritesAreClean: true } : {}),
  };
}

export function describeIssues(error: z.ZodError): string {
  return error.issues.map((i) => (i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ");
}
