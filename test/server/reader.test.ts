import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { API } from "../../src/server/shared/api.ts";
import {
  DocumentListSchema,
  DocumentResponseSchema,
  DomainResponseSchema,
  ProjectSummarySchema,
  SearchResponseSchema,
  SessionSchema,
} from "../../src/server/shared/model.ts";
import type { Domain, RichBlock, RichInline, RichRef } from "../../src/server/shared/model.ts";
import { PROJECT_ROOT, spec } from "../helpers.ts";

/** A copy of this project's spec as it was on 2026-12-29: the live `specs/` changes while the tool is built. */
const OWN_SPEC = join(PROJECT_ROOT, "test", "data", "own-spec");
import { fixture, project, testApp } from "./helpers.ts";

const document = (key: string): string => `${API.document}?key=${encodeURIComponent(key)}`;

test("fixture project: one confirmed and two observed, per document and in total", async () => {
  const { get } = testApp(project({ "specs/combat/weapons.md": fixture("document/expected-confirmed.md") }));
  const { status, body } = await get(API.project);
  assert.equal(status, 200);
  const summary = ProjectSummarySchema.parse(body);
  assert.equal(summary.project.specRoot, "specs");
  assert.equal(summary.totals.documents, 1);
  assert.deepEqual(summary.totals.rules, { confirmed: 1, observed: 2, disputed: 0, superseded: 0, retired: 0, unknown: 0 });
  assert.deepEqual(summary.groups.map((g) => g.folder), ["specs/combat"]);
  const doc = summary.groups[0]!.documents[0]!;
  assert.equal(doc.key, "combat.weapons");
  assert.deepEqual(doc.counts, summary.totals.rules);
  assert.deepEqual(summary.order, ["combat.weapons"]);
  assert.deepEqual(summary.attention.disputes, []);
  // The lists of status: with no evidence recorded, both observed rules are untested and so worth a look.
  assert.deepEqual(summary.attention.worthConfirming?.map((r) => r.address), ["combat.weapons#HIT-01", "combat.weapons#AUTOCANNON-01"]);
  assert.deepEqual([summary.attention.regressions, summary.attention.handEdited], [[], []]);
  assert.equal(summary.reviewMode, "exceptions");
  // Reserved for sync: null means not known yet, not empty.
  assert.equal(summary.uncoveredPaths, null);
  assert.equal(summary.lastSyncedCommit, null);
});

test("UI-19: the overview and each document carry the size by part, with counts, characters and estimated tokens, and the documents add up to the project", async () => {
  const other = "---\nschema: 1\nid: combat.shields\nkind: behavior\nstatus: draft\ntitle: Shields\n---\n\n## Intent\nShields come first.\n\n## Requirements\n- [SHIELD-01] Shields absorb damage before health.\n";
  const { get } = testApp(project({ "specs/combat/weapons.md": fixture("document/expected-confirmed.md"), "specs/combat/shields.md": other }));
  const summary = ProjectSummarySchema.parse((await get(API.project)).body);
  const [shields, weapons] = summary.groups[0]!.documents;
  assert.deepEqual(shields!.size.rules, { count: 1, characters: "Shields absorb damage before health.".length, estimatedTokens: 9 });
  assert.deepEqual(shields!.size.prose, { count: 1, characters: "Shields come first.".length, estimatedTokens: 5 });
  assert.equal(shields!.size.total.characters, other.length);
  assert.equal(weapons!.size.rules.count, 3);
  assert.equal(weapons!.size.examples.count, 3);
  const { size } = summary.totals;
  for (const part of ["rules", "examples", "prose", "decisions"] as const) {
    assert.equal(size[part].count, shields!.size[part].count + weapons!.size[part].count);
    assert.equal(size[part].characters, shields!.size[part].characters + weapons!.size[part].characters);
    assert.equal(size[part].estimatedTokens, Math.round(size[part].characters / 4));
  }
  assert.equal(size.total.characters, shields!.size.total.characters + weapons!.size.total.characters);
  assert.equal(size.rules.characters + size.examples.characters + size.prose.characters + size.decisions.characters + size.rest.characters, size.total.characters);
  // The document's own page has the same figures as its line in the overview.
  const { document: doc } = DocumentResponseSchema.parse((await get(document("combat.shields"))).body);
  assert.deepEqual(doc.size, shields!.size);
});

