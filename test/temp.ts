import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { main } from "../src/cli/main.ts";

const temps: string[] = [];
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

export type Files = Record<string, string | Uint8Array>;

export function put(dir: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** A temporary directory without Git, removed after the test file. */
export function folder(files: Files = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "speckeeper-test-"));
  temps.push(dir);
  put(dir, files);
  return dir;
}

export function git(dir: string, ...args: string[]): string {
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"];
  return execFileSync("git", [...identity, ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function commitAll(dir: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "work");
  return git(dir, "rev-parse", "HEAD").trim();
}

/** A temporary Git repository with these files committed. */
export function repository(files: Files = {}): string {
  const dir = folder(files);
  git(dir, "init", "-q");
  commitAll(dir);
  return dir;
}

export const readText = (dir: string, path: string): string => readFileSync(join(dir, path), "utf8");

/** Every file below `dir` except .git, with its contents. */
export function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (relative: string): void => {
    for (const e of readdirSync(join(dir, relative), { withFileTypes: true })) {
      const path = relative === "" ? e.name : `${relative}/${e.name}`;
      if (e.name === ".git") continue;
      if (e.isDirectory()) walk(path);
      else out[path] = e.isFile() ? readText(dir, path) : "(not a file)";
    }
  };
  walk("");
  return out;
}

export async function run(cwd: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await main(argv, { cwd, stdout: (t) => (out += t), stderr: (t) => (err += t) });
  return { code, out, err };
}
