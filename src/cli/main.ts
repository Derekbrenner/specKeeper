import { realpathSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { addCommand } from "./add.ts";
import { adoptCommand } from "./adopt.ts";
import { auditCommand } from "./audit.ts";
import { bookCommand } from "./book.ts";
import { checkCommand } from "./check.ts";
import { confirmCommand } from "./confirm.ts";
import { contextCommand } from "./context.ts";
import { copyCommand } from "./copy.ts";
import { describeCommand } from "./describe.ts";
import { documentCommand } from "./document.ts";
import { domainCommand } from "./domain.ts";
import { extractCommand } from "./extract.ts";
import { guideCommand } from "./guide.ts";
import { implementCommand } from "./implement.ts";
import { initCommand } from "./init.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { mcpCommand } from "./mcp.ts";
import { moveCommand } from "./move.ts";
import { newCommand } from "./new.ts";
import { plansCommand } from "./plans.ts";
import { projectsCommand } from "./projects.ts";
import { purgeCommand } from "./purge.ts";
import { rejectCommand } from "./reject.ts";
import { removeCommand } from "./remove.ts";
import { recheckCommand } from "./recheck.ts";
import { renewCommand } from "./renew.ts";
import { requirementsCommand } from "./requirements.ts";
import { resolveCommand } from "./resolve.ts";
import { reviewCommand } from "./review.ts";
import { rewordCommand } from "./reword.ts";
import { runsCommand } from "./runs.ts";
import { sessionCommand } from "./session.ts";
import { statusCommand } from "./status.ts";
import { syncCommand } from "./sync.ts";
import { tagCommand } from "./tag.ts";
import { upkeepCommand } from "./upkeep.ts";
import { worldCommand } from "./world.ts";
import { serveCommand } from "../server/command.ts";
import { claudeConnector } from "../connect/index.ts";
import { noteProject } from "../projects/track.ts";
import { repositoryCreator } from "../repository/index.ts";
import { viewCommand } from "../viewer/command.ts";

/** Add a command here to make it available. */
export const COMMANDS: readonly Command[] = [
  initCommand,
  guideCommand,
  describeCommand,
  documentCommand,
  auditCommand,
  domainCommand,
  extractCommand,
  newCommand,
  checkCommand,
  statusCommand,
  confirmCommand,
  rejectCommand,
  reviewCommand,
  syncCommand,
  plansCommand,
  renewCommand,
  recheckCommand,
  upkeepCommand,
  resolveCommand,
  sessionCommand,
  contextCommand,
  worldCommand,
  bookCommand,
  requirementsCommand,
  addCommand,
  rewordCommand,
  removeCommand,
  moveCommand,
  adoptCommand,
  implementCommand,
  tagCommand,
  copyCommand,
  mcpCommand,
  projectsCommand,
  runsCommand,
  purgeCommand,
  viewCommand,
  serveCommand,
];

const VERSION = "0.7.0";

function help(): string {
  return [
    "Usage: speckeeper <command> [options]",
    "",
    ...COMMANDS.map((c) => `  ${c.usage}\n      ${c.summary}`),
    "",
    "Every command accepts --json.",
    "",
  ].join("\n");
}

/** Asks on the terminal, on stderr so that stdout stays clean for output. Anything but yes is no. */
async function askOnTerminal(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    // End of input closes the terminal without an answer.
    const closed = new Promise<string>((resolve) => terminal.once("close", () => resolve("")));
    return /^y(es)?$/i.test((await Promise.race([terminal.question(`${question} [y/N] `), closed])).trim());
  } finally {
    terminal.close();
  }
}

const processIo: CliIo = {
  cwd: process.cwd(),
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
  claudeCode: claudeConnector(),
  track: noteProject,
  repositories: repositoryCreator(),
  ...(process.stdin.isTTY && process.stderr.isTTY ? { ask: askOnTerminal } : {}),
};

/** Runs the CLI and returns the exit code. Never calls process.exit. */
export async function main(argv: readonly string[], io: CliIo = processIo): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === "help" || name === "--help" || name === "-h") {
    io.stdout(help());
    return name === undefined ? EXIT_USAGE : EXIT_OK;
  }
  if (name === "--version" || name === "-V") {
    io.stdout(`${VERSION}\n`);
    return EXIT_OK;
  }
  const command = COMMANDS.find((c) => c.name === name);
  const json = rest.includes("--json");
  const fail = (code: number, kind: string, message: string, hint?: string): number => {
    if (json) io.stdout(JSON.stringify({ command: name, ok: false, error: { kind, message } }, null, 2) + "\n");
    else io.stderr(`speckeeper: ${message}\n${hint ? `${hint}\n` : ""}`);
    return code;
  };
  if (!command) return fail(EXIT_USAGE, "usage", `unknown command "${name}"`, "Run `speckeeper help` for the commands.");
  try {
    return await command.run(rest, io);
  } catch (e) {
    if (e instanceof UsageError) return fail(EXIT_USAGE, "usage", e.message, `Usage: ${command.usage}`);
    return fail(EXIT_FAILED, "failed", e instanceof Error ? e.message : String(e));
  }
}

function isEntryPoint(): boolean {
  const script = process.argv[1];
  if (!script) return false;
  try {
    return realpathSync(script) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntryPoint()) process.exitCode = await main(process.argv.slice(2));
