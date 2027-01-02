/**
 * The domain model as agents keep it (keeper.authoring#ONT-01, ONT-02 and
 * keeper.format#ONT-02): reading it, recording concepts, actors and
 * transitions with checked code citations, what touches a concept, what a
 * change puts at stake, and the advice `check` gives about it.
 */
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkImpact, checkProject, inspectConcept, listDomain, loadWorld, recordDomain } from "../src/authoring/index.ts";
import type { RecordDomainInput } from "../src/authoring/index.ts";
import { editYaml } from "../src/authoring/domain.ts";
import { resolveProject } from "../src/cli/project.ts";
import { parseEvidence } from "../src/evidence/index.ts";
import { getRun, listRuns } from "../src/runs/index.ts";
import { commitAll, readText, repository, tree } from "./temp.ts";

const doc = (id: string, kind: string, body: string, extra: string[] = []): string => ["---", "schema: 1", `id: ${id}`, `kind: ${kind}`, "status: draft", `title: ${id}`, ...extra, "---", "", body].join("\n");

const DOCUMENT_TS = ["export interface SpecItem {", "  readonly id: string | null;", "  readonly label: 'observed' | 'confirmed' | 'disputed';", "}", ""].join("\n");
const RULES_TS = ["export function moveRule(id: string): string {", "  return used.has(id) ? nextLocalId(id) : id;", "}", "export function allocate(prefix: string): string {", "  return nextLocalId(prefix);", "}", ""].join("\n");

const PRODUCT = doc(
  "app.product",
  "product",
  ["## Intent", "Keeps a specification true. A rebuild is complete when every rule holds.", "", "## Requirements", "- [TRUST-02] A Requirement is confirmed only by a person.", "", "## Examples", "- [TRUST-02] An agent's rule stays observed.", "", "## History", "- [TRUST-01] {superseded TRUST-02} A rule is trusted when a person wrote it.", ""].join("\n"),
);
const FORMAT = doc(
  "app.format",
  "behavior",
  ["## Intent", "The file format.", "", "## Requirements", "- [DOC-03] A LocalId is never used twice in one document.", "", "## Examples", "- [DOC-03] LASER-01 is not given to a second rule.", ""].join("\n"),
  ["paths:", "  - src/documents/**"],
);
const AUTHORING = doc(
  "app.authoring",
  "behavior",
  [
    "## Intent",
    "Writing rules.",
    "",
    "## Requirements",
    "- [MOVE-01] Moving a Requirement keeps its LocalId when the target has never used it.",
    "- [ADD-01] Adding a rule allocates the next LocalId.",
    "",
    "## Examples",
    "- [MOVE-01] LASER-01 moves as LASER-01.",
    "- [ADD-01] The second laser rule is LASER-02.",
    "",
  ].join("\n"),
  ["paths:", "  - src/authoring/**"],
);

const FILES = {
  ".speckeeper/project.toml": 'schema = 1\nid = "app"\n',
  "src/documents/document.ts": DOCUMENT_TS,
  "src/authoring/rules.ts": RULES_TS,
  "specs/app/product.md": PRODUCT,
  "specs/app/format.md": FORMAT,
  "specs/app/authoring.md": AUTHORING,
};
const DOMAIN = "specs/app/domain.md";
const EVIDENCE = ".speckeeper/evidence/app.domain.json";
const AGENT = { acting: { via: "agent", tool: "mcp.record_domain", client: "test-agent" }, allowDirty: false, ownWritesAreClean: true } as const;

const REQUIREMENT: RecordDomainInput = {
  concepts: [
    {
      slug: "requirement",
      kind: "entity",
      name: "Requirement",
      aliases: ["rule"],
      state: { label: ["observed", "confirmed", "disputed"] },
      derived: { status: ["unimplemented", "implemented", "test-named", "stale"] },
      invariants: ["app.product#TRUST-02"],
      sources: [{ path: "src/documents/document.ts", lines: [1, 4], quote: "readonly label: 'observed' | 'confirmed' | 'disputed';" }],
    },
  ],
};

/** The model of ONT-02's example in agents: LocalId with its invariant and the two transitions on it. */
const FULL: RecordDomainInput = {
  concepts: [
    ...REQUIREMENT.concepts!,
    { slug: "local_id", kind: "value", name: "LocalId", aliases: ["local ID"], invariants: ["app.format#DOC-03"], relations: { owner: { to: "requirement" } } },
  ],
  actors: [{ slug: "person" }, { slug: "agent", name: "Coding agent", summary: "A program that writes for a person." }],
  transitions: [
    { slug: "confirm", concept: "requirement", axis: "label", from: "observed", to: "confirmed", actors: ["person"], rules: ["app.product#TRUST-02"] },
    { slug: "dispute", concept: "requirement", axis: "label", from: ["confirmed"], to: "disputed", actors: ["agent"] },
    { slug: "move", concept: "requirement", touches: ["local_id"], actors: ["person", "agent"], rules: ["app.authoring#MOVE-01"], sources: [{ path: "src/authoring/rules.ts", lines: [1, 3], quote: "return used.has(id) ? nextLocalId(id) : id;" }] },
    { slug: "allocate", concept: "local_id", actors: ["agent"], rules: ["app.authoring#ADD-01"], check: "nextLocalId", sources: [{ path: "src/authoring/rules.ts", lines: [4, 6], quote: "return nextLocalId(prefix);" }] },
  ],
};

async function project(files: Record<string, string> = {}) {
  const dir = repository({ ...FILES, ...files });
  return { dir, project: await resolveProject(dir) };
}
const kept = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => !path.startsWith(".speckeeper/local/")));
const stored = (dir: string) => {
  const parsed = parseEvidence(readText(dir, EVIDENCE), "app.domain");
  assert.ok(parsed.ok);
  return parsed.file;
};

