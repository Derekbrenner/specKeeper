/**
 * The domain model (ONT-01 to ONT-03): the `Model` YAML of the one document
 * of kind `domain`, its validation at the line and column in the Markdown
 * file, and the names of concepts and actors found in rule text.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkReport } from "../src/cli/check.ts";
import { aliasDrift, buildSpecSet, buildVocabulary, findMentions, isFormOf, loadSpecSet, resolveName, unreachableStates } from "../src/documents/index.ts";
import type { Diagnostic, DomainModel, Located, SpecDocument, Vocabulary } from "../src/documents/index.ts";
import { EvidenceFileSchema } from "../src/evidence/schema.ts";
import { errors, notes, parse, slice, spec } from "./helpers.ts";

const head = (id: string, kind: string): string => ["---", "schema: 1", `id: ${id}`, `kind: ${kind}`, "status: draft", "title: Vocabulary", "---", ""].join("\n");

/** A domain document at specs/domain.md whose Model block holds the given YAML. The YAML starts on line 15. */
const domainText = (yaml: string, rules = ""): string =>
  [head("app.domain", "domain"), "## Intent", "The words the rules use.", "", "## Model", "", "```yaml", yaml.replace(/\n$/, ""), "```", "", "## Requirements", rules, ""].join("\n");
const domain = (yaml: string, rules = ""): SpecDocument => parse(domainText(yaml, rules), "specs/domain.md");

const feature = (rules: string, id = "keeper.product"): SpecDocument => parse(spec({ id, body: `## Requirements\n${rules}\n` }), `specs/${id}.md`);
const TRUST = feature("- [TRUST-01] {superseded TRUST-02} A rule is trusted when a person wrote it.\n- [TRUST-02] {observed} A rule is confirmed only by a person.");

/** The example of ONT-01, as it would stand in the file. */
const EXAMPLE = [
  "concepts:",
  "  requirement:",
  "    kind: entity",
  "    aliases: [rule]",
  "    state: {label: [observed, confirmed, disputed]}",
  "    derived: {status: [unimplemented, implemented, test-named, stale]}",
  "    invariants: [keeper.product#TRUST-02]",
].join("\n");

/** A fuller model: a value concept with a name, actors, relations and transitions. */
const FULL = [
  "concepts:",
  "  requirement:",
  "    kind: entity",
  "    name: Requirement",
  "    aliases: [rule]",
  "    identity: the document ID and the local ID",
  "    state:",
  "      label: [observed, confirmed, disputed]",
  "    derived:",
  "      status: [unimplemented, implemented, test-named, stale]",
  "    relations:",
  "      document: {to: document}",
  "      labels: {to: trust-label, cardinality: many, summary: every label it has had}",
  "    invariants:",
  "      - keeper.product#TRUST-02",
  "    summary: One rule of a specification.",
  "  document:",
  "    kind: entity",
  "  trust-label:",
  "    kind: value",
  "    name: TrustLabel",
  "    aliases: [marker, trust label]",
  "actors:",
  "  person:",
  "  agent:",
  "    name: Coding agent",
  "    aliases: [assistant]",
  "    summary: A program that writes on a person's behalf.",
  "transitions:",
  "  confirm:",
  "    concept: requirement",
  "    axis: label",
  "    from: observed",
  "    to: confirmed",
  "    actors: [person]",
  "    touches: [document]",
  "    rules: [keeper.product#TRUST-02]",
  "    check: confirmRule",
  "  dispute:",
  "    concept: requirement",
  "    axis: label",
  "    from: [observed, confirmed]",
  "    to: disputed",
  "    actors: [agent]",
].join("\n");

const at = (d: Diagnostic): [string, number, number] => [d.code, d.line, d.column];
const sliced = (doc: SpecDocument, where: Located): string => slice(doc, where.span);
const vocabularyOf = (yaml: string): Vocabulary => buildVocabulary(domain(yaml).model as DomainModel);
const found = (text: string, vocabulary: Vocabulary): string[] => findMentions(text, vocabulary).mentions.map((m) => `${m.text}>${m.entry.slug}`);

// --- ONT-01 -----------------------------------------------------------------