test("a document carries rules with labels, addresses, examples and source lines; no evidence file, no evidence", async () => {
  const { get } = testApp(project({ "specs/combat/weapons.md": fixture("document/expected-confirmed.md") }));
  const { status, body } = await get(document("combat.weapons"));
  assert.equal(status, 200);
  const { document: doc } = DocumentResponseSchema.parse(body);
  assert.equal(doc.title, "Weapon resolution");
  assert.equal(doc.path, "specs/combat/weapons.md");
  assert.deepEqual(doc.paths, ["src/combat/**"]);
  assert.deepEqual(doc.rules.map((r) => [r.address, r.label, r.marker]), [
    ["combat.weapons#HIT-01", "observed", "observed"],
    ["combat.weapons#LASER-01", "confirmed", null],
    ["combat.weapons#AUTOCANNON-01", "observed", "observed"],
  ]);
  const laser = doc.rules[1]!;
  assert.equal(laser.text, "A laser hit applies its damage on the tick it is fired.");
  assert.equal(laser.path, "specs/combat/weapons.md");
  assert.equal(laser.line, 16);
  assert.deepEqual(laser.examples.map((e) => e.text), ["Given a laser hit on tick 42, target health drops by 10 on tick 42."]);
  assert.equal(laser.evidence, null);
  assert.equal(laser.dispute, null);
  assert.deepEqual(laser.runs, []);
  assert.ok(doc.intent);
  assert.equal((await get(document("no.such"))).status, 404);
  assert.equal((await get(API.document)).status, 400);
});

test("disputed rules come first in needs attention; History shows superseded rules with their examples", async () => {
  const { get } = testApp(
    project({
      "specs/combat/weapons.md": fixture("drift/expected-disputed.md"),
      "specs/combat/intended.md": new TextEncoder().encode(
        new TextDecoder().decode(fixture("drift/expected-intended.md")).replace("id: combat.weapons", "id: combat.intended"),
      ),
      "specs/broken.md": "no front matter here\n\n## Requirements\n- [X-01] A rule in a file that fails to parse.\n",
    }),
  );
  const summary = ProjectSummarySchema.parse((await get(API.project)).body);
  assert.deepEqual(summary.attention.disputes.map((d) => [d.address, d.label, d.path, d.line]), [
    ["combat.weapons#LASER-01", "disputed", "specs/combat/weapons.md", 16],
  ]);
  assert.equal(summary.totals.rules.disputed, 1);
  assert.equal(summary.totals.rules.superseded, 1);
  // The file that fails to parse is still listed, with its diagnostics.
  const broken = summary.groups.flatMap((g) => g.documents).find((d) => d.path === "specs/broken.md");
  assert.ok(broken);
  assert.equal(broken.state, "invalid");
  assert.equal(broken.key, "file:specs/broken.md");
  assert.ok(broken.errors > 0);
  assert.ok(summary.attention.errors.some((e) => e.path === "specs/broken.md" && e.line >= 1 && e.docKey === broken.key));
  const brokenDoc = DocumentResponseSchema.parse((await get(document(broken.key))).body).document;
  assert.ok(brokenDoc.diagnostics.length > 0);

  const { document: intended } = DocumentResponseSchema.parse((await get(document("combat.intended"))).body);
  assert.equal(intended.history.length, 1);
  const old = intended.history[0]!;
  assert.equal(old.label, "superseded");
  assert.equal(old.section, "history");
  assert.deepEqual(old.supersededBy, { id: "LASER-02", ruleKey: "LASER-02" });
  assert.equal(old.examples.length, 1);
  const successor = intended.rules.find((r) => r.id === "LASER-02")!;
  assert.deepEqual(successor.supersedes, [{ id: "LASER-01", ruleKey: old.key }]);
  assert.notEqual(old.key, successor.key);
});

