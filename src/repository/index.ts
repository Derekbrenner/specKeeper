/**
 * Making a folder without Git a repository when its project is added (UI-21):
 * `git init`, a first commit of what is there, and, when asked for, a private
 * repository on GitHub with that commit pushed to it.
 *
 * This and upkeep (src/git/upkeep.ts) are the only places that commit, and it
 * happens once, in a folder that had no repository, when the person asked.
 *
 * - GitHub is reached through the user's own `gh`, which holds the login. No
 *   token is read here. A repository is always created private.
 * - What must not get into a first commit by accident, such as `.env` files,
 *   keys and node_modules, is added to .gitignore before anything is staged.
 * - Nothing is undone when a step fails: the project works without the rest,
 *   and the result says what is missing.
 *
 * Like the Claude Code connector it is handed in by the entry point. Without
 * one, as in tests, no repository is made and GitHub is not asked.
 */
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { gitEnv, openRepository } from "../git/index.ts";
import { isInside, outsidePath } from "../model/claude.ts";
import { shellWord } from "../server/static.ts";
import { readIfExists, swapFile } from "../write/index.ts";

export interface RepositoryPlan {
  /** The lines the first commit needs in .gitignore that are not there. */
  readonly ignores: readonly string[];
  /** Null when no repository can be created on GitHub; `githubProblem` then says why. */
  readonly github: { readonly account: string; readonly name: string } | null;
  readonly githubProblem: string | null;
}

export interface RepositoryResult {
  readonly initialized: boolean;
  /** The first commit; null when it could not be made. */
  readonly commit: string | null;
  /** The private repository on GitHub; null when none was created. */
  readonly github: { readonly url: string; readonly pushed: boolean } | null;
  /** What did not work and what to do; null when everything asked for was done. */
  readonly problem: string | null;
  readonly notes: readonly string[];
}

export interface RepositoryCreator {
  /** What `create` would do in a folder without Git. Changes nothing; asks GitHub only who is signed in. Null when git is not installed. */
  readonly inspect: (folder: string) => Promise<RepositoryPlan | null>;
  /** Never throws for a step that fails: the result says so. Does nothing in a folder that is in a repository already. */
  readonly create: (folder: string, options: { readonly github: boolean }) => Promise<RepositoryResult>;
}

/** Never wanted in a first commit. The exception follows the pattern it is from. */
const IGNORES = ["node_modules/", ".DS_Store", ".env", ".env.*", "!.env.example", "*.pem", "*.key"] as const;
/** GitHub refuses a push with a larger file. */
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const LOOK_TIMEOUT_MS = 10_000;
const LOCAL_TIMEOUT_MS = 2 * 60_000;
const PUSH_TIMEOUT_MS = 10 * 60_000;
const NAMES_TRIED = 9;

interface Output {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

function execute(file: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number): Promise<Output> {
  return new Promise((done) => {
    // No shell: a folder's name is one argument, whatever it holds.
    const child = execFile(file, [...args], { cwd, env, timeout, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const why = error?.killed ? `it took longer than ${timeout / 1000} seconds` : stderr.trim() || error?.message || "";
      done({ ok: !error, stdout, stderr: why });
    });
    child.stdin?.end();
  });
}

const short = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 400);

function findProgram(name: string, path: readonly string[], folder: string): string | null {
  for (const dir of path) {
    const file = join(dir, process.platform === "win32" ? `${name}.exe` : name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile() && !isInside(folder, file)) return file;
    } catch {
      // Not here.
    }
  }
  return null;
}

/** A folder's name as GitHub takes one. */
export function repositoryName(folder: string): string {
  const name = basename(folder).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").replace(/\.git$/i, "").slice(0, 90);
  return name === "" ? "project" : name;
}