test("ONT-01: the fenced yaml block under Model defines typed concepts, actors and transitions, each at its place in the Markdown file", () => {
  // The rule's own example: `requirement` with kind, aliases, state, derived and invariants.
  const example = domain(EXAMPLE);
  assert.deepEqual(example.diagnostics.filter((d) => d.code !== "unreachable-state"), []);
  const requirement = example.model!.concepts[0]!;
  assert.deepEqual(
    { slug: requirement.slug, kind: requirement.kind, name: requirement.name, aliases: requirement.aliases.map((a) => a.value) },
    { slug: "requirement", kind: "entity", name: "requirement", aliases: ["rule"] },
  );
  assert.deepEqual(requirement.state.map((a) => [a.name, a.values.map((v) => v.value)]), [["label", ["observed", "confirmed", "disputed"]]]);
  assert.deepEqual(requirement.derived.map((a) => [a.name, a.values.map((v) => v.value)]), [["status", ["unimplemented", "implemented", "test-named", "stale"]]]);
  assert.deepEqual(requirement.invariants.map((r) => r.value), ["keeper.product#TRUST-02"]);
  assert.equal(example.meta?.kind, "domain");

  const doc = domain(FULL);
  assert.deepEqual(errors(doc.diagnostics), []);
  const model = doc.model!;
  assert.deepEqual(model.concepts.map((c) => [c.slug, c.kind, c.name]), [
    ["requirement", "entity", "Requirement"],
    ["document", "entity", "document"],
    ["trust-label", "value", "TrustLabel"],
  ]);
  const [req] = model.concepts;
  assert.equal(req!.identity, "the document ID and the local ID");
  assert.equal(req!.summary, "One rule of a specification.");
  assert.deepEqual(req!.relations.map((r) => [r.name, r.to.value, r.cardinality, r.summary]), [
    ["document", "document", "one", null],
    ["labels", "trust-label", "many", "every label it has had"],
  ]);
  assert.deepEqual(model.actors.map((a) => [a.slug, a.name, a.aliases.map((x) => x.value), a.summary]), [
    ["person", "person", [], null],
    ["agent", "Coding agent", ["assistant"], "A program that writes on a person's behalf."],
  ]);
  assert.deepEqual(
    model.transitions.map((t) => [t.slug, t.concept.value, t.axis?.value, t.from.map((f) => f.value), t.to?.value, t.actors.map((a) => a.value), t.touches.map((c) => c.value), t.rules.map((r) => r.value), t.check]),
    [
      ["confirm", "requirement", "label", ["observed"], "confirmed", ["person"], ["document"], ["keeper.product#TRUST-02"], "confirmRule"],
      ["dispute", "requirement", "label", ["observed", "confirmed"], "disputed", ["agent"], [], [], null],
    ],
  );

  // Every position is a position in the Markdown file: the span slices back to the words.
  assert.equal(sliced(doc, req!), "requirement");
  assert.deepEqual([req!.line, req!.column], [16, 3]);
  assert.equal(sliced(doc, req!.declaredName!), "Requirement");
  assert.equal(sliced(doc, req!.aliases[0]!), "rule");
  assert.equal(sliced(doc, req!.state[0]!), "label");
  assert.equal(sliced(doc, req!.state[0]!.values[2]!), "disputed");
  assert.deepEqual([req!.state[0]!.values[2]!.line, req!.state[0]!.values[2]!.column], [22, 36]);
  assert.equal(sliced(doc, req!.invariants[0]!), "keeper.product#TRUST-02");
  assert.equal(sliced(doc, req!.relations[1]!.to), "trust-label");
  const dispute = model.transitions[1]!;
  assert.equal(sliced(doc, dispute), "dispute");
  assert.equal(sliced(doc, dispute.from[1]!), "confirmed");
  assert.equal(sliced(doc, dispute.to!), "disputed");
  assert.match(slice(doc, dispute.entrySpan), /^dispute:\n {4}concept: requirement[\s\S]*actors: \[agent\]$/);
  assert.match(slice(doc, model.actors[1]!.entrySpan), /^agent:[\s\S]*behalf\.$/);

  // The block itself: the YAML between the fences, and the fenced lines whole.
  assert.equal(slice(doc, doc.modelBlock!.yamlSpan), `${FULL}\n`);
  assert.equal(doc.modelBlock!.yaml, `${FULL}\n`);
  assert.equal(slice(doc, doc.modelBlock!.span), `\`\`\`yaml\n${FULL}\n\`\`\`\n`);
  assert.equal(doc.modelBlock!.line, 14);
});

