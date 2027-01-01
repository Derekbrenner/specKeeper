/**
 * `speckeeper domain` (ONT-03 to ONT-05 of keeper.document): a project that
 * has a specification gets its domain `Model`, or has it refreshed, from the
 * rules as written and the lines they cite. Answers are recorded; no model
 * is ever called.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { listDomain } from "../src/authoring/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { loadSpecSet } from "../src/documents/index.ts";
import { digestText, evidencePath, serializeEvidence } from "../src/evidence/index.ts";
import type { RuleEvidence } from "../src/evidence/index.ts";
import { REPLAY_VARIABLE, domainRequest } from "../src/model/index.ts";
import { describeDomain } from "../src/pipeline/index.ts";
import type { DomainReport } from "../src/pipeline/index.ts";
import { writeModel } from "../src/pipeline/document.ts";
import type { Project } from "../src/project/index.ts";
import { getRun, listRuns } from "../src/runs/index.ts";
import { commitAll, folder, git, put, repository, run, tree } from "./temp.ts";

const TIME = "2026-01-02T03:04:05.000Z";
const CODE: Record<string, string> = {
  "src/bombs/bomb.js": "export class Bomb { fuse = 3; state = 'ticking'; }\nexport function explode(bomb) { bomb.state = 'exploded'; }\n",
  "src/players/player.js": "export class Player { lives = 3; }\n",
  "src/arena/arena.js": "export class Arena { width = 13; }\n",
  "src/secret/keys.js": "export const KEY = 'never sent';\n",
};
interface Rule { readonly id: string; readonly text: string; readonly src: readonly [string, number] }
const DOCS: readonly { readonly id: string; readonly kind?: string; readonly title: string; readonly rules: readonly Rule[] }[] = [
  { id: "game.arena", title: "Arena", rules: [{ id: "SIZE-01", text: "The arena is 13 tiles wide.", src: ["src/arena/arena.js", 1] }] },
  { id: "game.bombs", title: "Bombs", rules: [
    { id: "FUSE-01", text: "A bomb explodes three seconds after it is placed.", src: ["src/bombs/bomb.js", 1] },
    { id: "FUSE-02", text: "An exploded bomb never ticks again.", src: ["src/bombs/bomb.js", 2] },
  ] },
  { id: "game.players", title: "Players", rules: [{ id: "LIFE-01", text: "A player starts with three lives.", src: ["src/players/player.js", 1] }] },
  { id: "game.product", kind: "product", title: "Bomberman", rules: [] },
];
const file = (id: string): string => `specs/${id.replaceAll(".", "/")}.md`;

function specFiles(commit: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of DOCS) {
    out[file(d.id)] = [
      "---", "schema: 1", `id: ${d.id}`, `kind: ${d.kind ?? "behavior"}`, "status: draft", `title: ${d.title}`, "---", "",
      "## Intent", `What ${d.title} is for.`, "",
      ...(d.rules.length > 0 ? ["## Requirements", ...d.rules.map((r) => `- [${r.id}] {observed} ${r.text}`), "", "## Examples", ...d.rules.map((r) => `- [${r.id}] Case: ${r.text}`), ""] : []),
    ].join("\n");
    if (d.rules.length === 0) continue;
    const rules = Object.fromEntries(d.rules.map((r): [string, RuleEvidence] => [r.id, {
      origin: "document", commit, time: TIME, model: "test", digest: digestText(r.text),
      sources: [{ path: r.src[0], lines: [r.src[1], r.src[1]], quote: CODE[r.src[0]]!.split("\n")[r.src[1] - 1]! }], tests: [],
    } as RuleEvidence]));
    out[evidencePath(d.id)] = serializeEvidence({ schema: 1, document: d.id, rules, rejected: [] });
  }
  return out;
}

/** Bomberman as documented earlier: four documents, no domain document, everything committed. */
async function bomberman(): Promise<{ dir: string; project: Project }> {
  const dir = repository({ ...CODE, ".speckeeper/project.toml": 'schema = 1\nid = "game"\n', ".gitignore": ".speckeeper/local/\n" });
  put(dir, specFiles(git(dir, "rev-parse", "HEAD").trim()));
  commitAll(dir);
  return { dir, project: await resolveProject(dir) };
}

