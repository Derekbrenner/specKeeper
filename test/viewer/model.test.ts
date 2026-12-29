import assert from "node:assert/strict";
import { test } from "node:test";
import { activeRules, loadSpecSet } from "../../src/documents/index.ts";
import { VIEW_MODEL_VERSION } from "../../src/viewer/model.ts";
import { PROJECT_ROOT, doc, model, project, rule } from "./helpers.ts";

test("the project's own specs: ten documents, product first, grouped by folder", async () => {
  const m = await model({ projectRoot: PROJECT_ROOT, specRoot: "specs" });
  assert.equal(m.modelVersion, VIEW_MODEL_VERSION);
  // The specs are edited while the tool is built, so compare with what the loader reads.
  const set = await loadSpecSet({ projectRoot: PROJECT_ROOT, specRoot: "specs" });
  assert.ok(set.documents.length >= 8);
  assert.equal(m.totals.documents, set.documents.length);
  assert.deepEqual(m.documents.map((d) => d.path), set.documents.map((d) => d.path));
  assert.equal(m.order[0], "keeper.product");
  assert.deepEqual(m.groups.map((g) => g.folder), ["specs", "specs/later"]);
  assert.equal(m.groups[0]!.documents[0], "keeper.product");
  assert.ok(m.groups[1]!.documents.includes("keeper.jobs"));
  assert.equal(m.totals.errors, set.diagnostics.filter((d) => d.severity === "error").length);
  assert.equal(m.totals.notes, set.diagnostics.filter((d) => d.severity === "note").length);
  const active = set.documents.flatMap((d) => activeRules(d)).length;
  assert.equal(m.totals.rules.confirmed + m.totals.rules.observed + m.totals.rules.disputed, active);

  const format = doc(m, "keeper.format");
  assert.equal(format.title, "Portable design records");
  assert.equal(format.kind, "behavior");
  assert.equal(format.status, "draft");
  assert.equal(format.href, "#keeper.format");
  assert.ok(format.counts.confirmed >= 10);
  assert.match(format.intent!.html, /how far to trust each rule/);
  assert.deepEqual(format.sections.map((s) => s.name), ["Rationale"]);
  assert.deepEqual(format.links.map((l) => [l.rel, l.target, l.href]), [["depends_on", "keeper.product", "#keeper.product"]]);
  assert.ok(format.linkedFrom.some((l) => l.rel === "depends_on" && l.href === `#${l.target}`));

  const doc02 = rule(format, "DOC-02");
  assert.equal(doc02.address, "keeper.format#DOC-02");
  assert.equal(doc02.href, "#keeper.format#DOC-02");
  assert.equal(doc02.label, "confirmed");
  assert.equal(doc02.path, "specs/format.md");
  assert.ok(doc02.line > 10);
  assert.match(doc02.html, /<code>\{observed\}<\/code>/, "inline code renders as code");
  assert.equal(doc02.examples.length, 1);
  assert.match(doc02.examples[0]!.html, /<code>- \[LASER-01\] \{observed\}/);
  // Slots for later phases exist and are empty.
  assert.equal(doc02.evidence, null);
  assert.equal(doc02.dispute, null);
  assert.equal(doc02.regression, null);
  assert.equal(m.attention.regressions, null);
  assert.equal(m.attention.worthConfirming, null);
  assert.equal(m.project.lastSyncedCommit, null);

  // The jobs spec has a pipe table and custom sections.
  const jobs = doc(m, "keeper.jobs");
  assert.ok(jobs.preamble && /Deferred to gate 4/.test(jobs.preamble.html));
  assert.ok(jobs.sections.some((s) => /<table>/.test(s.html)));
});

test("addresses in rule text link across documents and give backlinks", async () => {
  const m = await model({ projectRoot: PROJECT_ROOT, specRoot: "specs" });
  const sources = m.documents.flatMap((d) => d.rules).filter((r) => r.mentions.some((x) => x.text === "keeper.document#NEW-04"));
  assert.ok(sources.length > 0, "some rule mentions keeper.document#NEW-04");
  assert.match(sources[0]!.html, /<a class="ref ref-rule" href="#keeper\.document#NEW-04"/);
  const target = rule(doc(m, "keeper.document"), "NEW-04");
  assert.ok(target.mentionedBy.some((b) => b.href === sources[0]!.href));
});

