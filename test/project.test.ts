import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveProject } from "../src/cli/project.ts";
import { UNKNOWN_REVISION, fileStates, hasUncommittedChanges, headCommit, isTracked, openRepository } from "../src/git/index.ts";
import { parseProjectConfig, renderProjectConfig } from "../src/project/index.ts";
import { projectIdFrom } from "../src/project/init.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const DEFAULTS = { model: { name: "opus", timeoutSeconds: 600 }, redact: { env: [], patterns: [] } };

test("NEW-01: init in a Git repository writes project.toml and ignores local files", async () => {
  const dir = repository({ "a.ts": "1\n" });
  const { code, out } = await run(dir, "init", "--id", "demo");
  assert.equal(code, 0);
  assert.match(out, /Set up project demo/);
  assert.deepEqual(Object.keys(tree(dir)).sort(), [".gitignore", ".speckeeper/project.toml", "a.ts"]);
  assert.equal(readText(dir, ".gitignore"), ".speckeeper/local/\n");
  const config = parseProjectConfig(readText(dir, ".speckeeper/project.toml"));
  assert.equal(config.id, "demo");
  assert.equal(config.spec_root, "specs");
  assert.ok(config.exclude.includes("**/.env"));
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "", "nothing is staged");
});

test("NEW-01: init in an empty directory and in a folder without Git, and it can run again", async () => {
  const empty = folder();
  assert.equal((await run(empty, "init")).code, 0);
  assert.deepEqual(Object.keys(tree(empty)).sort(), [".gitignore", ".speckeeper/project.toml"]);

  const dir = folder({ ".gitignore": "node_modules/\r\ndist/", "specs/x.txt": "" });
  assert.equal((await run(dir, "init")).code, 0);
  assert.equal(readText(dir, ".gitignore"), "node_modules/\r\ndist/\r\n.speckeeper/local/\r\n");
  const before = tree(dir);
  mkdirSync(join(dir, "src/deep"), { recursive: true });
  const again = await run(join(dir, "src/deep"), "init", "--json");
  assert.equal(again.code, 0);
  assert.equal(JSON.parse(again.out).created, false);
  assert.deepEqual(JSON.parse(again.out).filesWritten, []);
  assert.deepEqual(tree(dir), before);
  const other = await run(dir, "init", "--id", "other");
  assert.equal(other.code, 1);
  assert.match(other.err, /already exists/);
  assert.equal((await run(dir, "check")).code, 0);
});

test("init --dry-run writes nothing, and ignoring all of .speckeeper is pointed out", async () => {
  const dir = folder({ ".gitignore": ".speckeeper/\n" });
  const { out, err } = await run(dir, "init", "--dry-run");
  assert.match(out, /\+\+\+ b\/\.speckeeper\/project\.toml/);
  assert.match(err, /meant to be committed/);
  assert.deepEqual(tree(dir), { ".gitignore": ".speckeeper/\n" });
});

test("init does not write through a symbolic link", async () => {
  const outside = folder({ ignore: "x\n" });
  const dir = folder();
  symlinkSync(outside, join(dir, ".speckeeper"));
  assert.equal((await run(dir, "init")).code, 1);
  const linked = folder();
  symlinkSync(join(outside, "ignore"), join(linked, ".gitignore"));
  assert.match((await run(linked, "init")).err, /symbolic link/);
  assert.deepEqual(tree(outside), { ignore: "x\n" });
});

test("resolveProject finds the project from below, stops at a nested repository and works with no config", async () => {
  const dir = folder({ ".speckeeper/project.toml": 'schema = 1\nid = "demo"\nspec_root = "docs/specs/"\n', "docs/specs/a.txt": "", "src/x.ts": "" });
  assert.deepEqual(await resolveProject(join(dir, "src")), { projectRoot: dir, specRoot: "docs/specs", configured: true, id: "demo", exclude: [], reviewMode: "exceptions", ...DEFAULTS });
  const nested = join(dir, "vendor");
  mkdirSync(nested);
  git(nested, "init", "-q");
  assert.equal((await resolveProject(nested)).projectRoot, nested);
  const bare = folder({ "specs/x.txt": "" });
  assert.deepEqual(await resolveProject(bare), { projectRoot: bare, specRoot: "specs", configured: false, id: null, exclude: [], reviewMode: "exceptions", ...DEFAULTS });
});