const recording = (response: object | readonly object[]): string => join(folder({ "answer.json": JSON.stringify(response) }), "answer.json");
const env = (response: object | readonly object[]): NodeJS.ProcessEnv => ({ ...process.env, [REPLAY_VARIABLE]: recording(response) });
const domain = (project: Project, response: object | readonly object[], more: Record<string, unknown> = {}): Promise<DomainReport> => describeDomain(project, { yes: true, env: env(response), ...more });
/** Everything a run may not change: the spec, the evidence, the configuration. Not `.speckeeper/local/`, where run records are kept and which is never committed. */
const kept = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([p]) => p.startsWith("specs/") || (p.startsWith(".speckeeper/") && !p.startsWith(".speckeeper/local/"))));
const without = (files: Record<string, string>, ...paths: string[]): Record<string, string> => Object.fromEntries(Object.entries(files).filter(([p]) => !paths.includes(p)));
const DOMAIN_FILES = ["specs/game/domain.md", evidencePath("game.domain")];

const BOMB = {
  slug: "bomb", kind: "entity", name: "Bomb", summary: "An explosive a player places.",
  state: [{ name: "state", values: ["ticking", "exploded"] }],
  invariants: ["game.bombs#FUSE-01"],
  evidence: [{ path: "src/bombs/bomb.js", lines: [1, 1], quote: "export class Bomb" }],
};
const PLAYER = { slug: "player", kind: "entity", name: "Player", invariants: ["game.players#LIFE-01"] };
const ARENA = { slug: "arena", kind: "entity", name: "Arena", evidence: [{ path: "src/arena/arena.js", lines: [1, 1], quote: "export class Arena" }] };
const EXPLODE = { slug: "explode", concept: "bomb", axis: "state", from: ["ticking"], to: "exploded", actors: ["timer"], rules: ["game.bombs#FUSE-02"] };
const ANSWER = { concepts: [BOMB, PLAYER, ARENA], actors: [{ slug: "timer", name: "Timer" }], transitions: [EXPLODE] };

async function modelOf(project: Project) {
  const set = await loadSpecSet(project);
  assert.deepEqual(set.diagnostics.filter((d) => d.severity === "error"), []);
  return set.domain!;
}

/** The prompts rendered while `work` runs. */
async function prompts<T>(work: () => Promise<T>): Promise<{ result: T; prompts: string[] }> {
  const render = domainRequest.render;
  const seen: string[] = [];
  (domainRequest as { render: typeof render }).render = (input, nonce) => {
    const out = render(input, nonce);
    seen.push(out.prompt);
    return out;
  };
  try {
    return { result: await work(), prompts: seen };
  } finally {
    (domainRequest as { render: typeof render }).render = render;
  }
}

