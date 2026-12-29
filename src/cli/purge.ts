import { LOCAL_DIR } from "../project/index.ts";
import { localContents, purgeLocal } from "../runs/index.ts";
import type { LocalContents } from "../runs/index.ts";
import { EXIT_FAILED, EXIT_OK } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { plural, printable } from "./text.ts";
import { parseFlags } from "./write.ts";

/** The `--json` output of `speckeeper purge`. */
export interface PurgeReport extends LocalContents {
  readonly command: "purge";
  /** False only when it was declined. */
  readonly ok: boolean;
  /** With `dry-run` and `declined`, the figures are what would be deleted. */
  readonly outcome: "purged" | "nothing-to-purge" | "dry-run" | "declined";
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: { json: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false }, yes: { type: "boolean", default: false } },
    allowPositionals: false,
    strict: true,
  });
  const project = await resolveProject(io.cwd);
  const report = (outcome: PurgeReport["outcome"], contents: LocalContents): number => {
    const value: PurgeReport = { command: "purge", ok: outcome !== "declined", outcome, ...contents };
    const what = `${plural(contents.files, "file")} (${plural(contents.runs, "run record")}) in ${LOCAL_DIR}/`;
    const text = {
      purged: `Deleted ${what}. Specs and evidence are as they were.\n`,
      "nothing-to-purge": `Nothing to delete in ${LOCAL_DIR}/.\n`,
      "dry-run": `Would delete ${what}:\n${contents.entries.map((e) => `  ${e}\n`).join("")}`,
      declined: "Nothing deleted: the purge was not confirmed.\n",
    }[outcome];
    io.stdout(values.json ? JSON.stringify(value, null, 2) + "\n" : printable(text));
    return value.ok ? EXIT_OK : EXIT_FAILED;
  };

  const found = localContents(project);
  if (found.entries.length === 0) return report("nothing-to-purge", found);
  if (values["dry-run"]) return report("dry-run", found);
  if (!values.yes) {
    io.stderr(`This deletes ${plural(found.files, "file")} in ${LOCAL_DIR}/ for good: ${plural(found.runs, "run record")}, checkpoints, caches and imported sessions.\n`);
    if (!io.ask) io.stderr("Pass --yes to delete them.\n");
    if (!io.ask || !(await io.ask("Delete them?"))) return report("declined", found);
  }
  return report("purged", await purgeLocal(project));
}

export const purgeCommand: Command = {
  name: "purge",
  usage: "speckeeper purge [--dry-run] [--yes] [--json]",
  summary: "delete run records and other local files; specs and evidence stay",
  run,
};
