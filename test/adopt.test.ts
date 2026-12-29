/**
 * `adopt`: spec files edited directly, as an agent does with its ordinary
 * file tools, are reconciled with their evidence and recorded as one run.
 * It never guesses which rule a piece of evidence belongs to.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addRequirements, adoptEdits, checkProject, moveRequirements, writeDocument } from "../src/authoring/index.ts";
import { main } from "../src/cli/main.ts";
import { resolveProject } from "../src/cli/project.ts";
import { loadRequirements, markImplemented } from "../src/requirements/index.ts";
import type { Project } from "../src/project/index.ts";
import { getRun, listRuns } from "../src/runs/index.ts";
import { commitAll, readText, repository, tree } from "./temp.ts";

const APP = ["const MAX_TAG = 32;", "const links = [];", "export function save(url, tags = []) {", "  links.push({ url, tags: tags.map((t) => t.toLowerCase().slice(0, MAX_TAG)) });", "}", "export const newest = () => [...links].reverse();", ""].join("\n");
const AGENT = { acting: { via: "agent" as const, tool: "mcp.adopt_edits", client: "test-agent 1" } };
const BY_TOOL = { acting: { via: "agent" as const, tool: "mcp.add_requirements", client: "test-agent 1" }, ownWritesAreClean: true, yes: true };
const cite = (start: number, end: number, quote: string) => ({ path: "app.js", lines: [start, end] as [number, number], quote });

async function start() {
  const dir = repository({ "app.js": APP, ".speckeeper/project.toml": 'schema = 1\nid = "reading"\n', ".gitignore": ".speckeeper/local/\n" });
  const project = await resolveProject(dir);
  for (const [id, kind] of [["app.links", "behavior"], ["app.implementation", "implementation"]] as const) {
    assert.equal((await writeDocument(project, { id, kind, title: id, paths: ["app.js"], intent: "What it does." }, BY_TOOL)).ok, true);
  }
  const added = await addRequirements(
    project,
    {
      document: "app.links",
      basis: "code",
      requirements: [
        { prefix: "SAVE", text: "A link is saved with any number of tags.", examples: ["Two tags are both kept."], code: [cite(3, 5, "links.push(")] },
        { prefix: "TAG", text: "A tag is stored in lower case and cut to 32 characters.", examples: ["Rust is stored as rust."], code: [cite(4, 4, "t.toLowerCase().slice(0, MAX_TAG)")] },
        { prefix: "ORDER", text: "Links are listed newest first.", examples: ["b before a."], code: [cite(6, 6, "[...links].reverse()")] },
      ],
    },
    BY_TOOL,
  );
  assert.equal(added.written, 3);
  return { dir, project };
}

async function getRequirement(project: Project, address: string) {
  return (await loadRequirements(project)).requirements.find((r) => r.address === address) ?? null;
}
const edit = (dir: string, path: string, change: (text: string) => string): void => writeFileSync(join(dir, path), change(readText(dir, path)));
const LINKS = "specs/app/links.md";
const IMPL = "specs/app/implementation.md";

test("with nothing edited outside a run, adopt writes nothing and records no run", async () => {
  const { dir, project } = await start();
  const before = tree(dir);
  const runs = (await listRuns(project)).runs.length;
  const report = await adoptEdits(project, {}, AGENT);
  assert.deepEqual([report.ok, report.clean, report.runId, report.unreconciled], [true, true, null, []]);
  assert.deepEqual(tree(dir), before);
  assert.equal((await listRuns(project)).runs.length, runs);
});

test("direct edits are adopted as one run of the agent: IDs given, a moved rule keeps its citations, new and reworded rules are the agent's, gone ones lose their evidence", async () => {
  const { dir, project } = await start();
  // What an agent does with Edit and Write: a new document, a rule moved by cut and paste, one reworded, one deleted, prose added.
  writeFileSync(
    join(dir, "specs/app/product.md"),
    '---\nschema: 1\nid: app.product\nkind: product\nstatus: draft\ntitle: "Purpose"\npaths:\n  - app.js\n---\n\n## Intent\nSave links and find them again.\n\n## Requirements\n- [LOCAL] {observed} Links stay on the user\'s machine.\n\n## Examples\n- [LOCAL] No account is needed.\n\n## Boundaries\n\nNo sync.\n',
  );
  const tagLine = "- [TAG-01] {observed} A tag is stored in lower case and cut to 32 characters.\n";
  const tagExample = "- [TAG-01] Rust is stored as rust.\n";
  edit(dir, LINKS, (t) => t.replace(tagLine, "").replace(tagExample, "").replace("Links are listed newest first.", "The newest link is listed first.").replace("- [SAVE-01] {observed} A link is saved with any number of tags.\n", "").replace("- [SAVE-01] Two tags are both kept.\n", "") + "\n## Notes\n\nTyped by the agent.\n");
  edit(dir, IMPL, (t) => t.replace("## Requirements\n", `## Requirements\n${tagLine}`).replace("## Examples\n", `## Examples\n${tagExample}`));

  const dry = await adoptEdits(project, {}, { ...AGENT, dryRun: true });
  assert.deepEqual([dry.documents.new, [...dry.rules.removed].sort()], [["app.product"], ["app.links#SAVE-01", "app.links#TAG-01"]]);
  assert.ok(!readText(dir, "specs/app/product.md").includes("LOCAL-01"), "a dry run writes nothing");

  const report = await adoptEdits(project, {}, AGENT);
  assert.deepEqual(
    [report.ok, report.clean, report.documents, report.rules, report.unreconciled, report.errors],
    [
      true,
      false,
      { new: ["app.product"], edited: ["app.implementation", "app.links"], removed: [] },
      {
        new: ["app.product#LOCAL-01"],
        allocated: [{ from: "app.product#LOCAL", to: "app.product#LOCAL-01" }],
        moved: [{ from: "app.links#TAG-01", to: "app.implementation#TAG-01" }],
        reworded: ["app.links#ORDER-01"],
        removed: ["app.links#SAVE-01"],
        relabeled: [],
      },
      [],
      [],
    ],
  );
  assert.deepEqual(report.uncited, ["app.product#LOCAL-01"]);
  assert.ok(readText(dir, "specs/app/product.md").includes("- [LOCAL-01] {observed} Links stay") && readText(dir, "specs/app/product.md").includes("- [LOCAL-01] No account is needed."));
  assert.ok(readText(dir, LINKS).endsWith("\n## Notes\n\nTyped by the agent.\n"), "prose is left as written");

  // The moved rule: the same citations, still the tool's own record, and so still implemented.
  const moved = (await getRequirement(project, "app.implementation#TAG-01"))!;
  assert.deepEqual([moved.label, moved.status, moved.origin, moved.code.map((c) => c.quote), moved.entered?.tool], ["observed", "implemented", "agent", ["t.toLowerCase().slice(0, MAX_TAG)"], "mcp.add_requirements"]);
  // The new and the reworded rule: entered by the agent that adopted them, not by hand.
  const evidence = (id: string) => JSON.parse(readText(dir, `.speckeeper/evidence/${id}.json`)).rules;
  assert.deepEqual([evidence("app.product")["LOCAL-01"].entered.via, evidence("app.product")["LOCAL-01"].entered.tool, evidence("app.product")["LOCAL-01"].entered.client], ["agent", "mcp.adopt_edits", "test-agent 1"]);
  assert.deepEqual([(await getRequirement(project, "app.product#LOCAL-01"))!.origin, (await getRequirement(project, "app.links#ORDER-01"))!.origin], ["agent", "agent"]);
  assert.equal(evidence("app.links")["ORDER-01"].sources.length, 1, "the citations of a reworded rule stay as pointers");
  assert.deepEqual(Object.keys(evidence("app.links")), ["ORDER-01"], "evidence of rules that are gone is dropped");

  // One run, in the agent's name, with the move on record.
  const run = (await getRun(project, report.runId!))!;
  assert.deepEqual([run.command, run.outcome], ["mcp.adopt_edits", "succeeded"]);
  assert.deepEqual(run.touched.filter((t) => t.change === "moved"), [{ address: "app.implementation#TAG-01", change: "moved", other: "app.links#TAG-01" }]);
  assert.equal((await checkProject(project)).counts.errors, 0);

  // The rule typed by hand is cited like any other, and the files count as the tool's own from here on.
  const cited = await markImplemented(project, { address: "app.product#LOCAL-01", code: [cite(2, 2, "const links = [];")] }, { acting: { via: "agent", tool: "mcp.mark_implemented" }, yes: true });
  assert.deepEqual([cited.ok, cited.status], [true, "implemented"]);
  assert.equal((await moveRequirements(project, { addresses: ["app.links#ORDER-01"], to: "app.implementation" }, BY_TOOL)).ok, true, "not refused as a person's uncommitted edit");
  assert.equal((await adoptEdits(project, {}, AGENT)).clean, true);
});

test("what cannot be matched without guessing is left as it is and listed, and carry settles it", async () => {
  const { dir, project } = await start();
  commitAll(dir);
  // A rule moved and reworded at once, and one whose text now stands in two places.
  edit(dir, LINKS, (t) => t.replace("- [TAG-01] {observed} A tag is stored in lower case and cut to 32 characters.\n", "").replace("- [TAG-01] Rust is stored as rust.\n", "").replace("- [ORDER-01] {observed} Links are listed newest first.\n", "").replace("- [ORDER-01] b before a.\n", ""));
  edit(
    dir,
    IMPL,
    (t) =>
      t
        .replace("## Requirements\n", "## Requirements\n- [TAG-01] {observed} Tags are lower case, at most 32 characters.\n- [NEWEST-01] {observed} Links are listed newest first.\n- [NEWEST-02] {observed} Links are listed newest first.\n")
        .replace("## Examples\n", "## Examples\n- [TAG-01] Rust is stored as rust.\n- [NEWEST-01] b before a.\n- [NEWEST-02] b before a.\n"),
  );
  const report = await adoptEdits(project, {}, AGENT);
  assert.equal(report.ok, false);
  assert.deepEqual(report.rules.moved, []);
  assert.deepEqual(
    report.unreconciled.map((u) => [u.evidence, u.candidates]).sort(),
    [
      ["app.links#ORDER-01", ["app.implementation#NEWEST-01", "app.implementation#NEWEST-02"]],
      ["app.links#TAG-01", ["app.implementation#TAG-01"]],
    ],
  );
  assert.match(report.unreconciled.find((u) => u.evidence === "app.links#TAG-01")!.reason, /moved and reworded, say so with carry/);
  // Nothing was thrown away: the evidence waits where it was.
  const kept = JSON.parse(readText(dir, ".speckeeper/evidence/app.links.json")).rules;
  assert.deepEqual(Object.keys(kept).sort(), ["ORDER-01", "SAVE-01", "TAG-01"]);
  assert.equal((await getRequirement(project, "app.implementation#NEWEST-01"))!.code.length, 0);

  let out = "";
  const io = { cwd: dir, stdout: (t: string) => (out += t), stderr: (t: string) => (out += t) };
  assert.equal(await main(["adopt", "--carry", "app.links#ORDER-01=app.implementation#NEWEST-02", "--carry", "app.links#TAG-01=app.implementation#TAG-01"], io), 0, out);
  assert.match(out, /Rules moved, with their evidence:\n {2}app\.links#ORDER-01 -> app\.implementation#NEWEST-02\n {2}app\.links#TAG-01 -> app\.implementation#TAG-01/);
  const same = (await getRequirement(project, "app.implementation#NEWEST-02"))!;
  assert.deepEqual([same.status, same.code.map((c) => c.quote)], ["implemented", ["[...links].reverse()"]]);
  const reworded = JSON.parse(readText(dir, ".speckeeper/evidence/app.implementation.json")).rules["TAG-01"];
  assert.deepEqual([reworded.origin, reworded.sources.length], ["hand", 1], "other words are the editor's; the citations stay as pointers");
  assert.deepEqual(Object.keys(JSON.parse(readText(dir, ".speckeeper/evidence/app.links.json")).rules), ["SAVE-01"]);
  out = "";
  assert.equal(await main(["adopt"], io), 0);
  assert.match(out, /Nothing changed outside a run/);
});

test("a document with errors is named and left alone, and the rest is adopted", async () => {
  const { dir, project } = await start();
  writeFileSync(join(dir, "specs/app/broken.md"), "---\nschema: 1\nid: app.broken\nkind: nonsense\n---\n\n## Requirements\n- [X-01] {observed} Something.\n");
  edit(dir, LINKS, (t) => t.replace("Links are listed newest first.", "The newest link is listed first."));
  const report = await adoptEdits(project, {}, AGENT);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.startsWith("specs/app/broken.md:")), report.errors.join("\n"));
  assert.deepEqual(report.rules.reworded, ["app.links#ORDER-01"]);
});

// ---------------------------------------------------------------------------
// Labels: only a person confirms a rule or settles a dispute (TRUST-02, MCP-04)
// ---------------------------------------------------------------------------

const TAG_OBSERVED = "- [TAG-01] {observed} A tag is stored in lower case and cut to 32 characters.\n";
const TAG_CONFIRMED = "- [TAG-01] A tag is stored in lower case and cut to 32 characters.\n";
const io = (dir: string) => {
  const io = { cwd: dir, out: "", stdout: (t: string) => void (io.out += t), stderr: (t: string) => void (io.out += t) };
  return io;
};

test("an agent that deleted {observed} in a file cannot have the rule confirmed by adopting: nothing is adopted, the rule is named, and a person's adopt confirms it", async () => {
  const { dir, project } = await start();
  edit(dir, LINKS, (t) => t.replace(TAG_OBSERVED, TAG_CONFIRMED).replace("Links are listed newest first.", "The newest link is listed first."));
  const before = tree(dir);
  const runs = (await listRuns(project)).runs.length;

  const dry = await adoptEdits(project, {}, { ...AGENT, dryRun: true });
  assert.deepEqual([dry.ok, dry.rules.relabeled, dry.refused], [false, [{ address: "app.links#TAG-01", from: "observed", to: "confirmed" }], [{ address: "app.links#TAG-01", from: "observed", to: "confirmed" }]]);

  const refused = await adoptEdits(project, {}, AGENT);
  assert.deepEqual([refused.ok, refused.clean, refused.runId], [false, false, null]);
  assert.deepEqual(refused.refused, [{ address: "app.links#TAG-01", from: "observed", to: "confirmed" }]);
  assert.deepEqual(refused.rules.relabeled, [{ address: "app.links#TAG-01", from: "observed", to: "confirmed" }]);
  assert.match(refused.message!, /nothing was adopted/);
  assert.match(refused.message!, /app\.links#TAG-01/);
  assert.match(refused.message!, /speckeeper confirm app\.links#TAG-01/);
  assert.match(refused.message!, /\{observed\}/);
  // Nothing at all was written: not the rewording made in the same edit either, and no run.
  assert.deepEqual(tree(dir), before);
  assert.equal((await listRuns(project)).runs.length, runs);
  // Asking again changes nothing.
  assert.equal((await adoptEdits(project, {}, AGENT)).refused.length, 1);

  // Another tool call on top of the edit does not launder it.
  const added = await addRequirements(project, { document: "app.links", basis: "code", requirements: [{ prefix: "CUT", text: "A tag is cut.", examples: ["A long tag is cut."], code: [cite(1, 1, "const MAX_TAG = 32;")] }] }, { ...BY_TOOL, allowDirty: true });
  assert.equal(added.written, 1);
  const tagged = await addRequirements(project, { document: "app.links", basis: "code", requirements: [{ prefix: "CUT", text: "A tag is cut at 32.", examples: ["A long tag is cut."], code: [cite(1, 1, "const MAX_TAG = 32;")] }] }, BY_TOOL);
  assert.equal(tagged.written, 1, JSON.stringify(tagged));
  assert.deepEqual((await adoptEdits(project, {}, AGENT)).refused.map((r) => r.address), ["app.links#TAG-01"]);

  // With the marker back, the agent's other edit is adopted as its own.
  edit(dir, LINKS, (t) => t.replace(TAG_CONFIRMED, TAG_OBSERVED));
  const adopted = await adoptEdits(project, {}, AGENT);
  assert.deepEqual([adopted.ok, adopted.rules.reworded, adopted.rules.relabeled, adopted.refused], [true, ["app.links#ORDER-01"], [], []]);
  assert.equal((await getRequirement(project, "app.links#TAG-01"))!.label, "observed");

  // A person who deletes the marker and runs `speckeeper adopt` has confirmed the rule (NEW-08), and is told so.
  edit(dir, LINKS, (t) => t.replace(TAG_OBSERVED, TAG_CONFIRMED));
  const person = io(dir);
  assert.equal(await main(["adopt"], person), 0, person.out);
  assert.match(person.out, /Rules confirmed by you, by deleting the marker in the file:\n {2}app\.links#TAG-01\n/);
  const confirmed = (await getRequirement(project, "app.links#TAG-01"))!;
  assert.deepEqual([confirmed.label, confirmed.code.length], ["confirmed", 1]);
  const [last] = (await listRuns(project, { limit: 1 })).runs;
  const run = (await getRun(project, last!.id))!;
  assert.deepEqual([run.command, run.touched.filter((t) => t.change === "confirmed")], ["adopt", [{ address: "app.links#TAG-01", change: "confirmed", other: null }]]);
  person.out = "";
  assert.equal(await main(["adopt"], person), 0);
  assert.match(person.out, /Nothing changed outside a run/);
});

test("a label changed in a committed file is told from Git when nothing else is known, and --json lists it", async () => {
  const doc = (requirements: string) => `---\nschema: 1\nid: app.rules\nkind: behavior\nstatus: draft\ntitle: "Rules"\npaths:\n  - app.js\n---\n\n## Intent\nWhat it does.\n\n## Requirements\n${requirements}\n## Examples\n- [A-01] One.\n- [B-01] Two.\n- [C-01] Three.\n`;
  const dir = repository({ "app.js": APP, ".speckeeper/project.toml": 'schema = 1\nid = "reading"\n', ".gitignore": ".speckeeper/local/\n", "specs/rules.md": doc("- [A-01] {observed} Links are saved.\n- [B-01] {disputed} Links are listed.\n- [C-01] Tags are lower case.\n") });
  const project = await resolveProject(dir);
  // The agent confirms one, settles the dispute on another by making it observed, and demotes a decision.
  writeFileSync(join(dir, "specs/rules.md"), doc("- [A-01] Links are saved.\n- [B-01] {observed} Links are listed.\n- [C-01] {observed} Tags are lower case.\n"));
  const before = tree(dir);
  const refused = await adoptEdits(project, {}, AGENT);
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.refused, [{ address: "app.rules#A-01", from: "observed", to: "confirmed" }, { address: "app.rules#B-01", from: "disputed", to: "observed" }]);
  assert.equal(refused.rules.relabeled.length, 3, "every label change is listed, the one that is not refused too");
  assert.match(refused.message!, /speckeeper resolve app\.rules#B-01/);
  assert.deepEqual(tree(dir), before);

  // Making a decision observed again is not confirming anything: it is adopted, and reported.
  writeFileSync(join(dir, "specs/rules.md"), doc("- [A-01] {observed} Links are saved.\n- [B-01] {disputed} Links are listed.\n- [C-01] {observed} Tags are lower case.\n"));
  const demoted = await adoptEdits(project, {}, AGENT);
  assert.deepEqual([demoted.ok, demoted.rules.relabeled, demoted.refused], [true, [{ address: "app.rules#C-01", from: "confirmed", to: "observed" }], []]);

  // The person's own adopt, as JSON.
  writeFileSync(join(dir, "specs/rules.md"), doc("- [A-01] Links are saved.\n- [B-01] Links are listed.\n- [C-01] {observed} Tags are lower case.\n"));
  const person = io(dir);
  assert.equal(await main(["adopt", "--json"], person), 0, person.out);
  const json = JSON.parse(person.out);
  assert.deepEqual([json.rules.relabeled, json.refused], [[{ address: "app.rules#A-01", from: "observed", to: "confirmed" }, { address: "app.rules#B-01", from: "disputed", to: "confirmed" }], []]);
});

test("an observed rule cut from one document and pasted into another without its marker is not confirmed by an agent's adopt either", async () => {
  const { dir, project } = await start();
  edit(dir, LINKS, (t) => t.replace(TAG_OBSERVED, "").replace("- [TAG-01] Rust is stored as rust.\n", ""));
  edit(dir, IMPL, (t) => t.replace("## Requirements\n", `## Requirements\n${TAG_CONFIRMED.replace("TAG-01", "TAG")}`).replace("## Examples\n", "## Examples\n- [TAG] Rust is stored as rust.\n"));
  const before = tree(dir);
  const refused = await adoptEdits(project, {}, AGENT);
  assert.deepEqual([refused.ok, refused.refused], [false, [{ address: "app.implementation#TAG", from: "observed", to: "confirmed" }]]);
  assert.deepEqual(tree(dir), before);

  const person = io(dir);
  assert.equal(await main(["adopt"], person), 0, person.out);
  assert.match(person.out, /Rules moved, with their evidence:\n {2}app\.links#TAG-01 -> app\.implementation#TAG-01\n/);
  assert.match(person.out, /Rules confirmed by you, by deleting the marker in the file:\n {2}app\.implementation#TAG-01\n/);
  assert.deepEqual([(await getRequirement(project, "app.implementation#TAG-01"))!.label, (await getRequirement(project, "app.implementation#TAG-01"))!.status], ["confirmed", "implemented"]);
});

// ---------------------------------------------------------------------------
// Rules a person wrote before there was evidence are nobody's new rules
// ---------------------------------------------------------------------------

test("a confirmed rule without evidence that is as it was in Git, or as the tool last saw it, is not adopted as whoever ran adopt", async () => {
  const hand = '---\nschema: 1\nid: app.old\nkind: behavior\nstatus: draft\ntitle: "Old"\npaths:\n  - app.js\n---\n\n## Intent\nWritten by hand, long ago.\n\n## Requirements\n- [KEEP-01] Links are kept for a year.\n- [FIND-01] A link is found by its tag.\n\n## Examples\n- [KEEP-01] A link of last month is there.\n- [FIND-01] The tag rust finds two links.\n';
  const dir = repository({ "app.js": APP, ".speckeeper/project.toml": 'schema = 1\nid = "reading"\n', ".gitignore": ".speckeeper/local/\n", "specs/old.md": hand });
  const project = await resolveProject(dir);
  const OLD = "specs/old.md";
  // A tool adds a rule, so the document has evidence, and the file is the tool's own.
  assert.equal((await addRequirements(project, { document: "app.old", basis: "code", requirements: [{ prefix: "SAVE", text: "A link is saved.", examples: ["One is saved."], code: [cite(3, 5, "links.push(")] }] }, BY_TOOL)).written, 1);
  assert.equal((await adoptEdits(project, {}, AGENT)).clean, true, "the rules written by hand are no edit");

  // The agent edits prose, rewords nothing, and types one decision of its own.
  edit(dir, OLD, (t) => t.replace("Written by hand, long ago.", "Written by hand, long ago. Kept since.").replace("## Examples\n", "- [SHARE] A link can be shared.\n\n## Examples\n- [SHARE] A shared link opens.\n"));
  const dry = await adoptEdits(project, {}, { ...AGENT, dryRun: true });
  assert.deepEqual([dry.documents.edited, dry.rules.new], [["app.old"], []]);
  const report = await adoptEdits(project, {}, AGENT);
  assert.deepEqual([report.ok, report.documents.edited, report.rules.new], [true, ["app.old"], ["app.old#SHARE-01"]]);
  const evidence = () => JSON.parse(readText(dir, ".speckeeper/evidence/app.old.json")).rules;
  assert.deepEqual(Object.keys(evidence()).sort(), ["SAVE-01", "SHARE-01"], "the hand-written rules still have no entry");
  const origins = async () => Object.fromEntries((await loadRequirements(project)).requirements.filter((r) => r.address.startsWith("app.old#")).map((r) => [r.address, r.origin]));
  assert.deepEqual(await origins(), { "app.old#KEEP-01": "hand", "app.old#FIND-01": "hand", "app.old#SAVE-01": "agent", "app.old#SHARE-01": "agent" });

  // Reworded by the agent, such a rule is the agent's wording, and says so.
  edit(dir, OLD, (t) => t.replace("Links are kept for a year.", "Links are kept for two years."));
  const reworded = await adoptEdits(project, {}, AGENT);
  assert.deepEqual([reworded.ok, reworded.rules.new], [true, ["app.old#KEEP-01"]]);
  assert.deepEqual(await origins(), { "app.old#KEEP-01": "agent", "app.old#FIND-01": "hand", "app.old#SAVE-01": "agent", "app.old#SHARE-01": "agent" });
});

test("a file the tool wrote before it kept a record of its rules: a confirmed rule without evidence in it is left alone while the file is as the tool left it", async () => {
  const { dir, project } = await start();
  // As a version before this record leaves it: a decision with no entry, in a file that is not committed and is the tool's own.
  edit(dir, LINKS, (t) => t.replace("## Examples\n", "- [KEEP-01] Links are kept for a year.\n\n## Examples\n- [KEEP-01] A link of last month is there.\n"));
  const digest = (path: string) => `sha256:${createHash("sha256").update(readFileSync(join(dir, path))).digest("hex")}`;
  writeFileSync(join(dir, ".speckeeper/local/own-writes.json"), JSON.stringify({ [LINKS]: digest(LINKS), [IMPL]: digest(IMPL) }));
  rmSync(join(dir, ".speckeeper/local/own-rules.json"));
  const dry = await adoptEdits(project, {}, { ...AGENT, dryRun: true });
  assert.deepEqual([dry.clean, dry.rules.new], [true, []]);
  assert.equal((await getRequirement(project, "app.links#KEEP-01"))!.origin, "hand");
});

test("a marker deleted in a document that has errors is not accounted for by the adoption that left the document alone", async () => {
  const { dir, project } = await start();
  // The agent confirms a rule and, in the same file, leaves an error: the document is left alone.
  edit(dir, LINKS, (t) => t.replace(TAG_OBSERVED, TAG_CONFIRMED).replace("kind: behavior", "kind: nonsense"));
  const first = await adoptEdits(project, {}, AGENT);
  assert.equal(first.ok, false);
  assert.ok(first.errors.some((e) => e.startsWith(`${LINKS}:`)), first.errors.join("\n"));
  assert.equal((await adoptEdits(project, {}, AGENT)).clean, true, "seen once, it is not reported as edited again");
  // With the error corrected, the confirmation is still an edit nobody adopted.
  edit(dir, LINKS, (t) => t.replace("kind: nonsense", "kind: behavior"));
  const second = await adoptEdits(project, {}, AGENT);
  assert.deepEqual([second.ok, second.refused.map((r) => r.address)], [false, ["app.links#TAG-01"]]);
});

test("a document whose file was deleted by hand leaves its IDs spent when the deletion is adopted", async () => {
  const { dir, project } = await start();
  rmSync(join(dir, LINKS));
  const report = await adoptEdits(project, {}, { acting: { via: "cli", tool: "adopt" } });
  assert.deepEqual([report.ok, report.documents.removed], [true, ["app.links"]]);
  assert.deepEqual(JSON.parse(readText(dir, ".speckeeper/evidence/app.links.json")).spent, ["ORDER-01", "SAVE-01", "TAG-01"]);
  assert.equal((await writeDocument(project, { id: "app.links", kind: "behavior", title: "Links", paths: ["app.js"], intent: "Again." }, BY_TOOL)).ok, true);
  const next = await addRequirements(project, { document: "app.links", basis: "code", requirements: [{ prefix: "SAVE", text: "A link is saved.", examples: ["One."], code: [cite(3, 5, "links.push(")] }] }, BY_TOOL);
  assert.deepEqual(next.results.map((r) => r.address), ["app.links#SAVE-02"]);
});