test("an invalid project.toml is reported with what is wrong", async () => {
  const cases: [string, RegExp][] = [
    ['schema = 1\nid = "a"\nid = "b"\n', /project\.toml:3:\d+/],
    ['schema = 1\nid = "A B"\n', /id: must match/],
    ['schema = 1\nid = "a"\nspecroot = "x"\n', /specroot/],
    ['schema = 1\nid = "a"\nspec_root = "../other"\n', /spec_root: must not contain \.\./],
    ['schema = 1\nid = "a"\nspec_root = "/tmp"\n', /spec_root: must be relative/],
    ['schema = 1\nid = "a"\nspec_root = "."\n', /spec_root/],
    ['schema = 1\nid = "a"\nspec_root = ".speckeeper/x"\n', /spec_root/],
    ['schema = 1\nid = "a"\nreview = "some"\n', /review: must be one of exceptions, all/],
    ['schema = 1\nid = "a"\n[model]\nname = "--bare"\n', /model\.name: must be a model alias/],
    ['schema = 1\nid = "a"\n[model]\napi_key = "x"\n', /api_key/],
    ['schema = 1\nid = "a"\n[redact]\npatterns = ["("]\n', /redact\.patterns\.0: is not a regular expression/],
    ['schema = 1\nid = "a"\n[redact]\npatterns = ["x*"]\n', /must not match empty text/],
    ['schema = 1\nid = "a"\n[redact]\nenv = ["s3cr3t-value"]\n', /name of an environment variable/],
    ['schema = 2\nid = "a"\n', /schema: must be 1/],
  ];
  for (const [text, message] of cases) {
    const { code, err } = await run(folder({ ".speckeeper/project.toml": text }), "check");
    assert.equal(code, 1, text);
    assert.match(err, message);
  }
  const config = { schema: 1 as const, id: "a", spec_root: "specs", exclude: ['odd "name"\u00e9/**'], review: "all" as const };
  assert.deepEqual(parseProjectConfig(renderProjectConfig(config)), config);
  const full = { ...config, model: { name: "opus", timeout_seconds: 60 }, redact: { env: ["TOKEN"], patterns: ["(?i)canary-\\d+"] } };
  assert.deepEqual(parseProjectConfig(renderProjectConfig(full)), full);
  assert.equal(projectIdFrom("My Gäme! 2"), "my-game-2");
  assert.equal(projectIdFrom("123"), "project");
});

test("the Git module answers for clean, changed, staged, untracked and ignored files, from a subfolder", async () => {
  const dir = repository({ ".gitignore": "ignored.md\n", "sub/specs/a b.md": "1\n", "sub/specs/*.md": "1\n", "sub/specs/c.md": "1\n", "sub/specs/é.md": "1\n" });
  const root = join(dir, "sub");
  put(root, { "specs/a b.md": "2\n", "specs/new.md": "n\n", "ignored.md": "i\n", "specs/c.md": "2\n" });
  git(dir, "add", "sub/specs/c.md");
  const repo = (await openRepository(root))!;
  assert.equal(repo.prefix, "sub/");
  const paths = ["specs/a b.md", "specs/*.md", "specs/c.md", "specs/é.md", "specs/new.md", "ignored.md"];
  assert.deepEqual([...(await fileStates(repo, paths)).values()], ["modified", "clean", "modified", "clean", "untracked", "untracked"]);
  assert.equal(await isTracked(repo, "specs/c.md"), true);
  assert.equal(await isTracked(repo, "specs/new.md"), false);
  assert.equal(await hasUncommittedChanges(repo, "specs/é.md"), false);
  assert.equal(await headCommit(repo), git(dir, "rev-parse", "HEAD").trim());
});

test("without Git, or before the first commit, the revision is unknown", async () => {
  const dir = folder();
  assert.equal(await openRepository(dir), null);
  assert.equal(await headCommit(null), UNKNOWN_REVISION);
  git(dir, "init", "-q");
  assert.equal(await headCommit(await openRepository(dir)), UNKNOWN_REVISION);
  assert.match(commitAll(dir), /^[0-9a-f]{40}$/);
});