test("ONT-01: a project has at most one document of kind domain", () => {
  const first = domain(EXAMPLE);
  const second = parse(`${head("billing.domain", "domain")}## Model\n\n\`\`\`yaml\nconcepts:\n  invoice: {kind: entity}\n\`\`\`\n`, "specs/billing/domain.md");
  const set = buildSpecSet([first, second, TRUST]);
  const twice = set.diagnostics.filter((d) => d.code === "duplicate-domain-document");
  assert.deepEqual(twice.map((d) => [d.path, d.severity, d.line]), [
    ["specs/billing/domain.md", "error", 4],
    ["specs/domain.md", "error", 4],
  ]);
  assert.match(twice[0]!.message, /at most one document of kind domain; 2 files are: specs\/billing\/domain\.md, specs\/domain\.md/);
  // With two, neither is the vocabulary.
  assert.equal(set.domain, null);

  const one = buildSpecSet([first, TRUST]);
  assert.deepEqual(errors(one.diagnostics), []);
  assert.equal(one.domain?.document, first);
  assert.equal(one.domain?.model, first.model);
  assert.equal(resolveName(one.domain!.vocabulary, "RULE")?.entry.slug, "requirement");
  assert.equal(buildSpecSet([TRUST]).domain, null);
});

test("ONT-01: a domain document without a Model is noted and has none; a second block is an error; a Model section of another kind is prose", () => {
  const none = parse(`${head("app.domain", "domain")}## Intent\nWords.\n`, "specs/domain.md");
  assert.deepEqual(none.diagnostics.map((d) => [d.severity, d.code]), [["note", "missing-model"]]);
  assert.equal(none.model, null);
  assert.equal(none.modelBlock, null);

  const empty = parse(`${head("app.domain", "domain")}## Model\n\nTo be written.\n\n\`\`\`json\n{}\n\`\`\`\n`, "specs/domain.md");
  assert.deepEqual(empty.diagnostics.map(at), [["missing-model", 8, 1]]);

  // An empty block is a model with nothing in it yet.
  const blank = parse(`${head("app.domain", "domain")}## Model\n\n\`\`\`yaml\n\`\`\`\n`, "specs/domain.md");
  assert.deepEqual(blank.diagnostics, []);
  assert.deepEqual(blank.model, { concepts: [], actors: [], transitions: [] });
  assert.equal(slice(blank, blank.modelBlock!.yamlSpan), "");

  const two = parse(`${head("app.domain", "domain")}## Model\n\n\`\`\`yaml\nactors: {person: }\n\`\`\`\n\n\`\`\`yml\nactors: {agent: }\n\`\`\`\n\n## Model\n`, "specs/domain.md");
  assert.deepEqual(two.diagnostics.map(at), [
    ["duplicate-model", 14, 1],
    ["duplicate-model", 18, 1],
  ]);
  assert.deepEqual(two.model!.actors.map((a) => a.slug), ["person"]);
  assert.equal(two.writable, true);

  // Only a domain document has a model. Elsewhere `## Model` is a section like any other.
  const other = parse(spec({ body: `## Model\n\n\`\`\`yaml\nconcepts: 3\n\`\`\`\n` }));
  assert.deepEqual(other.diagnostics, []);
  assert.equal(other.model, null);
  assert.equal(other.modelBlock, null);
});

// --- ONT-03: the YAML ---------------------------------------------------------

test("ONT-03: YAML that does not parse or has the wrong shape is reported at its line and column in the Markdown file, and gives no model", () => {
  const broken = domain("concepts:\n  requirement: [kind: entity\n");
  assert.equal(broken.model, null);
  assert.ok(broken.modelBlock);
  assert.deepEqual([...new Set(errors(broken.diagnostics).map((d) => d.code))], ["invalid-model"]);
  assert.ok(errors(broken.diagnostics).every((d) => d.line >= 15 && d.line <= 17));
  // The rules of the document are still read, and it can still be edited.
  assert.equal(broken.writable, true);

  const shaped = domain(
    [
      "concepts:",
      "  requirement:",
      "    kind: entity",
      "    alias: [rule]",
      "    sources: [src/a.ts]",
      "  Label:",
      "    kind: value",
      "  status:",
      "    name: Status",
      "  flag:",
      "    kind: toggle",
      "    state: {on: []}",
      "actors:",
      "  person: {name: '[[Person]]'}",
      "transitions:",
      "  confirm: {concept: requirement, rules: [TRUST-02], from: {a: b}}",
      "events: []",
    ].join("\n"),
  );
  assert.equal(shaped.model, null);
  assert.deepEqual(
    errors(shaped.diagnostics).map((d) => [d.line, d.column, d.message]),
    [
      [18, 5, "Model: concepts.requirement: unknown field `alias`"],
      [19, 5, "Model: concepts.requirement: unknown field `sources`; code sources are kept in the evidence file, not in the model"],
      [20, 3, "Model: concepts.Label: this key must match ^[a-z][a-z0-9_-]*$"],
      [23, 5, "Model: concepts.status: missing required field `kind`"],
      [25, 11, "Model: concepts.flag.kind: must be one of entity, value"],
      [26, 17, "Model: concepts.flag.state.on: must name at least one value"],
      [28, 18, "Model: actors.person.name: must be one nonblank line without brackets or backticks"],
      [30, 43, "Model: transitions.confirm.rules.0: must be a rule address such as combat.weapons#LASER-01"],
      [30, 60, "Model: transitions.confirm.from: must be a state value or a list of them"],
      [31, 1, "Model: unknown field `events`"],
    ],
  );
  assert.ok(shaped.diagnostics.every((d) => d.path === "specs/domain.md" && !d.blocksWrites));

  assert.deepEqual(domain("- concepts\n").diagnostics.map((d) => [d.code, d.line, d.message]), [
    ["invalid-model", 14, "Model: must be a YAML mapping with concepts, actors and transitions"],
  ]);
});

