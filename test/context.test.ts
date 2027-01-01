/**
 * `speckeeper context` with a domain model (keeper.document#ONT-01): ahead of
 * the rules for the paths or the query stand the concepts, actors and
 * transitions those files and rules touch, with the rules they point to in
 * the documents that own them.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { recordDomain } from "../src/authoring/index.ts";
import type { RecordDomainInput } from "../src/authoring/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { loadContext, selectContext } from "../src/context/index.ts";
import type { ContextReport } from "../src/context/index.ts";
import { loadSpecSet } from "../src/documents/index.ts";
import { loadEvidence } from "../src/evidence/index.ts";
import { repository, run, tree } from "./temp.ts";

const doc = (id: string, kind: string, body: string, extra: string[] = []): string => ["---", "schema: 1", `id: ${id}`, `kind: ${kind}`, "status: draft", `title: ${id}`, ...extra, "---", "", body].join("\n");
const behavior = (id: string, paths: string, rules: string[], examples: string[]): string => doc(id, "behavior", ["## Intent", "Rules.", "", "## Requirements", ...rules, "", "## Examples", ...examples, ""].join("\n"), ["paths:", `  - ${paths}`]);

const FILES = {
  ".speckeeper/project.toml": 'schema = 1\nid = "keeper"\n',
  "src/documents/document.ts": "export interface SpecItem {\n  readonly id: string | null;\n  readonly label: string;\n}\n",
  "lib/ids.ts": "export const LOCAL_ID_PATTERN = /^[A-Z][A-Z0-9_-]*$/;\n",
  "src/authoring/rules.ts": "export function moveRule(id: string): string {\n  return used.has(id) ? nextLocalId(id) : id;\n}\n",
  "src/review/confirm.ts": "export function confirmRule(): void {\n  setMarker('confirmed');\n}\n",
  "specs/keeper/product.md": doc("keeper.product", "product", ["## Intent", "Keeps a specification true. A rebuild is complete when every rule holds.", "", "## Requirements", "- [TRUST-02] A Requirement is confirmed only by a person.", "", "## Examples", "- [TRUST-02] An agent's rule stays observed.", "", "## History", "- [TRUST-01] {superseded TRUST-02} A rule is trusted when a person wrote it.", ""].join("\n")),
  "specs/keeper/format.md": behavior("keeper.format", "src/documents/**", ["- [DOC-03] A LocalId is never used twice in one document.", "- [DOC-07] Evidence is kept beside the Markdown."], ["- [DOC-03] LASER-01 is not given to a second rule.", "- [DOC-07] The evidence of combat.weapons is one JSON file."]),
  "specs/keeper/authoring.md": behavior("keeper.authoring", "src/authoring/**", ["- [MOVE-01] Moving a Requirement keeps its LocalId when the target has never used it.", "- [BATCH-01] Several rules are added in one write."], ["- [MOVE-01] LASER-01 moves as LASER-01.", "- [BATCH-01] Three rules, one run."]),
  "specs/keeper/review.md": behavior("keeper.review", "src/review/**", ["- [REV-01] A person confirms a Requirement in the workspace.", "- [REV-02] A confirmed Requirement shows its Document."], ["- [REV-01] Pressing Confirm removes the marker.", "- [REV-02] The page links to the file."]),
};

const MODEL: RecordDomainInput = {
  concepts: [
    { slug: "requirement", kind: "entity", name: "Requirement", state: { label: ["observed", "confirmed"] }, derived: { status: ["unimplemented", "implemented"] }, invariants: ["keeper.product#TRUST-01"], relations: { id: { to: "local_id" } }, sources: [{ path: "src/documents/document.ts", lines: [1, 4], quote: "readonly label: string;" }] },
    { slug: "local_id", kind: "value", name: "LocalId", invariants: ["keeper.format#DOC-03"], sources: [{ path: "lib/ids.ts", lines: [1, 1], quote: "LOCAL_ID_PATTERN" }] },
    { slug: "document", kind: "entity", name: "Document", summary: "One spec file." },
    { slug: "plan", kind: "entity", name: "Plan" },
  ],
  actors: [{ slug: "person", name: "Person", aliases: ["person"] }, { slug: "agent", name: "Agent" }],
  transitions: [
    { slug: "confirm", concept: "requirement", axis: "label", from: "observed", to: "confirmed", actors: ["person"], rules: ["keeper.review#REV-01"], check: "confirmRule", sources: [{ path: "src/review/confirm.ts", lines: [1, 3], quote: "setMarker('confirmed');" }] },
    { slug: "move", concept: "requirement", touches: ["local_id"], actors: ["agent"], rules: ["keeper.authoring#MOVE-01"] },
  ],
};

async function documented(): Promise<{ dir: string; ask: (...args: string[]) => Promise<ContextReport> }> {
  const dir = repository(FILES);
  const made = await recordDomain(await resolveProject(dir), MODEL);
  assert.deepEqual([made.ok, made.problems], [true, []]);
  const ask = async (...args: string[]): Promise<ContextReport> => {
    // With the detail the lean form leaves out (ONT-05), so that what the model points to and cites can be checked.
    const { code, out } = await run(dir, "context", ...args.filter((a) => a !== "--lean"), ...(args.includes("--lean") ? [] : ["--detail", "code,rules"]), "--json");
    assert.equal(code, 0);
    return JSON.parse(out) as ContextReport;
  };
  return { dir, ask };
}

test("ONT-01: context for a source file returns the concepts its rules touch and the invariant rules they point to, ahead of the local rules", async () => {
  const { dir, ask } = await documented();
  const before = tree(dir);
  const report = await ask("src/authoring/rules.ts");

  // Requirement and LocalId from keeper.domain, with keeper.format#DOC-03 from the document that owns it, alongside keeper.authoring's rules.
  assert.deepEqual([report.domain?.document, report.domain?.path], ["keeper.domain", "specs/keeper/domain.md"]);
  assert.deepEqual(report.domain!.concepts.map((c) => [c.name, c.touchedBy]), [["Requirement", ["rule", "transition"]], ["LocalId", ["rule"]]]);
  assert.deepEqual(report.domain!.concepts[0]!.state, { label: ["observed", "confirmed"] });
  assert.deepEqual(report.domain!.concepts[0]!.derived, { status: ["unimplemented", "implemented"] });
  assert.deepEqual(report.domain!.concepts[1]!.sources, [{ path: "lib/ids.ts", lines: [1, 1], quote: "LOCAL_ID_PATTERN" }]);
  assert.deepEqual(report.domain!.transitions.map((t) => [t.slug, t.concept, t.touches, t.touchedBy]), [["move", "requirement", ["local_id"], ["rule"]]]);
  assert.deepEqual(report.domain!.actors.map((a) => [a.slug, a.touchedBy]), [["agent", ["transition"]]]);
  // A pointer to a reworded rule leads to the rule in force. The rule a transition points to is given once, also when it is a local rule.
  assert.deepEqual(report.domain!.invariants!.map((r) => [r.address, r.path, r.rule?.standing ?? "among the documents' rules", r.referencedBy]), [
    ["keeper.product#TRUST-02", "specs/keeper/product.md", "intent", ["concept requirement"]],
    ["keeper.format#DOC-03", "specs/keeper/format.md", "intent", ["concept local_id"]],
    ["keeper.authoring#MOVE-01", "specs/keeper/authoring.md", "among the documents' rules", ["transition move"]],
  ]);
  assert.deepEqual(report.documents.map((d) => [d.id, d.rules.map((r) => r.address)]), [["keeper.authoring", ["keeper.authoring#MOVE-01", "keeper.authoring#BATCH-01"]]]);

  // As text the model comes first, then the rules it points to, then the local rules.
  const { out } = await run(dir, "context", "src/authoring/rules.ts", "--detail", "code", "--detail", "rules");
  const at = (text: string): number => {
    assert.ok(out.includes(text), text);
    return out.indexOf(text);
  };
  const order = [
    at("Domain model: keeper.domain (specs/keeper/domain.md)"),
    at("- Concept Requirement (requirement), entity"),
    at("    Stored state: label = observed | confirmed"),
    at("    Derived: status = unimplemented | implemented"),
    at("    Relation: id -> local_id (one)"),
    at("    Invariants: keeper.product#TRUST-01"),
    at("    Source: src/documents/document.ts:1-4"),
    at("- Concept LocalId (local_id), value"),
    at("- Actor Agent (agent)"),
    at("- Transition move: requirement"),
    at("Rules the model points to, in the documents that own them:"),
    at("- keeper.format#DOC-03 [confirmed intent] A LocalId is never used twice in one document."),
    at("    Referenced by: concept local_id (specs/keeper/format.md)"),
    at("keeper.authoring: keeper.authoring (specs/keeper/authoring.md)"),
    at("- keeper.authoring#BATCH-01 [confirmed intent] Several rules are added in one write."),
  ];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // Reading only: no file changed and no run was recorded, so no model was called.
  assert.deepEqual(tree(dir), before);
});

test("ONT-01: files and words touch the model through cited code, pointers and names; the same question gives the same answer", async () => {
  const { dir, ask } = await documented();
  const touched = (r: ContextReport): unknown => r.domain && { concepts: r.domain.concepts.map((c) => `${c.slug}:${c.touchedBy.join("+")}`), actors: r.domain.actors.map((a) => a.slug), transitions: r.domain.transitions.map((t) => `${t.slug}:${t.touchedBy.join("+")}`), invariants: r.domain.invariants!.map((i) => i.address) };

  // A file no document covers still touches the concept that cites it, and brings the rule that concept points to.
  const ids = await ask("lib/ids.ts");
  assert.deepEqual(touched(ids), { concepts: ["local_id:path"], actors: [], transitions: [], invariants: ["keeper.format#DOC-03"] });
  assert.deepEqual([ids.documents, ids.notes], [[], ["no document covers lib/ids.ts"]]);
  assert.deepEqual(touched(await ask("lib")), touched(ids));
  // The code a transition cites brings the transition, its concept, its actor and its rule.
  const confirm = await ask("src/review/confirm.ts");
  assert.deepEqual(touched(confirm), { concepts: ["requirement:rule+transition", "document:rule"], actors: ["person"], transitions: ["confirm:path+rule"], invariants: ["keeper.product#TRUST-02", "keeper.review#REV-01"] });
  assert.deepEqual(confirm.domain!.transitions[0]!.sources, [{ path: "src/review/confirm.ts", lines: [1, 3], quote: "setMarker('confirmed');" }]);
  // Words: a rule that matches, and an entry whose own name matches.
  assert.deepEqual(touched(await ask("evidence")), null);
  assert.deepEqual(touched(await ask("one spec file")), { concepts: ["document:query"], actors: [], transitions: [], invariants: [] });
  assert.deepEqual((await ask("one spec file")).documents, []);
  assert.deepEqual(touched(await ask("LocalId")), { concepts: ["requirement:rule+transition", "local_id:rule+query", "document:rule"], actors: ["agent"], transitions: ["move:rule"], invariants: ["keeper.product#TRUST-02", "keeper.format#DOC-03", "keeper.authoring#MOVE-01"] });
  // The domain document itself is the whole model.
  assert.deepEqual((await ask("specs/keeper/domain.md")).domain!.concepts.map((c) => c.slug), ["requirement", "local_id", "document", "plan"]);
  // Nothing touched: no domain part, and the rules as before.
  const none = await ask("src/nothing/here.ts");
  assert.deepEqual([none.domain, none.documents, none.notes], [null, [], ["no document covers src/nothing/here.ts"]]);

  assert.deepEqual(await ask("src/review/confirm.ts"), confirm);
  const project = await resolveProject(dir);
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const request = { paths: [{ path: "src/review/confirm.ts", tree: false }], text: null, detail: ["code", "rules"] as const };
  assert.deepEqual(selectContext(project, set, evidence, request).domain, selectContext(project, set, evidence, request).domain);
  assert.deepEqual((await loadContext(project, request)).domain, confirm.domain);
});

test("ONT-01: a concept every rule names does not flood the context", async () => {
  const many = Array.from({ length: 60 }, (_, i) => String(i + 1).padStart(2, "0"));
  const dir = repository({
    ...FILES,
    "specs/keeper/bulk.md": behavior("keeper.bulk", "src/bulk/**", many.map((n) => `- [BULK-${n}] Requirement ${n} is checked when a Person saves a Document.`), many.map((n) => `- [BULK-${n}] Saving checks Requirement ${n}.`)),
  });
  const project = await resolveProject(dir);
  assert.equal((await recordDomain(project, MODEL)).ok, true);

  // One file of another feature: the hub concept is there once with the one rule it points to, and none of the sixty rules that name it.
  const one = await loadContext(project, { paths: [{ path: "src/authoring/rules.ts", tree: false }], text: null, detail: ["rules"] });
  assert.deepEqual(one.domain!.concepts.map((c) => c.slug), ["requirement", "local_id"]);
  assert.deepEqual(one.domain!.invariants!.map((r) => r.address), ["keeper.product#TRUST-02", "keeper.format#DOC-03", "keeper.authoring#MOVE-01"]);
  assert.deepEqual(one.documents.map((d) => d.id), ["keeper.authoring"]);
  assert.ok(!JSON.stringify(one).includes("keeper.bulk"));

  // The sixty rules themselves: every entry they name once, in the model's order, and only the rules those entries point to.
  const bulk = await loadContext(project, { paths: [{ path: "src/bulk", tree: true }], text: null, detail: ["rules"] });
  assert.equal(bulk.documents[0]!.rules.length, 60);
  assert.deepEqual([bulk.domain!.concepts.map((c) => c.slug), bulk.domain!.actors.map((a) => a.slug), bulk.domain!.transitions], [["requirement", "document"], ["person"], []]);
  assert.deepEqual(bulk.domain!.invariants!.map((r) => r.address), ["keeper.product#TRUST-02"]);

  // The whole project: every entry something names, once, and the rules those point to, whatever the number of rules.
  const all = await loadContext(project, { paths: [{ path: "", tree: true }], text: null, detail: ["rules"] });
  assert.deepEqual([all.domain!.concepts.length, all.domain!.actors.length, all.domain!.transitions.length], [3, 2, 2]);
  assert.deepEqual(all.domain!.invariants!.map((r) => r.address), ["keeper.product#TRUST-02", "keeper.format#DOC-03", "keeper.review#REV-01", "keeper.authoring#MOVE-01"]);
});

test("ONT-01: a project without a domain model gets its rules as before", async () => {
  const dir = repository(FILES);
  const { code, out } = await run(dir, "context", "src/authoring/rules.ts", "--json");
  const report = JSON.parse(out) as ContextReport;
  assert.deepEqual([code, report.domain, report.documents.map((d) => d.id)], [0, null, ["keeper.authoring"]]);
  assert.doesNotMatch((await run(dir, "context", "src/authoring/rules.ts")).out, /Domain model/);
});

test("NEW-09: a document that covers the files directly in src is not returned for a folder below it", async () => {
  const dir = repository({ ...FILES, "src/main.ts": "export {};\n", "specs/keeper/start.md": behavior("keeper.start", "src/*", ["- [START-01] The program starts."], ["- [START-01] It is started."]) });
  const asked = async (path: string): Promise<string[]> => (JSON.parse((await run(dir, "context", path, "--json")).out) as ContextReport).documents.map((d) => d.id);
  assert.deepEqual(await asked("src/authoring"), ["keeper.authoring"]);
  assert.deepEqual(await asked("src/main.ts"), ["keeper.start"]);
  assert.deepEqual(await asked("src/gone.ts"), ["keeper.start"]);
  assert.ok((await asked("src")).includes("keeper.start"));
});
