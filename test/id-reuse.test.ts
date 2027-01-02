/**
 * IDs are never used twice (DOC-03): an ID a document has spent stays spent
 * when its rule moves to another document, when the document is removed and
 * written again, and when a rule is deleted from the file by hand.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addRequirements, adoptEdits, checkProject, moveRequirements, removeDocument, writeDocument } from "../src/authoring/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { fixProject } from "../src/cli/check.ts";
import { addRequirement, removeRequirement } from "../src/requirements/index.ts";
import { readText, repository } from "./temp.ts";

const APP = ["const links = [];", "export function save(url) {", "  links.push({ url });", "}", "export const newest = () => [...links].reverse();", ""].join("\n");
const BY_TOOL = { acting: { via: "agent" as const, tool: "mcp.add_requirements", client: "test-agent 1" }, ownWritesAreClean: true, yes: true };
const cite = (start: number, end: number, quote: string) => ({ path: "app.js", lines: [start, end] as [number, number], quote });

async function start() {
  const dir = repository({ "app.js": APP, ".speckeeper/project.toml": 'schema = 1\nid = "reading"\n', ".gitignore": ".speckeeper/local/\n" });
  const project = await resolveProject(dir);
  for (const id of ["app.links", "app.other"]) assert.equal((await writeDocument(project, { id, kind: "behavior", title: id, paths: ["app.js"], intent: "What it does." }, BY_TOOL)).ok, true);
  const added = await addRequirements(project, { document: "app.links", basis: "code", requirements: [{ prefix: "SAVE", text: "A link can be saved.", examples: ["Saving a link keeps it."], code: [cite(2, 4, "links.push({ url });")] }] }, BY_TOOL);
  assert.equal(added.written, 1);
  return { dir, project };
}
const observed = (prefix: string, text: string) => ({ prefix, text, examples: ["An example."], code: [cite(5, 5, "[...links].reverse()")] });

test("a rule moved to another document leaves its ID spent where it was", async () => {
  const { dir, project } = await start();
  const moved = await moveRequirements(project, { addresses: ["app.links#SAVE-01"], to: "app.other" }, BY_TOOL);
  assert.deepEqual([moved.ok, moved.moved], [true, [{ from: "app.links#SAVE-01", to: "app.other#SAVE-01" }]]);
  assert.ok(!readText(dir, "specs/app/links.md").includes("SAVE-01"));
  const next = await addRequirements(project, { document: "app.links", basis: "code", requirements: [observed("SAVE", "Saved links are listed newest first.")] }, BY_TOOL);
  assert.deepEqual(next.results.map((r) => r.address), ["app.links#SAVE-02"]);
  // A person's rule, added with an explicit ID that is spent, is refused.
  const explicit = await addRequirement(project, { document: "app.links", id: "SAVE-01", text: "Links are kept.", examples: ["One is kept."] }, { yes: true });
  assert.equal(explicit.ok, false);
  assert.deepEqual(JSON.parse(readText(dir, ".speckeeper/evidence/app.links.json")).spent, ["SAVE-01"]);
  // Moved back, it gets the next ID: whether it is the rule that had SAVE-01 there is not known.
  const back = await moveRequirements(project, { addresses: ["app.other#SAVE-01"], to: "app.links" }, BY_TOOL);
  assert.deepEqual([back.ok, back.moved], [true, [{ from: "app.other#SAVE-01", to: "app.links#SAVE-03" }]], back.message ?? "");
  assert.equal((await checkProject(project)).counts.errors, 0);
  // check --fix keeps the record of what is spent.
  await fixProject(project, { yes: true });
  const again = await addRequirements(project, { document: "app.other", basis: "code", requirements: [observed("SAVE", "Saving twice keeps both.")] }, BY_TOOL);
  // Counted on from SAVE-03 in app.links: a number is allocated over the whole project (ADDR-04).
  assert.deepEqual(again.results.map((r) => r.address), ["app.other#SAVE-04"]);
  assert.deepEqual(JSON.parse(readText(dir, ".speckeeper/evidence/app.other.json")).spent, ["SAVE-01"]);
});

test("a document that is removed and written again under its ID does not reuse the IDs it had", async () => {
  const { dir, project } = await start();
  const confirmed = await addRequirement(project, { document: "app.links", prefix: "KEEP", text: "Links are kept for a year.", examples: ["A link of last month is there."] }, { yes: true });
  assert.equal(confirmed.ok, true);
  for (const address of ["app.links#KEEP-01", "app.links#SAVE-01"]) assert.equal((await removeRequirement(project, { address }, { yes: true })).ok, true, address);
  assert.match(readText(dir, "specs/app/links.md"), /\[KEEP-01\] \{retired\}/);
  const removed = await removeDocument(project, { id: "app.links" }, BY_TOOL);
  assert.equal(removed.ok, true, removed.message ?? "");
  assert.equal((await checkProject(project)).counts.errors, 0);
  await fixProject(project, { yes: true });
  assert.deepEqual(JSON.parse(readText(dir, ".speckeeper/evidence/app.links.json")).spent, ["KEEP-01"], "SAVE-01 is kept as code to remove, which reserves it already");
  assert.equal((await writeDocument(project, { id: "app.links", kind: "behavior", title: "Links", paths: ["app.js"], intent: "Again." }, BY_TOOL)).ok, true);
  const next = await addRequirements(project, { document: "app.links", basis: "code", requirements: [observed("SAVE", "A link can be saved."), observed("KEEP", "Links are kept.")] }, BY_TOOL);
  assert.deepEqual(next.results.map((r) => r.address), ["app.links#SAVE-02", "app.links#KEEP-02"]);
});

test("a rule deleted from the file by hand, and adopted, leaves its ID spent", async () => {
  const { dir, project } = await start();
  const path = join(dir, "specs/app/links.md");
  writeFileSync(path, readText(dir, "specs/app/links.md").replace("- [SAVE-01] {observed} A link can be saved.\n", "").replace("- [SAVE-01] Saving a link keeps it.\n", ""));
  const report = await adoptEdits(project, {}, { acting: { via: "cli", tool: "adopt" } });
  assert.deepEqual([report.ok, report.rules.removed], [true, ["app.links#SAVE-01"]]);
  const next = await addRequirements(project, { document: "app.links", basis: "code", requirements: [observed("SAVE", "A link can be saved again.")] }, BY_TOOL);
  assert.deepEqual(next.results.map((r) => r.address), ["app.links#SAVE-02"]);
});