test("ONT-03: positions are exact after non-ASCII text, with CRLF line endings and in an indented block", () => {
  const text = `${head("app.domain", "domain")}## Intent\nDie Wörter der Regeln — 規則.\n\n## Model\n\n  \`\`\`yaml\n  concepts:\n    größe: {kind: value}\n    size:\n      kind: value\n      aliases: [Größe, ampleur]\n  transitions:\n    grow: {concept: size, to: large}\n  \`\`\`\n`.replace(/\n/g, "\r\n");
  const doc = parse(text, "specs/domain.md");
  assert.deepEqual(doc.diagnostics.map(at), [
    ["invalid-model", 15, 5],
  ]);
  const fixed = parse(text.replace("größe: {kind: value}", "extent: {kind: value}"), "specs/domain.md");
  assert.deepEqual(fixed.diagnostics.map(at), [["undeclared-state", 20, 31]]);
  const size = fixed.model!.concepts[1]!;
  assert.equal(sliced(fixed, size), "size");
  assert.equal(sliced(fixed, size.aliases[0]!), "Größe");
  assert.equal(sliced(fixed, size.aliases[1]!), "ampleur");
  assert.deepEqual([size.aliases[1]!.line, size.aliases[1]!.column], [18, 24]);
  assert.equal(sliced(fixed, fixed.model!.transitions[0]!.to!), "large");
});

test("ONT-03: slugs, names and aliases are unique across concepts and actors", () => {
  const doc = domain(
    [
      "concepts:",
      "  requirement: {kind: entity, name: Requirement, aliases: [rule, Rule, requirement]}",
      "  document: {kind: entity, name: requirement, aliases: [file]}",
      "  label: {kind: value, aliases: [RULE]}",
      "actors:",
      "  person: {aliases: [File, document]}",
      "  label:",
      "transitions:",
      "  confirm: {concept: requirement}",
    ].join("\n"),
  );
  assert.deepEqual(
    errors(doc.diagnostics).map((d) => [d.code, d.line, d.message]),
    [
      ["duplicate-model-name", 17, 'name "requirement" of concept document is already the slug of concept requirement (line 16)'],
      ["duplicate-model-name", 18, 'alias "RULE" of concept label is already the alias of concept requirement (line 16)'],
      ["duplicate-model-name", 20, 'alias "File" of actor person is already the alias of concept document (line 17)'],
      ["duplicate-model-name", 20, 'alias "document" of actor person is already the slug of concept document (line 17)'],
      ["duplicate-model-name", 21, 'slug "label" of actor label is already the slug of concept label (line 18)'],
    ],
  );
  // The model is still there, and each name stands for the entry that claimed it first.
  const vocabulary = buildVocabulary(doc.model!);
  assert.equal(resolveName(vocabulary, "rule")?.entry.slug, "requirement");
  assert.equal(resolveName(vocabulary, "file")?.entry.slug, "document");

  // The same slug twice in one mapping is a duplicate key of the YAML.
  const twice = domain("concepts:\n  requirement: {kind: entity}\n  requirement: {kind: value}\n");
  assert.deepEqual(twice.diagnostics.map(at), [["duplicate-model-name", 17, 3]]);
  assert.equal(twice.model, null);
});

