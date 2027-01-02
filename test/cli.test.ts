import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { checkProject } from "../src/authoring/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { main } from "../src/cli/main.ts";
import type { CheckReport } from "../src/cli/check.ts";
import { PROJECT_ROOT, spec, withoutAdvice } from "./helpers.ts";

const temps: string[] = [];
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function project(files: Record<string, string | Uint8Array>): string {
  const dir = mkdtempSync(join(tmpdir(), "speckeeper-test-"));
  temps.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

async function run(cwd: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await main(argv, { cwd, stdout: (t) => (out += t), stderr: (t) => (err += t) });
  return { code, out, err };
}

const GOOD = spec({
  body: "## Intent\nTiming.\n\n## Requirements\n- [LASER-01] {observed} A laser hit applies its damage on the tick it is fired.\n- [HIT-01] A miss deals no damage.\n\n## Examples\n- [LASER-01] Given a hit on tick 42, health drops on tick 42.\n- [HIT-01] Given a miss, health is unchanged.\n",
});

test("check passes a valid project and exits 0", async () => {
  const dir = project({ "specs/combat/weapons.md": GOOD, "README.md": "# not a spec\n" });
  const { code, out, err } = await run(dir, "check");
  assert.equal(code, 0);
  assert.equal(withoutAdvice(out), "OK: 1 document under specs/, 0 errors, 0 notes\n");
  assert.equal(err, "");
});

test("check --json reports documents, counts and diagnostics", async () => {
  const dir = project({ "specs/combat/weapons.md": GOOD });
  const { code, out } = await run(dir, "check", "--json");
  assert.equal(code, 0);
  const { advice, ...report } = JSON.parse(out) as CheckReport;
  assert.ok(advice.length > 0);
  assert.deepEqual(report, {
    command: "check",
    ok: true,
    specRoot: "specs",
    counts: { documents: 1, errors: 0, notes: 0 },
    documents: [
      {
        path: "specs/combat/weapons.md",
        id: "combat.weapons",
        status: "draft",
        writable: true,
        rules: { confirmed: 1, observed: 1, disputed: 0, archived: 0 },
      },
    ],
    diagnostics: [],
  });
});

test("check prints its advice between the diagnostics and the result and gives it in --json, and advice never fails it", async () => {
  const dir = project({ "specs/weapons.md": GOOD.replace("- [LASER-01] Given a hit on tick 42, health drops on tick 42.\n", "") });
  const { code, out } = await run(dir, "check");
  assert.equal(code, 0);
  assert.match(out, /^specs\/weapons\.md:13:3: note: [^\n]*\n(?:advice: [^\n]+ \[[a-z-]+\]\n)+OK: [^\n]*\n$/);
  assert.match(out, /^advice: combat\.weapons#LASER-01: the rule has no example; [^\n]* \[rule-without-example\]$/m);
  const json = await run(dir, "check", "--json");
  const report = JSON.parse(json.out) as CheckReport;
  assert.deepEqual([json.code, report.ok, report.counts.errors], [0, true, 0]);
  assert.deepEqual(report.advice, (await checkProject(await resolveProject(dir))).advice);
  assert.equal(report.advice.length, out.match(/^advice: /gm)!.length);
});

test("REV-06: check --json fails on an orphan example", async () => {
  const dir = project({ "specs/weapons.md": GOOD + "- [BEAM-01] Given a beam.\n" });
  const { code, out } = await run(dir, "check", "--json");
  assert.equal(code, 1);
  const report = JSON.parse(out) as CheckReport;
  assert.equal(report.ok, false);
  assert.deepEqual(report.diagnostics, [
    {
      severity: "error",
      code: "orphan-example",
      message: "example [BEAM-01] has no rule under Requirements",
      path: "specs/weapons.md",
      line: 19,
      column: 3,
    },
  ]);
  const human = await run(dir, "check");
  assert.equal(human.code, 1);
  assert.equal(
    withoutAdvice(human.out),
    "specs/weapons.md:19:3: error: example [BEAM-01] has no rule under Requirements [orphan-example]\n" +
      "FAILED: 1 document under specs/, 1 error, 0 notes\n",
  );
});

test("notes alone do not fail check", async () => {
  const dir = project({ "specs/weapons.md": GOOD.replace("- [LASER-01] Given a hit on tick 42, health drops on tick 42.\n", "") });
  const { code, out } = await run(dir, "check");
  assert.equal(code, 0);
  assert.match(withoutAdvice(out), /specs\/weapons\.md:13:3: note: observed rule \[LASER-01\] has no example \[missing-example\]\nOK: 1 document under specs\/, 0 errors, 1 note\n$/);
});

test("DOC-06: malformed and future files are reported with path and line, valid files are still read, nothing is written", async () => {
  const files = {
    "specs/weapons.md": GOOD,
    "specs/future.md": "---\nschema: 2\nid: combat.future\n---\n",
    "specs/broken.md": "---\nschema: 1\nid: combat.broken\nid: combat.twice\n---\n",
    "specs/latin1.md": Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xe9, 0x0a]),
    "specs/notes.txt": "ignored",
    "specs/.hidden/skip.md": "ignored",
  };
  const dir = project(files);
  const before = execFileSync("find", [dir, "-type", "f", "-exec", "shasum", "{}", "+"]).toString();
  const { code, out } = await run(dir, "check", "--json");
  assert.equal(code, 1);
  const report = JSON.parse(out) as CheckReport;
  assert.deepEqual(
    report.diagnostics.map((d) => `${d.path}:${d.line} ${d.code}`),
    ["specs/broken.md:4 duplicate-key", "specs/future.md:2 unsupported-schema", "specs/latin1.md:2 invalid-utf8"],
  );
  assert.deepEqual(report.documents.map((d) => [d.path, d.writable]), [
    ["specs/broken.md", false],
    ["specs/future.md", false],
    ["specs/latin1.md", false],
    ["specs/weapons.md", true],
  ]);
  assert.deepEqual(report.documents.at(-1)!.rules, { confirmed: 1, observed: 1, disputed: 0, archived: 0 });
  assert.equal(execFileSync("find", [dir, "-type", "f", "-exec", "shasum", "{}", "+"]).toString(), before);
  assert.deepEqual(readdirSync(dir), ["specs"]);
});