test("a copy of this project's own specs: fourteen documents, product intent first, links and backlinks", async () => {
  const { get } = testApp(OWN_SPEC);
  const summary = ProjectSummarySchema.parse((await get(API.project)).body);
  assert.equal(summary.totals.documents, 14);
  assert.equal(summary.order[0], "keeper.product");
  assert.equal(summary.groups[0]!.folder, "specs");
  assert.equal(summary.groups[0]!.documents[0]!.kind, "product");
  const totals = summary.groups.flatMap((g) => g.documents).reduce((n, d) => n + d.counts.confirmed + d.counts.observed + d.counts.disputed, 0);
  assert.equal(totals, summary.totals.rules.confirmed + summary.totals.rules.observed + summary.totals.rules.disputed);
  assert.ok(summary.totals.rules.confirmed > 50);

  const list = DocumentListSchema.parse((await get(API.documents)).body);
  assert.deepEqual(list.documents.map((d) => d.key), summary.order);
  assert.equal(list.revision, summary.revision);

  const workspace = list.documents.find((d) => d.id === "keeper.workspace")!;
  assert.deepEqual(workspace.links.map((l) => [l.rel, l.target, l.docKey]), [
    ["depends_on", "keeper.review", "keeper.review"],
    ["depends_on", "keeper.apply", "keeper.apply"],
    ["depends_on", "keeper.privacy", "keeper.privacy"],
    ["depends_on", "keeper.requirements", "keeper.requirements"],
  ]);
  const privacy = list.documents.find((d) => d.id === "keeper.privacy")!;
  assert.ok(privacy.linkedFrom.some((l) => l.docKey === "keeper.workspace" && l.rel === "depends_on"));
  assert.ok(workspace.sections.some((s) => s.name === "Rationale"));
  // Every rule says where it is written.
  for (const doc of list.documents) {
    for (const rule of [...doc.rules, ...doc.history]) {
      assert.equal(rule.path, doc.path);
      assert.ok(rule.line >= 1 && rule.endLine >= rule.line);
    }
  }
});

test("addresses in rule text become references, and the target lists the backlink", async () => {
  const { get } = testApp(
    project({
      "specs/a.md": spec({
        id: "one.alpha",
        body: "## Requirements\n- [A-01] See one.beta#B-01 and `one.beta#B-09`, and A-02 here.\n- [A-02] Second.\n",
      }),
      "specs/b.md": spec({ id: "one.beta", body: "## Requirements\n- [B-01] Target.\n\n## Rationale\nBecause one.alpha#A-02 said so.\n" }),
    }),
  );
  const alpha = DocumentResponseSchema.parse((await get(document("one.alpha"))).body).document;
  const inlines = (alpha.rules[0]!.rich[0] as Extract<RichBlock, { t: "p" }>).c;
  const refs = inlines.filter((n): n is Extract<RichInline, { t: "ref" }> => n.t === "ref");
  assert.deepEqual(refs.map((r) => [r.kind, r.docKey, r.ruleKey, r.text]), [
    ["rule", "one.beta", "B-01", "one.beta#B-01"],
    ["rule", "one.alpha", "A-02", "A-02"],
  ]);
  const code = inlines.find((n) => n.t === "code") as Extract<RichInline, { t: "code" }>;
  assert.deepEqual(code.c.map((n) => (n.t === "ref" ? n.kind : n.t)), ["missing-rule"]);
  assert.deepEqual(alpha.rules[0]!.mentions.map((m) => m.text), ["one.beta#B-01", "one.alpha#A-02"]);
  assert.deepEqual(alpha.rules[1]!.mentionedBy.map((m) => m.text), ["one.alpha#A-01", "one.beta · Rationale"]);
  const beta = DocumentResponseSchema.parse((await get(document("one.beta"))).body).document;
  assert.deepEqual(beta.rules[0]!.mentionedBy.map((m) => [m.docKey, m.ruleKey]), [["one.alpha", "A-01"]]);
});