test("ONT-03: relations and transitions name concepts and actors the model defines, and states the target axis declares", () => {
  const doc = domain(
    [
      "concepts:",
      "  requirement:",
      "    kind: entity",
      "    state: {label: [observed, confirmed, disputed]}",
      "    derived: {status: [implemented, stale]}",
      "    relations: {owner: {to: person}, home: {to: folder}}",
      "actors:",
      "  person:",
      "transitions:",
      "  archive: {concept: requirement, axis: label, from: observed, to: archived, actors: [person, robot], touches: [requirement, person]}",
      "  decay: {concept: requirement, axis: status, to: stale}",
      "  shelve: {concept: requirement, axis: shelf, to: high}",
      "  drift: {concept: requirement, to: disputed}",
      "  idle: {concept: requirement, axis: label}",
      "  lose: {concept: note, axis: label, to: gone}",
      "  create: {concept: requirement, axis: label, to: observed}",
      "  confirm: {concept: requirement, axis: label, from: [observed, disputed], to: confirmed}",
      "  dispute: {concept: requirement, axis: label, from: confirmed, to: disputed}",
    ].join("\n"),
  );
  assert.deepEqual(
    doc.diagnostics.map((d) => [d.code, d.line, d.column, d.message]),
    [
      ["unknown-model-reference", 20, 29, "relation requirement.owner names concept `person`, which the model does not define (it is an actor)"],
      ["unknown-model-reference", 20, 49, "relation requirement.home names concept `folder`, which the model does not define"],
      ["undeclared-state", 24, 68, "transition archive names state `archived`, which axis `label` of concept requirement does not declare (observed, confirmed, disputed)"],
      ["unknown-model-reference", 24, 95, "transition archive names actor `robot`, which the model defines neither as an actor nor as a concept"],
      ["unknown-model-reference", 24, 126, "transition archive names concept `person`, which the model does not define (it is an actor)"],
      ["undeclared-state", 25, 39, "transition decay names axis `status`, which concept requirement derives and does not store"],
      ["undeclared-state", 26, 40, "transition shelve names axis `shelf`, which concept requirement does not declare under `state`"],
      ["undeclared-state", 27, 37, "transition drift gives a state value and no `axis` to find it on"],
      ["invalid-model", 28, 38, "transition idle names axis `label` and neither `from` nor `to`"],
      ["unknown-model-reference", 29, 19, "transition lose names concept `note`, which the model does not define"],
    ],
  );
  assert.ok(doc.diagnostics.every((d) => d.severity === "error"));
  assert.equal(slice(doc, doc.diagnostics[2]!.span!), "archived");
});

test("ONT-03: a stored state no transition reaches is advice on an axis some transition moves along; the first value of an axis is where an instance starts", () => {
  const doc = domain(
    [
      "concepts:",
      "  requirement:",
      "    kind: entity",
      "    state:",
      "      label: [observed, confirmed, disputed]",
      "      place: [requirements, history, archive]",
      "      origin: [written, imported]",
      "    derived: {status: [implemented, stale]}",
      "  document: {kind: entity, state: {label: [draft, final]}}",
      "transitions:",
      "  confirm: {concept: requirement, axis: label, from: observed, to: confirmed}",
      "  leave: {concept: requirement, axis: place, from: requirements}",
    ].join("\n"),
  );
  // No transition names `origin`, nor `label` of document: each classifies, and gets no advice.
  assert.deepEqual(
    doc.diagnostics.map((d) => [d.severity, d.code, d.line, d.column, d.message]),
    [
      ["note", "unreachable-state", 19, 36, "no transition reaches `disputed` on axis `label` of concept requirement"],
      ["note", "unreachable-state", 20, 29, "no transition reaches `history`, `archive` on axis `place` of concept requirement"],
    ],
  );
  assert.deepEqual(unreachableStates(doc.model!).map((u) => [u.concept.slug, u.axis.name, u.values.map((v) => v.value)]), [
    ["requirement", "label", ["disputed"]],
    ["requirement", "place", ["history", "archive"]],
  ]);
  assert.deepEqual(errors(buildSpecSet([doc]).diagnostics), []);
});

test("ONT-03: invariants and rules addresses must name rules in force", () => {
  const doc = domain(
    [
      "concepts:",
      "  requirement:",
      "    kind: entity",
      "    invariants:",
      "      - keeper.product#TRUST-02",
      "      - keeper.product#TRUST-01",
      "      - keeper.product#TRUST-09",
      "      - keeper.nowhere#TRUST-01",
      "      - app.domain#WORD-01",
      "transitions:",
      "  confirm: {concept: requirement, rules: [keeper.product#OLD-01, keeper.product#TRUST-02]}",
    ].join("\n"),
    "- [WORD-01] {observed} Every name is written one way.",
  );
  assert.deepEqual(errors(doc.diagnostics), []);
  const product = feature(
    "- [TRUST-02] {disputed} A rule is confirmed only by a person.\n\n## History\n- [TRUST-01] {superseded TRUST-02} A rule is trusted when a person wrote it.\n- [OLD-01] {retired} Rules are numbered by hand.",
  );
  const set = buildSpecSet([doc, product]);
  assert.deepEqual(
    set.diagnostics.filter((d) => d.code === "unresolved-model-rule" || d.code === "superseded-model-rule").map((d) => [d.severity, d.path, d.line, d.column, d.message]),
    [
      ["note", "specs/domain.md", 20, 9, "invariant of concept requirement points to keeper.product#TRUST-01, which is superseded; keeper.product#TRUST-02 is in force in its place"],
      ["error", "specs/domain.md", 21, 9, "invariant of concept requirement points to keeper.product#TRUST-09, but keeper.product has no rule TRUST-09"],
      ["error", "specs/domain.md", 22, 9, "invariant of concept requirement points to keeper.nowhere#TRUST-01, but no document has the ID keeper.nowhere"],
      ["error", "specs/domain.md", 25, 43, "transition confirm points to keeper.product#OLD-01, which is retired"],
    ],
  );
  // A pointer leaves the rule where it is: its address and its document are untouched.
  assert.deepEqual(product.rules.map((r) => r.id), ["TRUST-02"]);
  assert.deepEqual(doc.rules.map((r) => r.id), ["WORD-01"]);
});