test("ONT-01, ONT-02: record_domain writes requirement and its checked citation, and a later agent call changes it with no approval gate", async () => {
  const { dir, project: p } = await project();
  const before = kept(dir);

  const first = await recordDomain(p, REQUIREMENT);
  assert.deepEqual([first.ok, first.document, first.path, first.documentCreated, first.problems], [true, "app.domain", DOMAIN, true, []]);
  assert.deepEqual(first.results, [{ type: "concept", slug: "requirement", outcome: "added", message: null }]);
  assert.match(readText(dir, DOMAIN), /^kind: domain$/m);
  assert.ok(readText(dir, DOMAIN).includes(["## Model", "", "```yaml", "concepts:", "  requirement:", "    kind: entity", "    name: Requirement", "    aliases: [rule]", "    state:", "      label: [observed, confirmed, disputed]", "    derived:", "      status: [unimplemented, implemented, test-named, stale]", "    invariants: [app.product#TRUST-02]", "```", ""].join("\n")));
  // The verified range and quote are in the evidence of the domain document, and nowhere in the YAML.
  assert.deepEqual(first.evidence?.path, EVIDENCE);
  assert.equal(first.evidence?.written, true);
  const cited = stored(dir).domain!.concepts["requirement"]!;
  assert.deepEqual(cited.sources, [{ path: "src/documents/document.ts", lines: [1, 4], quote: "readonly label: 'observed' | 'confirmed' | 'disputed';" }]);
  assert.match(cited.commit, /^[0-9a-f]{40}$/);
  assert.doesNotMatch(readText(dir, DOMAIN), /sources|document\.ts/);
  // No other file changed, and the write is one recorded run.
  const after = kept(dir);
  assert.deepEqual(Object.keys(after).filter((path) => after[path] !== before[path]).sort(), [EVIDENCE, DOMAIN].sort());
  assert.deepEqual((await listRuns(p)).runs.map((r) => [r.command, r.outcome]), [["domain", "succeeded"]]);
  // The run record names the evidence file among the files it wrote, after the Markdown, and its diff holds the citation.
  assert.deepEqual(first.write.filesWritten, [DOMAIN, EVIDENCE]);
  const record = await getRun(p, (await listRuns(p)).runs[0]!.id);
  assert.deepEqual(record!.write.filesWritten, [DOMAIN, EVIDENCE]);
  assert.ok(record!.diff.includes(`+++ b/${EVIDENCE}`) && record!.diff.includes('"quote": "readonly label'));

  // Later an agent adds a state value and renames an alias. It is not asked to wait, and nothing is labeled for approval.
  const text = readText(dir, DOMAIN);
  const later = await recordDomain(p, { concepts: [{ slug: "requirement", aliases: ["requirements rule"], state: { label: ["observed", "confirmed", "disputed", "retired"] } }], transitions: [{ slug: "retire", concept: "requirement", axis: "label", from: ["observed", "confirmed"], to: "retired" }] }, AGENT);
  assert.deepEqual([later.ok, later.message, later.results.map((r) => r.outcome)], [true, null, ["updated", "added"]]);
  const now = readText(dir, DOMAIN);
  assert.ok(now.includes("    aliases: [requirements rule]\n") && now.includes("      label: [observed, confirmed, disputed, retired]\n"));
  assert.equal(now.replace("requirements rule", "rule").replace(", retired]", "]").replace(/transitions:\n(?: {2,}.*\n)+/, ""), text, "only the two values and the new transition differ");
  assert.doesNotMatch(now + JSON.stringify(later) + readText(dir, EVIDENCE), /approv|pending|awaiting|human-only/i);
  assert.deepEqual(stored(dir).domain!.concepts["requirement"], cited, "the citation stays as it was recorded");

  // list_domain reads it back, and with detail the rule it points to and the citation compared with the code.
  const listed = await listDomain(p, { detail: ["code", "rules"] });
  assert.deepEqual([listed.document, listed.readable, listed.concepts.map((c) => c.name), listed.transitions.map((t) => t.slug)], ["app.domain", true, ["Requirement"], ["retire"]]);
  assert.deepEqual(listed.concepts[0]!.state, { label: ["observed", "confirmed", "disputed", "retired"] });
  assert.deepEqual(listed.concepts[0]!.sources!.map((s) => [s.path, s.state]), [["src/documents/document.ts", "found"]]);
  assert.deepEqual(listed.invariants!.map((r) => [r.address, r.state, r.label, r.path, r.referencedBy]), [["app.product#TRUST-02", "in-force", "confirmed", "specs/app/product.md", ["concept requirement"]]]);
});

test("ONT-01: an update rewrites only the entry it names; comments, prose and every other byte stay", async () => {
  const model = [
    "# The words of this product.",
    "concepts:",
    "  # What a rule is.",
    "  requirement:",
    "    kind: entity",
    "    name: Requirement   # the canonical name",
    "    state: {label: [observed, confirmed]}",
    "",
    "  # A file of rules.",
    "  document:",
    "    kind:   entity",
    "    relations:",
    "      rules: { to: requirement, cardinality: many }",
    "actors:",
    "  person:",
    "",
  ].join("\n");
  const own = doc("app.domain", "domain", ["## Intent", "Our words.", "", "## Model", "", "The model, kept by agents.", "", "```yaml", model + "```", "", "Read it top to bottom.", "", "## Requirements", "- [WORD-01] Names are unique.", "", "## Examples", "- [WORD-01] Two concepts are not both called Requirement.", ""].join("\n"));
  const { dir, project: p } = await project({ [DOMAIN]: own });

  const done = await recordDomain(p, { concepts: [{ slug: "requirement", summary: "One rule of a specification.", state: { label: ["observed", "confirmed", "disputed"] } }], transitions: [{ slug: "confirm", concept: "requirement", axis: "label", from: "observed", to: "confirmed", actors: ["person"] }, { slug: "dispute", concept: "requirement", axis: "label", to: "disputed" }] });
  assert.deepEqual([done.ok, done.problems, done.documentCreated], [true, [], false]);
  const entry = ["  requirement:", "    kind: entity", "    name: Requirement   # the canonical name", "    state: {label: [observed, confirmed]}", ""].join("\n");
  const rewritten = ["  requirement:", "    kind: entity", "    name: Requirement # the canonical name", "    state: {label: [observed, confirmed, disputed]}", "    summary: One rule of a specification.", ""].join("\n");
  const added = ["transitions:", "  confirm:", "    concept: requirement", "    axis: label", "    from: observed", "    to: confirmed", "    actors: [person]", "  dispute:", "    concept: requirement", "    axis: label", "    to: disputed", ""].join("\n");
  assert.equal(readText(dir, DOMAIN), own.replace(entry, rewritten).replace("  person:\n", `  person:\n${added}`));

  // Recording the same again changes nothing and leaves no run.
  const runs = (await listRuns(p)).runs.length;
  const again = await recordDomain(p, { concepts: [{ slug: "requirement", summary: "One rule of a specification." }] });
  assert.deepEqual([again.ok, again.results.map((r) => r.outcome), again.write.outcome, (await listRuns(p)).runs.length], [true, ["unchanged"], "unchanged", runs]);
});