test("search finds rules by text, ID and address, and filters by label", async () => {
  const { get } = testApp(project({ "specs/combat/weapons.md": fixture("drift/expected-disputed.md") }));
  const find = async (query: string) => SearchResponseSchema.parse((await get(`${API.search}?${query}`)).body);

  const byId = await find("q=laser-01");
  assert.deepEqual(byId.hits.map((h) => h.address), ["combat.weapons#LASER-01"]);
  assert.deepEqual(byId.hits[0]!.matched, ["address", "id"]);

  const byAddress = await find(`q=${encodeURIComponent("combat.weapons#AUTOCANNON-01")}`);
  assert.deepEqual(byAddress.hits.map((h) => h.id), ["AUTOCANNON-01"]);

  const byText = await find("q=three+ticks");
  assert.deepEqual(byText.hits.map((h) => h.id), ["AUTOCANNON-01"]);
  assert.deepEqual(byText.terms, ["three", "ticks"]);

  const byExample = await find("q=tick+45");
  assert.deepEqual(byExample.hits.map((h) => [h.id, h.example]), [
    ["AUTOCANNON-01", "Given an autocannon hit on tick 42, target health drops by 4 on tick 45."],
  ]);

  const all = await find("q=damage");
  assert.deepEqual(all.hits.map((h) => h.id), ["HIT-01", "LASER-01", "AUTOCANNON-01"]);
  const observed = await find("q=damage&labels=observed");
  assert.deepEqual(observed.hits.map((h) => h.id), ["HIT-01", "AUTOCANNON-01"]);
  const disputed = await find("labels=disputed");
  assert.deepEqual(disputed.hits.map((h) => h.id), ["LASER-01"]);

  assert.deepEqual((await find("q=")).hits, []);
  assert.deepEqual((await find("q=nothing-like-this")).hits, []);
  assert.equal((await get(`${API.search}?labels=bogus`)).status, 400);
  assert.deepEqual((await find("q=weapon")).documents.map((d) => d.key), ["combat.weapons"]);
});

test("search across this project's specs ranks an exact ID first", async () => {
  const { get } = testApp(OWN_SPEC);
  const res = SearchResponseSchema.parse((await get(`${API.search}?q=UI-07`)).body);
  assert.equal(res.hits[0]!.address, "keeper.workspace#UI-07");
});

test("the session says what is built and what is not", async () => {
  const { get, security } = testApp(project({ "specs/a.md": spec({ body: "## Requirements\n- [A-01] One.\n" }) }));
  const session = SessionSchema.parse((await get(API.session)).body);
  assert.equal(session.csrfToken, security.csrfToken);
  assert.deepEqual(session.capabilities, { reader: true, evidence: true, inbox: true, activity: true, runs: true, startRuns: true, automaticSync: true });
  assert.ok(!JSON.stringify(session).includes(security.secret));
});

test("a project with no specs answers with an empty summary", async () => {
  const { get } = testApp(project({ "README.md": "nothing\n" }));
  const summary = ProjectSummarySchema.parse((await get(API.project)).body);
  assert.equal(summary.totals.documents, 0);
  assert.equal(summary.attention.notes.length, 1);
});

test("UI-18: a document lists its sub-sections in file order, each with its prose as rich text and the rules under it, a rule names its sub-section, and the contents list them under the document", async () => {
  const bombs = readFileSync(join(PROJECT_ROOT, "test", "data", "subsections", "bombs.md"), "utf8");
  // Fuses comes to refer to a rule elsewhere, and a last sub-section has prose and no rule yet.
  const body = bombs
    .replace("A fuse decides when a bomb goes off.", "A fuse decides when a bomb goes off, as BOMB-01 says.")
    .replace("\n## Examples", "\n### Chain reactions\n\nNothing is decided about chains yet.\n\n### Bare\n\n## Examples");
  const { get } = testApp(project({ "specs/combat/bombs.md": body }));
  const { document: doc } = DocumentResponseSchema.parse((await get(document("combat.bombs"))).body);
  const shapes = ["SHAPE-01", "SHAPE-02", "SHAPE-03", "SHAPE-04", "SHAPE-05"];

  // The rules stay one list in file order, and each names the heading it stands under.
  assert.deepEqual(doc.rules.map((r) => [r.key, r.subsection]), [["BOMB-01", null], ...shapes.map((id) => [id, "Blast shapes"]), ["FUSE-01", "Fuses"]]);
  // The sub-sections in file order, with the rules under each; BOMB-01 is in none, so it stands above the first heading.
  assert.deepEqual(doc.subsections.map((s) => [s.name, s.rules, s.ruleKeys]), [
    ["Blast shapes", 5, shapes],
    ["Fuses", 1, ["FUSE-01"]],
    ["Chain reactions", 0, []],
    ["Bare", 0, []],
  ]);
  assert.ok(doc.subsections.every((s, i, all) => i === 0 || s.line > all[i - 1]!.line), "in file order");
  assert.ok(doc.rules[0]!.line < doc.subsections[0]!.line && doc.subsections[0]!.line < doc.rules[1]!.line);

  // The prose is rich text: the two sentences of Blast shapes as one paragraph, a reference in Fuses, and null where there is none.
  const paragraph = (s: (typeof doc.subsections)[number]): RichInline[] => (s.rich![0] as Extract<RichBlock, { t: "p" }>).c;
  const [blast, fuses, chains, bare] = doc.subsections;
  assert.deepEqual(blast!.rich, [{ t: "p", c: [{ t: "text", v: "Every shape starts at the bomb's tile and stops at the first wall. No shape reaches\nfurther than the bomb's range." }] }]);
  assert.deepEqual(paragraph(fuses!).filter((n) => n.t === "ref").map((n) => (n.t === "ref" ? [n.kind, n.ruleKey] : null)), [["rule", "BOMB-01"]]);
  assert.deepEqual(doc.rules[0]!.mentionedBy.map((m) => m.text), ["combat.bombs · Fuses"]);
  assert.equal((paragraph(chains!)[0] as { v: string }).v, "Nothing is decided about chains yet.");
  assert.equal(bare!.rich, null);

  // The project's contents carry the same headings under the document, without the prose.
  const summary = ProjectSummarySchema.parse((await get(API.project)).body);
  assert.deepEqual(summary.groups[0]!.documents[0]!.subsections, doc.subsections.map(({ name, line, rules }) => ({ name, line, rules })));

  // A document without sub-sections has none, and its rules name none.
  const flat = testApp(project({ "specs/combat/weapons.md": fixture("document/expected-confirmed.md") }));
  const { document: weapons } = DocumentResponseSchema.parse((await flat.get(document("combat.weapons"))).body);
  assert.deepEqual([weapons.subsections, weapons.rules.map((r) => r.subsection)], [[], [null, null, null]]);
});