// --- ONT-03: names in rule text ---------------------------------------------

const WORDS = [
  "concepts:",
  "  trust-label: {kind: value, name: TrustLabel, aliases: [marker, trust label]}",
  "  run: {kind: entity, name: Run, aliases: [import run]}",
  "  set: {kind: entity, name: Set}",
  "  bomb: {kind: entity, name: Bomb, aliases: [bomb, bombs]}",
  "  api: {kind: value, name: API}",
  "  requirement: {kind: entity, aliases: [rule_id]}",
  "actors:",
  "  person: {name: Person}",
].join("\n");

test("ONT-03: a canonical name binds in any case and in its regular plural, also at the start of a sentence", () => {
  const v = vocabularyOf(
    [
      "concepts:",
      "  player: {kind: entity, name: Player}",
      "  match: {kind: entity, name: Match}",
      "  box: {kind: entity, name: power box}",
      "  arena: {kind: entity, name: Arena}",
      "  arenas: {kind: entity}",
      "  label: {kind: value, name: TrustLabel}",
      "actors:",
      "  host: {name: Host, aliases: [hosts]}",
    ].join("\n"),
  );
  assert.deepEqual(found("Player one and a player; players, Players, PLAYERS.", v), ["Player>player", "player>player", "players>player", "Players>player", "PLAYERS>player"]);
  assert.deepEqual(found("Matches end. A match is one of many matches.", v), ["Matches>match", "match>match", "matches>match"]);
  // The last word of several, and a name with a capital inside.
  assert.deepEqual(found("Power  boxes beside a power box; trustlabels and TrustLabels", v), ["Power  boxes>box", "power box>box", "trustlabels>label", "TrustLabels>label"]);
  // Whole words outside inline code only, and no other ending.
  assert.deepEqual(found("a multiplayer, a playership, player_2, `player`, a matched pair, a player's turn", v), ["player>player"]);
  // `arenas` is the slug of another concept, so it is not the plural of Arena.
  assert.deepEqual(found("an arena among arenas", v), ["arena>arena"]);
  // The mention says by which term it was found: the name, or the alias written exactly so.
  assert.deepEqual(findMentions("players, hosts and Hosts", v).mentions.map((m) => [m.via, m.term]), [["name", "Player"], ["alias", "hosts"], ["name", "Host"]]);
  // `[[Name]]` takes no plural the model does not declare.
  assert.deepEqual(findMentions("[[players]] [[PLAYER]]", v).unknown.map((u) => u.name), ["players"]);
});