test("ONT-03: a specification with no domain document gets one from its rules and their cited lines, and every other spec file is byte for byte as before", async () => {
  const { dir, project } = await bomberman();
  const before = kept(dir);
  const { result: report, prompts: sent } = await prompts(() => domain(project, ANSWER));
  assert.deepEqual([report.outcome, report.ok, report.errors], ["written", true, []]);

  // One request, of the rules and the lines they cite: no file of the source tree is in it.
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^Task: describe the domain/m);
  assert.match(sent[0]!, /A bomb explodes three seconds after it is placed\./);
  assert.match(sent[0]!, /Code src\/bombs\/bomb\.js:1-1: export class Bomb/);
  assert.doesNotMatch(sent[0]!, /never sent/);
  assert.deepEqual([report.plan!.documents, report.plan!.rules, report.plan!.requests, report.plan!.refresh], [["game.arena", "game.bombs", "game.players"], 4, 1, false]);

  const model = (await modelOf(project)).model;
  assert.equal((await modelOf(project)).document.id, "game.domain");
  assert.deepEqual(model.concepts.map((c) => c.slug).sort(), ["arena", "bomb", "player"]);
  assert.deepEqual(model.concepts.find((c) => c.slug === "bomb")!.invariants.map((v) => v.value), ["game.bombs#FUSE-01"]);
  assert.deepEqual(model.transitions.map((t) => [t.slug, t.rules.map((r) => r.value)]), [["explode", ["game.bombs#FUSE-02"]]]);

  // No rule was reworded, moved or removed: only the domain document and its evidence file are new.
  const after = kept(dir);
  assert.deepEqual(without(after, ...DOMAIN_FILES), before);
  assert.deepEqual(Object.keys(after).filter((p) => !(p in before)).sort(), [...DOMAIN_FILES].sort());
  assert.deepEqual(report.filesWritten.filter((p) => !DOMAIN_FILES.includes(p)), []);
  assert.deepEqual(report.domain!.entries.map((e) => `${e.type} ${e.slug}: ${e.outcome}`).sort(), ["actor timer: added", "concept arena: added", "concept bomb: added", "concept player: added", "transition explode: added"]);
  assert.deepEqual([report.domain!.created, report.domain!.refresh, report.domain!.dropped], [true, false, []]);
});

test("ONT-03: a refresh sends the Model there is and keeps its slugs", async () => {
  const { dir, project } = await bomberman();
  await domain(project, ANSWER);
  commitAll(dir);
  const first = (await modelOf(project)).model;
  const before = kept(dir);

  // The answer adds to the bomb and gives one new concept; what it leaves out stays.
  const more = { concepts: [{ slug: "bomb", kind: "entity", aliases: ["charge"], invariants: ["game.bombs#FUSE-02"] }, { slug: "life", kind: "value", name: "Life", invariants: ["game.players#LIFE-01"] }], actors: [], transitions: [] };
  const { result: report, prompts: sent } = await prompts(() => domain(project, more));
  assert.deepEqual([report.outcome, report.plan!.refresh, report.domain!.refresh, report.domain!.created], ["written", true, true, false]);
  assert.match(sent[0]!, /<domain-model-\w+>\n[\s\S]*bomb:[\s\S]*explode:/, "the Model as written goes along");

  const model = (await modelOf(project)).model;
  assert.deepEqual(model.concepts.map((c) => c.slug), [...first.concepts.map((c) => c.slug), "life"]);
  assert.deepEqual([model.actors.map((a) => a.slug), model.transitions.map((t) => t.slug)], [["timer"], ["explode"]]);
  const bomb = model.concepts.find((c) => c.slug === "bomb")!;
  assert.deepEqual([bomb.declaredName?.value, bomb.aliases.map((a) => a.value), bomb.invariants.map((v) => v.value)], ["Bomb", ["charge"], ["game.bombs#FUSE-01", "game.bombs#FUSE-02"]]);
  assert.deepEqual(without(kept(dir), ...DOMAIN_FILES), without(before, ...DOMAIN_FILES));
});

