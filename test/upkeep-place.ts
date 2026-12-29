/**
 * What the upkeep tests share: a developer's checkout, a teammate's clone and
 * a bare repository as their remote, all temporary, and upkeep with recorded
 * answers. No model and no network is ever used.
 */
import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveProject } from "../src/cli/project.ts";
import { upkeepCommand } from "../src/cli/upkeep.ts";
import { REPLAY_VARIABLE } from "../src/model/index.ts";
import { runUpkeep, upkeepStatus } from "../src/upkeep/index.ts";
import type { UpkeepOptions, UpkeepReport, UpkeepStep } from "../src/upkeep/index.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { commitAll, folder, git, readText, run, tree } from "./temp.ts";

process.env["SPECKEEPER_HOME"] = folder();
// Worktrees go to a folder of this file's own, so that what is left behind can be told.
const TEMP = folder();
process.env["TMPDIR"] = TEMP;
assert.equal(tmpdir(), TEMP);

export const fixture = (path: string): string => join(PROJECT_ROOT, "fixtures", path);
export const SPEC = "specs/combat/weapons.md";
export const EVIDENCE = ".speckeeper/evidence/combat.weapons.json";
export const CODE = "src/combat/weapons.ts";
export const LASER = "combat.weapons#LASER-01";
export const CANNON = "combat.weapons#AUTOCANNON-01";

export const laserChanged = (JSON.parse(readFileSync(fixture("drift/response.json"), "utf8")) as { findings: object[] }).findings[0]!;
export const unchanged = (rule: string): object => ({ doc: "combat.weapons", rule, kind: "behavior_unchanged", before: null, after: null, evidence: [], tests: [], proposed: null });
export const cannonChanged = (ticks: number, line = 12): object => ({
  doc: "combat.weapons", rule: "AUTOCANNON-01", kind: "behavior_changed", before: "Damage arrives after three ticks.", after: `Damage arrives after ${ticks} ticks.`,
  evidence: [{ path: CODE, lines: [line, line], quote: `AUTOCANNON_TRAVEL_TICKS = ${ticks}` }], tests: [],
  proposed: { text: `An autocannon hit applies its damage ${ticks} ticks after it is fired.`, example: `Given an autocannon hit on tick 42, target health drops by 4 on tick ${42 + ticks}.` },
});
export const findings = (...of: object[]): object => ({ findings: of });
export const ALL_UNCHANGED = findings(unchanged("HIT-01"), unchanged("LASER-01"), unchanged("AUTOCANNON-01"));
export const holds = (address: string, line: number, quote: string): object => ({ address, verdict: "holds", evidence: [{ path: CODE, lines: [line, line], quote }], reason: "A name was changed." });

/** A documented project with LASER-01 confirmed, in one commit. Made once and copied. */
let template: Promise<string> | undefined;
export const emptyTemplate = (): Promise<string> => (template ??= makeTemplate());
export async function makeTemplate(): Promise<string> {
  const dir = folder();
  cpSync(fixture("repo"), dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "Dev"], ["user.email", "dev@example.invalid"], ["commit.gpgsign", "false"]] as const) git(dir, "config", key, value);
  commitAll(dir);
  assert.equal((await run(dir, "init")).code, 0);
  process.env[REPLAY_VARIABLE] = fixture("document/response.json");
  const documented = await run(dir, "document", "src/combat", "--yes");
  delete process.env[REPLAY_VARIABLE];
  assert.equal(documented.code, 0, documented.err + documented.out);
  assert.equal((await run(dir, "confirm", LASER)).code, 0);
  commitAll(dir);
  return dir;
}

export interface Place {
  /** The developer's checkout, on main, with the remote as origin. */
  readonly dir: string;
  readonly bare: string;
  /** Another person's clone. */
  readonly mate: string;
}

export async function place(on = true): Promise<Place> {
  const base = folder();
  const [dir, bare, mate] = [join(base, "dev"), join(base, "origin.git"), join(base, "mate")];
  cpSync(await emptyTemplate(), dir, { recursive: true });
  git(base, "clone", "-q", "--bare", dir, bare);
  git(dir, "remote", "add", "origin", bare);
  git(dir, "fetch", "-q");
  git(dir, "branch", "-q", "--set-upstream-to=origin/main", "main");
  git(base, "clone", "-q", bare, mate);
  if (on) assert.equal((await cli(dir, "--on", "main", "--yes")).code, 0);
  return { dir, bare, mate };
}

export async function cli(cwd: string, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await upkeepCommand.run(args, { cwd, stdout: (t) => (out += t), stderr: (t) => (err += t) });
  return { code, out, err };
}