// ---------------------------------------------------------------------------
// The domain model in the reader (ONT-01 to ONT-03)

const front = (id: string, kind: string, title: string): string => `---\nschema: 1\nid: ${id}\nkind: ${kind}\nstatus: draft\ntitle: ${title}\n---\n\n`;

/** A small specification with a domain model: `Requirement` and `LocalId`, two actors and four transitions, one of them with a disputed rule. */
const WORLD_FILES: Record<string, string> = {
  "specs/product.md": `${front("keeper.product", "product", "Product")}## Intent\nKeep the spec true.\n\n## Requirements\n- [TRUST-01] Every rule carries exactly one trust label.\n`,
  "specs/format.md": `${front("keeper.format", "behavior", "Format")}## Requirements\n- [DOC-03] Local IDs are never reused within a document.\n- [DOC-04] A file is Markdown with <b onclick="x()">front matter</b>.\n\n## Examples\n- [DOC-03] After DOC-07 is retired, the next rule is DOC-08.\n`,
  "specs/document.md": `${front("keeper.document", "behavior", "Documents")}## Requirements\n- [MOVE-01] Moving a Requirement to another document keeps its text, and an agent may do it.\n- [MOVE-02] The keeper.format#DOC-03 rule holds after a move; \`Requirement\` in code is not a mention.\n`,
  "specs/review.md": `${front("keeper.review", "behavior", "Review")}## Requirements\n- [REV-01] Confirming removes the observed marker.\n`,
  "specs/git.md": `${front("keeper.git", "behavior", "Git")}## Requirements\n- [GIT-01] {disputed} A contradicted rule is marked disputed.\n`,
  "specs/domain.md": [
    front("keeper.domain", "domain", "Domain model").trimEnd(),
    "",
    "## Intent",
    "The words of this specification.",
    "",
    "## Model",
    "",
    "```yaml",
    "concepts:",
    "  requirement:",
    "    kind: entity",
    "    name: Requirement",
    "    aliases: [spec rule]",
    "    identity: Its address, the document ID and the local ID.",
    "    state:",
    "      label: [observed, confirmed, disputed]",
    "    derived:",
    "      status: [unimplemented, implemented, test-named]",
    "    relations:",
    "      id: { to: local-id }",
    "    invariants:",
    "      - keeper.product#TRUST-01",
    "    summary: One statement of what the product does.",
    "  local-id:",
    "    kind: value",
    "    name: LocalId",
    "    invariants:",
    "      - keeper.format#DOC-03",
    "    summary: The ID of a rule within its document.",
    "actors:",
    "  developer:",
    "    name: Developer",
    "  agent:",
    "    aliases: [an agent]",
    "transitions:",
    "  confirm:",
    "    concept: requirement",
    "    axis: label",
    "    from: observed",
    "    to: confirmed",
    "    actors: [developer]",
    "    rules: [keeper.review#REV-01]",
    "  dispute:",
    "    concept: requirement",
    "    axis: label",
    "    from: confirmed",
    "    to: disputed",
    "    actors: [agent]",
    "    rules: [keeper.git#GIT-01]",
    "  create:",
    "    concept: requirement",
    "    axis: label",
    "    to: observed",
    "    actors: [agent, developer]",
    "    touches: [local-id]",
    "  retire:",
    "    concept: requirement",
    "    summary: The rule leaves the document.",
    "```",
    "",
    "## Requirements",
    "",
  ].join("\n"),
};

