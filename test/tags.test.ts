/**
 * Tags on documents and rules: reading and editing them in the front matter,
 * filtering and counting by them, declared dimensions, and the command line.
 * The MCP tools are in tags-mcp.test.ts. In temporary directories; no model
 * is ever called.
 */
import assert from "node:assert/strict";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { CheckReport } from "../src/cli/check.ts";
import { resolveProject } from "../src/cli/project.ts";
import type { RequirementsGroupReport, RequirementsReport } from "../src/cli/requirements.ts";
import type { TagListReport } from "../src/cli/tag.ts";
import type { ContextReport } from "../src/context/index.ts";
import { tagsFor } from "../src/documents/index.ts";
import { applyOperations } from "../src/edits/index.ts";
import type { EditFailure, EditOperation } from "../src/edits/index.ts";
import { REPLAY_VARIABLE } from "../src/model/index.ts";
import { parseProjectConfig, renderProjectConfig } from "../src/project/index.ts";
import { groupRequirements, loadRequirements, tagFilters, tagRules } from "../src/requirements/index.ts";
import type { AddRequirementReport, CopyReport, Requirement, TagReport } from "../src/requirements/index.ts";
import { getRun, listRuns } from "../src/runs/index.ts";
import { AUTOCANNON, HIT, LASER, PROJECT_TOML, SPEC, disputed, documented, fixtureText } from "./documented.ts";
import { PROJECT_ROOT, assertSpansExact, codes, errors, notes, parse, slice, spec, text, utf8 } from "./helpers.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const BODY = [
  "## Intent", "Why.", "",
  "## Requirements", "- [LASER-01] {observed} A laser.", "- [HIT-01] A hit.", "- [SHIELD] A shield.", "",
  "## Examples", "- [LASER-01] One laser.", "- [HIT-01] One hit.", "- [SHIELD] One shield.", "",
].join("\n");
const withTags = (extra: string): string => spec({ extra, body: BODY });