test("ONT-01: rename and remove carry references and citations along", async () => {
  const { dir, project: p } = await project();
  assert.equal((await recordDomain(p, FULL)).ok, true);
  assert.deepEqual(Object.keys(stored(dir).domain!.transitions), ["allocate", "move"]);

  const renamed = await recordDomain(p, { concepts: [{ slug: "local_id", rename: "local-id" }], actors: [{ slug: "agent", rename: "assistant" }], transitions: [{ slug: "move", rename: "relocate" }, { slug: "dispute", remove: true }] }, AGENT);
  assert.deepEqual([renamed.ok, renamed.problems], [true, []]);
  assert.deepEqual(renamed.results.map((r) => [r.type, r.slug, r.outcome, r.renamedTo]), [["concept", "local_id", "renamed", "local-id"], ["actor", "agent", "renamed", "assistant"], ["transition", "move", "renamed", "relocate"], ["transition", "dispute", "removed", undefined]]);
  const listed = await listDomain(p, { detail: ["code"] });
  assert.deepEqual(listed.concepts.map((c) => c.slug), ["requirement", "local-id"]);
  assert.deepEqual(listed.actors.map((a) => [a.slug, a.name]), [["person", "person"], ["assistant", "Coding agent"]]);
  assert.deepEqual(listed.transitions.map((t) => [t.slug, t.concept, t.touches ?? [], t.actors]), [["confirm", "requirement", [], ["person"]], ["relocate", "requirement", ["local-id"], ["person", "assistant"]], ["allocate", "local-id", [], ["assistant"]]]);
  assert.deepEqual(listed.diagnostics.filter((d) => d.severity === "error"), []);
  // The code cited for `move` is now cited for `relocate`.
  assert.deepEqual(Object.keys(stored(dir).domain!.transitions), ["allocate", "relocate"]);
  assert.deepEqual(listed.transitions[1]!.sources!.map((s) => [s.path, s.lines, s.state]), [["src/authoring/rules.ts", [1, 3], "found"]]);

  // Removing the last cited entries and clearing a citation empties the record.
  const cleared = await recordDomain(p, { concepts: [{ slug: "requirement", sources: null }], transitions: [{ slug: "relocate", remove: true }, { slug: "allocate", sources: [] }] });
  assert.equal(cleared.ok, true);
  assert.deepEqual(kept(dir)[EVIDENCE], undefined, "no citation is left, so there is no evidence file");
});