const worldOf = async (get: (route: string) => Promise<{ status: number; body: unknown }>): Promise<Domain> => {
  const { status, body } = await get(API.domain);
  assert.equal(status, 200, JSON.stringify(body));
  return DomainResponseSchema.parse(body).domain;
};

const refsIn = (blocks: readonly RichBlock[]): RichRef[] => {
  const out: RichRef[] = [];
  const inline = (n: RichInline): void => {
    if (n.t === "ref") out.push(n);
    else if ("c" in n) (n.c as RichInline[]).forEach(inline);
  };
  for (const b of blocks) if (b.t === "p" || b.t === "heading") b.c.forEach(inline);
  return out;
};

test("ONT-01: World shows Requirement with stored label and derived status, its identity, relations and cited code, the invariant rules from keeper.product and keeper.format, and the actor-by-transition matrix from keeper.domain", async () => {
  const evidence = { schema: 1, document: "keeper.domain", rules: {}, domain: { concepts: { requirement: { commit: "unknown", time: null, sources: [{ path: "src/rule.ts", lines: [2, 3], quote: "export interface Requirement {" }] } }, transitions: {} } };
  const { get } = testApp(project({ ...WORLD_FILES, "src/rule.ts": "// The rule.\nexport interface Requirement {\n  label: string;\n}\n", ".speckeeper/evidence/keeper.domain.json": `${JSON.stringify(evidence, null, 2)}\n` }));
  const world = await worldOf(get);
  assert.deepEqual(world.document, { docKey: "keeper.domain", id: "keeper.domain", title: "Domain model", path: "specs/domain.md" });
  assert.equal(world.readable, true);
  assert.deepEqual(world.concepts.map((c) => [c.name, c.kind]), [["Requirement", "entity"], ["LocalId", "value"]]);

  const requirement = world.concepts[0]!;
  assert.deepEqual(requirement.state, [{ name: "label", values: ["observed", "confirmed", "disputed"] }], "stored");
  assert.deepEqual(requirement.derived, [{ name: "status", values: ["unimplemented", "implemented", "test-named"] }], "derived");
  assert.equal(requirement.identity, "Its address, the document ID and the local ID.");
  assert.deepEqual(requirement.relations, [{ name: "id", to: { slug: "local-id", name: "LocalId" }, cardinality: "one", summary: null }]);
  assert.deepEqual(world.concepts[1]!.relatedFrom, [{ slug: "requirement", name: "Requirement", relation: "id" }]);
  // The cited code, compared with the file as it is and with its lines to show.
  assert.deepEqual(requirement.sources.map((s) => [s.path, s.startLine, s.endLine, s.state, s.excerpt?.lines, s.excerpt?.quoteLines]), [
    ["src/rule.ts", 2, 3, "found", ["export interface Requirement {", "  label: string;"], [2]],
  ]);
  assert.equal(requirement.stale, false);

  // The invariant rules the concepts name, each as it stands in the document that owns it.
  assert.deepEqual(world.invariants.map((i) => [i.address, i.state, i.concepts.map((c) => c.name)]), [
    ["keeper.product#TRUST-01", "in-force", ["Requirement"]],
    ["keeper.format#DOC-03", "in-force", ["LocalId"]],
  ]);
  assert.deepEqual(world.invariants.map((i) => [world.rules[i.inForce!]!.docKey, world.rules[i.inForce!]!.text]), [
    ["keeper.product", "Every rule carries exactly one trust label."],
    ["keeper.format", "Local IDs are never reused within a document."],
  ]);

  // The matrix is the transitions' `actors`, cell for cell, in the model's order.
  assert.deepEqual(world.actors.map((a) => [a.slug, a.name]), [["developer", "Developer"], ["agent", "agent"]]);
  assert.deepEqual(world.matrix, {
    actors: ["developer", "agent"],
    transitions: ["confirm", "dispute", "create", "retire"],
    cells: [[true, false], [false, true], [true, true], [false, false]],
  });
  assert.deepEqual(world.actors.map((a) => a.transitions), [["confirm", "create"], ["dispute", "create"]]);

  // The navigation has the entries; the overview's other figures are as before.
  const summary = ProjectSummarySchema.parse((await get(API.project)).body);
  assert.deepEqual(summary.domain, {
    docKey: "keeper.domain",
    readable: true,
    entries: [
      { type: "concept", slug: "requirement", name: "Requirement" },
      { type: "concept", slug: "local-id", name: "LocalId" },
      { type: "actor", slug: "developer", name: "Developer" },
      { type: "actor", slug: "agent", name: "agent" },
    ],
    transitions: 4,
  });
});

