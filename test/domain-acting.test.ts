/**
 * What the domain model is asked to hold (keeper.document#ONT-07): a concept
 * that itself causes transitions is named among their actors, only a rule
 * that holds whichever feature changes a concept is its invariant, and only
 * what changes is state. The format lets a transition's `actors` name a
 * concept, and every reading treats such a concept as the cause. Temporary
 * directories; no model is called.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkImpact, checkProject, inspectConcept, listDomain, loadWorld, recordDomain } from "../src/authoring/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { loadContext } from "../src/context/index.ts";
import { actingEntries, buildSpecSet, buildVocabulary, resolveName } from "../src/documents/index.ts";
import type { DomainModel } from "../src/documents/index.ts";
import { AUTHORING_TOOLS } from "../src/mcp/authoring.ts";
import { MODEL_GUIDE, auditRequest, checksFor, domainRequest, syncRequest, verifyDomain } from "../src/model/index.ts";
import { buildSnapshot } from "../src/server/snapshot.ts";
import { parse } from "./helpers.ts";
import { readText, repository } from "./temp.ts";

const front = (id: string, kind: string, extra = ""): string => `---\nschema: 1\nid: ${id}\nkind: ${kind}\nstatus: draft\ntitle: ${id}\n${extra}---\n\n`;
const WEAPONS = `${front("game.weapons", "behavior", "paths:\n  - src/**\n")}## Intent
Weapons.

## Requirements
- [HOLD-01] A weapon has one holder at a time.
- [PICK-01] A player can pick up a weapon, and a wisp can pick up a weapon too.
- [RANGE-01] A pistol shoots forty metres.

## Examples
- [HOLD-01] Picking up a held weapon takes it from its holder.
- [PICK-01] A wisp that floats over a pistol holds it.
- [RANGE-01] A shot at fifty metres misses.
`;
const MODEL = `concepts:
  weapon:
    kind: entity
    name: weapon
    state:
      holding: [free, held]
    invariants:
      - game.weapons#HOLD-01
  wisp:
    kind: entity
    name: wisp
    summary: A floating copy of the player. It is a small or a large wisp for life.
actors:
  player:
    name: player
transitions:
  pick-up-weapon:
    concept: weapon
    axis: holding
    from: free
    to: held
    actors: [player, wisp]
    rules: [game.weapons#PICK-01]
  drop-weapon:
    concept: weapon
    axis: holding
    from: held
    to: free
`;
const domainFile = (yaml: string): string => `${front("game.domain", "domain")}## Model\n\n\`\`\`yaml\n${yaml}\`\`\`\n`;
const FILES = { ".speckeeper/project.toml": 'schema = 1\nid = "game"\n', "src/weapons.js": "export const pickUp = () => {};\n", "specs/game/weapons.md": WEAPONS, "specs/game/domain.md": domainFile(MODEL) };

test("ONT-07: a transition may name a concept among its actors: the model is valid, the concept is in the vocabulary and acts, and a name that is neither actor nor concept is still an error", () => {
  const doc = parse(domainFile(MODEL), "specs/game/domain.md");
  assert.deepEqual(doc.diagnostics.filter((d) => d.severity === "error"), []);
  const model = doc.model as DomainModel;
  assert.deepEqual(model.transitions[0]!.actors.map((a) => a.value), ["player", "wisp"]);
  const vocabulary = buildVocabulary(model);
  assert.deepEqual([resolveName(vocabulary, "Wisp")?.entry.type, resolveName(vocabulary, "player")?.entry.type], ["concept", "actor"]);
  // Who acts: the actors, then the concepts some transition names under `actors`. A concept nobody names so is not among them.
  assert.deepEqual(actingEntries(model).map((e) => [e.type, e.slug]), [["actor", "player"], ["concept", "wisp"]]);

  const wrong = parse(domainFile(MODEL.replace("actors: [player, wisp]", "actors: [player, wisp, ghost]")), "specs/game/domain.md");
  assert.deepEqual(wrong.diagnostics.filter((d) => d.severity === "error").map((d) => [d.code, d.message]), [["unknown-model-reference", "transition pick-up-weapon names actor `ghost`, which the model defines neither as an actor nor as a concept"]]);
  // A concept still cannot be declared a second time as an actor: one name, one entry.
  const twice = parse(domainFile(MODEL.replace("actors:\n  player:", "actors:\n  wisp:\n  player:")), "specs/game/domain.md");
  assert.deepEqual(twice.diagnostics.filter((d) => d.severity === "error").map((d) => d.code), ["duplicate-model-name"]);
});

test("ONT-07: a concept that acts is given as the cause by load_world, inspect_concept, check_impact, get_context and the workspace's matrix, and a rename takes the reference along", async () => {
  const dir = repository(FILES);
  const project = await resolveProject(dir);

  const world = await loadWorld(project);
  assert.ok(world.text.includes("- pick-up-weapon: weapon.holding free → held, by player, wisp, rules [game.weapons#PICK-01]\n"), world.text);
  const focused = await loadWorld(project, { focus: ["wisp"] });
  assert.deepEqual([focused.shown.full, focused.shown.outline, focused.text.includes("- pick-up-weapon: weapon.holding free → held, by player, wisp")], [["wisp"], ["weapon", "player"], true]);

  const wisp = await inspectConcept(project, { name: "wisp" });
  assert.deepEqual(wisp.transitions.map((t) => [t.slug, t.roles]), [["pick-up-weapon", ["caused-by"]]]);
  assert.deepEqual(wisp.rules.map((r) => r.address), ["game.weapons#PICK-01"]);
  assert.deepEqual((await checkImpact(project, { concepts: ["wisp"] })).transitions.map((t) => t.slug), ["pick-up-weapon"]);
  assert.deepEqual((await listDomain(project)).transitions[0]!.actors, ["player", "wisp"]);

  // A rule the transition points to brings the transition, and the transition brings whoever causes it.
  const context = await loadContext(project, { paths: [], text: "pistol shoots" });
  assert.deepEqual(context.domain, null);
  const picked = await loadContext(project, { paths: [], text: "pick up" });
  assert.deepEqual(picked.domain!.transitions.map((t) => [t.slug, t.actors]), [["pick-up-weapon", ["player", "wisp"]]]);
  assert.deepEqual([picked.domain!.concepts.map((c) => [c.slug, c.touchedBy]), picked.domain!.actors.map((a) => [a.slug, a.touchedBy])], [[["weapon", ["rule", "transition"]], ["wisp", ["rule", "transition"]]], [["player", ["rule", "transition"]]]]);

  // The matrix of who can cause what: a column for the actor and one for the concept that acts.
  const { domain } = buildSnapshot(buildSpecSet([parse(WEAPONS, "specs/game/weapons.md"), parse(domainFile(MODEL), "specs/game/domain.md")]), { projectRoot: "/tmp/game", specRoot: "specs" });
  assert.deepEqual(domain.matrix, { actors: ["player", "wisp"], transitions: ["pick-up-weapon", "drop-weapon"], cells: [[true, true], [false, false]] });
  assert.deepEqual(domain.transitions[0]!.actors, [{ slug: "player", name: "player" }, { slug: "wisp", name: "wisp" }]);
  assert.deepEqual([domain.actors.map((a) => a.slug), domain.concepts.map((c) => c.slug)], [["player"], ["weapon", "wisp"]]);

  // A transition that names nobody is advised about, once for all of them, and is no error.
  const check = await checkProject(project);
  assert.deepEqual(check.advice.filter((a) => a.code === "transition-without-actor").map((a) => [a.subject, a.message]), [["game.domain", "transition drop-weapon names nobody under `actors`: name whoever the governing rule says does it, an actor or a concept that itself acts, with record_domain"]]);
  assert.equal(check.ok, true);

  const renamed = await recordDomain(project, { concepts: [{ slug: "wisp", rename: "sprite" }], transitions: [{ slug: "drop-weapon", actors: ["sprite"] }] }, { yes: true });
  assert.deepEqual([renamed.ok, renamed.problems], [true, []]);
  assert.ok(readText(dir, "specs/game/domain.md").includes("    actors: [player, sprite]\n"));
  assert.deepEqual((await listDomain(project)).transitions.map((t) => t.actors), [["player", "sprite"], ["sprite"]]);
  assert.deepEqual((await checkProject(project)).advice.filter((a) => a.code === "transition-without-actor"), []);
  const unknown = await recordDomain(project, { transitions: [{ slug: "drop-weapon", actors: ["ghost"] }] }, { yes: true });
  assert.deepEqual([unknown.ok, unknown.problems.some((p) => /names actor `ghost`, which the model defines neither as an actor nor as a concept/.test(p))], [false, true]);
});

test("ONT-07: every request that writes or revises the model, and record_domain, asks for the doer among the actors, for invariants that hold whichever feature changes the concept, and for state that changes", () => {
  const input = { documents: [{ id: "game.weapons", kind: "behavior", title: "Weapons", rules: [{ address: "game.weapons#PICK-01", text: "A wisp can pick up a weapon.", cites: [] }] }], findings: [], existing: null };
  const derive = domainRequest.render(input, "n").system;
  const sync = syncRequest.render({ hunks: [], files: [], candidates: [{ doc: "a.b", id: "X-01", text: "It works.", examples: [] }], documents: [], commits: [], domain: "concepts: {}" }, "n").prompt;
  const audit = auditRequest.render({ documents: [], outline: [], questions: [], part: [1, 1] as const, items: [], domain: { id: "game.domain", yaml: "concepts: {}" } }, "n").prompt;
  const tool = AUTHORING_TOOLS.find((t) => t.name === "record_domain")!.description;
  for (const [where, text] of [["the derive request", derive], ["the sync request", sync], ["the audit request", audit], ["record_domain", tool]] as const) {
    // 1. Whoever the governing rule names as the doer is among the actors, concept or not.
    assert.match(text, /actors: whoever the governing rule names as the doer, actor or concept\..*the transition's actors name drone, by the concept's slug, as well as courier; a concept that acts is not declared again as an actor/, where);
    // 2. An invariant holds whichever feature changes the concept; a feature's behavior is none; mentions need no pointer; few is normal.
    assert.match(text, /invariants: only a rule that must hold whichever feature changes the concept: its identity, uniqueness, ownership, limits, what may never happen\. A rule about one feature's behavior is not one\. Rules that mention a concept are found by its name and need no pointer, so few invariants, or none, is normal/, where);
    // 3. State is what changes; a fixed kind goes in the summary or is a concept of its own, never both; a transition says who causes it.
    assert.match(text, /state and derived: only what changes over an instance's life\. A kind that is fixed for life \(an enemy is a trooper or a brute\) goes in the summary, or is a concept of its own with a relation, never both and never a state axis\. A transition names its axis, from and to where it has them, and always who causes it/, where);
    for (const line of MODEL_GUIDE) assert.ok(text.includes(line), where);
  }
  // Nothing in the derive request still sends a fixed kind to a state axis, or every rule about a concept to its invariants.
  assert.doesNotMatch(derive, /Kinds belong in a state axis|rules that always hold for the concept, whatever state it is in/);
  assert.doesNotMatch(audit, /add the address of a rule that always holds for a concept, whatever state it is in/);
  // Without a model in the request, sync and audit say nothing of it and pay for none of these words.
  assert.ok(!syncRequest.render({ hunks: [], files: [], candidates: [{ doc: "a.b", id: "X-01", text: "It works.", examples: [] }], documents: [], commits: [] }, "n").prompt.includes(MODEL_GUIDE[0]!));
  assert.ok(!auditRequest.render({ documents: [], outline: [], questions: [], part: [1, 1] as const, items: [] }, "n").prompt.includes(MODEL_GUIDE[0]!));

  // The answer is checked accordingly: a concept named under actors is kept, and the same concept given again as an actor is dropped and named.
  const kept = verifyDomain(
    {
      concepts: [{ slug: "weapon", kind: "entity", state: [{ name: "holding", values: ["free", "held"] }], invariants: ["game.weapons#PICK-01"] }, { slug: "wisp", kind: "entity", invariants: ["game.weapons#PICK-01"] }],
      actors: [{ slug: "player" }, { slug: "wisp" }],
      transitions: [{ slug: "pick-up-weapon", concept: "weapon", axis: "holding", from: ["free"], to: "held", actors: ["player", "wisp", "ghost"], rules: ["game.weapons#PICK-01"] }],
    },
    checksFor(input, null),
  );
  assert.deepEqual([kept.actors.map((a) => a.slug), kept.transitions[0]!.actors], [["player"], ["player", "wisp"]]);
  assert.deepEqual(kept.dropped.map((d) => `${d.what}: ${d.reason}`), ["actor wisp: wisp is a concept; a transition names it under actors by that slug", "transition pick-up-weapon, actor ghost: there is no actor ghost"]);
});