test("ONT-03: an alias of one plain word binds only as the model writes it and never capitalized at the start of a sentence; several words and identifiers bind in any case", () => {
  const v = vocabularyOf(WORDS);

  // A name binds also where it is an everyday word.
  assert.deepEqual(found("Never run a sync while a Run is open. Set it.", v), ["run>run", "Run>run", "Set>set"]);
  // An alias of one word of letters: exactly as declared, and no plural.
  const a = vocabularyOf("concepts:\n  bomb: {kind: entity, name: Bomb, aliases: [Charge, TNT, device]}");
  assert.deepEqual(found("charge it, a Charge, two Charges, a Device and a device", a), ["Charge>bomb", "device>bomb"]);
  // At the start of a sentence every word has a capital, so a capitalized alias does not bind there.
  assert.deepEqual(found("Charge it. Charge it twice: Charge again! (Charge aside) what a Charge does.", a), ["Charge>bomb"]);
  // An acronym is no sentence-initial capital, and binds only in capitals.
  assert.deepEqual(found("TNT beside tnt and one TNT.", a), ["TNT>bomb", "TNT>bomb"]);
  assert.deepEqual(found("A bomb beside two bombs and a Bomb, not a bombshell, and Bombs.", v), ["bomb>bomb", "bombs>bomb", "Bomb>bomb", "Bombs>bomb"]);

  // Several words, or one word with a capital inside, a digit or punctuation: any case, any white space.
  assert.deepEqual(found("Trust label first, then a trustlabel, a TRUST\n  LABEL and an Import  Run.", v), ["Trust label>trust-label", "trustlabel>trust-label", "TRUST\n  LABEL>trust-label", "Import  Run>run"]);
  assert.deepEqual(found("the RULE_ID of a rule", v), ["RULE_ID>requirement"]);

  // Whole words only, and the longer term where two start together.
  assert.deepEqual(found("a markers list, a remarker, marker_2, a marker's place and the import run", v), ["marker>trust-label", "import run>run"]);
  // A slug is not a word of the prose: `requirement` has no declared name, so only its alias binds.
  assert.deepEqual(found("each requirement and each trust-label", v), []);
  // Inline code is literal.
  assert.deepEqual(found("write `marker` or ``a `TrustLabel` here`` beside a marker", v), ["marker>trust-label"]);

  const [m] = findMentions("see a marker", v).mentions;
  assert.deepEqual({ via: m!.via, term: m!.term, explicit: m!.explicit, start: m!.start, end: m!.end, type: m!.entry.type }, { via: "alias", term: "marker", explicit: false, start: 6, end: 12, type: "concept" });
});

test("ONT-03: [[Name]] is always explicit: by slug, name or alias in any case, and an unknown one is returned", () => {
  const v = vocabularyOf(WORDS);
  const text = "[[Set]] the [[run]], a [[ trust label ]], [[requirement]], [[person]] and [[NoSuchThing]]; `[[ -f x ]]` is code and [[]] nothing.";
  const { mentions, unknown } = findMentions(text, v);
  assert.deepEqual(mentions.map((m) => [m.text, m.entry.slug, m.via, m.explicit]), [
    ["Set", "set", "name", true],
    ["run", "run", "name", true],
    ["trust label", "trust-label", "alias", true],
    ["requirement", "requirement", "slug", true],
    ["person", "person", "name", true],
  ]);
  assert.equal(text.slice(mentions[0]!.start, mentions[0]!.end), "[[Set]]");
  assert.equal(text.slice(mentions[2]!.start, mentions[2]!.end), "[[ trust label ]]");
  assert.deepEqual(unknown.map((u) => [u.name, text.slice(u.start, u.end)]), [["NoSuchThing", "[[NoSuchThing]]"]]);
  // The name inside the brackets is not found a second time.
  assert.deepEqual(found("[[TrustLabel]] and TrustLabel", v), ["TrustLabel>trust-label", "TrustLabel>trust-label"]);
  assert.equal(findMentions("[[TrustLabel]]", v).mentions.length, 1);
});

test("ONT-03: writing an alias in place of the canonical name is drift, unless it is the name in another case or its plural", () => {
  const v = vocabularyOf(WORDS);
  const drift = (text: string): string[] => aliasDrift(findMentions(text, v).mentions).map((d) => `${d.mention.text}>${d.canonical}`);
  assert.deepEqual(drift("A marker, a second marker and a trust label, then a TrustLabel."), ["marker>TrustLabel"]);
  // `bomb` and `bombs` are forms of `Bomb`; `[[marker]]` was written on purpose; `rule_id` has no canonical name to drift from.
  assert.deepEqual(drift("A bomb and two bombs, a [[marker]] and a rule_id."), []);
  assert.deepEqual(drift("An import run."), ["import run>Run"]);
  assert.ok(isFormOf("Trust  Label", "trust label") && isFormOf("boxes", "Box") && !isFormOf("marker", "TrustLabel"));
});