test("ONT-02: opening Requirement gives its definition, aliases and citations, draws observed -> confirmed -> disputed from the model's transitions with the disputed one marked, and groups its rules into Invariants, Transitions and Mentioning Rules", async () => {
  const { get } = testApp(project(WORLD_FILES));
  const world = await worldOf(get);
  const requirement = world.concepts.find((c) => c.slug === "requirement")!;
  assert.equal(requirement.summary, "One statement of what the product does.");
  assert.deepEqual(requirement.aliases, ["spec rule"]);
  assert.deepEqual(requirement.sources, [], "no evidence file, no citation");

  // The strip: the axis's states in file order, and one arrow for each transition with a from and a to.
  assert.deepEqual(requirement.lifecycles, [
    {
      axis: "label",
      states: [{ value: "observed", initial: true }, { value: "confirmed", initial: false }, { value: "disputed", initial: false }],
      arrows: [
        { transition: "confirm", from: "observed", to: "confirmed", disputed: false },
        // keeper.git#GIT-01, which governs it, is disputed.
        { transition: "dispute", from: "confirmed", to: "disputed", disputed: true },
      ],
    },
  ]);
  assert.deepEqual(world.transitions.map((t) => [t.slug, t.drawn, t.disputed]), [["confirm", true, false], ["dispute", true, true], ["create", false, false], ["retire", false, false]]);
  // A transition without a from, or without an axis, is listed and never drawn.
  assert.deepEqual([requirement.transitions, requirement.listed], [["confirm", "dispute", "create", "retire"], ["create", "retire"]]);
  assert.deepEqual(world.concepts.find((c) => c.slug === "local-id")!.touchedBy, ["create"]);

  // Its rules, in their owning documents: invariants, then the rules of its transitions, then the others that mention it.
  assert.deepEqual(requirement.invariants, [{ address: "keeper.product#TRUST-01", state: "in-force", inForce: "keeper.product#TRUST-01" }]);
  assert.deepEqual(requirement.transitionRules, ["keeper.review#REV-01", "keeper.git#GIT-01"]);
  assert.deepEqual(requirement.mentionedIn, ["keeper.document#MOVE-01"]);
  for (const address of [...requirement.transitionRules, ...requirement.mentionedIn, "keeper.product#TRUST-01"]) {
    const ref = world.rules[address]!;
    assert.equal(ref.address, address);
    assert.equal(ref.docKey, address.split("#")[0], "the rule stays in the document that owns it");
  }
  assert.equal(world.rules["keeper.git#GIT-01"]!.label, "disputed");
  // An actor has a page of the same kind: what it can cause, and the rules that name it.
  const agent = world.actors.find((a) => a.slug === "agent")!;
  assert.deepEqual([agent.transitions, agent.transitionRules, agent.mentionedIn], [["dispute", "create"], ["keeper.git#GIT-01"], ["keeper.document#MOVE-01"]]);
});