test("fixtures: observed, confirmed, disputed and superseded rules", async () => {
  const location = project({
    "specs/product.md": "---\nschema: 1\nid: game.product\nkind: product\nstatus: draft\ntitle: Game\n---\n\n## Intent\nA game. See combat.disputed#LASER-01 and combat.intended.\n",
    "specs/combat/observed.md": { copy: "fixtures/document/expected.md" },
    "specs/combat/disputed.md": { copy: "fixtures/drift/expected-disputed.md" },
    "specs/combat/intended.md": { copy: "fixtures/drift/expected-intended.md" },
  });
  // The three fixture files share one document ID, so give each its own.
  const { readFileSync, writeFileSync } = await import("node:fs");
  for (const name of ["observed", "disputed", "intended"]) {
    const path = `${location.projectRoot}/specs/combat/${name}.md`;
    writeFileSync(path, readFileSync(path, "utf8").replace("id: combat.weapons", `id: combat.${name}`));
  }
  const m = await model(location);
  assert.equal(m.order[0], "game.product");
  assert.deepEqual(m.groups.map((g) => g.folder), ["specs", "specs/combat"]);

  assert.deepEqual(doc(m, "combat.observed").counts, { confirmed: 0, observed: 3, disputed: 0, superseded: 0, retired: 0, unknown: 0 });

  const disputed = doc(m, "combat.disputed");
  assert.equal(disputed.counts.disputed, 1);
  assert.deepEqual(disputed.paths, ["src/combat/**"]);
  const laser = rule(disputed, "LASER-01");
  assert.equal(laser.label, "disputed");
  assert.equal(laser.address, "combat.disputed#LASER-01");
  assert.equal(laser.examples[0]!.text, "Given a laser hit on tick 42, target health drops by 10 on tick 42.");
  assert.deepEqual(m.attention.disputes, [{ docKey: "combat.disputed", ruleKey: "LASER-01" }]);
  assert.ok(laser.mentionedBy.some((b) => b.text === "game.product · Intent"));

  const intended = doc(m, "combat.intended");
  assert.deepEqual(intended.rules.map((r) => r.id), ["HIT-01", "AUTOCANNON-01", "LASER-02"]);
  assert.equal(intended.history.length, 1);
  const old = intended.history[0]!;
  assert.equal(old.label, "superseded");
  assert.equal(old.section, "history");
  assert.deepEqual(old.supersededBy, { id: "LASER-02", href: "#combat.intended#LASER-02" });
  assert.equal(old.examples.length, 1, "the archived rule keeps its example from History");
  assert.deepEqual(rule(intended, "LASER-02").supersedes, [{ id: "LASER-01", href: "#combat.intended#LASER-01" }]);
  assert.equal(intended.loose.length, 0);
  assert.ok(intended.mentionedBy.some((b) => b.text === "game.product · Intent"));
});

test("broken files still appear, with diagnostics on the file and on the rule", async () => {
  const location = project({
    "specs/good.md": "---\nschema: 1\nid: good\nkind: behavior\nstatus: accepted\ntitle: Good\nlinks:\n  - {rel: depends_on, target: missing.doc}\n---\n\n## Intent\nFine.\n\n## Requirements\n- [A-01] Confirmed, no example.\n- [B-01] {maybe} Odd marker.\n\n## Examples\n- [ZZ-01] Orphan.\n",
    "specs/nofront.md": "# Just notes\n\n## Requirements\n- [N-01] {observed} Still listed.\n",
    "specs/binary.md": new Uint8Array([0x23, 0x20, 0xff, 0xfe, 0x0a]),
    "specs/twin-a.md": "---\nschema: 1\nid: twin\nkind: behavior\nstatus: draft\ntitle: Twin A\n---\n",
    "specs/twin-b.md": "---\nschema: 1\nid: twin\nkind: behavior\nstatus: draft\ntitle: Twin B\n---\n",
  });
  const m = await model(location);
  assert.equal(m.documents.length, 5);

  const good = doc(m, "good");
  assert.equal(good.writable, false, "an unknown marker makes the file read-only");
  assert.equal(good.links[0]!.href, null);
  const a = rule(good, "A-01");
  assert.deepEqual(a.diagnostics.map((d) => [d.severity, d.code, d.line]), [["error", "missing-example", a.line]]);
  assert.equal(rule(good, "B-01").label, "unknown");
  assert.equal(good.counts.unknown, 1);
  assert.equal(good.loose.length, 1);
  assert.equal(good.loose[0]!.id, "ZZ-01");
  assert.ok(good.loose[0]!.diagnostics.some((d) => d.code === "orphan-example"));
  const missing = m.attention.errors.find((d) => d.code === "missing-example")!;
  assert.equal(missing.path, "specs/good.md");
  assert.equal(missing.href, a.href);
  assert.equal(missing.ruleKey, "A-01");

  const nofront = doc(m, "/file/specs/nofront.md");
  assert.equal(nofront.state, "invalid");
  assert.equal(nofront.id, null);
  assert.equal(nofront.href, "#/file/specs/nofront.md");
  assert.equal(nofront.rules[0]!.address, null);
  assert.equal(nofront.rules[0]!.href, "#/file/specs/nofront.md#N-01");
  assert.ok(nofront.errors > 0);

  const binary = doc(m, "/file/specs/binary.md");
  assert.equal(binary.state, "invalid");
  assert.deepEqual(binary.diagnostics.map((d) => d.code), ["invalid-utf8"]);

  // Two files with one ID: neither can be addressed by it.
  assert.equal(doc(m, "/file/specs/twin-a.md").title, "Twin A");
  assert.ok(doc(m, "/file/specs/twin-b.md").diagnostics.some((d) => d.code === "duplicate-document-id"));
  assert.equal(m.totals.errors, m.attention.errors.length);
});

test("a project with no spec root gives an empty model with a note", async () => {
  const m = await model(project({ "README.md": "# nothing\n" }));
  assert.equal(m.documents.length, 0);
  assert.deepEqual(m.attention.notes.map((d) => d.code), ["missing-spec-root"]);
  assert.equal(m.attention.notes[0]!.href, null);
});

test("building the model twice from the same files gives the same JSON", async () => {
  const location = { projectRoot: PROJECT_ROOT, specRoot: "specs" };
  assert.equal(JSON.stringify(await model(location)), JSON.stringify(await model(location)));
});