test("ONT-01: all or nothing: a model that would not validate, an unknown rule or a quote that is not in the code writes nothing and says why", async () => {
  const { dir, project: p } = await project();
  assert.equal((await recordDomain(p, FULL)).ok, true);
  commitAll(dir);
  const before = tree(dir);
  const refused = async (input: RecordDomainInput, ...reasons: RegExp[]): Promise<void> => {
    const report = await recordDomain(p, input, AGENT);
    assert.equal(report.ok, false);
    for (const reason of reasons) assert.ok(report.problems.some((problem) => reason.test(problem)), `${reason} in ${JSON.stringify(report.problems)}`);
    assert.match(report.message ?? "", /^nothing was written: /);
    assert.ok(report.results.every((r) => r.outcome === "refused"));
    assert.deepEqual(tree(dir), before);
  };
  // A state the axis does not declare, at its line in the file, and beside it a change that would have held.
  await refused({ concepts: [{ slug: "requirement", summary: "Fine." }], transitions: [{ slug: "archive", concept: "requirement", axis: "label", to: "archived" }] }, /line \d+: transition archive names state `archived`, which axis `label` of concept requirement does not declare/);
  // A reference to a concept that is being removed.
  await refused({ concepts: [{ slug: "local_id", remove: true }] }, /transition move names concept `local_id`, which the model does not define/, /transition allocate names concept `local_id`/);
  // A name another entry has.
  await refused({ actors: [{ slug: "agent", aliases: ["Rule"] }] }, /alias "Rule" of actor agent is already the alias of concept requirement/);
  // A rule address that names no rule, and one that names a retired slot.
  await refused({ concepts: [{ slug: "requirement", invariants: ["app.product#TRUST-09"] }] }, /invariant of concept requirement points to app\.product#TRUST-09, but app\.product has no rule TRUST-09/);
  await refused({ transitions: [{ slug: "confirm", rules: ["app.nowhere#X-01"] }] }, /no document has the ID app\.nowhere/);
  // A citation whose quote is not in the cited lines, a file that is not there, and a range outside the file.
  await refused({ concepts: [{ slug: "requirement", sources: [{ path: "src/documents/document.ts", lines: [1, 2], quote: "readonly label" }] }] }, /concept requirement: src\/documents\/document\.ts:1-2: the quote is not in lines 1-2 .* it is at lines 3-3/);
  await refused({ transitions: [{ slug: "move", sources: [{ path: "src/gone.ts", lines: [1, 1], quote: "x" }, { path: "src/authoring/rules.ts", lines: [40, 41], quote: "x" }] }] }, /src\/gone\.ts does not exist/, /lines 40-41 are not in it/);
  // An entry that cannot be made, renamed or found.
  await refused({ concepts: [{ slug: "thing" }] }, /concept thing: a new concept needs `kind`/);
  await refused({ concepts: [{ slug: "requirement", rename: "local_id" }] }, /there is a concept local_id already/);
  await refused({ actors: [{ slug: "nobody", rename: "somebody" }] }, /no actor nobody to rename/);
  // Input of the wrong shape.
  const shape = await recordDomain(p, { concepts: [{ slug: "Bad Slug", kind: "entity" }] });
  assert.deepEqual([shape.ok, /concepts\.0\.slug: must be a slug/.test(shape.message ?? "")], [false, true]);
  assert.equal((await recordDomain(p, {})).message, "give concepts, actors or transitions");
  assert.deepEqual(tree(dir), before);

  // A pointer to a rule that was reworded is written and noted: the rule in force is named.
  const noted = await recordDomain(p, { concepts: [{ slug: "requirement", invariants: ["app.product#TRUST-01"] }] });
  assert.deepEqual([noted.ok, noted.notes.length], [true, 1]);
  assert.match(noted.notes[0]!, /points to app\.product#TRUST-01, which is superseded; app\.product#TRUST-02 is in force in its place/);

  // A dry run says what would be written, the evidence included, and writes nothing.
  const mid = tree(dir);
  const dry = await recordDomain(p, { concepts: [{ slug: "local_id", sources: [{ path: "src/authoring/rules.ts", lines: [5, 5], quote: "nextLocalId(prefix)" }] }] }, { dryRun: true });
  assert.deepEqual([dry.ok, dry.write.outcome, dry.write.filesWritten, dry.evidence?.written], [true, "dry-run", [EVIDENCE], false]);
  assert.match(dry.evidence!.diff, /\+\s+"local_id": \{/);
  assert.deepEqual(tree(dir), mid);
});

test("ONT-02: a change to citations alone is a recorded run that writes only the evidence file, and deleting the domain document takes its citations along", async () => {
  const { dir, project: p } = await project();
  assert.equal((await recordDomain(p, { ...REQUIREMENT, concepts: [{ ...REQUIREMENT.concepts![0]!, invariants: null }] })).ok, true);
  const text = readText(dir, DOMAIN);
  const cited = await recordDomain(p, { concepts: [{ slug: "requirement", sources: [{ path: "src/documents/document.ts", lines: [2, 2], quote: "readonly id" }] }] }, AGENT);
  assert.deepEqual([cited.ok, cited.write.outcome, cited.write.filesWritten, cited.evidence?.written], [true, "written", [EVIDENCE], true]);
  assert.equal(readText(dir, DOMAIN), text);
  const runs = (await listRuns(p)).runs;
  assert.equal(runs.length, 2);
  const records = await Promise.all(runs.map((r) => getRun(p, r.id)));
  assert.ok(records.some((r) => JSON.stringify(r!.write.filesWritten) === JSON.stringify([EVIDENCE]) && r!.diff.includes("readonly id")));

  const { removeDocument } = await import("../src/authoring/index.ts");
  const removed = await removeDocument(p, { id: "app.domain" });
  assert.deepEqual([removed.ok, removed.message], [true, null]);
  assert.deepEqual(Object.keys(kept(dir)).filter((path) => path === DOMAIN || path === EVIDENCE), []);
});

test("ONT-01: a Model that cannot be read is not rewritten, and a second domain document is refused", async () => {
  const broken = doc("app.domain", "domain", ["## Intent", "Words.", "", "## Model", "", "```yaml", "concepts:", "  requirement:", "    kind: thing", "```", ""].join("\n"));
  const { dir, project: p } = await project({ [DOMAIN]: broken });
  const report = await recordDomain(p, { actors: [{ slug: "person" }] });
  assert.equal(report.ok, false);
  assert.match(report.message ?? "", /the Model of app\.domain cannot be read.*line 17: Model: concepts\.requirement\.kind: must be one of entity, value/);
  assert.equal(readText(dir, DOMAIN), broken);
  assert.deepEqual([(await listDomain(p)).readable, (await listDomain(p)).diagnostics.map((d) => d.code)], [false, ["invalid-model"]]);

  writeFileSync(join(dir, "specs/app/words.md"), doc("app.words", "domain", "## Intent\nMore words.\n"));
  writeFileSync(join(dir, DOMAIN), broken.replace("thing", "entity"));
  assert.match((await recordDomain(p, { actors: [{ slug: "person" }] })).message ?? "", /2 documents are of kind domain \(app\.domain, app\.words\)/);
});

test("the YAML is edited where its layout allows, and written through the library where it does not", () => {
  const none = { concepts: new Map<string, string>(), actors: new Map<string, string>(), transitions: new Map<string, string>() };
  const empty = { concepts: {}, actors: {}, transitions: {} };
  // Nothing there yet: the sections are written in order.
  assert.equal(editYaml("", { before: empty, after: { ...empty, actors: { person: {} }, concepts: { bomb: { kind: "entity" } } }, was: none }), "concepts:\n  bomb:\n    kind: entity\nactors:\n  person:\n");
  // A section in flow style, and one with no entry, cannot be spliced: the comment and the content still hold.
  const flow = "# kept\nconcepts: {bomb: {kind: entity}}\nactors:\n";
  const out = editYaml(flow, { before: { ...empty, concepts: { bomb: { kind: "entity" } } }, after: { ...empty, concepts: { bomb: { kind: "entity", name: "Bomb" } }, actors: { player: { name: "Player" } } }, was: none });
  assert.match(out, /^# kept\n/);
  assert.match(out, /name: Bomb/);
  assert.match(out, /actors:\n {2}player:\n {4}name: Player\n/);
  // Four spaces of indentation stay four.
  const wide = "concepts:\n    bomb:\n        kind: entity\n";
  assert.equal(editYaml(wide, { before: { ...empty, concepts: { bomb: { kind: "entity" } } }, after: { ...empty, concepts: { bomb: { kind: "entity" }, arena: { kind: "entity", aliases: ["map", "level: 1"] } } }, was: none }), `${wide}    arena:\n        kind: entity\n        aliases: [map, "level: 1"]\n`);
});

test("ONT-02: inspect_concept and check_impact give the invariants, transitions with cited lines, disputes and unimplemented rules touching a concept, and call no model", async () => {
  const { dir, project: p } = await project();
  assert.equal((await recordDomain(p, FULL)).ok, true);
  const before = tree(dir);

  // By slug, by name and by alias, in any case.
  for (const name of ["local_id", "LocalId", "LOCAL id"]) assert.equal((await inspectConcept(p, { name })).entry?.slug, "local_id", name);
  const local = await inspectConcept(p, { name: "local ID" });
  assert.deepEqual([local.ok, local.matched, local.entry?.type, local.document], [true, "alias", "concept", "app.domain"]);
  assert.deepEqual(local.invariants.map((r) => [r.address, r.state, r.path]), [["app.format#DOC-03", "in-force", "specs/app/format.md"]]);
  assert.deepEqual(local.transitions.map((t) => [t.slug, t.roles, t.sources.map((s) => `${s.path}:${s.lines.join("-")} ${s.state}`)]), [["move", ["touches"], ["src/authoring/rules.ts:1-3 found"]], ["allocate", ["changes"], ["src/authoring/rules.ts:4-6 found"]]]);
  assert.deepEqual(local.rules.map((r) => [r.address, r.referencedBy]), [["app.authoring#MOVE-01", ["transition move"]], ["app.authoring#ADD-01", ["transition allocate"]]]);
  assert.deepEqual(local.mentions.map((m) => [m.address, m.path, m.as]), [["app.authoring#MOVE-01", "specs/app/authoring.md", ["LocalId"]], ["app.authoring#ADD-01", "specs/app/authoring.md", ["LocalId"]], ["app.format#DOC-03", "specs/app/format.md", ["LocalId"]]]);
  assert.deepEqual(local.related, [{ slug: "requirement", name: "Requirement", relation: "owner", direction: "to" }]);
  const agent = await inspectConcept(p, { name: "coding agent" });
  assert.deepEqual([agent.entry?.type, agent.transitions.map((t) => [t.slug, t.roles])], ["actor", [["dispute", ["caused-by"]], ["move", ["caused-by"]], ["allocate", ["caused-by"]]]]);
  const missing = await inspectConcept(p, { name: "Nothing" });
  assert.deepEqual([missing.ok, missing.entry], [false, null]);
  assert.match(missing.message ?? "", /app\.domain has no concept or actor called "Nothing"; it has Requirement, LocalId, person, Coding agent/);

  // The example of ONT-02: DOC-03, the move and allocate transitions with their cited lines, and the unimplemented rules touching LocalId.
  const impact = await checkImpact(p, { concepts: ["local_id"] });
  assert.deepEqual([impact.ok, impact.entries, impact.unknown], [true, [{ type: "concept", slug: "local_id", name: "LocalId" }], []]);
  assert.deepEqual(impact.invariants.map((r) => r.address), ["app.format#DOC-03"]);
  assert.deepEqual(impact.transitions.map((t) => [t.slug, t.sources.map((s) => [s.path, s.lines])]), [["move", [["src/authoring/rules.ts", [1, 3]]]], ["allocate", [["src/authoring/rules.ts", [4, 6]]]]]);
  assert.deepEqual(impact.unimplemented.map((r) => [r.address, r.status, r.via]), [["app.authoring#MOVE-01", "unimplemented", ["transition", "mention"]], ["app.authoring#ADD-01", "unimplemented", ["transition", "mention"]], ["app.format#DOC-03", "unimplemented", ["invariant", "mention"]]]);
  assert.deepEqual([impact.disputes, impact.mentioning], [[], 3]);
  // The same question gives the same answer, and nothing was written.
  assert.deepEqual(await checkImpact(p, { concepts: ["local_id"] }), impact);
  assert.deepEqual(tree(dir), before);

  // A disputed rule tied to the concept shows as a dispute, with what the code does instead.
  writeFileSync(join(dir, "specs/app/format.md"), FORMAT.replace("[DOC-03] A LocalId", "[DOC-03] {disputed} A LocalId"));
  const disputed = await checkImpact(p, { concepts: ["LocalId"], actors: ["person", "martian"] });
  assert.deepEqual([disputed.ok, disputed.unknown, disputed.entries.map((e) => e.slug)], [false, ["martian"], ["local_id", "person"]]);
  assert.deepEqual(disputed.disputes.map((r) => [r.address, r.label, r.via]), [["app.format#DOC-03", "disputed", ["invariant", "mention"]]]);
  assert.deepEqual(disputed.transitions.map((t) => t.slug), ["confirm", "move", "allocate"]);

  // Without a model there is nothing to ask about.
  rmSync(join(dir, DOMAIN));
  assert.match((await checkImpact(p, { concepts: ["local_id"] })).message ?? "", /no document of kind domain/);
  assert.equal((await checkImpact(p, {})).message, "name at least one concept or actor");
});

test("ONT-02: check_spec advises on a missing domain document, an alias in a rule, a state no transition reaches, a superseded pointer and a citation that went stale", async () => {
  const { dir, project: p } = await project();
  const domainAdvice = async () => (await checkProject(p)).advice.filter((a) => ["no-domain-document", "alias-in-rule", "unreachable-state", "superseded-model-rule", "domain-source-stale"].includes(a.code));

  // Behavior rules and no domain document.
  const none = await domainAdvice();
  assert.deepEqual(none.map((a) => [a.code, a.subject]), [["no-domain-document", null]]);
  assert.match(none[0]!.message, /2 behavior documents have rules and no document is of kind domain/);

  // `label` declares `disputed`, which no transition mentions, and `invariants` names TRUST-01 after TRUST-02 superseded it.
  const model: RecordDomainInput = { concepts: [{ ...REQUIREMENT.concepts![0]!, invariants: ["app.product#TRUST-01"] }], actors: [{ slug: "person" }], transitions: [{ slug: "confirm", concept: "requirement", axis: "label", from: "observed", to: "confirmed", actors: ["person"] }] };
  assert.equal((await recordDomain(p, model)).ok, true);
  const report = await checkProject(p);
  assert.equal(report.ok, true, "advice is never an error");
  const advice = await domainAdvice();
  assert.deepEqual(advice.map((a) => [a.code, a.subject]), [
    ["alias-in-rule", "app.authoring#ADD-01"],
    ["unreachable-state", "app.domain: requirement.label"],
    ["superseded-model-rule", "app.domain: concept requirement"],
  ]);
  assert.match(advice[0]!.message, /writes "rule", an alias of concept Requirement; write Requirement/);
  assert.match(advice[1]!.message, /concept requirement declares `disputed` on `label` and no transition leads there/);
  assert.match(advice[2]!.message, /`invariants` of concept requirement names app\.product#TRUST-01, which was superseded; app\.product#TRUST-02 is in force in its place/);
  assert.deepEqual(report.diagnostics.filter((d) => d.path === DOMAIN).map((d) => [d.severity, d.code]).sort(), [["note", "superseded-model-rule"], ["note", "unreachable-state"]]);

  // Acting on the advice clears it.
  await recordDomain(p, { concepts: [{ slug: "requirement", invariants: ["app.product#TRUST-02"] }], transitions: [{ slug: "dispute", concept: "requirement", axis: "label", from: "confirmed", to: "disputed" }] });
  assert.deepEqual((await domainAdvice()).map((a) => a.code), ["alias-in-rule"]);

  // The cited quote leaves the code: the source shows as a stale citation does.
  writeFileSync(join(dir, "src/documents/document.ts"), DOCUMENT_TS.replace("'disputed'", "'contested'"));
  const stale = (await domainAdvice()).filter((a) => a.code === "domain-source-stale");
  assert.deepEqual(stale.map((a) => a.subject), ["app.domain: concept requirement"]);
  assert.match(stale[0]!.message, /src\/documents\/document\.ts:1-4 no longer holds the cited quote/);
  // Lean, the entry says that its citation is stale; with detail, which one.
  assert.deepEqual([(await listDomain(p)).concepts[0]!.stale, (await listDomain(p)).concepts[0]!.sources], [true, undefined]);
  const listed = (await listDomain(p, { detail: ["code"] })).concepts[0]!;
  assert.deepEqual([listed.stale, listed.sources!.map((s) => s.state)], [true, ["missing"]]);
});

test("ONT-02: a write to the rules of the domain document keeps the code its model cites", async () => {
  const { dir, project: p } = await project();
  assert.equal((await recordDomain(p, REQUIREMENT)).ok, true);
  const cited = stored(dir).domain;
  const { addRequirements } = await import("../src/authoring/index.ts");
  const added = await addRequirements(p, { document: "app.domain", basis: "code", requirements: [{ text: "A label is one of three words.", examples: ["observed is a label."], prefix: "WORD", code: [{ path: "src/documents/document.ts", lines: [3, 3], quote: "readonly label" }] }] });
  assert.equal(added.ok, true);
  const file = stored(dir);
  assert.deepEqual([Object.keys(file.rules), file.domain], [["WORD-01"], cited]);
});

test("ONT-01: a document with CRLF line endings keeps them, and a Model with no block, or no Model section, gets one", async () => {
  const body = ["## Intent", "Words.", "", "## Model", "", "Prose.", "", "```yaml", "concepts:", "  bomb:", "    kind: entity # c", "```", "", "## Requirements", "", "## Examples", ""].join("\n");
  const crlf = doc("app.domain", "domain", body).replace(/\n/g, "\r\n");
  const { dir, project: p } = await project({ [DOMAIN]: crlf });
  const done = await recordDomain(p, { concepts: [{ slug: "player", kind: "entity", summary: "Line one.\nLine two." }], actors: [{ slug: "person" }] });
  assert.deepEqual([done.ok, done.problems], [true, []]);
  const now = readText(dir, DOMAIN);
  assert.ok(!/[^\r]\n/.test(now), "every line ends in CRLF");
  assert.equal(now.replace("  player:\r\n    kind: entity\r\n    summary: |-\r\n      Line one.\r\n      Line two.\r\nactors:\r\n  person:\r\n", ""), crlf);

  for (const [had, expected] of [
    ["## Intent\nWords.\n\n## Model\n\nProse only.\n\n## Requirements\n", "## Intent\nWords.\n\n## Model\n\nProse only.\n\n```yaml\nactors:\n  person:\n```\n\n## Requirements\n"],
    ["## Intent\nWords.\n\n## Requirements\n\n## History\n", "## Intent\nWords.\n\n## Requirements\n\n## Model\n\n```yaml\nactors:\n  person:\n```\n\n## History\n"],
  ] as const) {
    const other = await project({ [DOMAIN]: doc("app.domain", "domain", had) });
    assert.equal((await recordDomain(other.project, { actors: [{ slug: "person" }] })).ok, true);
    assert.equal(readText(other.dir, DOMAIN), doc("app.domain", "domain", expected));
  }
});

/** A small game: bomb in the middle, arena two steps from it, and score and weather with no tie to it. */
const GAME = ["concepts:",
  "  arena:", "    kind: entity", "    summary: The blocks a match is played in.",
  "  player:", "    kind: entity", "    name: player", "    state: { life: [alive, eliminated] }", "    relations:", "      stands_in: { to: arena }", "    invariants: [game.rules#MOVE-01]", "    summary: One of the characters in a match.",
  "  bomb:", "    kind: entity", "    name: bomb", "    aliases: [charge]", "    identity: Each placed bomb is its own.", "    state: { fuse: [lit, out] }", "    derived: { danger: [near, far] }", "    relations:", "      placed_by: { to: player }", "      causes: { to: blast, cardinality: many }", "    invariants: [game.rules#BOMB-01]", "    summary: An explosive a player places.",
  "  blast:", "    kind: value", "    name: blast wave", "    invariants: [game.rules#BLAST-01]", "    summary: The cells an exploding bomb reaches.",
  "  score:", "    kind: value", "    invariants: [game.rules#SCORE-01]", "    summary: The points shown after a match.",
  "  weather:", "    kind: value", "    summary: Rain or sun above the arena.",
  "actors:", "  clock:", "    name: game clock", "    summary: The passing of time.", "  critic:", "    summary: Somebody who rates the match.",
  "transitions:",
  "  explode:", "    concept: bomb", "    axis: fuse", "    from: lit", "    to: out", "    actors: [clock]", "    touches: [blast]", "    rules: [game.rules#FUSE-01]", "    check: fuseIsOut", "    summary: The fuse runs out",
  "  eliminate:", "    concept: player", "    axis: life", "    from: alive", "    to: eliminated", "    touches: [arena]", "    rules: [game.rules#BLAST-01]",
  "  rate:", "    concept: score", "    actors: [critic]", ""].join("\n");
const GAME_RULES: [string, string][] = [["MOVE-01", "A player moves through open space and is stopped by blocks."], ["BOMB-01", "A player places a bomb where they stand."], ["BLAST-01", "A player touched by a blast wave is eliminated."], ["FUSE-01", "A bomb explodes after a short fuse."], ["SCORE-01", "The winner gains one point."]];
const GAME_FILES = {
  "specs/game/domain.md": doc("game.domain", "domain", `## Intent\nWords.\n\n## Model\n\n\`\`\`yaml\n${GAME}\`\`\`\n`),
  "specs/game/rules.md": doc("game.rules", "behavior", ["## Intent", "The game.", "", "## Requirements", ...GAME_RULES.map(([id, text]) => `- [${id}] ${text}`), "", "## Examples", ...GAME_RULES.map(([id]) => `- [${id}] For example.`), ""].join("\n")),
};

test("ONT-03: load_world with no focus outlines every concept, actor and transition in far less than the JSON of list_domain, and writes nothing", async () => {
  const { dir, project: p } = await project(GAME_FILES);
  const before = tree(dir);
  const world = await loadWorld(p);
  assert.deepEqual([world.ok, world.message, world.focus, world.omitted, world.omittedTransitions, world.shortened], [true, null, [], [], [], []]);
  assert.deepEqual(world.shown, { full: [], outline: ["arena", "player", "bomb", "blast wave", "score", "weather", "game clock", "critic"] });
  const json = JSON.stringify(await listDomain(p, { detail: ["code", "rules", "mentions"] }));
  assert.ok(world.text.length * 2 < json.length, `${world.text.length} characters against ${json.length}`);
  assert.ok(world.text.includes("**bomb (entity)**: An explosive a player places.\n- fuse: lit | out\n- danger (derived): near | far\n- placed_by → player, causes → blast (many)\n- always: game.rules#BOMB-01\n"));
  assert.ok(world.text.includes("**blast wave [blast] (value)**: "));
  assert.ok(world.text.includes("- game clock [clock]: The passing of time.\n"));
  assert.ok(world.text.includes("- explode: bomb.fuse lit → out, by clock, rules [game.rules#FUSE-01]\n"));
  for (const [, text] of GAME_RULES) assert.ok(!world.text.includes(text), "rules are named by address only");
  assert.equal(world.tokens, Math.round(world.text.length / 4));
  assert.ok(world.text.endsWith(`About ${world.tokens} tokens.\n`));
  assert.deepEqual(await loadWorld(p, { focus: [] }), world, "the same files give the same text");
  assert.ok((await loadWorld(p, { rules: "text" })).text.includes("- game.rules#SCORE-01 (confirmed, unimplemented): The winner gains one point.\n"));
  assert.deepEqual(tree(dir), before);
});

test("ONT-03: load_world with a focus gives it in full with the text of its rules, outlines what is within depth and names the rest", async () => {
  const { project: p } = await project(GAME_FILES);
  const at = async (depth: number) => loadWorld(p, { focus: ["Charge"], depth });
  const [none, one, two] = [await at(0), await at(1), await at(2)];
  for (const world of [none, one, two]) {
    assert.deepEqual([world.ok, world.focus, world.shown.full], [true, ["bomb"], ["bomb"]]);
    for (const part of ["also called charge", "told apart by: Each placed bomb is its own.", "danger (derived): near | far", "causes → blast (many)", "always: game.rules#BOMB-01"]) assert.ok(world.text.includes(`- ${part}\n`), part);
    assert.ok(world.text.includes("- explode: bomb.fuse lit → out, by clock, touches blast, rules [game.rules#FUSE-01]. The fuse runs out. Guarded by `fuseIsOut`.\n"));
    assert.ok(world.text.includes("- game.rules#BOMB-01 (confirmed, unimplemented): A player places a bomb where they stand.\n") && world.text.includes("- game.rules#FUSE-01 (confirmed, unimplemented): A bomb explodes after a short fuse.\n"));
    assert.ok(!world.text.includes(GAME_RULES[0]![1]), "a neighbour's rule is an address");
    assert.deepEqual(world.omittedTransitions, ["eliminate", "rate"]);
    assert.ok(world.text.includes(`Not shown: ${world.omitted.join(", ")}.\n`) && world.text.includes("Transitions not shown: eliminate, rate.\n"));
  }
  assert.deepEqual([none.shown.outline, none.omitted], [[], ["arena", "player", "blast wave", "score", "weather", "game clock", "critic"]]);
  assert.deepEqual([one.shown.outline, one.omitted], [["player", "blast wave", "game clock"], ["arena", "score", "weather", "critic"]]);
  assert.deepEqual([two.shown.outline, two.omitted], [["arena", "player", "blast wave", "game clock"], ["score", "weather", "critic"]]);
  assert.ok(one.text.includes("- always: game.rules#MOVE-01\n"));
  assert.deepEqual(await loadWorld(p, { focus: ["bomb"] }), one, "one step is the default");

  // Relations count both ways, and an actor is a step from what it causes.
  const arena = await loadWorld(p, { focus: ["arena"] });
  assert.deepEqual([arena.shown.outline, arena.text.includes("- player stands_in → arena\n")], [["player"], true]);
  const clock = await loadWorld(p, { focus: ["game clock"] });
  assert.deepEqual([clock.shown, clock.text.includes("- explode: ")], [{ full: ["game clock"], outline: ["bomb", "blast wave"] }, true]);
  // Rule text is the caller's to choose.
  assert.ok((await loadWorld(p, { focus: ["bomb"], rules: "text" })).text.includes(GAME_RULES[0]![1]));
  assert.ok(!(await loadWorld(p, { focus: ["bomb"], rules: "addresses" })).text.includes(GAME_RULES[1]![1]));
});

test("ONT-03: load_world gives cited code as path and lines, refuses an unknown name with the names there are, and says how to get a model", async () => {
  const { dir, project: p } = await project();
  const missing = await loadWorld(p);
  assert.deepEqual([missing.ok, missing.text], [false, ""]);
  assert.match(missing.message ?? "", /no document of kind domain; record_domain creates app\.domain .*`speckeeper domain`/);

  assert.equal((await recordDomain(p, FULL)).ok, true);
  assert.match((await loadWorld(p, { focus: ["requirement"] })).text, /- code: src\/documents\/document\.ts:1-4\n/);
  assert.match((await loadWorld(p, { focus: ["LocalId"], depth: 0 })).text, /- allocate: .* Code: src\/authoring\/rules\.ts:4-6\.\n/);
  const unknown = await loadWorld(p, { focus: ["LocalId", "Nothing"] });
  assert.deepEqual([unknown.ok, unknown.text, unknown.unknown], [false, "", ["Nothing"]]);
  assert.match(unknown.message ?? "", /app\.domain has no concept or actor called "Nothing"; it has Requirement, LocalId, person, Coding agent/);
  assert.match((await loadWorld(p, { depth: 4 })).message ?? "", /depth: must be at most 3/);

  writeFileSync(join(dir, DOMAIN), doc("app.domain", "domain", "## Intent\nWords.\n\n## Model\n\n```yaml\nconcepts: 1\n```\n"));
  assert.match((await loadWorld(p)).message ?? "", /the Model of app\.domain cannot be read/);
});

test("ONT-04: a limit makes the farthest outlines single lines first, then drops rule text, then entries, and the focus last, and says what it shortened", async () => {
  const { project: p } = await project(GAME_FILES);
  const load = (limit?: number) => loadWorld(p, { focus: ["bomb"], depth: 2, ...(limit === undefined ? {} : { limit }) });
  const whole = await load();
  assert.deepEqual(await load(whole.tokens), whole, "a limit that is met changes nothing");
  const fullEntry = whole.text.slice(whole.text.indexOf("### bomb"), whole.text.indexOf("## Rules"));

  // Every limit from the whole size down: kept as long as it can be, and the steps come in order.
  const stages: { lines: boolean; rules: boolean; omitted: boolean; focus: boolean }[] = [];
  for (let limit = whole.tokens; limit > 0; limit -= 1) {
    const world = await load(limit);
    assert.ok(world.tokens <= limit || world.message !== null, `${world.tokens} tokens for ${limit}`);
    if (world.message !== null) {
      assert.match(world.message, /cannot be made shorter than about \d+ tokens/);
      break;
    }
    const stage = { lines: world.text.includes("- player (entity): life\n"), rules: !world.text.includes("## Rules"), omitted: world.omitted.includes("arena"), focus: !world.text.includes(fullEntry) };
    stages.push(stage);
    if (world.shortened.length > 0) assert.ok(world.text.includes(`Shortened to fit ${limit} tokens: ${world.shortened.join(", ")}.\n`));
    assert.equal(world.shortened.includes("bomb"), stage.rules || stage.focus, "the focus is named once its rules are addresses");
  }
  const firstAt = (key: keyof (typeof stages)[number]): number => stages.findIndex((s) => s[key]);
  assert.ok(0 < firstAt("lines") && firstAt("lines") < firstAt("rules") && firstAt("rules") < firstAt("omitted") && firstAt("omitted") < firstAt("focus"), JSON.stringify([firstAt("lines"), firstAt("rules"), firstAt("omitted"), firstAt("focus")]));

  // Just under the whole: only what is two steps away is shortened.
  const close = await load(whole.tokens - 1);
  assert.deepEqual([close.shortened[0], close.shortened.includes("bomb"), close.text.includes(fullEntry)], ["arena", false, true]);
  assert.ok(close.text.includes("- arena (entity)\n"));

  // Without a focus the end of the model goes first.
  const all = await loadWorld(p);
  const less = await loadWorld(p, { limit: all.tokens - 10 });
  assert.ok(less.tokens <= all.tokens - 10 && less.shortened.includes("critic") && !less.shortened.includes("arena"));
});