test("ONT-03: Requirement inside MOVE-01 is a link to its concept page, DOC-03 carries the Invariant badge from LocalId, REV-01 a Transition badge, and nothing a spec says becomes markup", async () => {
  const { get } = testApp(project(WORLD_FILES));
  const { document: doc } = DocumentResponseSchema.parse((await get(document("keeper.document"))).body);
  const move = doc.rules.find((r) => r.id === "MOVE-01")!;
  assert.deepEqual(refsIn(move.rich), [
    { t: "ref", kind: "concept", docKey: "keeper.domain", ruleKey: null, slug: "requirement", text: "Requirement", title: "Concept: Requirement" },
    { t: "ref", kind: "actor", docKey: "keeper.domain", ruleKey: null, slug: "agent", text: "an agent", title: "Actor: agent" },
  ]);
  assert.deepEqual(move.domain, {
    invariantOf: [],
    transitionOf: [],
    mentions: [{ type: "concept", slug: "requirement", name: "Requirement" }, { type: "actor", slug: "agent", name: "agent" }],
  });
  // An address stays a rule reference, and a name inside inline code is not a mention.
  const second = doc.rules.find((r) => r.id === "MOVE-02")!;
  assert.deepEqual(refsIn(second.rich).map((r) => [r.kind, r.text]), [["rule", "keeper.format#DOC-03"]]);
  assert.deepEqual(second.domain!.mentions, []);

  const { document: format } = DocumentResponseSchema.parse((await get(document("keeper.format"))).body);
  const doc03 = format.rules.find((r) => r.id === "DOC-03")!;
  assert.deepEqual(doc03.domain!.invariantOf, [{ type: "concept", slug: "local-id", name: "LocalId" }]);
  assert.deepEqual(doc03.domain!.transitionOf, []);
  const { document: review } = DocumentResponseSchema.parse((await get(document("keeper.review"))).body);
  assert.deepEqual(review.rules[0]!.domain!.transitionOf, [{ slug: "confirm", concept: { type: "concept", slug: "requirement", name: "Requirement" } }]);

  // PRV-05: markup in a rule is still inert text beside the mentions; the wire holds no HTML node at all.
  const raw = JSON.stringify(format.rules.find((r) => r.id === "DOC-04")!.rich);
  assert.match(raw, /"t":"raw","v":"<b onclick=\\"x\(\)\\">"/);
  const kinds = new Set<string>();
  JSON.stringify([format, doc], (key, value) => {
    if (key === "t" && typeof value === "string") kinds.add(value);
    return value as unknown;
  });
  for (const kind of kinds) assert.ok(["p", "heading", "pre", "quote", "list", "table", "hr", "text", "ref", "code", "em", "strong", "del", "link", "dead", "raw", "break"].includes(kind), kind);
});

test("ONT-01: a project with no domain model has an empty World that says so, and its documents and rules are as before", async () => {
  const { get } = testApp(project({ "specs/combat/weapons.md": fixture("document/expected-confirmed.md") }));
  const world = await worldOf(get);
  assert.equal(world.document, null);
  assert.deepEqual([world.concepts, world.actors, world.transitions, world.invariants, world.rules], [[], [], [], [], {}]);
  assert.deepEqual(world.matrix, { actors: [], transitions: [], cells: [] });
  assert.match(world.notes[0]!, /no document of kind domain/);
  const summary = ProjectSummarySchema.parse((await get(API.project)).body);
  assert.deepEqual(summary.domain, { docKey: null, readable: true, entries: [], transitions: 0 });
  const { document: doc } = DocumentResponseSchema.parse((await get(document("combat.weapons"))).body);
  assert.deepEqual(doc.rules.map((r) => r.domain), [null, null, null]);
  assert.deepEqual(refsIn(doc.rules.flatMap((r) => r.rich)), []);

  // A model that cannot be read draws nothing either, and says what is wrong and where.
  const broken = testApp(project({ ...WORLD_FILES, "specs/domain.md": WORLD_FILES["specs/domain.md"]!.replace("kind: entity", "kind: thing") }));
  const unread = await worldOf(broken.get);
  assert.deepEqual([unread.document?.docKey, unread.readable, unread.concepts], ["keeper.domain", false, []]);
  assert.deepEqual(unread.diagnostics.map((d) => [d.code, d.path]), [["invalid-model", "specs/domain.md"]]);
  const move = DocumentResponseSchema.parse((await broken.get(document("keeper.document"))).body).document.rules[0]!;
  assert.deepEqual([move.domain, refsIn(move.rich)], [null, []]);
});
