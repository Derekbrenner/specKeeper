import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_EXCLUDE, globReachesInto, globsCover, isExcluded, matchesGlob } from "../src/project/index.ts";

test("globs match whole paths, segment by segment", () => {
  const cases: [string, string[], string[]][] = [
    ["src/combat/**", ["src/combat/a.ts", "src/combat/x/y/z.ts", "src/combat/.env"], ["src/combat", "src/combats/a.ts", "x/src/combat/a.ts", "src/Combat/a.ts"]],
    ["src/*.ts", ["src/a.ts", "src/.ts"], ["src/a.tsx", "src/x/a.ts", "a.ts"]],
    ["**/*.key", ["a.key", "x/y/a.key"], ["a.keys"]],
    ["**/node_modules/**", ["node_modules/a", "x/node_modules/y/z"], ["node_modules", "my_node_modules/a"]],
    ["a/**/b", ["a/b", "a/x/y/b"], ["a/x", "ab", "a/b/c"]],
    ["src/{a,b/{c,d}}.ts", ["src/a.ts", "src/b/c.ts", "src/b/d.ts"], ["src/b.ts"]],
    ["f?[0-9][!a-z].ts", ["fx1_.ts", "f\u{1F600}1_.ts"], ["fx1a.ts", "fxx_.ts", "f1_.ts"]],
    ["src/combat", ["src/combat", "src/combat/a/b.ts"], ["src/combat.ts"]],
    ["./src/combat/", ["src/combat/a.ts"], ["src"]],
    ["{one}/a+(b).ts", ["{one}/a+(b).ts"], ["one/ab.ts"]],
    ["[x", ["[x"], ["x"]],
    ["**", ["a", "a/b"], []],
    ["*a*b*c", ["xaxbxc", "abc", "abcabc"], ["abcd", "cba"]],
    ["", [], ["a"]],
  ];
  for (const [glob, yes, no] of cases) {
    for (const path of yes) assert.equal(matchesGlob(glob, path), true, `${glob} matches ${path}`);
    for (const path of no) assert.equal(matchesGlob(glob, path), false, `${glob} does not match ${path}`);
  }
  assert.equal(matchesGlob(`${"*a".repeat(40)}b`, "a".repeat(4000)), false, "no blow-up");
  assert.equal(matchesGlob("{a,b}".repeat(30), "a".repeat(30)), false, "too many alternatives are taken literally");
});

test("a glob reaches into the directories its files can be in", () => {
  for (const dir of ["", "src", "src/combat", "src/combat/x"]) assert.equal(globReachesInto("src/combat/**", dir), true, dir);
  for (const dir of ["lib", "src/combats"]) assert.equal(globReachesInto("src/combat/**", dir), false, dir);
  assert.equal(globReachesInto("src/*.ts", "src/x"), false);
  assert.equal(globReachesInto("src/combat", "src/combat/x"), true);
});

test("a glob for the files of a directory does not cover its subdirectories", () => {
  const dir = { path: "src/enemies", tree: true };
  assert.equal(globsCover(["src/*"], dir), false);
  assert.equal(globsCover(["src/*"], { path: "src", tree: true }), true);
  assert.equal(globsCover(["src/*"], { path: "src/main.ts", tree: false }), true);
  for (const glob of ["src/**", "src/*/**", "src/*/enemy.ts", "src/enemies", "src/enemies/*"]) assert.equal(globsCover([glob], dir), true, glob);
  // Deleted: nobody can tell whether it was a file.
  assert.equal(globsCover(["src/*.ts"], { path: "src/gone.ts", tree: true, missing: true }), true);
});

test("PRV-01: the default exclusions cover secrets and dependencies", () => {
  const project = { exclude: DEFAULT_EXCLUDE };
  for (const path of [".env", "app/.env.local", "a/node_modules/b/c.js", "k.pem"]) assert.equal(isExcluded(project, path), true, path);
  assert.equal(isExcluded(project, "src/environment.ts"), false);
});

test("DRAFT-02: plans are not read as source unless a project says otherwise", () => {
  const project = { exclude: DEFAULT_EXCLUDE };
  assert.equal(isExcluded(project, "plans/2026-12-29-overheat.md"), true);
  assert.equal(isExcluded(project, "src/plans/read.ts"), false);
});
