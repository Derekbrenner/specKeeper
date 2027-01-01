import { LoadWorldSchema, loadWorld } from "../authoring/index.ts";
import { EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
import { parseFlags } from "./write.ts";

/** A flag's whole number; anything else is left for the schema to refuse. */
const number = (value: string | undefined): number | undefined => (value === undefined ? undefined : /^\d+$/.test(value) ? Number(value) : Number.NaN);

/** Prints the domain model as the agent tool `load_world` returns it (ONT-06). */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { depth: { type: "string" }, rules: { type: "string" }, limit: { type: "string" }, json: { type: "boolean", default: false } },
    allowPositionals: true,
    strict: true,
  });
  const input = LoadWorldSchema.safeParse({ focus: positionals, depth: number(values.depth), rules: values.rules, limit: number(values.limit) });
  if (!input.success) throw new UsageError(input.error.issues.map((i) => `${i.path[0] === "focus" ? "name" : `--${String(i.path[0])}`} ${i.message}`).join("; "));
  const world = await loadWorld(await resolveProject(io.cwd), input.data);
  if (!world.ok) throw new Error(world.message ?? "there is no domain model to load");
  if (values.json) io.stdout(JSON.stringify(world, null, 2) + "\n");
  else {
    io.stdout(printable(world.text));
    if (world.message !== null) io.stderr(`speckeeper: ${world.message}\n`);
  }
  return EXIT_OK;
}

export const worldCommand: Command = {
  name: "world",
  usage: "speckeeper world [names]... [--depth <n>] [--rules addresses|text] [--limit <tokens>] [--json]",
  summary: "the domain model, or the part around the named concepts and actors, as short text for an agent to read",
  run,
};
