/**
 * What the World view, a concept's page and the chips in rule text are drawn
 * from (ONT-01 to ONT-03): the snapshot's domain data and the rich-text
 * nodes, built here straight from spec text with no server, file or model.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSpecSet } from "../../src/documents/index.ts";
import { toRich } from "../../src/server/richtext.ts";
import { AttentionSchema, DomainSchema, INBOX_KINDS, RichRefSchema } from "../../src/server/shared/model.ts";
import type { Domain, Rich, RichInline, RichRef } from "../../src/server/shared/model.ts";
import { buildSnapshot } from "../../src/server/snapshot.ts";
import type { Snapshot } from "../../src/server/snapshot.ts";
import { conceptRoute, formatRoute } from "../../src/web/src/router.ts";
import { parse } from "../helpers.ts";

const front = (id: string, kind: string): string => `---\nschema: 1\nid: ${id}\nkind: ${kind}\nstatus: draft\ntitle: ${id}\n---\n\n`;
const domainFile = (yaml: string): string => `${front("game.domain", "domain")}## Model\n\n\`\`\`yaml\n${yaml}\n\`\`\`\n\n## Requirements\n`;

const BOMBS = `${front("game.bombs", "behavior")}## Intent
A Bomb goes from armed to exploded when its fuse runs out.

## Requirements
- [BOMB-01] A Bomb explodes three seconds after it is placed.
- [BOMB-02] {disputed} A player may defuse an armed bomb.
- [BOMB-04] Set the fuse when the Bomb is placed; \`Bomb\` in code and [a Bomb](https://example.com) in a link stay as they are.
- [BOMB-05] The fuse of [[bomb]] burns down, and each Set of bombs chains. See game.bombs#BOMB-01.

## Examples
- [BOMB-01] The player places a bomb at 0:00 and it explodes at 0:03.

## History
- [BOMB-03] {superseded BOMB-04} Set the fuse when placed.
`;

const MODEL = `concepts:
  bomb:
    kind: entity
    name: Bomb
    aliases: [bombs, armed bomb]
    state:
      fuse: [idle, armed, exploded]
      owner: [none, placed]
    invariants:
      - game.bombs#BOMB-01
      - game.bombs#BOMB-03
    summary: A bomb goes from idle to defused, says this prose, which draws nothing.
  set:
    kind: value
    name: Set
actors:
  player:
    aliases: [player]
  clock:
transitions:
  arm:
    concept: bomb
    axis: fuse
    from: idle
    to: armed
    actors: [player]
    rules: [game.bombs#BOMB-03]
  explode:
    concept: bomb
    axis: fuse
    from: [armed, idle]
    to: exploded
    actors: [clock]
  defuse:
    concept: bomb
    axis: fuse
    from: armed
    actors: [player]
    rules: [game.bombs#BOMB-02]
    summary: Goes from armed to idle, in words only.
  spawn:
    concept: bomb
    axis: fuse
    to: idle
  place:
    concept: bomb
    axis: owner
    from: none
    to: placed
    actors: [player, clock]
  chain:
    concept: bomb
    touches: [set]`;

const snapshotOf = (files: Record<string, string>): Snapshot =>
  buildSnapshot(buildSpecSet(Object.entries(files).map(([path, content]) => parse(content, path))), { projectRoot: "/tmp/game", specRoot: "specs" });
const game = (): Snapshot => snapshotOf({ "specs/bombs.md": BOMBS, "specs/domain.md": domainFile(MODEL) });

const refs = (rich: Rich): RichRef[] => {
  const out: RichRef[] = [];
  const walk = (n: RichInline): void => {
    if (n.t === "ref") out.push(n);
    else if ("c" in n) (n.c as RichInline[]).forEach(walk);
  };
  for (const b of rich) if (b.t === "p") b.c.forEach(walk);
  return out;
};

test("ONT-02: a lifecycle strip is the model's transitions and nothing else: one arrow for each from of a transition with an axis, a from and a to; any other transition is listed and never drawn, whatever the prose says", () => {
  const { domain } = game();
  DomainSchema.parse(domain);
  const bomb = domain.concepts.find((c) => c.slug === "bomb")!;
  assert.deepEqual(bomb.lifecycles, [
    {
      axis: "fuse",
      states: [{ value: "idle", initial: true }, { value: "armed", initial: false }, { value: "exploded", initial: false }],
      arrows: [
        { transition: "arm", from: "idle", to: "armed", disputed: false },
        { transition: "explode", from: "armed", to: "exploded", disputed: false },
        { transition: "explode", from: "idle", to: "exploded", disputed: false },
      ],
    },
    {
      axis: "owner",
      states: [{ value: "none", initial: true }, { value: "placed", initial: false }],
      arrows: [{ transition: "place", from: "none", to: "placed", disputed: false }],
    },
  ]);
  // No `to`, no `from`, no axis: listed. The summaries that speak of "from armed to idle" and "to defused" draw no arrow and add no state.
  assert.deepEqual(bomb.listed, ["defuse", "spawn", "chain"]);
  assert.deepEqual(domain.transitions.filter((t) => !t.drawn).map((t) => [t.slug, t.axis, t.from, t.to]), [
    ["defuse", "fuse", ["armed"], null],
    ["spawn", "fuse", [], "idle"],
    ["chain", null, [], null],
  ]);
  assert.ok(!JSON.stringify(bomb.lifecycles).includes("defuse"));
  // A transition whose rule is disputed is marked, drawn or not.
  assert.deepEqual(domain.transitions.filter((t) => t.disputed).map((t) => t.slug), ["defuse"]);
  // Deterministic: the same files give the same model, byte for byte.
  assert.equal(JSON.stringify(game().domain), JSON.stringify(domain));

  // A state the axis does not declare is a model error, and is not drawn as a state or an arrow.
  const wrong = snapshotOf({ "specs/bombs.md": BOMBS, "specs/domain.md": domainFile(MODEL.replace("to: armed", "to: primed")) }).domain;
  const fuse = wrong.concepts[0]!.lifecycles[0]!;
  assert.deepEqual([fuse.states.map((s) => s.value), fuse.arrows.map((a) => a.transition)], [["idle", "armed", "exploded"], ["explode", "explode"]]);
  assert.ok(wrong.concepts[0]!.listed.includes("arm"));
  assert.deepEqual(wrong.diagnostics.filter((d) => d.severity === "error").map((d) => [d.code, d.path]), [["undeclared-state", "specs/domain.md"]]);
});

test("ONT-01: a cell of the actor-by-transition matrix is marked exactly where the transition names the actor, and a transition with no actor keeps its row", () => {
  const { domain } = game();
  assert.deepEqual(domain.matrix.actors, ["player", "clock"]);
  assert.deepEqual(domain.matrix.transitions, ["arm", "explode", "defuse", "spawn", "place", "chain"]);
  assert.deepEqual(domain.matrix.cells, [[true, false], [false, true], [true, false], [false, false], [true, true], [false, false]]);
  for (const [row, slug] of domain.matrix.transitions.entries()) {
    const named = domain.transitions.find((t) => t.slug === slug)!.actors.map((a) => a.slug);
    assert.deepEqual(domain.matrix.actors.filter((_, column) => domain.matrix.cells[row]![column]), named, slug);
  }
});

test("ONT-02, ONT-03: a pointer to a reworded rule leads to the rule in force, which carries the badge; the rule in History carries none", () => {
  const snapshot = game();
  const bomb = snapshot.domain.concepts[0]!;
  assert.deepEqual(bomb.invariants, [
    { address: "game.bombs#BOMB-01", state: "in-force", inForce: "game.bombs#BOMB-01" },
    { address: "game.bombs#BOMB-03", state: "superseded", inForce: "game.bombs#BOMB-04" },
  ]);
  const doc = snapshot.byKey.get("game.bombs")!;
  const rule = (id: string): (typeof doc.rules)[number] => [...doc.rules, ...doc.history].find((r) => r.id === id)!;
  assert.deepEqual(rule("BOMB-04").domain!.invariantOf.map((c) => c.name), ["Bomb"]);
  assert.deepEqual(rule("BOMB-04").domain!.transitionOf.map((t) => t.slug), ["arm"]);
  assert.deepEqual([rule("BOMB-03").domain!.invariantOf, rule("BOMB-03").domain!.transitionOf], [[], []]);
  assert.deepEqual(rule("BOMB-02").domain!.transitionOf, [{ slug: "defuse", concept: { type: "concept", slug: "bomb", name: "Bomb" } }]);
  // Invariants, then the rules of its transitions, then the other rules that name it: BOMB-05 only, since the rest are listed above.
  assert.deepEqual([bomb.transitionRules, bomb.mentionedIn], [["game.bombs#BOMB-04", "game.bombs#BOMB-02"], ["game.bombs#BOMB-05"]]);
  assert.deepEqual(Object.keys(snapshot.domain.rules).sort(), ["game.bombs#BOMB-01", "game.bombs#BOMB-02", "game.bombs#BOMB-04", "game.bombs#BOMB-05"]);
});

test("ONT-03: a mention is a closed ref node that opens the entry's page: by name, alias or [[slug]], never inside code or a link, and a plain word only as the model writes it", () => {
  const doc = game().byKey.get("game.bombs")!;
  const rule = (id: string): (typeof doc.rules)[number] => doc.rules.find((r) => r.id === id)!;
  const mention = (text: string, type: "concept" | "actor", slug: string, name: string): RichRef => ({ t: "ref", kind: type, docKey: "game.domain", ruleKey: null, slug, text, title: `${type === "concept" ? "Concept" : "Actor"}: ${name}` });

  assert.deepEqual(refs(rule("BOMB-01").rich), [mention("Bomb", "concept", "bomb", "Bomb")]);
  // The longer alias wins over the shorter name, and an alias of an actor is found too.
  assert.deepEqual(refs(rule("BOMB-02").rich), [mention("player", "actor", "player", "player"), mention("armed bomb", "concept", "bomb", "Bomb")]);
  // A name binds in any case and at the start of a sentence too; the name in code and the one inside a link are left alone.
  assert.deepEqual(refs(rule("BOMB-04").rich), [mention("Set", "concept", "set", "Set"), mention("Bomb", "concept", "bomb", "Bomb")]);
  // [[slug]] is shown without its brackets; an address stays a rule reference.
  assert.deepEqual(refs(rule("BOMB-05").rich).map((r) => [r.kind, r.text, r.slug ?? r.ruleKey]), [["concept", "bomb", "bomb"], ["concept", "Set", "set"], ["concept", "bombs", "bomb"], ["rule", "game.bombs#BOMB-01", "BOMB-01"]]);
  assert.ok(!JSON.stringify(rule("BOMB-05").rich).includes("[["));
  // Examples and prose are read the same way.
  assert.deepEqual(refs(rule("BOMB-01").examples[0]!.rich).map((r) => [r.kind, r.text]), [["actor", "player"], ["concept", "bomb"]]);
  assert.deepEqual(refs(doc.intent!.rich).map((r) => r.text), ["Bomb"]);

  // Every such node is the wire's one reference shape, and its link is the concept route of its slug.
  for (const r of doc.rules.flatMap((x) => refs(x.rich))) {
    RichRefSchema.parse(r);
    if (r.kind === "concept" || r.kind === "actor") assert.equal(formatRoute(conceptRoute(r.slug!)), `#/concept/${r.slug}`);
  }
  // Text is never turned into markup on the way: a name next to HTML leaves the HTML an inert `raw` node.
  const rich = toRich("A <i>Bomb</i> <script>x</script>", { findMentions: () => [{ start: 5, end: 9, text: "Bomb", target: { kind: "concept", docKey: "d", ruleKey: null, slug: "bomb", title: "Concept: Bomb" } }] });
  assert.deepEqual(rich, [{ t: "p", c: [{ t: "text", v: "A " }, { t: "raw", v: "<i>" }, { t: "ref", kind: "concept", docKey: "d", ruleKey: null, slug: "bomb", title: "Concept: Bomb", text: "Bomb" }, { t: "raw", v: "</i>" }, { t: "text", v: " " }, { t: "raw", v: "<script>" }, { t: "text", v: "x" }, { t: "raw", v: "</script>" }] }]);
});

test("ONT-01: without a domain document the snapshot's model is empty and says why, rules carry no place in it and no text becomes a chip; the model never adds a list of things to decide", () => {
  const plain = snapshotOf({ "specs/bombs.md": BOMBS });
  const empty: Domain = plain.domain;
  assert.equal(empty.document, null);
  assert.deepEqual([empty.concepts, empty.actors, empty.transitions, empty.invariants, empty.matrix.cells], [[], [], [], [], []]);
  assert.match(empty.notes.join(" "), /no document of kind domain/);
  const doc = plain.byKey.get("game.bombs")!;
  assert.deepEqual([...doc.rules, ...doc.history].map((r) => r.domain), [null, null, null, null, null]);
  assert.deepEqual(doc.rules.flatMap((r) => refs(r.rich)).map((r) => r.kind), ["rule"]);

  // With a model the same lists await a decision as without: an entry of the model is nobody's to approve.
  const withModel = game();
  assert.deepEqual(withModel.summary.attention.disputes.map((r) => r.address), plain.summary.attention.disputes.map((r) => r.address));
  assert.deepEqual(Object.keys(AttentionSchema.shape), ["disputes", "errors", "notes", "regressions", "worthConfirming", "handEdited"]);
  assert.deepEqual([...INBOX_KINDS], ["dispute", "regression", "test-check", "worth-confirming", "hand-edited", "awaiting-review"]);
  assert.ok(!/confirm|approv|label/i.test(Object.keys(DomainSchema.shape).join(" ")));
});
