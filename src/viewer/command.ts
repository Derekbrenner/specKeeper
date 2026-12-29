import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { EXIT_OK, UsageError } from "../cli/io.ts";
import type { CliIo, Command } from "../cli/io.ts";
import { resolveProject } from "../cli/project.ts";
import { startViewer } from "./server.ts";

/** Opens the URL in the default browser. Failing to is not an error: the URL is printed. */
function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args as string[], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The URL is on the terminal.
  }
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        port: { type: "string" },
        "no-open": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
      allowPositionals: false,
      strict: true,
    }));
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  let port: number | undefined;
  if (values.port !== undefined) {
    port = Number(values.port);
    if (!/^\d+$/.test(values.port) || port > 65535) {
      throw new UsageError(`--port must be a number from 0 to 65535, not "${values.port}"`);
    }
  }

  const location = await resolveProject(io.cwd);
  const viewer = await startViewer(port === undefined ? { location } : { location, port });
  if (values.json) {
    io.stdout(JSON.stringify({ command: "view", ok: true, url: viewer.url, port: viewer.port }) + "\n");
  } else {
    io.stdout(`Viewing ${location.specRoot}/ at ${viewer.url}\nRead-only. Press Ctrl+C to stop.\n`);
  }
  if (!values["no-open"]) openBrowser(viewer.url);

  await new Promise<void>((resolve) => {
    const stop = (): void => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolve();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
  await viewer.close();
  return EXIT_OK;
}

export const viewCommand: Command = {
  name: "view",
  usage: "speckeeper view [--port N] [--no-open]",
  summary: "read the specs in a browser, on this machine only",
  run,
};