function missingIgnores(folder: string): string[] {
  const base = readIfExists(join(folder, ".gitignore"));
  const plain = (line: string): string => line.trim().replace(/^\//, "").replace(/\/$/, "");
  const there = new Set((base === null ? "" : new TextDecoder().decode(base)).split(/\r?\n/).map(plain));
  return IGNORES.filter((line) => !there.has(plain(line)) && (line !== "!.env.example" || !there.has(".env.*")));
}

function addIgnores(folder: string): void {
  const lines = missingIgnores(folder);
  if (lines.length === 0) return;
  const file = join(folder, ".gitignore");
  const base = readIfExists(file);
  const text = base === null ? "" : new TextDecoder().decode(base);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const next = Buffer.concat([base ?? Buffer.alloc(0), Buffer.from(`${text === "" || text.endsWith("\n") ? "" : eol}${lines.join(eol)}${eol}`, "utf8")]);
  if (swapFile(file, base, next, () => {}) === "changed") throw new Error(".gitignore changed while it was being written");
}

export function repositoryCreator(source: NodeJS.ProcessEnv = process.env): RepositoryCreator {
  const setting = (folder: string) => {
    const path = outsidePath(source, folder);
    const env = { ...gitEnv(source), PATH: path.join(delimiter), GH_PROMPT_DISABLED: "1" };
    return { env, git: findProgram("git", path, folder), gh: findProgram("gh", path, folder) };
  };

  const account = async (gh: string | null, folder: string, env: NodeJS.ProcessEnv): Promise<{ login: string } | { problem: string }> => {
    if (gh === null) return { problem: "GitHub's command line tool is not installed. Install it from https://cli.github.com, then run: gh auth login" };
    const who = await execute(gh, ["api", "user", "--hostname", "github.com", "--jq", ".login"], folder, env, LOOK_TIMEOUT_MS);
    const login = who.stdout.trim();
    return who.ok && /^[A-Za-z0-9-]+$/.test(login) ? { login } : { problem: `GitHub did not say who is signed in (${short(who.stderr) || "no answer"}). Check the connection, or run: gh auth login` };
  };

  return {
    inspect: async (folder) => {
      const { env, git, gh } = setting(folder);
      if (git === null) return null;
      const who = await account(gh, folder, env);
      return {
        ignores: missingIgnores(folder),
        github: "login" in who ? { account: who.login, name: repositoryName(folder) } : null,
        githubProblem: "login" in who ? null : who.problem,
      };
    },

    create: async (folder, options) => {
      let initialized = false;
      let commit: string | null = null;
      let github: { url: string; pushed: boolean } | null = null;
      const notes: string[] = [];
      const end = (problem: string | null): RepositoryResult => ({ initialized, commit, github, problem, notes });
      try {
        const { env, git, gh } = setting(folder);
        if (git === null) return end("Git is not installed, so no repository was made.");
        if ((await openRepository(folder)) !== null) return end("The folder is in a Git repository already, which was left as it is.");
        const run = (...args: string[]): Promise<Output> => execute(git, args, folder, env, LOCAL_TIMEOUT_MS);

        addIgnores(folder);
        const branch = (await run("config", "--get", "init.defaultBranch")).stdout.trim() || "main";
        const init = await run("init", "--quiet", `--initial-branch=${branch}`);
        if (!init.ok) return end(`git init failed: ${short(init.stderr)}`);
        initialized = true;
        const staged = await run("add", "--all");
        if (!staged.ok) return end(`The folder is a Git repository now, but its files could not be staged, so nothing is committed: ${short(staged.stderr)}`);
        const listed = (await run("ls-files", "--stage", "-z")).stdout.split("\0").filter((l) => l !== "");
        const files = listed.map((l) => ({ nested: l.startsWith("160000 "), path: l.slice(l.indexOf("\t") + 1) }));
        for (const f of files) if (f.nested) notes.push(`${f.path} is a Git repository of its own: only a pointer to its commit is recorded, not its files.`);
        const made = await run("commit", "--quiet", "--message", "Initial commit");
        if (!made.ok) return end(`The folder is a Git repository now, but the first commit failed: ${short(made.stderr)}`);
        commit = (await run("rev-parse", "HEAD")).stdout.trim();
        if (!options.github) return end(null);

        const large = files.filter((f) => !f.nested && (statSync(join(folder, f.path), { throwIfNoEntry: false })?.size ?? 0) > MAX_FILE_BYTES).map((f) => f.path);
        if (large.length > 0) return end(`No GitHub repository was created, because GitHub takes no file over 100 MB: ${large.slice(0, 5).join(", ")}${large.length > 5 ? ` and ${large.length - 5} more` : ""}. The commit is on this computer.`);
        const who = await account(gh, folder, env);
        if ("problem" in who) return end(`No GitHub repository was created. ${who.problem}`);
        const wanted = repositoryName(folder);
        let failure = "";
        for (let n = 1; n <= NAMES_TRIED && github === null; n += 1) {
          const name = n === 1 ? wanted : `${wanted}-${n}`;
          const created = await execute(gh!, ["repo", "create", `${who.login}/${name}`, "--private", "--source", folder, "--remote", "origin"], folder, env, LOCAL_TIMEOUT_MS);
          if (created.ok) github = { url: `https://github.com/${who.login}/${name}`, pushed: false };
          else {
            failure = short(created.stderr);
            if (!/already exists/i.test(failure)) break;
          }
        }
        if (github === null) return end(`The GitHub repository could not be created: ${failure}. The commit is on this computer.`);
        // gh's login for this one push, and no change to the user's Git settings.
        const helper = `!${shellWord(gh!)} auth git-credential`;
        const pushed = await execute(git, ["-c", "credential.https://github.com.helper=", "-c", `credential.https://github.com.helper=${helper}`, "push", "--quiet", "--set-upstream", "origin", "HEAD"], folder, env, PUSH_TIMEOUT_MS);
        if (!pushed.ok) return end(`${github.url} was created, private, but the commit could not be pushed: ${short(pushed.stderr)}. To try again: git push -u origin HEAD`);
        github = { ...github, pushed: true };
        return end(null);
      } catch (e) {
        return end(`The repository was not finished: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}
