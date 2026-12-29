/**
 * `speckeeper copy`: a project's requirements in a new folder, all confirmed
 * and none implemented. In temporary directories; no model is ever called.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { resolveProject } from "../src/cli/project.ts";
import { evidencePath, parseEvidence } from "../src/evidence/index.ts";
import { copyRequirements, loadRequirements } from "../src/requirements/index.ts";
import type { CopyReport } from "../src/requirements/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { AUTOCANNON, EVIDENCE, HIT, LASER, PROJECT_TOML, PROPOSED, SPEC, disputed, documented, fixtureText } from "./documented.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const copy = async (dir: string, ...argv: string[]): Promise<{ code: number; value: CopyReport }> => {
  const { code, out } = await run(dir, "copy", ...argv, "--json");
  return { code, value: JSON.parse(out) as CopyReport };
};
const SETUP = { ".speckeeper/project.toml": PROJECT_TOML, ".gitignore": ".speckeeper/local/\n" };
const unimplemented = async (dir: string): Promise<unknown[]> =>
  (await loadRequirements(await resolveProject(dir), { filter: { status: ["unimplemented"] } })).requirements.map((r) => [r.address, r.label, r.status, r.origin]);

test("copying the weapons fixture into an empty folder gives the same three rules, all confirmed and none implemented", async () => {
  // Things that stay behind: a rejection, local state.
  const source = documented({
    change: (file) => void (file.rejected = [{ id: "SPLASH-01", digest: `sha256:${"a".repeat(64)}`, sources: [], reason: "private reason", time: null }]),
    files: { ...SETUP, ".speckeeper/local/note.txt": "private\n" },
  });
  const head = commitAll(source);
  const sourceBefore = tree(source);
  const dest = join(folder(), "new-game");

  // Dry run first: everything that would happen, and no folder made.
  const dry = await copy(source, "--to", dest, "--dry-run");
  assert.deepEqual([dry.code, dry.value.outcome, dry.value.documents.map((d) => [d.id, d.state, d.rules.length])], [0, "dry-run", [["combat.weapons", "copied", 3]]]);
  assert.equal(existsSync(dest), false);

  // The destination is not a Git repository, so the write needs a yes.
  mkdirSync(dest);
  const declined = await copy(source, "--to", dest);
  assert.deepEqual([declined.code, declined.value.outcome], [1, "declined"]);
  assert.match(declined.value.message!, /needs --yes/);
  assert.deepEqual(readdirSync(dest), [], "declining leaves the folder as it was");

  const done = await copy(source, "--to", dest, "--yes");
  assert.deepEqual([done.code, done.value.ok, done.value.outcome, done.value.message], [0, true, "copied", null]);
  assert.deepEqual(done.value.documents, [{ id: "combat.weapons", from: SPEC, to: SPEC, state: "copied", reason: null, rules: [HIT, LASER, AUTOCANNON], wasObserved: [HIT, LASER, AUTOCANNON] }]);
  assert.deepEqual([done.value.source, done.value.destination.initialized, done.value.destination.specRoot, done.value.held], [{ projectId: "game", commit: head }, true, "specs", []]);

  // The same document: IDs, text, examples, front matter with its paths; only the markers are gone.
  assert.equal(readText(dest, SPEC), fixtureText("document/expected-confirmed.md").replace(/\{observed\} /g, ""));
  assert.equal((await run(dest, "check")).code, 0);
  assert.deepEqual(await unimplemented(dest), [HIT, LASER, AUTOCANNON].map((a) => [a, "confirmed", "unimplemented", "import"]));

  // No evidence came along: no citations, no model, no source text. What is recorded is where the rule came from.
  const parsed = parseEvidence(readText(dest, EVIDENCE), "combat.weapons");
  assert.ok(parsed.ok);
  assert.deepEqual(Object.keys(parsed.file.rules).sort(), ["AUTOCANNON-01", "HIT-01", "LASER-01"]);
  const laser = parsed.file.rules["LASER-01"]!;
  assert.deepEqual([laser.origin, laser.commit, laser.model, laser.sources, laser.tests, laser.implemented], ["hand", "unknown", null, [], [], undefined]);
  assert.deepEqual({ ...laser.entered, time: null }, { via: "import", tool: "copy", time: null, from: { project: "game", commit: head, label: "observed" } });
  // DOC-11: of the rejection only the ID arrives, spent, so that it never names another rule here.
  assert.deepEqual(parsed.file.rejected.map((r) => [r.id, r.sources, r.reason]), [["SPLASH-01", [], "rejected in the source project"]], "the reason and the citation stay behind");
  const all = JSON.stringify(tree(dest));
  assert.ok(!all.includes("target.health") && !all.includes(source) && !all.includes(basename(source)) && !all.includes("private"), "no source code, no path of the source project, no local state");

  // The destination: its own project, with the copy as its first run. Nothing committed, nothing initialized as Git.
  assert.deepEqual(Object.keys(tree(dest)).filter((p) => !p.startsWith(".speckeeper/local/")).sort(), [".gitignore", EVIDENCE, ".speckeeper/project.toml", SPEC].sort());
  assert.equal(existsSync(join(dest, ".git")), false);
  const runs = (await listRuns(await resolveProject(dest))).runs;
  assert.deepEqual(runs.map((r) => [r.command, r.outcome, r.write.filesWritten]), [["copy", "succeeded", [SPEC, EVIDENCE]]]);
  assert.deepEqual(tree(source), sourceBefore, "the source is not modified, and gets no run record");

  // A second copy collides with what is there: skipped, said clearly, nothing overwritten.
  const destBefore = readText(dest, SPEC);
  const again = await copy(source, "--to", dest, "--yes");
  assert.deepEqual([again.code, again.value.ok, again.value.outcome], [1, false, "refused"]);
  assert.match(again.value.documents[0]!.reason!, /the destination already has a document with the ID combat\.weapons, at specs\/combat\/weapons\.md/);
  assert.equal(readText(dest, SPEC), destBefore);
});

test("copy keeps confirmed rules, custom sections and History byte for byte, and goes into an existing project beside its documents", async () => {
  const content =
    fixtureText("document/expected-confirmed.md").replace(/\{observed\} /g, "") +
    "\n## Open questions\nDoes splash damage count as a hit?\n\n## History\n- [OLD-01] {retired} Lasers once needed line of sight.\n- [OLD-01] Given a wall between, the laser does not fire.\n";
  const source = documented({ content, files: { ...SETUP, "specs/ui/hud.md": "---\nschema: 1\nid: ui.hud\nkind: behavior\nstatus: draft\ntitle: HUD\n---\n\n## Intent\n\n## Requirements\n- [HUD-01] The HUD shows health.\n\n## Examples\n- [HUD-01] Given 90 health, the HUD shows 90.\n" } });
  if ((await run(source, "check")).code !== 0) assert.fail((await run(source, "check")).out);
  commitAll(source);

  // The destination has a project already, with another spec root, a document of its own with the ID ui.hud, and a file in the way.
  const dest = repository({
    ".speckeeper/project.toml": 'schema = 1\nid = "sequel"\nspec_root = "docs/spec"\n',
    ".gitignore": ".speckeeper/local/\n",
    "docs/spec/screens.md": "---\nschema: 1\nid: ui.hud\nkind: behavior\nstatus: draft\ntitle: Screens\n---\n\n## Intent\n\n## Requirements\n\n## Examples\n",
  });
  const before = tree(dest);
  const report = (await copy(source, "--to", dest)).value;
  // One copied, one skipped: the result says both, and is not ok.
  assert.deepEqual([report.ok, report.outcome, report.destination.initialized, report.destination.projectId, report.destination.specRoot], [false, "copied", false, "sequel", "docs/spec"]);
  assert.deepEqual(report.documents.map((d) => [d.id, d.to, d.state]), [["combat.weapons", "docs/spec/combat/weapons.md", "copied"], ["ui.hud", "docs/spec/ui/hud.md", "skipped"]]);
  assert.match(report.documents[1]!.reason!, /already has a document with the ID ui\.hud, at docs\/spec\/screens\.md/);
  assert.equal(readText(dest, "docs/spec/combat/weapons.md"), content, "a document with nothing to change is the same bytes");
  assert.equal(readText(dest, "docs/spec/screens.md"), before["docs/spec/screens.md"]);
  assert.equal(readText(dest, ".speckeeper/project.toml"), before[".speckeeper/project.toml"]);
  assert.equal((await run(dest, "check")).code, 0);
  assert.deepEqual((await unimplemented(dest)).map((r) => (r as string[])[0]), [HIT, LASER, AUTOCANNON]);
  assert.equal(git(dest, "status", "--porcelain", "--", "docs").trim(), "?? docs/spec/combat/", "written, not committed");

  // A file at the path, with another ID: skipped as well.
  const other = repository({ ...SETUP, "specs/combat/weapons.md": "not a spec\n" });
  const blocked = (await copy(source, "--to", other)).value;
  assert.match(blocked.documents.find((d) => d.id === "combat.weapons")!.reason!, /the destination already has a file at specs\/combat\/weapons\.md/);
  assert.equal(readText(other, "specs/combat/weapons.md"), "not a spec\n");
  assert.deepEqual(blocked.documents.map((d) => d.state), ["skipped", "copied"]);
});

test("a disputed rule is held back unless a side is picked: as written, or what the dispute proposed", async () => {
  const source = disputed();
  put(source, SETUP);
  commitAll(source);
  const into = async (...flags: string[]): Promise<{ dest: string; report: CopyReport }> => {
    const dest = repository();
    return { dest, report: (await copy(source, "--to", dest, ...flags)).value };
  };

  // Held: listed with the reason, the rest copied, and the ID kept out of use so the rule can follow later.
  const held = await into();
  assert.deepEqual([held.report.ok, held.report.outcome, held.report.documents[0]!.rules], [true, "copied", [HIT, AUTOCANNON]]);
  assert.deepEqual(held.report.held.map((h) => [h.address, h.text]), [[LASER, "A laser hit applies its damage on the tick it is fired."]]);
  assert.match(held.report.held[0]!.reason, /disputed in the source.*--disputed as-written.*--disputed proposed/);
  assert.ok(!readText(held.dest, SPEC).includes("LASER-01"));
  assert.equal((await run(held.dest, "check")).code, 0);
  assert.deepEqual(await unimplemented(held.dest), [HIT, AUTOCANNON].map((a) => [a, "confirmed", "unimplemented", "import"]));
  assert.match((await run(held.dest, "add", "combat.weapons", "--id", "LASER-01", "--text", "Another laser rule.", "--example", "An example.")).out, /LASER-01/);
  assert.ok(!readText(held.dest, SPEC).includes("LASER-01"), "the held rule's ID is not handed to another rule");
  assert.match((await run(source, "copy", "--to", repository())).out, /Held back, not copied:\n {2}combat\.weapons#LASER-01: /);

  // As written: the decision the person made, without the dispute.
  const written = await into("--disputed", "as-written");
  assert.deepEqual([written.report.held, written.report.documents[0]!.rules], [[], [HIT, LASER, AUTOCANNON]]);
  assert.ok(readText(written.dest, SPEC).includes("- [LASER-01] A laser hit applies its damage on the tick it is fired.\n"));
  const parsed = parseEvidence(readText(written.dest, evidencePath("combat.weapons")), "combat.weapons");
  assert.ok(parsed.ok);
  assert.deepEqual([parsed.file.rules["LASER-01"]!.dispute, parsed.file.rules["LASER-01"]!.entered!.from!.label], [undefined, "disputed"]);

  // Proposed: what the code did instead, as a new rule that supersedes the old one.
  const proposed = await into("--disputed", "proposed");
  assert.deepEqual(proposed.report.replaced, [{ from: LASER, to: "combat.weapons#LASER-02" }]);
  const spec = readText(proposed.dest, SPEC);
  assert.ok(spec.includes(`- [LASER-02] ${PROPOSED.text}\n`) && spec.includes(`- [LASER-02] ${PROPOSED.example}\n`) && !spec.includes("{disputed}"), spec);
  assert.equal((await run(proposed.dest, "check")).code, 0);
  assert.deepEqual((await unimplemented(proposed.dest)).map((r) => (r as string[])[0]), [HIT, AUTOCANNON, "combat.weapons#LASER-02"]);
  assert.equal((await run(source, "copy", "--to", repository(), "--disputed", "theirs")).code, 2);
});

test("copy refuses a destination it must not write to, and never writes outside the destination", async () => {
  const source = documented({ files: SETUP });
  commitAll(source);
  const before = tree(source);
  const refused = async (to: string, why: RegExp): Promise<void> => {
    const report = (await copy(source, "--to", to)).value;
    assert.deepEqual([report.ok, report.outcome], [false, "refused"], to);
    assert.match(report.message!, why);
  };
  await refused(".", /the destination is the project itself/);
  await refused("src/elsewhere", /is inside the project being copied/);
  await refused("..", /the project being copied is inside the destination/);
  await refused(join(folder({ "a.txt": "x" }), "a.txt"), /is not a folder/);
  const parent = repository(SETUP);
  await refused(join(parent, "packages/game"), /is inside the project at /);
  assert.equal((await run(source, "copy")).code, 2);
  assert.deepEqual(tree(source), before);

  // A project whose spec root would lead out of the destination is not followed there.
  const dest = repository({ ".speckeeper/project.toml": 'schema = 1\nid = "x"\nspec_root = "../outside"\n' });
  const out = await run(source, "copy", "--to", dest);
  assert.notEqual(out.code, 0);
  assert.equal(existsSync(join(dest, "..", "outside")), false);
});

test("copyRequirements takes a confirmation in place of --yes and reports a dry run of a folder that does not exist", async () => {
  const source = documented({ files: SETUP });
  commitAll(source);
  const dest = join(folder(), "a", "b");
  const asked: string[] = [];
  const project = await resolveProject(source);
  const dry = await copyRequirements(project, { to: dest }, { dryRun: true });
  assert.deepEqual([dry.outcome, dry.destination.projectRoot.endsWith("/a/b"), dry.destination.initialized, dry.write.outcome], ["dry-run", true, true, "dry-run"]);
  assert.equal(existsSync(join(dest, "..")), false);
  const no = await copyRequirements(project, { to: dest }, { confirm: async (q) => (asked.push(q), false) });
  assert.deepEqual([no.outcome, asked.length], ["declined", 1]);
  const yes = await copyRequirements(project, { to: dest }, { confirm: async () => true });
  assert.deepEqual([yes.ok, yes.outcome, yes.documents[0]!.rules.length], [true, "copied", 3]);
});

test("DOC-11: an ID the source spent on a rejected rule is not given to a new rule in the copy", async () => {
  const source = documented({
    change: (file) => void (file.rejected = [{ id: "SPLASH-01", digest: `sha256:${"a".repeat(64)}`, sources: [], reason: "private reason", time: null }, { id: null, digest: `sha256:${"b".repeat(64)}`, sources: [], time: null }]),
    files: SETUP,
  });
  commitAll(source);
  const dest = repository();
  assert.equal((await copy(source, "--to", dest, "--yes")).code, 0);
  const added = await run(dest, "add", "combat.weapons", "--text", "Splash damage hits every ship in range.", "--example", "Two ships in range both lose health.", "--prefix", "SPLASH", "--yes");
  assert.equal(added.code, 0, added.out + added.err);
  assert.match(readText(dest, SPEC), /^- \[SPLASH-02\] Splash damage hits every ship in range\.$/m);
  assert.equal(readText(dest, SPEC).includes("[SPLASH-01]"), false);
});
