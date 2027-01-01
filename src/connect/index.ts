/**
 * Connecting Claude Code to SpecKeeper for the user: the MCP server, once for
 * every project, and links to the planning and building skills. `speckeeper
 * init` and the workspace's "add a project" both do it here (CONNECT-01).
 *
 * - User level, not project files: a committed `.mcp.json` would carry this
 *   machine's paths, and copied skills would go out of date.
 * - Claude Code's settings file is only read. The server is registered by
 *   `claude mcp add` itself, which knows how to change a file that open
 *   sessions write to as well.
 * - What is there under one of these names and is not SpecKeeper's stays as
 *   it is and is reported (CONNECT-03).
 *
 * It is handed to commands and to the server by their entry point. Without
 * one, as in tests, nothing outside the project is looked at or changed.
 */
import { execFile } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { findClaude, outsidePath } from "../model/claude.ts";
import { LAUNCHER, shellWord } from "../server/static.ts";

export const SERVER_NAME = "speckeeper";
export const SKILLS = ["spec-plan", "spec-build", "spec-read"] as const;
const SKILLS_SOURCE = join(LAUNCHER, "..", "..", ".claude", "skills");
const ADD_TIMEOUT_MS = 30_000;

/**
 * `connected`: it was there already. `missing`: it would be added. `added`:
 * it was, by this call. `blocked`: it is not connected and is left alone;
 * `detail` says why and what to do.
 */
export type PartState = "connected" | "missing" | "added" | "blocked";

export interface ConnectionPart {
  readonly kind: "server" | "skill";
  readonly name: string;
  /** The file or link that holds it. */
  readonly where: string;
  readonly state: PartState;
  readonly detail: string | null;
}

export interface Connection {
  /** Whether Claude Code was found for this user. When not, there are no parts and nothing is changed. */
  readonly found: boolean;
  readonly parts: readonly ConnectionPart[];
}

export interface ClaudeConnector {
  /** What is connected and what would be added. Changes nothing. `projectRoot` is never searched for `claude`. */
  readonly inspect: (projectRoot: string) => Connection;
  /** Adds what is missing. Never throws for a part that cannot be added: it comes back as blocked. */
  readonly connect: (projectRoot: string) => Promise<Connection>;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const real = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The command a person can run to register the server themselves. */
export const REGISTER_COMMAND = `claude mcp add --scope user ${SERVER_NAME} -- node ${shellWord(LAUNCHER)} mcp`;

/** Whether an entry of Claude Code's settings starts this SpecKeeper for every project. */
function isOurs(entry: unknown): boolean {
  const { command, args } = (entry ?? {}) as { command?: unknown; args?: unknown };
  return (
    typeof command === "string" && /^node(?:\.exe)?$/i.test(basename(command)) &&
    Array.isArray(args) && args.length === 2 && args[1] === "mcp" &&
    typeof args[0] === "string" && real(args[0]) === real(LAUNCHER)
  );
}

export function claudeConnector(env: NodeJS.ProcessEnv = process.env): ClaudeConnector {
  const home = env["HOME"] || homedir();
  const configDir = env["CLAUDE_CONFIG_DIR"] || join(home, ".claude");
  const settings = env["CLAUDE_CONFIG_DIR"] ? join(configDir, ".claude.json") : join(home, ".claude.json");

  const server = (claude: string | null): ConnectionPart => {
    const part = (state: PartState, detail: string | null = null): ConnectionPart => ({ kind: "server", name: SERVER_NAME, where: settings, state, detail });
    let servers: Record<string, unknown>;
    try {
      servers = ((JSON.parse(readFileSync(settings, "utf8")) as { mcpServers?: Record<string, unknown> } | null)?.mcpServers ?? {});
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return part("blocked", `Claude Code's settings cannot be read, so they were left alone: ${message(e)}`);
      servers = {};
    }
    if (Object.hasOwn(servers, SERVER_NAME)) {
      return isOurs(servers[SERVER_NAME])
        ? part("connected")
        : part("blocked", `another MCP server is registered under this name and was kept. To replace it: claude mcp remove --scope user ${SERVER_NAME} && ${REGISTER_COMMAND}`);
    }
    return claude === null ? part("blocked", `the claude command is not on the PATH. Register the server yourself: ${REGISTER_COMMAND}`) : part("missing");
  };

  const skill = (name: string): ConnectionPart => {
    const where = join(configDir, "skills", name);
    const part = (state: PartState, detail: string | null = null): ConnectionPart => ({ kind: "skill", name, where, state, detail });
    const source = join(SKILLS_SOURCE, name);
    if (!isDirectory(source)) return part("blocked", `this SpecKeeper has no skill at ${source}`);
    if (lstatSync(where, { throwIfNoEntry: false }) === undefined) return part("missing");
    if (real(where) === real(source)) return part("connected");
    return part("blocked", real(where) === null ? "there is a link here that leads nowhere, and it was kept. Remove it and run init again" : "there is another skill of this name, and it was kept. Rename or remove it and run init again");
  };

  const look = (projectRoot: string): { claude: string | null; path: string[]; connection: Connection } => {
    const path = outsidePath(env, projectRoot);
    const claude = findClaude(path, projectRoot);
    const found = claude !== null || isDirectory(configDir);
    return { claude, path, connection: { found, parts: found ? [server(claude), ...SKILLS.map(skill)] : [] } };
  };

  const register = (claude: string, path: readonly string[]): Promise<void> =>
    new Promise((done, fail) => {
      // No shell, and not in the project's folder: nothing there has a say in it.
      execFile(
        claude,
        ["mcp", "add", "--scope", "user", SERVER_NAME, "--", "node", LAUNCHER, "mcp"],
        { cwd: home, env: { ...env, PATH: path.join(delimiter) }, encoding: "utf8", timeout: ADD_TIMEOUT_MS, windowsHide: true },
        (error, _stdout, stderr) => (error ? fail(new Error((stderr || error.message).trim().slice(0, 300))) : done()),
      );
    });

  return {
    inspect: (projectRoot) => look(projectRoot).connection,
    connect: async (projectRoot) => {
      const { claude, path, connection } = look(projectRoot);
      const parts: ConnectionPart[] = [];
      for (const part of connection.parts) {
        if (part.state !== "missing") {
          parts.push(part);
          continue;
        }
        try {
          if (part.kind === "server") {
            await register(claude!, path);
          } else {
            mkdirSync(join(configDir, "skills"), { recursive: true });
            // Fails when something has appeared there since. A junction needs no special right on Windows; elsewhere the type is ignored.
            symlinkSync(join(SKILLS_SOURCE, part.name), part.where, "junction");
          }
          parts.push({ ...part, state: "added" });
        } catch (e) {
          parts.push({ ...part, state: "blocked", detail: `it could not be added: ${message(e)}${part.kind === "server" ? `. Register the server yourself: ${REGISTER_COMMAND}` : ""}` });
        }
      }
      return { found: connection.found, parts };
    },
  };
}