function edited(content: string, ...ops: EditOperation[]): string {
  const result = applyOperations(utf8(content), ops);
  if (!result.ok) assert.fail(`${result.error.reason}: ${result.error.message}`);
  assertSpansExact(result.document);
  return text(result.bytes);
}
function refused(content: string, ...ops: unknown[]): EditFailure {
  const result = applyOperations(utf8(content), ops as EditOperation[]);
  if (result.ok) assert.fail(text(result.bytes));
  return result.error;
}
/** Checks an edit of the front matter: exactly these lines of it are gone and these are new. */
function frontMatterAfter(extra: string, op: EditOperation, expected: string): void {
  const plain = withTags(extra);
  assert.equal(edited(plain, op), withTags(expected));
  // The same with a BOM and CRLF: every line ends as the others do.
  const windows = (s: string): string => `\ufeff${s.replaceAll("\n", "\r\n")}`;
  assert.equal(edited(windows(plain), op), windows(withTags(expected)));
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

test("a rule has its document's tags, with its own laid over them: added, replaced or taken away", () => {
  const doc = parse(withTags("tags:\n  feature: combat\n  layer: [domain, ui, domain]\nrule_tags:\n  LASER-01: { feature: [lasers, combat], owner: Ann Lee }\n  HIT-01:\n    layer:\n    feature: []\n  SHIELD: { layer: ~ }"));
  assert.deepEqual(codes(errors(doc.diagnostics)), []);
  assert.equal(doc.writable, true);
  assert.deepEqual(doc.tags, { feature: ["combat"], layer: ["domain", "ui"] });
  assert.deepEqual(tagsFor(doc, "LASER-01"), { feature: ["lasers", "combat"], layer: ["domain", "ui"], owner: ["Ann Lee"] });
  assert.deepEqual(tagsFor(doc, "HIT-01"), {});
  assert.deepEqual(tagsFor(doc, "SHIELD"), { feature: ["combat"] });
  assert.deepEqual(tagsFor(doc, "OTHER-01"), doc.tags);
  assert.deepEqual(doc.ruleTags.get("HIT-01"), { layer: [], feature: [] });
  const [feature] = doc.frontMatter!.tags.document;
  assert.deepEqual([slice(doc, feature!.keySpan), slice(doc, feature!.valueSpan!)], ["feature", "combat"]);

  // Values are the text as written, whatever YAML would make of it. A dimension may have any name, `constructor` included.
  const odd = parse(withTags("tags: {release: 1.0, done: true, phase: 0x1F, constructor: x}"));
  assert.deepEqual(odd.tags, { release: ["1.0"], done: ["true"], phase: ["0x1F"], constructor: ["x"] });
  // Without tags nothing is different.
  const none = parse(withTags("owner: derek"));
  assert.deepEqual([none.tags, none.ruleTags.size, tagsFor(none, "HIT-01")], [{}, 0, {}]);
});

test("malformed tags are errors at their line that hide no rule and block no edit; an entry for no rule is a note", () => {
  const cases: [string, number, RegExp][] = [
    ["tags: [a, b]", 7, /tags: must be a mapping such as `feature: combat`/],
    ["tags:\n  Feature: x\n  layer: ok", 8, /tags\.Feature: must be a tag name/],
    ["tags:\n  layer: ok\n  feature: {a: b}", 9, /tags\.feature: must be a value or a list of values/],
    ["tags:\n  layer: ok\n  feature: [a, ]\n  x: [~]", 10, /tags\.x: must be a value/],
    ["tags: {layer: ok, feature: ' a'}", 7, /start or end with white space/],
    ["rule_tags: LASER-01", 7, /rule_tags: must be a mapping such as `LASER-01: \{ feature: lasers \}`/],
    ["rule_tags:\n  LASER-01: lasers", 8, /rule_tags\.LASER-01: must be a mapping/],
  ];
  for (const [extra, line, message] of cases) {
    const doc = parse(withTags(extra));
    const [error, ...more] = errors(doc.diagnostics);
    assert.deepEqual([error?.code, error?.line, more.length, doc.writable, doc.rules.length, doc.id], ["invalid-tags", line, 0, true, 3, "combat.weapons"], extra);
    assert.match(error!.message, message);
    if (extra.includes("layer: ok")) assert.deepEqual(doc.tags["layer"], ["ok"], "the well-formed part counts");
  }
  const orphan = parse(withTags("rule_tags:\n  LASER-01: {a: b}\n  LASER-09: {a: b}"));
  assert.equal(errors(orphan.diagnostics).length, 0);
  assert.deepEqual(notes(orphan.diagnostics).filter((d) => d.code === "tags-without-rule").map((d) => [d.line, d.message]), [[9, "rule_tags names [LASER-09], which is not a rule in this document"]]);
  // An archived rule is still a rule.
  const archived = parse(withTags("rule_tags: {OLD-01: {a: b}}") + "\n## History\n- [OLD-01] {retired} Old.\n");
  assert.ok(!codes(archived.diagnostics).includes("tags-without-rule"));
  // A later schema is not judged.
  assert.deepEqual(codes(parse(withTags("tags: [a]").replace("schema: 1", "schema: 2")).diagnostics), ["unsupported-schema"]);
});

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

test("setting a tag inserts the blocks when absent, at the end of the front matter", () => {
  frontMatterAfter("owner: derek # me", { op: "tag", set: { feature: ["combat"] } }, "owner: derek # me\ntags:\n  feature: combat");
  frontMatterAfter("owner: derek\n# last", { op: "tag", id: "LASER-01", set: { feature: ["a", "b, c"] } }, 'owner: derek\n# last\nrule_tags:\n  LASER-01: { feature: [a, "b, c"] }');
  frontMatterAfter("tags: # none yet\n  # later", { op: "tag", set: { layer: ["ui"] } }, "tags: # none yet\n  layer: ui\n  # later");
  frontMatterAfter("tags: {}", { op: "tag", set: { layer: ["ui"] } }, "tags: { layer: ui }");
  // Front matter written as one flow mapping works too.
  const flow = `---\n{schema: 1, id: a.b, kind: behavior, status: draft, title: T}\n---\n${BODY}`;
  assert.equal(edited(flow, { op: "tag", set: { layer: ["ui"] } }), flow.replace("title: T}", "title: T, tags: { layer: ui }}"));
});

test("only the bytes of the tag change: comments, key order, quotes, indentation, line endings and BOM stay", () => {
  const extra = "rule_tags:\n    # beams\n    \"LASER-01\":\n        feature: 'lasers'   # why\n        layer: [\"ui\", domain]\n    HIT-01: {feature: hits, layer: null}\n# between\ntags:\n    'layer':\n    - domain\n    - core # last\n    feature: \"combat\" # default\npaths: [ src/** ]";
  const swap = (from: string, to: string): string => {
    assert.equal(extra.split(from).length, 2, from);
    return extra.replace(from, to);
  };
  frontMatterAfter(extra, { op: "tag", set: { feature: ["ground: combat"] } }, swap('"combat" #', '"ground: combat" #'));
  frontMatterAfter(extra, { op: "tag", set: { layer: ["ui"] } }, swap("\n    - domain\n    - core # last", " ui # last"));
  frontMatterAfter(extra, { op: "tag", set: { owner: ["yes"] } }, swap("# default\n", "# default\n    owner: yes\n"));
  frontMatterAfter(extra, { op: "tag", remove: ["layer"] }, swap("    'layer':\n    - domain\n    - core # last\n", ""));
  frontMatterAfter(extra, { op: "tag", id: "LASER-01", set: { feature: ["beams"] } }, swap("'lasers'", "beams"));
  frontMatterAfter(extra, { op: "tag", id: "LASER-01", set: { owner: ["null"] } }, swap('["ui", domain]\n', '["ui", domain]\n        owner: "null"\n'));
  frontMatterAfter(extra, { op: "tag", id: "HIT-01", set: { owner: ["ann"] } }, swap("layer: null}", "layer: null, owner: ann}"));
  frontMatterAfter(extra, { op: "tag", id: "SHIELD", set: { owner: ["ann"] } }, swap("layer: null}\n", "layer: null}\n    SHIELD: { owner: ann }\n"));
});

test("removing: an inherited value is written as null, a rule's own goes, and inherit gives the default back", () => {
  const extra = "tags:\n  feature: combat\nrule_tags:\n  LASER-01: { feature: lasers, owner: ann }";
  frontMatterAfter(extra, { op: "tag", id: "LASER-01", remove: ["owner"] }, extra.replace(", owner: ann", ""));
  frontMatterAfter(extra, { op: "tag", id: "LASER-01", remove: ["feature"] }, extra.replace("feature: lasers", "feature: null"));
  frontMatterAfter(extra, { op: "tag", id: "LASER-01", inherit: ["feature"] }, extra.replace("feature: lasers, ", ""));
  frontMatterAfter(extra, { op: "tag", id: "HIT-01", remove: ["feature"] }, `${extra}\n  HIT-01: { feature: null }`);
  // The document's own value, asked for by name, is not repeated.
  frontMatterAfter(extra, { op: "tag", id: "LASER-01", set: { feature: ["combat"] } }, extra.replace("feature: lasers, ", ""));
  // What is left with nothing in it goes as well, unless a comment is in there.
  frontMatterAfter(extra, { op: "tag", id: "LASER-01", inherit: ["feature", "owner"] }, "tags:\n  feature: combat");
  frontMatterAfter("tags:\n  # by hand\n  feature: combat", { op: "tag", remove: ["feature"] }, "tags:\n  # by hand");

  // Nothing to change, nothing touched.
  const plain = withTags(extra);
  for (const op of [
    { op: "tag", id: "HIT-01", set: { feature: ["combat"] } }, { op: "tag", id: "HIT-01", remove: ["owner"] },
    { op: "tag", id: "HIT-01", inherit: ["feature"] }, { op: "tag", set: { feature: ["combat"] } },
  ] as EditOperation[]) {
    const bytes = utf8(plain);
    const result = applyOperations(bytes, [op]);
    assert.ok(result.ok && !result.changed && result.bytes === bytes, JSON.stringify(op));
  }
});

test("tag operations are validated, and refused where the front matter cannot be changed safely", () => {
  const plain = withTags("owner: derek");
  for (const [op, message] of [
    [{ op: "tag" }, /give set, remove or inherit/],
    [{ op: "tag", set: { Feature: ["x"] } }, /set/],
    [{ op: "tag", set: { feature: ["a\nb"] } }, /set\.feature/],
    [{ op: "tag", set: { feature: [] } }, /set\.feature/],
    [{ op: "tag", inherit: ["feature"] }, /only a rule inherits/],
    [{ op: "tag", set: { a: ["b"] }, remove: ["a"] }, /only one of/],
  ] as const) {
    const error = refused(plain, op);
    assert.equal(error.reason, "invalid-operation");
    assert.match(error.message, message);
  }
  assert.equal(refused(plain, { op: "tag", id: "NONE-01", set: { a: ["b"] } }).reason, "unknown-rule");
  assert.equal(refused(`${plain}\n## History\n- [OLD-01] {retired} Old.\n`, { op: "tag", id: "OLD-01", set: { a: ["b"] } }).reason, "rule-archived");
  const list = refused(withTags("tags: [a, b]"), { op: "tag", set: { a: ["b"] } });
  assert.deepEqual([list.reason, /tags in the front matter is not a mapping; edit it by hand/.test(list.message)], ["not-writable", true]);
  // A change to a value that another place refers to would change that place too.
  assert.equal(refused(withTags("tags: {a: &x one, b: *x}"), { op: "tag", remove: ["a"] }).reason, "new-errors");
  assert.equal(refused(withTags("tags: {a: &x one, b: *x}"), { op: "tag", set: { a: ["two"] } }).reason, "unexpected-result");
});

test("rule_tags follow a rule: to its new ID, and out when it leaves Requirements", () => {
  const extra = "rule_tags:\n  # beams\n  LASER-01: { feature: lasers }\n  'HIT-01':\n    feature: hits # why\n  SHIELD: { feature: shields }\n  HIT-02: { feature: leftover }\nowner: derek";
  const front = (s: string): string => s.slice(0, s.indexOf("## Intent"));
  const after = (op: EditOperation): string => front(edited(withTags(extra), op));
  const expected = (s: string): string => front(withTags(s));

  // The replacement keeps the tags. An entry left over under its new ID was some other rule's.
  assert.equal(after({ op: "supersede", id: "HIT-01", text: "New." }), expected(extra.replace("  HIT-02: { feature: leftover }\n", "").replace("'HIT-01'", "'HIT-02'")));
  assert.equal(after({ op: "allocate-ids" }), expected(extra.replace("SHIELD:", "SHIELD-01:")));
  assert.equal(after({ op: "retire", id: "HIT-01" }), expected(extra.replace("  'HIT-01':\n    feature: hits # why\n", "")));
  assert.equal(after({ op: "remove", id: "LASER-01" }), expected(extra.replace("  LASER-01: { feature: lasers }\n", "")));
  assert.equal(after({ op: "add", id: "HIT-02", label: "confirmed", text: "Two." }), expected(extra.replace("  HIT-02: { feature: leftover }\n", "")));
  // Operations that keep the ID leave the front matter alone.
  for (const op of [{ op: "rewrite", id: "LASER-01", text: "Reworded." }, { op: "set-marker", id: "LASER-01", label: "confirmed" }] as EditOperation[]) assert.equal(after(op), expected(extra));

  // `add` tags the new rule under the ID it gets, and does not repeat what the document says.
  const tagged = edited(withTags("tags: {layer: domain}"), { op: "add", prefix: "LASER", label: "confirmed", text: "Two.", tags: { feature: ["lasers"], layer: ["domain"] } });
  assert.ok(tagged.includes("tags: {layer: domain}\nrule_tags:\n  LASER-02: { feature: lasers }\n---\n"), tagged);

  // Tags never stop an operation: an entry that cannot go safely stays, and is reported.
  const anchored = withTags("rule_tags: {HIT-01: &h {feature: hits}, SHIELD: *h}");
  const result = applyOperations(utf8(anchored), [{ op: "retire", id: "HIT-01" }]);
  assert.ok(result.ok);
  assert.equal(front(text(result.bytes)), front(anchored));
});

test("existing fixtures have no tags and read as before", () => {
  for (const path of ["document/expected.md", "patch/after.md", "drift/expected-intended.md"]) {
    const doc = parse(fixtureText(path));
    assert.deepEqual([doc.tags, doc.ruleTags.size, errors(doc.diagnostics)], [{}, 0, []]);
  }
});

// ---------------------------------------------------------------------------
// The project: filters, counts, commands
// ---------------------------------------------------------------------------

const TAGS = "tags:\n  feature: combat\n  layer: domain\nrule_tags:\n  LASER-01: { feature: [combat, lasers] }\n  AUTOCANNON-01: { feature: null }\n";
const tagContent = (content: string): string => content.replace("\n---\n", `\n${TAGS}---\n`);
/** The fixture project, set up and committed: HIT-01 combat, LASER-01 combat and lasers, AUTOCANNON-01 no feature. */
function project(options: { toml?: string; tags?: boolean } = {}): string {
  const content = fixtureText("document/expected-confirmed.md");
  const dir = documented({ content: options.tags === false ? content : tagContent(content), files: { ".speckeeper/project.toml": options.toml ?? PROJECT_TOML, ".gitignore": ".speckeeper/local/\n" } });
  commitAll(dir);
  return dir;
}
const json = async <T>(dir: string, ...argv: string[]): Promise<{ code: number; value: T }> => {
  const { code, out } = await run(dir, ...argv, "--json");
  return { code, value: JSON.parse(out) as T };
};
const DECLARED = `${PROJECT_TOML}\n[tags.feature]\ndescription = "What a player would call it"\nvalues = ["movement", "lasers", "combat"]\n\n[tags.layer]\n`;

test("requirements filters by tag: any value within a dimension, every dimension, and none at all", async () => {
  const dir = project();
  const list = async (...argv: string[]): Promise<string[]> => (await json<RequirementsReport>(dir, "requirements", ...argv)).value.requirements.map((r) => r.address);
  assert.deepEqual(await list("--tag", "feature=combat"), [HIT, LASER]);
  assert.deepEqual(await list("--tag", "feature=lasers"), [LASER]);
  assert.deepEqual(await list("--tag", "feature=lasers", "--tag", "feature=combat", "--tag", "layer=ui"), []);
  assert.deepEqual(await list("--untagged", "feature"), [AUTOCANNON]);
  assert.deepEqual(await list("--untagged", "feature", "--tag", "feature=lasers"), [LASER, AUTOCANNON]);
  assert.deepEqual(await list("--untagged", "owner", "--label", "confirmed"), [LASER]);
  const all = (await json<RequirementsReport>(dir, "requirements")).value;
  assert.deepEqual(all.requirements.map((r) => r.tags), [{ feature: ["combat"], layer: ["domain"] }, { feature: ["combat", "lasers"], layer: ["domain"] }, { layer: ["domain"] }]);
  assert.deepEqual(all.dimensions[0], {
    key: "feature", declared: false, description: null, restricted: false,
    values: [{ value: "combat", declared: false, rules: 2 }, { value: "lasers", declared: false, rules: 1 }], tagged: 2, untagged: 1,
  });
  assert.match((await run(dir, "requirements", "--tag", "feature=lasers")).out, /\n {4}Tags: feature=combat, feature=lasers, layer=domain\n/);
  for (const argv of [["--tag", "feature"], ["--tag", "Feature=x"], ["--tag", "feature="], ["--untagged", "a b"], ["--group-by", "X"]]) assert.equal((await run(dir, "requirements", ...argv)).code, 2, argv.join(" "));

  // `context` carries them, in both forms.
  const context = (await json<ContextReport>(dir, "context", "src/combat")).value.documents[0]!.rules;
  assert.deepEqual(context.map((r) => r.tags["feature"] ?? null), [["combat"], ["combat", "lasers"], null]);
  assert.match((await run(dir, "context", "src/combat")).out, /Tags: feature=combat, layer=domain\n/);
});

test("--group-by counts rules per value by status and label; totals count each rule once and say so", async () => {
  const dir = project();
  await run(dir, "add", "combat.weapons", "--text", "A mine explodes.", "--example", "It does.", "--id", "MINE-01", "--tag", "feature=mines");
  const { groupedBy, ...rest } = (await json<RequirementsGroupReport>(dir, "requirements", "--group-by", "feature")).value;
  assert.deepEqual(groupedBy, {
    dimension: "feature",
    total: { rules: 4, status: { "test-named": 3, unimplemented: 1 }, label: { observed: 2, confirmed: 2 } },
    multiValued: 1,
    sumOfGroups: 5,
    groups: [
      { value: "combat", declared: false, rules: 2, status: { "test-named": 2 }, label: { observed: 1, confirmed: 1 } },
      { value: "lasers", declared: false, rules: 1, status: { "test-named": 1 }, label: { confirmed: 1 } },
      { value: "mines", declared: false, rules: 1, status: { unimplemented: 1 }, label: { confirmed: 1 } },
      { value: null, declared: false, rules: 1, status: { "test-named": 1 }, label: { observed: 1 } },
    ],
  });
  assert.ok(!("requirements" in rest) && rest.counts.total === 4 && rest.dimensions.length === 2);

  const { out } = await run(dir, "requirements", "--group-by", "feature");
  assert.equal(out, [
    "feature         rules  unimplemented  implemented  test-named  stale  confirmed  observed  disputed",
    "combat              2              0            0           2      0          1         1         0",
    "lasers              1              0            0           1      0          1         0         0",
    "mines               1              1            0           0      0          1         0         0",
    "(no feature)        1              0            0           1      0          0         1         0",
    "each rule once      4              1            0           3      0          2         2         0",
    "",
    "1 rule with several values is counted under each of them, so the rows add up to 5.",
    "",
  ].join("\n"));

  // The filters come first, and a dimension nobody uses is one group without a value.
  const left = (await json<RequirementsGroupReport>(dir, "requirements", "--group-by", "layer", "--status", "unimplemented")).value;
  assert.deepEqual([left.matched, left.groupedBy.groups.map((g) => [g.value, g.rules])], [1, [["domain", 1], [null, 0]]]);
  assert.match((await run(dir, "requirements", "--group-by", "owner")).out, /No rule here has a owner tag/);

  // A status nobody knows yet is counted like any other.
  const one = (await loadRequirements(await resolveProject(dir))).requirements[0]!;
  const future: Requirement[] = [{ ...one, status: "released" }];
  assert.deepEqual(groupRequirements(future, "feature").groups[0]!.status, { released: 1 });
  assert.deepEqual(tagFilters([["a", "1"], ["a", "2"], ["b", "1"]], ["b", "c"]), [{ key: "a", values: ["1", "2"], none: false }, { key: "b", values: ["1"], none: true }, { key: "c", values: [], none: true }]);
});

test("speckeeper tag sets, removes and inherits tags as one run, and lists what is in use", async () => {
  const dir = project({ tags: false });
  assert.match((await run(dir, "tag")).out, /No tags yet/);
  const before = tree(dir);
  const dry = await json<TagReport>(dir, "tag", "combat.weapons", LASER, "feature=combat", "--dry-run");
  assert.deepEqual([dry.code, dry.value.results.map((r) => [r.target, r.outcome, r.tags])], [0, [["combat.weapons", "tagged", { feature: ["combat"] }], [LASER, "unchanged", { feature: ["combat"] }]]]);
  assert.deepEqual(tree(dir), before);

  assert.equal((await run(dir, "tag", "combat.weapons", "feature=combat")).code, 0);
  const done = await json<TagReport>(dir, "tag", LASER, HIT, "feature=combat", "feature=lasers", "owner=Ann = Lee");
  assert.deepEqual([done.code, done.value.ok, done.value.results.map((r) => r.outcome), done.value.write.rules.tagged, done.value.write.filesWritten], [0, true, ["tagged", "tagged"], [LASER, HIT], [SPEC]]);
  assert.ok(readText(dir, SPEC).includes('tags:\n  feature: combat\nrule_tags:\n  LASER-01: { feature: [combat, lasers], owner: Ann = Lee }\n  HIT-01: { feature: [combat, lasers], owner: Ann = Lee }\n---\n'), readText(dir, SPEC));
  const diff = git(dir, "diff", "--stat", "--numstat", "--", SPEC).split("\n")[0]!;
  assert.match(diff, /^5\t0\t/, "lines were added and none changed");

  // Audited: one run record per command that changed something, with what was asked.
  const found = await resolveProject(dir);
  const runs = (await listRuns(found)).runs.filter((r) => r.command === "tag");
  assert.equal(runs.length, 2);
  const detail = (await getRun(found, runs[0]!.id))!;
  assert.deepEqual([detail.outcome, detail.args, detail.write.rules.tagged], ["succeeded", [LASER, HIT, "feature=combat", "feature=lasers", "owner=Ann = Lee"], [LASER, HIT]]);
  // The rule's own history holds the tagging, though none of its words changed; another rule's does not.
  const history = JSON.parse((await run(dir, "runs", "--rule", LASER, "--json")).out) as { runs: { id: string; command: string }[] };
  assert.deepEqual(history.runs.filter((r) => r.command === "tag").map((r) => r.id), [detail.id]);
  assert.equal((JSON.parse((await run(dir, "runs", "--rule", AUTOCANNON, "--json")).out) as { runs: { command: string }[] }).runs.some((r) => r.command === "tag"), false);
  assert.ok((await run(dir, "runs", detail.id)).out.includes(`Tags changed:\n  ${LASER}\n  ${HIT}\n`));
  await run(dir, "tag", LASER, "owner=Ann = Lee");
  assert.equal((await listRuns(found)).runs.filter((r) => r.command === "tag").length, 2, "a request that changes nothing leaves no record");

  const removed = await json<TagReport>(dir, "tag", LASER, "--remove", "feature", "--inherit", "owner");
  assert.deepEqual(removed.value.results[0]!.tags, {});
  assert.ok(readText(dir, SPEC).includes("  LASER-01: { feature: null }\n"));
  const listed = (await json<TagListReport>(dir, "tag")).value;
  assert.deepEqual(listed.dimensions.map((d) => [d.key, d.values.map((v) => [v.value, v.rules]), d.untagged]), [["feature", [["combat", 2], ["lasers", 1]], 1], ["owner", [["Ann = Lee", 1]], 2]]);
  assert.match((await run(dir, "tag")).out, /^feature \(2 rules tagged, 1 without; not declared in project\.toml\)\n {2}combat: 2 rules\n {2}lasers: 1 rule\n/);
  assert.equal((await run(dir, "check")).code, 0);

  // One target that cannot be tagged refuses them all.
  const now = tree(dir);
  const refusal = await json<TagReport>(dir, "tag", LASER, "combat.weapons#NONE-01", "feature=x");
  assert.deepEqual([refusal.code, refusal.value.ok, refusal.value.results.map((r) => r.target)], [1, false, ["combat.weapons#NONE-01"]]);
  assert.match(refusal.value.message!, /nothing was tagged: no rule \[NONE-01\] in combat\.weapons/);
  assert.match((await run(dir, "tag", "ui.hud", "a=b")).out, /no document has the ID ui\.hud/);
  for (const argv of [["feature=x"], [LASER], ["nope!", "a=b"], [LASER, "A=b"], ["--remove", "feature"]]) assert.equal((await run(dir, "tag", ...argv)).code, 2, argv.join(" "));
  assert.deepEqual(tree(dir), now);
  // A file with uncommitted changes is left alone when the caller asks for that, as the MCP server does.
  const dirty = await tagRules(found, { targets: [HIT], set: { feature: "x" } }, { allowDirty: false });
  assert.deepEqual([dirty.ok, dirty.results[0]!.outcome], [false, "refused"]);
  assert.match(dirty.results[0]!.message!, /uncommitted changes/);
});

test("add tags the rule it adds, also in a document it creates", async () => {
  const dir = project();
  const added = await json<AddRequirementReport>(dir, "add", "combat.weapons", "--prefix", "LASER", "--text", "A laser overheats.", "--example", "It does.", "--tag", "feature=lasers", "--tag", "layer=domain");
  assert.deepEqual([added.code, added.value.address, added.value.tags], [0, "combat.weapons#LASER-02", { feature: ["lasers"], layer: ["domain"] }]);
  assert.ok(readText(dir, SPEC).includes("  AUTOCANNON-01: { feature: null }\n  LASER-02: { feature: lasers }\n---\n"), "what the document says already is not repeated");
  const created = await run(dir, "add", "ui.hud", "--text", "The HUD shows health.", "--example", "It does.", "--tag", "feature=hud");
  assert.match(created.out, /Tags: feature=hud\n/);
  assert.ok(readText(dir, "specs/ui/hud.md").includes("rule_tags:\n  HUD-01: { feature: hud }\n---\n"));
  assert.equal((await run(dir, "add", "ui.hud", "--text", "x", "--example", "y", "--tag", "nope")).code, 2);
  assert.equal((await run(dir, "check")).code, 0);
});

test("declared dimensions: check reports a value that is not listed as an error and a dimension that is not as a note", async () => {
  const dir = project({ toml: DECLARED });
  assert.deepEqual((await resolveProject(dir)).tagDimensions, [{ key: "feature", description: "What a player would call it", values: ["movement", "lasers", "combat"] }, { key: "layer", description: null, values: null }]);
  const clean = await json<CheckReport>(dir, "check");
  assert.deepEqual([clean.code, clean.value.diagnostics.filter((d) => d.code.startsWith("undeclared"))], [0, []]);

  // Declared values come in their order, those nobody uses included.
  const { groupedBy, dimensions } = (await json<RequirementsGroupReport>(dir, "requirements", "--group-by", "feature")).value;
  assert.deepEqual(groupedBy.groups.map((g) => [g.value, g.declared, g.rules]), [["movement", true, 0], ["lasers", true, 1], ["combat", true, 2], [null, false, 1]]);
  assert.deepEqual([dimensions[0]!.restricted, dimensions[0]!.description, dimensions[1]!.restricted], [true, "What a player would call it", false]);

  // Commands refuse what check would call an error, and only mention what it would note.
  const typo = await run(dir, "tag", LASER, "feature=laser");
  assert.equal(typo.code, 1);
  assert.match(typo.out, /"laser" is not a value of feature in project\.toml; it lists movement, lasers, combat/);
  assert.equal((await run(dir, "add", "combat.weapons", "--text", "x", "--example", "y", "--tag", "feature=laser")).code, 1);
  const owner = await run(dir, "tag", LASER, "owner=ann");
  assert.equal(owner.code, 0);
  assert.match(owner.out, /Note: owner is not a tag declared in project\.toml; it declares feature, layer/);

  put(dir, { [SPEC]: readText(dir, SPEC).replace("  feature: combat\n", "  feature: combatt\n") });
  const report = await json<CheckReport>(dir, "check");
  assert.equal(report.code, 1);
  assert.deepEqual(report.value.diagnostics.filter((d) => d.code.startsWith("undeclared")).map((d) => [d.severity, d.code, d.path, d.message.split(":")[0]]), [
    ["error", "undeclared-tag-value", SPEC, "tags"],
    ["note", "undeclared-tag", SPEC, "rule_tags.LASER-01"],
  ]);
  const line = readText(dir, SPEC).split("\n").indexOf("  feature: combatt") + 1;
  assert.equal(report.value.diagnostics.find((d) => d.code === "undeclared-tag-value")!.line, line);

  // The settings read back as written, and mistakes in them are named.
  const config = parseProjectConfig(DECLARED);
  assert.deepEqual(parseProjectConfig(renderProjectConfig(config)), config);
  for (const [toml, message] of [
    ["[tags.Feature]\n", /tags\.Feature/], ["[tags.feature]\nvalues = []\n", /tags\.feature\.values: must list at least one/],
    ["[tags.feature]\nvalues = [\"a\", \"a\"]\n", /twice/], ["[tags.feature]\norder = 1\n", /order/], ["[tags]\nfeature = \"x\"\n", /tags\.feature/],
  ] as const) assert.throws(() => parseProjectConfig(PROJECT_TOML + toml), message);
  // `speckeeper review` still edits the file around the new tables.
  assert.equal((await run(dir, "review", "all")).code, 0);
  assert.equal(readText(dir, ".speckeeper/project.toml"), DECLARED.replace("\n[tags.feature]", '\nreview = "all"\n\n[tags.feature]'));
});

test("sync rewriting an observed rule, and an accepted dispute, keep the rule's tags", async () => {
  const replay = async (file: string, dir: string, ...argv: string[]): Promise<void> => {
    const before = process.env[REPLAY_VARIABLE];
    process.env[REPLAY_VARIABLE] = join(PROJECT_ROOT, "fixtures", file);
    try {
      const { code, out, err } = await run(dir, ...argv);
      assert.equal(code, 0, err + out);
    } finally {
      if (before === undefined) delete process.env[REPLAY_VARIABLE];
      else process.env[REPLAY_VARIABLE] = before;
    }
  };
  for (const confirmed of [false, true]) {
    const dir = folder();
    cpSync(join(PROJECT_ROOT, "fixtures/repo"), dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    commitAll(dir);
    await run(dir, "init");
    await replay("document/response.json", dir, "document", "src/combat", "--yes");
    if (confirmed) await run(dir, "confirm", LASER);
    await run(dir, "tag", LASER, "feature=lasers");
    await run(dir, "tag", "combat.weapons", "feature=combat");
    const front = readText(dir, SPEC).split("\n---\n")[0]!;
    commitAll(dir);
    await run(dir, "sync");
    git(dir, "apply", join(PROJECT_ROOT, "fixtures/drift/change.patch"));
    commitAll(dir);
    await replay("drift/response.json", dir, "sync", "--yes");
    assert.equal(readText(dir, SPEC).split("\n---\n")[0], front);
    const body = (s: string): string => s.slice(s.indexOf("\n---\n"));
    assert.equal(body(readText(dir, SPEC)), body(fixtureText(confirmed ? "drift/expected-disputed.md" : "drift/expected-observed.md")));
    if (!confirmed) continue;
    assert.equal((await run(dir, "resolve", LASER, "--intended")).code, 0);
    assert.equal(readText(dir, SPEC).split("\n---\n")[0], front.replace("LASER-01", "LASER-02"));
    assert.equal(body(readText(dir, SPEC)), body(fixtureText("drift/expected-intended.md")));
    const { requirements } = await loadRequirements(await resolveProject(dir));
    assert.deepEqual(requirements.find((r) => r.ruleId === "LASER-02")!.tags, { feature: ["lasers"] });
  }
});

test("copy carries tags along, onto the replacement of a disputed rule too", async () => {
  const source = disputed();
  put(source, { [SPEC]: tagContent(readText(source, SPEC)), ".speckeeper/project.toml": PROJECT_TOML, ".gitignore": ".speckeeper/local/\n" });
  commitAll(source);
  const into = async (side: string): Promise<{ dest: string; tags: [string, Requirement["tags"]][] }> => {
    const dest = repository();
    const report = (await json<CopyReport>(source, "copy", "--to", dest, "--disputed", side)).value;
    assert.equal(report.ok, true, report.message ?? "");
    assert.equal((await run(dest, "check")).code, 0);
    return { dest, tags: (await loadRequirements(await resolveProject(dest))).requirements.map((r) => [r.ruleId, r.tags]) };
  };
  const both = { feature: ["combat", "lasers"], layer: ["domain"] };
  const hit: [string, Requirement["tags"]] = ["HIT-01", { feature: ["combat"], layer: ["domain"] }];
  const autocannon: [string, Requirement["tags"]] = ["AUTOCANNON-01", { layer: ["domain"] }];
  assert.deepEqual((await into("as-written")).tags, [hit, ["LASER-01", both], autocannon]);
  assert.deepEqual((await into("proposed")).tags, [hit, autocannon, ["LASER-02", both]]);
  // Held back: nothing of the rule arrives, its tags included.
  const held = await into("hold");
  assert.deepEqual(held.tags, [hit, autocannon]);
  assert.ok(!readFileSync(join(held.dest, SPEC), "utf8").includes("LASER-01"));
});