export interface Answers {
  /** The answer to each audit in turn, and to each renewal. One that is missing fails the request. */
  readonly audit?: readonly object[];
  readonly renew?: readonly object[][];
  /** The answer to each recheck in turn. Default: the autocannon test still checks its rule, which is the pair most of these tests affect. */
  readonly recheck?: readonly object[][];
}
export const checked = (line: number, quote: string, verdict = "still-checks", pair = 1): object => ({ pair, verdict, evidence: [{ lines: [line, line], quote }], reason: "It compares the health left." });
export const TESTS = "src/combat/weapons.test.ts";
/** The line of a text in a file of the followed branch, as upkeep fetched it. */
function fetchedLine(dir: string, path: string, text: string): number {
  const tip = git(dir, "for-each-ref", "--format=%(refname)", "refs/speckeeper").split("\n").find((r) => r.endsWith("/tip"))!;
  return git(dir, "show", `${tip}:./${path}`).split("\n").findIndex((l) => l.includes(text)) + 1;
}
const CANNON_ASSERTS = "assert.equal(target.health, 96);";
/** An environment in which one request gets these recorded answers. */
export function recorded(answers: readonly object[]): NodeJS.ProcessEnv {
  const file = join(folder(), "answers.json");
  writeFileSync(file, JSON.stringify([{ answers }]));
  return { ...process.env, [REPLAY_VARIABLE]: file };
}
/** Runs upkeep with recorded answers; `at` is called as each step begins, to interfere. */
export async function upkeep(dir: string, answers: Answers = {}, at: (step: UpkeepStep, attempt: number) => void = () => {}, more: UpkeepOptions = {}): Promise<UpkeepReport> {
  const file = join(folder(), "answers.json");
  let [audits, renewals, rechecks] = [0, 0, 0];
  return runUpkeep(await resolveProject(dir), {
    ...more,
    env: { ...process.env, [REPLAY_VARIABLE]: file },
    progress: ({ step, attempt }) => {
      if (step === "audit") writeFileSync(file, JSON.stringify([answers.audit?.[audits++]].filter((a) => a !== undefined)));
      if (step === "renew") writeFileSync(file, JSON.stringify([answers.renew?.[renewals++]].filter((a) => a !== undefined).map((a) => ({ answers: a }))));
      if (step === "recheck") {
        const answer = answers.recheck === undefined ? [checked(fetchedLine(dir, TESTS, CANNON_ASSERTS), CANNON_ASSERTS)] : answers.recheck[rechecks++];
        writeFileSync(file, JSON.stringify([answer].filter((a) => a !== undefined).map((a) => ({ answers: a }))));
      }
      at(step, attempt);
    },
  });
}

export const head = (dir: string, ref = "HEAD"): string => git(dir, "rev-parse", ref).trim();
export const show = (dir: string, ref: string, path: string): string => git(dir, "show", `${ref}:${path}`);
export const edit = (dir: string, path: string, from: string, to: string): void => {
  const text = readText(dir, path);
  assert.ok(text.includes(from), `${path} has no ${from}`);
  writeFileSync(join(dir, path), text.replaceAll(from, to));
};
/** Brings a clone up to date, lets `change` edit it, commits and pushes. */
export function push(dir: string, message: string, change: (dir: string) => void): string {
  git(dir, "pull", "-q", "--rebase");
  change(dir);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  git(dir, "push", "-q", "origin", "HEAD:main");
  return head(dir);
}
export const delayLaser = (dir: string): void => void git(dir, "apply", fixture("drift/change.patch"));
export const slowCannon = (ticks: number) => (dir: string): void => edit(dir, CODE, "AUTOCANNON_TRAVEL_TICKS = 3", `AUTOCANNON_TRAVEL_TICKS = ${ticks}`);
/** Refuses every push, as a protected branch does. */
export function protect(bare: string, message = "main is protected"): void {
  mkdirSync(join(bare, "hooks"), { recursive: true });
  writeFileSync(join(bare, "hooks/pre-receive"), `#!/bin/sh\necho '${message}' >&2\nexit 1\n`);
  chmodSync(join(bare, "hooks/pre-receive"), 0o755);
}
export const unprotect = (bare: string): void => chmodSync(join(bare, "hooks/pre-receive"), 0o644);
export const audited = async (dir: string): Promise<string | null> => (await upkeepStatus(await resolveProject(dir))).audited;
/** No worktree is registered and no folder left behind. */
export function assertTidy(dir: string): void {
  assert.equal(git(dir, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
  assert.deepEqual(readdirSync(TEMP).filter((n) => n.startsWith("speckeeper-upkeep-")), []);
}
/** All that is the developer's: files, index, HEAD, branches but the followed one, and stash. */
export const theirs = (dir: string): object => ({
  files: Object.fromEntries(Object.entries(tree(dir)).filter(([p]) => !p.startsWith(".speckeeper/local/"))),
  index: readFileSync(join(dir, ".git/index")).toString("base64"),
  head: readFileSync(join(dir, ".git/HEAD"), "utf8"),
  branches: git(dir, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags").split("\n").filter((l) => !l.startsWith("refs/heads/main ")),
  stash: git(dir, "stash", "list"),
});

