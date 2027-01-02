/** UI-21: a folder without Git becomes a repository, on GitHub too. `gh` and GitHub are stand-ins in temporary directories. */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli/main.ts";
import { repositoryCreator, repositoryName } from "../src/repository/index.ts";
import type { RepositoryCreator } from "../src/repository/index.ts";
import { AddProjectResponseSchema, InspectProjectResponseSchema } from "../src/server/shared/model.ts";
import { API } from "../src/server/shared/api.ts";
import { REGISTRY_ENV } from "../src/server/registry.ts";
import { testHost } from "./server/helpers.ts";
import { folder, git, put, readText, repository } from "./temp.ts";

/** Answers as gh does, with bare repositories below HOME for GitHub. `taken`, `signedout` and `nopush` files change what it says. */
const GH = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path"), { execFileSync } = require("node:child_process");
const args = process.argv.slice(2), home = process.env.HOME, has = (f) => fs.existsSync(path.join(home, f));
fs.appendFileSync(path.join(home, "calls"), JSON.stringify(args) + "\\n");
if (has("signedout")) { console.error("To get started with GitHub CLI, please run: gh auth login"); process.exit(4); }
if (args[0] === "api") { console.log("me"); process.exit(0); }
if (args[0] !== "repo" || args[1] !== "create") process.exit(1);
if (has("taken") && args[2] === fs.readFileSync(path.join(home, "taken"), "utf8")) { console.error("GraphQL: Name already exists on this account (createRepository)"); process.exit(1); }
const bare = path.join(home, "github", args[2] + ".git");
if (!has("nopush")) execFileSync("git", ["init", "-q", "--bare", bare]);
execFileSync("git", ["remote", "add", args[args.indexOf("--remote") + 1], bare], { cwd: args[args.indexOf("--source") + 1] });
console.log("https://github.com/" + args[2]);
`;

function user(): { home: string; creator: RepositoryCreator; calls: () => string[][] } {
  const home = realpathSync(folder({ ".gitconfig": "[user]\n\tname = Test\n\temail = test@example.invalid\n", "bin/gh": GH }));
  chmodSync(join(home, "bin/gh"), 0o755);
  const creator = repositoryCreator({ HOME: home, PATH: [join(home, "bin"), process.env["PATH"]].join(delimiter), GIT_CONFIG_NOSYSTEM: "1" });
  return { home, creator, calls: () => (existsSync(join(home, "calls")) ? readText(home, "calls").trim().split("\n").map((l) => JSON.parse(l)) : []) };
}

function source(name = "my game"): string {
  const dir = join(realpathSync(folder()), name);
  mkdirSync(dir);
  put(dir, { "src/a.ts": "export const a = 1;\n", ".env": "SECRET=1\n", ".env.example": "SECRET=\n", "node_modules/x/index.js": "1\n" });
  return dir;
}
const committed = (dir: string): string[] => git(dir, "ls-tree", "-r", "--name-only", "HEAD").trim().split("\n");

test("UI-21: the folder is committed without its secrets and pushed to a private repository", async () => {
  const { home, creator, calls } = user();
  const dir = source();
  const plan = await creator.inspect(dir);
  assert.deepEqual([plan?.github, plan?.githubProblem, plan?.ignores.includes(".env")], [{ account: "me", name: "my-game" }, null, true]);
  assert.ok(!existsSync(join(dir, ".git")) && !existsSync(join(dir, ".gitignore")), "looking changes nothing");

  const made = await creator.create(dir, { github: true });
  assert.deepEqual([made.problem, made.github, made.notes], [null, { url: "https://github.com/me/my-game", pushed: true }, []]);
  assert.deepEqual(committed(dir), [".env.example", ".gitignore", "src/a.ts"]);
  assert.equal(git(join(home, "github/me/my-game.git"), "rev-parse", git(dir, "branch", "--show-current").trim()).trim(), made.commit);
  const creates = calls().filter((c) => c[0] === "repo");
  assert.ok(creates.length === 1 && creates[0]!.includes("--private") && !creates[0]!.includes("--public"));
  assert.equal(git(dir, "status", "--porcelain"), "");
});

test("UI-21: a name that is taken gets a number, and without GitHub the commit stays local", async () => {
  const taken = user();
  put(taken.home, { taken: "me/my-game" });
  assert.equal((await taken.creator.create(source(), { github: true })).github?.url, "https://github.com/me/my-game-2");

  const local = user();
  const dir = source();
  const made = await local.creator.create(dir, { github: false });
  assert.deepEqual([made.problem, made.github, local.calls()], [null, null, []]);
  assert.equal(git(dir, "remote"), "");
});

test("UI-21: what fails is said and what worked stays", async () => {
  const out = user();
  put(out.home, { signedout: "" });
  const plan = await out.creator.inspect(source());
  assert.equal(plan?.github, null);
  assert.match(plan?.githubProblem ?? "", /gh auth login/);
  const kept = await out.creator.create(source(), { github: true });
  assert.ok(kept.commit !== null && kept.github === null);
  assert.match(kept.problem ?? "", /No GitHub repository was created/);

  const refused = user();
  put(refused.home, { nopush: "" });
  const unpushed = await refused.creator.create(source(), { github: true });
  assert.equal(unpushed.github?.pushed, false);
  assert.match(unpushed.problem ?? "", /could not be pushed.*git push -u origin HEAD/);
});

test("UI-21: a folder in a repository is left alone, a .gitignore is added to, and a nested repository is named", async () => {
  const { creator } = user();
  const there = repository({ "a.ts": "1\n" });
  const head = git(there, "rev-parse", "HEAD");
  const left = await creator.create(there, { github: true });
  assert.deepEqual([left.initialized, left.github, git(there, "rev-parse", "HEAD")], [false, null, head]);

  const dir = source();
  put(dir, { ".gitignore": "/node_modules\n.env.*\ndist" });
  mkdirSync(join(dir, "inner"));
  git(join(dir, "inner"), "init", "-q");
  git(join(dir, "inner"), "commit", "-q", "--allow-empty", "-m", "inner");
  const made = await creator.create(dir, { github: false });
  assert.match(made.notes.join(), /inner is a Git repository of its own/);
  assert.equal(readText(dir, ".gitignore"), "/node_modules\n.env.*\ndist\n.DS_Store\n.env\n*.pem\n*.key\n");
});

test("UI-21: names GitHub takes", () => {
  assert.deepEqual(["/a/threejs", "/a/My Game!", "/a/.hidden", "/a/été", "/a/!!"].map(repositoryName), ["threejs", "My-Game", "hidden", "ete", "project"]);
});

test("UI-21: the page offers it for a folder without Git only, and it happens only when asked", async () => {
  const { creator, calls } = user();
  const t = testHost({ repositories: creator });
  const [plain, asked] = [source("one"), source("two")];
  const look = async (path: string) => InspectProjectResponseSchema.parse((await t.post(API.inspectProject, { path })).body).repository;
  assert.equal((await look(asked))?.github?.name, "two");
  assert.equal(await look(realpathSync(repository({ "a.ts": "1\n" }))), null);
  assert.equal(AddProjectResponseSchema.parse((await t.post(API.addProject, { path: plain })).body).repository, null);
  assert.ok(!existsSync(join(plain, ".git")));
  const added = AddProjectResponseSchema.parse((await t.post(API.addProject, { path: asked, repository: "github" })).body);
  assert.deepEqual([added.repository?.problem, added.repository?.github?.pushed], [null, true]);
  assert.ok(committed(asked).includes(".speckeeper/project.toml"), "the set-up is in the first commit");
  assert.equal(calls().filter((c) => c[0] === "repo").length, 1);
});

test("UI-21: projects add --github does the same, and plain projects add does not", async () => {
  const { creator } = user();
  process.env[REGISTRY_ENV] = folder();
  const add = async (dir: string, ...flags: string[]) => {
    let out = "";
    const code = await main(["projects", "add", dir, "--json", ...flags], { cwd: dir, stdout: (t) => (out += t), stderr: () => {}, repositories: creator });
    return { code, report: JSON.parse(out) };
  };
  const plain = source();
  assert.deepEqual([(await add(plain)).report.repository, existsSync(join(plain, ".git"))], [null, false]);
  const { code, report } = await add(source("three"), "--github");
  assert.deepEqual([code, report.repository.github], [0, { url: "https://github.com/me/three", pushed: true }]);
  assert.equal(await main(["projects", "--github"], { cwd: plain, stdout: () => {}, stderr: () => {} }), 2);
});