test("ONT-03: an undeclared state fails check at its YAML line, a rule mentioning an unknown [[Name]] fails check, and an alias in a rule passes with advice naming the canonical name", async () => {
  const yaml = [
    "concepts:",
    "  requirement:",
    "    kind: entity",
    "    aliases: [rule]",
    "    state: {label: [observed, confirmed, disputed]}",
    "  trust-label: {kind: value, name: TrustLabel, aliases: [marker]}",
    "transitions:",
    "  confirm: {concept: requirement, axis: label, from: observed, to: confirmed}",
    "  dispute: {concept: requirement, axis: label, from: confirmed, to: disputed}",
  ].join("\n");
  const rules = "## Requirements\n- [LABEL-01] {observed} A rule carries one marker, and `marker` in code is left alone.\n- [LABEL-02] {observed} A [[TrustLabel]] is never guessed.\n";
  const root = mkdtempSync(join(tmpdir(), "speckeeper-domain-"));
  const check = async (domainFile: string, labels: string) => {
    mkdirSync(join(root, "specs"), { recursive: true });
    writeFileSync(join(root, "specs/domain.md"), domainFile);
    writeFileSync(join(root, "specs/labels.md"), spec({ id: "app.labels", body: labels }));
    return checkReport(await loadSpecSet({ projectRoot: root, specRoot: "specs" }), "specs");
  };
  try {
    // The alias passes, with advice that names TrustLabel.
    const passes = await check(domainText(yaml), rules);
    assert.equal(passes.ok, true);
    assert.deepEqual(
      passes.diagnostics.filter((d) => d.code === "alias-drift").map((d) => [d.severity, d.path, d.line, d.column, d.message]),
      [["note", "specs/labels.md", 10, 44, '[LABEL-01] writes "marker", an alias of concept TrustLabel; write TrustLabel']],
    );

    // A transition to the undeclared state `archived` on `label` fails, at its line in specs/domain.md.
    const archived = await check(domainText(`${yaml}\n  archive: {concept: requirement, axis: label, from: confirmed, to: archived}`), rules);
    assert.equal(archived.ok, false);
    assert.deepEqual(
      archived.diagnostics.filter((d) => d.severity === "error").map((d) => [d.code, d.path, d.line, d.column]),
      [["undeclared-state", "specs/domain.md", 24, 69]],
    );

    // A rule that mentions [[NoSuchThing]] fails.
    const unknown = await check(domainText(yaml), `${rules}- [LABEL-03] {observed} A [[NoSuchThing]] has no label.\n`);
    assert.equal(unknown.ok, false);
    assert.deepEqual(
      unknown.diagnostics.filter((d) => d.severity === "error").map((d) => [d.code, d.path, d.line, d.column, d.message]),
      [["unknown-concept-reference", "specs/labels.md", 12, 27, "[LABEL-03] mentions [[NoSuchThing]], which is not a concept or actor of app.domain"]],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ONT-03: without a domain model no rule text is bound, and brackets in rules are left alone", () => {
  const plain = feature("- [LABEL-01] {observed} A [[NoSuchThing]] and a marker.", "app.labels");
  assert.deepEqual(buildSpecSet([plain]).diagnostics.filter((d) => d.severity === "error"), []);
  // A model that cannot be read binds nothing either: its own error is the one to fix.
  const set = buildSpecSet([plain, domain("concepts: 3")]);
  assert.deepEqual(errors(set.diagnostics).map((d) => d.code), ["invalid-model"]);
  assert.equal(set.domain, null);
  assert.deepEqual(notes(set.diagnostics).filter((d) => d.code === "alias-drift"), []);
});

// --- ONT-02: the shape of the evidence ----------------------------------------

test("ONT-02: the evidence schema keeps the code sources of concepts and transitions by slug, and nothing that waits for a person", () => {
  const entry = { commit: "unknown", time: null, sources: [{ path: "src/documents/document.ts", lines: [37, 83], quote: "export interface SpecItem {" }] };
  const file = { schema: 1, document: "app.domain", rules: {}, domain: { concepts: { requirement: entry }, transitions: { confirm: entry } } };
  const parsed = EvidenceFileSchema.parse(file);
  assert.deepEqual(parsed.domain?.concepts["requirement"]?.sources[0]?.lines, [37, 83]);
  assert.deepEqual(Object.keys(parsed.domain!.transitions), ["confirm"]);
  assert.equal(EvidenceFileSchema.parse({ schema: 1, document: "app.domain", rules: {} }).domain, undefined);

  // An entry is a citation and no more: no label, no confirmation, no approval.
  for (const extra of [{ label: "observed" }, { confirmed: true }, { confirm_hint: "check this" }, { approved_by: "someone" }]) {
    assert.equal(EvidenceFileSchema.safeParse({ ...file, domain: { concepts: { requirement: { ...entry, ...extra } } } }).success, false);
  }
  assert.equal(EvidenceFileSchema.safeParse({ ...file, domain: { concepts: { Requirement: entry } } }).success, false);
  assert.equal(EvidenceFileSchema.safeParse({ ...file, domain: { concepts: { requirement: { ...entry, sources: [] } } } }).success, false);
  assert.equal(EvidenceFileSchema.safeParse({ ...file, domain: { concepts: { requirement: { ...entry, sources: [{ path: "/etc/passwd", lines: [1, 1] }] } } } }).success, false);
});
