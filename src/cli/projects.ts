import { projectOverviews, knownProjects } from "../projects/index.ts";
import type { ProjectOverview } from "../projects/index.ts";
import { EXIT_FAILED, EXIT_OK } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { plural, printable } from "./text.ts";
import { parseFlags } from "./write.ts";

function line(p: ProjectOverview): string {
  const head = `${p.name}${p.isDefault ? " (this folder)" : ""}\n  ${p.id === null ? "not tracked" : `id ${p.id}`}, ${p.path}\n`;
  const t = p.totals;
  const totals = t === null ? "" : `  ${plural(t.rules, "rule")} in ${plural(t.documents, "document")}${t.rules === 0 ? "" : `: ${[...Object.entries(t.byLabel), ...Object.entries(t.byStatus)].map(([tag, n]) => `${n} ${tag}`).join(", ")}`}; ${plural(t.openDisputes, "open dispute")}\n`;
  return head + totals + (p.problem === null ? "" : `  ${p.state}: ${p.problem}\n`);
}

/** `speckeeper projects`: the projects tracked in the workspace, and this folder's. Reads only. */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({ args: [...args], options: { json: { type: "boolean", default: false } }, allowPositionals: false, strict: true });
  const known = knownProjects({ cwd: io.cwd });
  const projects = await projectOverviews(known.projects);
  if (values.json) {
    io.stdout(JSON.stringify({ command: "projects", ok: known.problem === null, projects, citationsChecked: false, problem: known.problem }, null, 2) + "\n");
  } else {
    io.stdout(printable(projects.length === 0 ? "No projects are tracked. Add one in the workspace: speckeeper serve\n" : `${projects.map(line).join("\n")}\nStatuses are as recorded; citations were not checked against the code.\n`));
    if (known.problem !== null) io.stderr(`speckeeper: ${known.problem}\n`);
  }
  return known.problem === null ? EXIT_OK : EXIT_FAILED;
}

export const projectsCommand: Command = {
  name: "projects",
  usage: "speckeeper projects [--json]",
  summary: "list the tracked projects, with their rules by label and status and their open disputes",
  run,
};
