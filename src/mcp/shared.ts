/** What every tool of the server is made of, and what the tools share. */
import { z } from "zod";
import type { Project } from "../project/index.ts";
import type { KnownProject, Launch } from "../projects/index.ts";
import { adoptLock } from "../write/index.ts";
import type { ProjectLock } from "../write/index.ts";
import { ToolError } from "./errors.ts";
import { openSelected } from "./projects.ts";
import type { JsonObject, RequestContext } from "./protocol.ts";

export interface ToolContext extends RequestContext {
  /** What decides the default project. Every project is read again for every call: nothing is kept between calls. */
  readonly launch: Launch;
  readonly now?: (() => Date) | undefined;
  /** The token of a lock the process that started this server holds, and lends it: see `adoptLock`. */
  readonly parentLock?: string | undefined;
}

interface ToolOf<Context> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly input: z.ZodObject;
  readonly annotations: { readonly readOnlyHint: boolean; readonly destructiveHint: boolean; readonly idempotentHint: boolean; readonly openWorldHint: boolean };
  /** Returns what the agent is told, as JSON. Throws `ToolError` for a refusal. */
  readonly call: (input: never, context: Context) => Promise<JsonObject>;
}

export type Tool = ToolOf<ToolContext>;

/** A tool that acts on one project, which `inProject` chooses before it is called. */
export type ProjectTool = ToolOf<ToolContext & { readonly selected: KnownProject }>;

export const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
export const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

export const path = z.string().min(1).max(1000);
export const address = z.string().max(201).describe("A rule's address: the document ID, #, and the rule's ID, such as combat.weapons#LASER-01. The ID alone, such as LASER-01, will do when one rule in force has it; the result names the address taken.");

export const plain = (value: unknown): JsonObject => JSON.parse(JSON.stringify(value)) as JsonObject;

export async function project(context: { readonly selected: KnownProject }, writing: boolean): Promise<Project> {
  const found = await openSelected(context.selected);
  if (writing && !found.configured) {
    throw new ToolError("not-a-project", `${found.projectRoot} is not set up as a SpecKeeper project yet. If the user asked you to work on its specification, call add_project with that path, or run \`speckeeper init\` there.`);
  }
  return found;
}

/**
 * The rule about uncommitted changes, as every writing tool here applies it:
 * a spec file that holds exactly what SpecKeeper last wrote to it is not
 * "dirty", committed or not, so a series of calls needs no flag. A file a
 * person edited and has not committed is left alone unless `allow_dirty`.
 */
export const DIRTY = z
  .boolean()
  .optional()
  .describe(
    "Write even though a person has edited the spec file and not committed it. Default false: the call is then refused for that file. " +
      "Files this server, or any SpecKeeper command, wrote and nobody has touched since are never refused, so calls in a row need no flag. Pass true only when the user is fine with changing a file they have edited.",
  );

export const dirtyMessage = (message: string): string =>
  message.replaceAll("or pass --allow-dirty", "or call again with allow_dirty: true if the user is fine with changing a file they edited and have not committed");

/** What every write of this server passes on: the lock lent to it, and the rule about its own writes. */
export function writing(context: ToolContext, found: Project): { readonly lock?: ProjectLock; readonly ownWritesAreClean: true } {
  const lock = context.parentLock === undefined ? null : adoptLock(found, context.parentLock);
  return { ...(lock === null ? {} : { lock }), ownWritesAreClean: true };
}