test("links are validated across files and symbolic links are not followed", async () => {
  const a = spec({ id: "a", status: "accepted", extra: "links:\n  - {rel: refines, target: b}\n  - {rel: depends_on, target: nowhere}", body: "## Intent\nWhy.\n" });
  const b = spec({ id: "b", extra: "links:\n  - {rel: refines, target: a}", body: "## Intent\nWhy.\n" });
  const dir = project({ "specs/a.md": a, "specs/sub/b.md": b, "outside.md": "# outside\n" });
  symlinkSync(join(dir, "outside.md"), join(dir, "specs/link.md"));
  const { code, out } = await run(dir, "check");
  assert.equal(code, 1);
  assert.equal(
    withoutAdvice(out),
    [
      "specs/a.md:8:5: error: refines cycle: a -> b -> a [refines-cycle]",
      "specs/a.md:9:5: error: depends_on target nowhere is not a document under the spec root; an accepted document requires resolved links [unresolved-link]",
      "specs/link.md:1:1: note: symbolic link is not followed [skipped-symlink]",
      "specs/sub/b.md:8:5: error: refines cycle: b -> a -> b [refines-cycle]",
      "FAILED: 2 documents under specs/, 3 errors, 1 note",
      "",
    ].join("\n"),
  );
});

test("a project with no specs directory has nothing to check", async () => {
  const dir = project({ "README.md": "hello\n" });
  const { code, out } = await run(dir, "check");
  assert.equal(code, 0);
  assert.match(withoutAdvice(out), /specs:1:1: note: spec root specs\/ does not exist; nothing to check \[missing-spec-root\]\nOK: 0 documents/);
});