test("ONT-04: nothing is sent before the preview is accepted, and a dry run prints the YAML and changes no file under specs/ or .speckeeper/", async () => {
  const { dir, project } = await bomberman();
  const before = kept(dir);
  const missing = { ...process.env, [REPLAY_VARIABLE]: join(dir, "none.json") };

  // What would be sent and the estimate are shown, and it waits: a recording that is not there is never asked for.
  let shown: string[] = [];
  const declined = await describeDomain(project, { env: missing }, { approve: async ({ preview, plan }) => {
    shown = preview.items.map((i) => i.path);
    assert.deepEqual([plan.documents.length, plan.rules, plan.cited, plan.requests], [3, 4, 4, 1]);
    return false;
  } });
  assert.deepEqual([declined.outcome, declined.ok, declined.usage, declined.preview?.approval, declined.domain], ["declined", false, null, "declined", null]);
  assert.ok(declined.preview!.estimatedTokens! > 0 && declined.preview!.estimatedCostUsd !== undefined);
  for (const id of ["game.arena", "game.bombs", "game.players"]) assert.ok(shown.some((p) => p.includes(id)), `${id} in ${shown.join("; ")}`);
  assert.equal((await describeDomain(project, { env: missing })).outcome, "declined", "without anybody to ask, nothing is sent");
  assert.equal((await describeDomain(project, { env: missing, offline: true, yes: true })).outcome, "offline");
  assert.deepEqual(kept(dir), before);

  // On the command line: the plan and the estimate, then it waits for --yes.
  const waited = await run(dir, "domain");
  assert.equal(waited.code, 1);
  assert.match(waited.err, /Plan: send the rules of 3 documents \(4 rules, 4 with the lines of code they cite\) in 1 request/);
  assert.match(waited.err, /Nothing was sent\. Pass --yes to send it\./);
  assert.deepEqual(kept(dir), before);

  const dry = await domain(project, ANSWER, { dryRun: true });
  assert.deepEqual([dry.outcome, dry.ok, dry.filesWritten, dry.domain!.dryRun], ["dry-run", true, [], true]);
  assert.match(dry.yaml!, /^concepts:\n {2}bomb:\n/);
  assert.match(dry.yaml!, /^ {4}invariants: \[game\.bombs#FUSE-01\]$/m);
  assert.match(dry.yaml!, /^transitions:\n {2}explode:/m);
  assert.deepEqual(kept(dir), before);
  assert.equal((await loadSpecSet(project)).domain, null);

  // The same by the command, which prints the YAML.
  const previous = process.env[REPLAY_VARIABLE];
  process.env[REPLAY_VARIABLE] = recording(ANSWER);
  try {
    const printed = await run(dir, "domain", "--dry-run", "--yes");
    assert.equal(printed.code, 0, printed.err + printed.out);
    assert.match(printed.out, /Dry run: nothing was written\./);
    assert.match(printed.out, /```yaml\nconcepts:\n {2}bomb:\n[\s\S]*```/);
    assert.match(printed.out, /Entries that would be written \(5\):/);
  } finally {
    if (previous === undefined) delete process.env[REPLAY_VARIABLE];
    else process.env[REPLAY_VARIABLE] = previous;
  }
  assert.deepEqual(kept(dir), before);

  // What the dry run showed is what a real run writes.
  await domain(project, ANSWER);
  assert.equal((await modelOf(project)).document.modelBlock!.yaml, dry.yaml);
});

test("ONT-05: a pointer to a rule that does not exist and a quote that is not in the code are dropped and named, the rest is written, and the run is in the activity list", async () => {
  const { dir, project } = await bomberman();
  const before = kept(dir);
  const answer = {
    concepts: [
      { ...BOMB, invariants: ["game.bombs#FUSE-01", "game.bombs#FUSE-09"], evidence: [...BOMB.evidence, { path: "src/bombs/bomb.js", lines: [1, 1], quote: "class Dynamite" }] },
      { slug: "ghost", kind: "entity", invariants: ["game.ghosts#BOO-01"] },
      PLAYER,
    ],
    actors: [],
    transitions: [{ ...EXPLODE, actors: [] }, { slug: "defuse", concept: "bomb", axis: "state", from: ["ticking"], to: "defused", rules: ["game.bombs#FUSE-01"] }],
  };
  const report = await domain(project, answer);
  assert.deepEqual([report.outcome, report.ok], ["written", true]);
  const dropped = new Map(report.domain!.dropped.map((d) => [d.what, d.reason]));
  assert.equal(dropped.get("concept bomb, pointer to game.bombs#FUSE-09"), "no rule in force has that address");
  assert.match(dropped.get("concept bomb, citation of src/bombs/bomb.js:1-1")!, /the quote is not in the lines/);
  assert.equal(dropped.get("concept ghost"), "none of its citations and pointers holds");
  assert.match(dropped.get("transition defuse")!, /declares no value "defused"/);

  // The rest of Bomb is written, with the pointer that holds.
  const model = (await modelOf(project)).model;
  assert.deepEqual(model.concepts.map((c) => c.slug).sort(), ["bomb", "player"]);
  assert.deepEqual(model.concepts.find((c) => c.slug === "bomb")!.invariants.map((v) => v.value), ["game.bombs#FUSE-01"]);
  assert.deepEqual(model.transitions.map((t) => t.slug), ["explode"]);
  assert.deepEqual(without(kept(dir), ...DOMAIN_FILES), before);

  // The run is recorded with what it wrote and dropped, and is in the list of runs.
  const saved = (await getRun(project, report.runId!))!;
  assert.deepEqual([saved.command, saved.outcome, saved.trigger], ["domain", "succeeded", "manual"]);
  assert.deepEqual(saved.domain, report.domain);
  assert.deepEqual(saved.domain!.entries.map((e) => `${e.type} ${e.slug}: ${e.outcome}`).sort(), ["concept bomb: added", "concept player: added", "transition explode: added"]);
  assert.ok(saved.write.evidenceRejected.some((r) => r.rule === "the domain model, concept bomb, pointer to game.bombs#FUSE-09"));
  const listed = (await listRuns(project)).runs.find((r) => r.id === report.runId)!;
  assert.deepEqual([listed.command, listed.domain?.dropped.length], ["domain", 5]);

  // The command line names them too.
  const previous = process.env[REPLAY_VARIABLE];
  process.env[REPLAY_VARIABLE] = recording({ concepts: [{ slug: "arena", kind: "entity", invariants: ["game.arena#SIZE-01", "game.arena#SIZE-07"] }], actors: [], transitions: [] });
  try {
    const printed = await run(dir, "domain", "--yes");
    assert.equal(printed.code, 0, printed.err + printed.out);
    assert.match(printed.out, /Entries written \(1\):\n {2}concept arena: added/);
    assert.match(printed.out, /Dropped \(1\):\n {2}concept arena, pointer to game\.arena#SIZE-07: no rule in force has that address/);
    assert.match(printed.out, /^Run: /m);
  } finally {
    if (previous === undefined) delete process.env[REPLAY_VARIABLE];
    else process.env[REPLAY_VARIABLE] = previous;
  }
});

test("ONT-03: code that may not be sent stays out, a large specification goes out in parts, and one without rules is not sent at all", async () => {
  const { dir } = await bomberman();
  put(dir, { ".speckeeper/project.toml": 'schema = 1\nid = "game"\nexclude = ["src/players/**"]\n' });
  const excluding = await resolveProject(dir);
  const { result: split, prompts: sent } = await prompts(() => domain(excluding, [{ concepts: [BOMB], actors: [], transitions: [] }, { concepts: [ARENA, { ...BOMB, name: "Charge" }], actors: [], transitions: [] }, { concepts: [PLAYER], actors: [], transitions: [] }, { concepts: [], actors: [], transitions: [] }], { budgetBytes: 200 }));
  assert.ok(sent.length === 4 && sent.length === split.plan!.requests && split.domain!.parts === sent.length, `${sent.length} requests`);
  assert.ok(sent.every((p) => !p.includes("export class Player")), "lines of an excluded file are not sent");
  assert.ok(sent.some((p) => p.includes("A player starts with three lives.")), "the rule itself is");
  assert.equal(split.outcome, "written", JSON.stringify([split.reason, split.errors, split.domain]));
  assert.deepEqual((await modelOf(excluding)).model.concepts.map((c) => [c.slug, c.declaredName?.value]).sort(), [["arena", "Arena"], ["bomb", "Bomb"], ["player", "Player"]]);
  assert.ok(split.domain!.dropped.some((d) => d.what === "concept bomb" && /twice/.test(d.reason)), "a concept two parts describe is written once");

  const empty = repository({ ".speckeeper/project.toml": 'schema = 1\nid = "game"\n' });
  const nothing = await describeDomain(await resolveProject(empty), { yes: true, env: { ...process.env, [REPLAY_VARIABLE]: join(empty, "none.json") } });
  assert.deepEqual([nothing.outcome, nothing.ok, nothing.runId], ["empty", true, null]);
});

/** The Model as plain data, in an order of its own: what a run wrote, whatever order the answer had. */
async function contentOf(project: Project): Promise<unknown> {
  const { model } = await modelOf(project);
  const bySlug = <T extends { slug: string }>(list: readonly T[]): T[] => [...list].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  return {
    concepts: bySlug(model.concepts).map((c) => [c.slug, c.state.map((a) => a.name), c.relations.map((rel) => `${rel.name} ${rel.to.value}`), c.invariants.map((v) => v.value)]),
    actors: bySlug(model.actors).map((a) => a.slug),
    transitions: bySlug(model.transitions).map((t) => [t.slug, t.concept.value, t.axis?.value ?? null, t.from.map((v) => v.value), t.to?.value ?? null, t.actors.map((v) => v.value), t.touches.map((v) => v.value)]),
  };
}
const droppedOf = (dropped: readonly { what: string; reason: string }[]): string[] => dropped.map((d) => `${d.what}: ${d.reason}`).sort();

test("ONT-05: when code has changed since its rule was written, a quote that moved is cited where it is, one that is gone costs itself and what stood on it alone, and the order of the answer decides nothing", async () => {
  const concepts = [
    // Refers to entries that come after it, one of which will be dropped.
    { slug: "match", kind: "entity", name: "Match", relations: [{ name: "has", to: "player" }, { name: "is played in", to: "arena" }], invariants: ["game.players#LIFE-01"] },
    BOMB,
    { ...PLAYER, evidence: [{ path: "src/players/player.js", lines: [1, 1], quote: "export class Player" }] },
    ARENA,
  ];
  const transitions = [
    { ...EXPLODE, touches: ["arena", "player"] },
    { slug: "shrink", concept: "arena", rules: ["game.arena#SIZE-01"] },
  ];
  const results: unknown[] = [];
  for (const turn of [<T>(l: readonly T[]): T[] => [...l], <T>(l: readonly T[]): T[] => [...l].reverse()]) {
    const { dir, project } = await bomberman();
    put(dir, { "src/bombs/bomb.js": `// one\n// two\n${CODE["src/bombs/bomb.js"]}`, "src/players/player.js": "export const player = {};\n", "src/arena/arena.js": "export const arena = {};\n" });
    commitAll(dir);
    const report = await domain(project, { concepts: turn(concepts), actors: [{ slug: "timer" }], transitions: turn(transitions) });
    assert.equal(report.outcome, "written", JSON.stringify(report.domain));
    assert.deepEqual((await listDomain(project, { detail: ["code"] })).concepts.find((c) => c.slug === "bomb")!.sources!.map((c) => [c.lines, c.state]), [[[3, 3], "found"]]);
    results.push([await contentOf(project), droppedOf(report.domain!.dropped)]);
  }
  assert.deepEqual(results[0], [
    {
      concepts: [["bomb", ["state"], [], ["game.bombs#FUSE-01"]], ["match", [], ["has player"], ["game.players#LIFE-01"]], ["player", [], [], ["game.players#LIFE-01"]]],
      actors: ["timer"],
      transitions: [["explode", "bomb", "state", ["ticking"], "exploded", ["timer"], ["player"]]],
    },
    [
      "concept arena, citation of src/arena/arena.js:1-1: the quote is not in src/arena/arena.js: it must be text of the file, exact apart from indentation and line endings",
      "concept arena: none of its citations and pointers holds",
      "concept match, relation is_played_in: concept arena was dropped",
      "concept player, citation of src/players/player.js:1-1: the quote is not in src/players/player.js: it must be text of the file, exact apart from indentation and line endings",
      "transition explode, touched concept arena: concept arena was dropped",
      "transition shrink: concept arena was dropped",
    ],
  ]);
  assert.deepEqual(results[1], results[0]);
});

test("ONT-05: a write that is refused is tried again without the parts its problems name, and everything else is written at once", async () => {
  const { dir, project } = await bomberman();
  const rule = ["game.bombs#FUSE-01"];
  // Not through `verifyDomain`, which would have found most of these.
  const wrote = await writeModel(project, {
    concepts: [
      { slug: "match", kind: "entity", relations: { has: { to: "player" }, near: { to: "nowhere" } }, invariants: rule },
      { slug: "bomb", kind: "entity", name: "Bomb", aliases: ["charge", "player", "[x]"], state: { state: ["ticking", "exploded"], ["not a name"]: ["x"] }, invariants: [...rule, "game.bombs#GONE-01"] },
      { slug: "player", kind: "entity", invariants: rule },
      { slug: "ghost", kind: "entity", invariants: ["game.bombs#GONE-01"] },
      { slug: "timer", kind: "value", invariants: rule },
    ],
    actors: [{ slug: "timer" }, { slug: "clock" }],
    transitions: [
      { slug: "explode", concept: "bomb", axis: "state", from: ["ticking", "lit"], to: "exploded", actors: ["clock", "timer", "robot"], touches: ["ghost", "player"], rules: rule },
      { slug: "defuse", concept: "bomb", axis: "state", to: "defused", rules: rule },
      { slug: "haunt", concept: "ghost", rules: rule },
    ],
  });
  assert.deepEqual(await contentOf(project), {
    concepts: [["bomb", ["state"], [], rule], ["match", [], ["has player"], rule], ["player", [], [], rule], ["timer", [], [], rule]],
    actors: ["clock"],
    transitions: [["defuse", "bomb", null, [], null, [], []], ["explode", "bomb", "state", ["ticking"], "exploded", ["clock"], ["player"]]],
  });
  assert.deepEqual(wrote.dropped.map((d) => d.what).sort(), [
    "actor timer",
    'concept bomb, alias "[x]"',
    'concept bomb, alias "player"',
    "concept bomb, pointer to game.bombs#GONE-01",
    "concept bomb, state axis not a name",
    "concept ghost",
    "concept ghost, pointer to game.bombs#GONE-01",
    "concept match, relation near",
    'transition defuse, state value "defused"',
    "transition explode, actor robot",
    "transition explode, actor timer",
    'transition explode, state value "lit"',
    "transition explode, touched concept ghost",
    "transition haunt",
  ]);
  assert.equal(wrote.writes.length, 1);

  // A removal something still refers to stays out, and costs the rest nothing.
  commitAll(dir);
  const second = await writeModel(project, { concepts: [{ slug: "blast", kind: "value", invariants: rule }], actors: [], transitions: [], removed: [{ type: "concept", slug: "player" }, { type: "concept", slug: "timer" }] });
  assert.deepEqual(second.dropped.map((d) => d.what), ["concept player, removal"]);
  assert.deepEqual(second.entries.map((e) => `${e.type} ${e.slug}: ${e.outcome}`).sort(), ["concept blast: added", "concept timer: removed"]);

  // A Model that was wrong before is not blamed on what is proposed: nothing is written, every entry is named, and it ends.
  commitAll(dir);
  const file = join(dir, "specs/game/domain.md");
  const text = readFileSync(file, "utf8");
  writeFileSync(file, text.replace("to: player", "to: nobody"));
  commitAll(dir);
  const third = await writeModel(project, { concepts: [{ slug: "smoke", kind: "value", invariants: rule }], actors: [{ slug: "wind" }], transitions: [] });
  assert.deepEqual([third.entries, third.writes, third.dropped.map((d) => d.what)], [[], [], ["concept smoke", "actor wind"]]);
  assert.match(third.dropped[0]!.reason, /relation match\.has names concept `nobody`/);
});
