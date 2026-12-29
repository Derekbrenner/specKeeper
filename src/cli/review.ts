import { REVIEW_MODES } from "../project/index.ts";
import type { ReviewMode } from "../project/index.ts";
import { setReviewMode } from "../review/index.ts";
import { EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { parseFlags } from "./write.ts";

const MEANING: Record<ReviewMode, string> = {
  exceptions: "disputes and a short list of rules worth confirming wait for a decision",
  all: "every observed rule waits for a decision",
};

/** Shows the review mode, or sets it in project.toml (REV-08). The workspace's switch does the same. */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { json: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false } },
    allowPositionals: true,
    strict: true,
  });
  const [mode, ...rest] = positionals;
  if (rest.length > 0 || (mode !== undefined && !(REVIEW_MODES as readonly string[]).includes(mode))) {
    throw new UsageError(`the review mode is one of ${REVIEW_MODES.join(", ")}`);
  }
  const project = await resolveProject(io.cwd);
  if (mode === undefined) {
    io.stdout(
      values.json
        ? JSON.stringify({ command: "review", ok: true, mode: project.reviewMode, previous: project.reviewMode, changed: false }, null, 2) + "\n"
        : `Review mode: ${project.reviewMode} (${MEANING[project.reviewMode]}).\n`,
    );
    return EXIT_OK;
  }
  const report = await setReviewMode(project, mode as ReviewMode, { dryRun: values["dry-run"] });
  if (values.json) io.stdout(JSON.stringify(report, null, 2) + "\n");
  else if (!report.changed) io.stdout(`Review mode is ${report.mode} already.\n`);
  else io.stdout(`${values["dry-run"] ? "Would set the review mode" : "Review mode set"} to ${report.mode}: ${MEANING[report.mode]}.\n`);
  return EXIT_OK;
}

export const reviewCommand: Command = {
  name: "review",
  usage: "speckeeper review [exceptions|all] [--dry-run] [--json]",
  summary: "show or set how much waits for review: exceptions only, or every observed rule",
  run,
};