test("usage errors exit 2", async () => {
  const dir = project({});
  assert.equal((await run(dir, "bogus")).code, 2);
  assert.match((await run(dir, "bogus")).err, /unknown command "bogus"/);
  assert.equal((await run(dir, "check", "--nope")).code, 2);
  assert.equal((await run(dir, "check", "extra")).code, 2);
  const json = await run(dir, "check", "--yes", "--json");
  assert.equal(json.code, 2);
  assert.deepEqual(JSON.parse(json.out), {
    command: "check",
    ok: false,
    error: { kind: "usage", message: "--dry-run, --yes and --allow-dirty apply only to check --fix" },
  });
  assert.equal((await run(dir, "help")).code, 0);
  assert.match((await run(dir, "--help")).out, /speckeeper check \[--fix/);
  // `speckeeper domain` is a command of its own (ONT-03), with the flags of a command that asks a model and no others.
  assert.match((await run(dir, "--help")).out, /speckeeper domain \[--yes\] \[--dry-run\] \[--offline\] \[--model <name>\] \[--json\]/);
  assert.equal((await run(dir, "domain", "--undo")).code, 2);
  assert.equal((await run(dir, "domain", "extra")).code, 2);
  assert.equal((await run(dir)).code, 2);
  assert.deepEqual(readdirSync(dir), []);
});

test("the speckeeper executable checks this project's own specs", () => {
  const result = spawnSync(process.execPath, [join(PROJECT_ROOT, "bin/speckeeper.js"), "check", "--json"], {
    cwd: PROJECT_ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const report = JSON.parse(result.stdout) as CheckReport;
  assert.equal(report.ok, true);
  assert.equal(report.counts.errors, 0);
  assert.ok(report.documents.some((d) => d.id === "keeper.format" && d.rules.confirmed >= 10));

  const direct = spawnSync(process.execPath, [join(PROJECT_ROOT, "src/cli/main.ts"), "check"], {
    cwd: join(PROJECT_ROOT, "fixtures"),
    encoding: "utf8",
  });
  assert.equal(direct.status, 0);
  assert.match(direct.stdout, /OK: \d+ documents under specs\/, 0 errors, \d+ notes?/);
});

test("ONT-06: world prints the outline of the domain model, or the named entries in full, and fails for an unknown name or a missing model", async () => {
  const model = ["concepts:", "  bomb:", "    kind: entity", "    relations: { placed_by: { to: player } }", "    invariants: [game.rules#BOMB-01]", "  player:", "    kind: entity", "    summary: Someone who plays.", "  score:", "    kind: value", "actors:", "  clock:", "transitions:", "  explode:", "    concept: bomb", "    actors: [clock]", ""].join("\n");
  const dir = project({
    "specs/game/domain.md": spec({ id: "game.domain", body: `## Intent\nWords.\n\n## Model\n\n\`\`\`yaml\n${model}\`\`\`\n` }).replace("kind: behavior", "kind: domain"),
    "specs/game/rules.md": spec({ id: "game.rules", body: "## Intent\nThe game.\n\n## Requirements\n- [BOMB-01] A bomb explodes after a short fuse.\n\n## Examples\n- [BOMB-01] It explodes after 3 seconds.\n" }),
  });
  const all = await run(dir, "world");
  assert.deepEqual([all.code, all.err], [0, ""]);
  for (const part of ["3 concepts, 1 actor and 1 transition.", "**bomb (entity)**", "**player (entity)**: Someone who plays.", "**score (value)**", "- clock\n", "- explode: bomb, by clock\n"]) assert.ok(all.out.includes(part), part);

  const bomb = await run(dir, "world", "bomb", "--depth", "1");
  assert.equal(bomb.code, 0);
  for (const part of ["### bomb (entity)", "- game.rules#BOMB-01 (confirmed, unimplemented): A bomb explodes after a short fuse.", "**player (entity)**", "Not shown: score."]) assert.ok(bomb.out.includes(part), part);
  const structured = JSON.parse((await run(dir, "world", "bomb", "--depth", "1", "--json")).out);
  assert.deepEqual([structured.ok, structured.text, structured.shown, structured.omitted], [true, bomb.out, { full: ["bomb"], outline: ["player", "clock"] }, ["score"]]);
  assert.ok(!(await run(dir, "world", "bomb", "--rules", "addresses")).out.includes("short fuse"));
  const limited = await run(dir, "world", "bomb", "--limit", String(structured.tokens - 1));
  assert.match(limited.out, /^Shortened to fit \d+ tokens: /m);
  const tiny = await run(dir, "world", "bomb", "--limit", "1");
  assert.match(tiny.err, /cannot be made shorter/);

  const unknown = await run(dir, "world", "laser");
  assert.deepEqual([unknown.code, unknown.out], [1, ""]);
  assert.match(unknown.err, /game\.domain has no concept or actor called "laser"; it has bomb, player, score, clock/);
  for (const bad of [["--depth", "4"], ["--depth", "x"], ["--rules", "all"], ["--limit", "0"]]) assert.equal((await run(dir, "world", ...bad)).code, 2, bad.join(" "));
  const none = await run(project({ "specs/combat/weapons.md": GOOD }), "world");
  assert.equal(none.code, 1);
  assert.match(none.err, /no document of kind domain.*record_domain.*speckeeper domain/);
});
