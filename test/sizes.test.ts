import assert from "node:assert/strict";
import { test } from "node:test";
import { addSizes, documentSize, estimateTokens, formatSize, parseDocument, projectSize } from "../src/documents/index.ts";
import type { SpecSize } from "../src/documents/index.ts";
import { ReviewModelSchema, loadReview } from "../src/review/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { sizeLine, sizeRows } from "../src/web/src/reader/sizes.ts";
import { spec } from "./helpers.ts";
import { folder, run } from "./temp.ts";

const parse = (text: string, path = "specs/a.md") => parseDocument(new TextEncoder().encode(text), path);
const sum = (s: SpecSize): number => s.rules.characters + s.examples.characters + s.prose.characters + s.decisions.characters + s.rest.characters;

const BEHAVIOR = spec({
  id: "combat.bombs",
  body: [
    "## Intent",
    "Bombs clear paths.",
    "",
    "## Requirements",
    "- [BOMB-01] A bomb explodes after three ticks.",
    "- [BOMB-02] {observed} Zwölf Bömbchen 💣.",
    "",
    "## Examples",
    "- [BOMB-01] Placed on tick 4, it explodes on tick 7.",
    "",
    "## Rationale",
    "Three ticks is long enough to walk away.",
    "",
    "## History",
    "- [BOMB-00] {retired} A bomb explodes at once.",
    "",
  ].join("\n"),
});

test("SIZE-01: a document's size is its rule text, examples, prose and the rest, in characters and estimated tokens, and the parts add up to the file", () => {
  const size = documentSize(parse(BEHAVIOR));
  // Rule text is the text alone: no bullet, ID or marker. A letter outside the basic plane is one character.
  assert.deepEqual(size.rules, { count: 2, characters: "A bomb explodes after three ticks.".length + 17, estimatedTokens: estimateTokens(34 + 17) });
  assert.deepEqual(size.examples, { count: 1, characters: "Placed on tick 4, it explodes on tick 7.".length, estimatedTokens: 10 });
  // Intent and the other section, without their headings; History is neither a rule in force nor prose.
  assert.deepEqual(size.prose, { count: 2, characters: "Bombs clear paths.".length + "Three ticks is long enough to walk away.".length, estimatedTokens: Math.round(58 / 4) });
  assert.deepEqual(size.decisions, { count: 0, characters: 0, estimatedTokens: 0 });
  assert.equal(size.total.characters, [...BEHAVIOR].length);
  assert.equal(sum(size), size.total.characters);
  assert.ok(size.rest.characters > 0);
  assert.equal(size.total.estimatedTokens, Math.round(size.total.characters / 4));
});

test("SIZE-01: the description of a sub-section is prose, its heading is not, and its rules are rules", () => {
  const text = spec({
    id: "combat.bombs",
    body: ["## Requirements", "- [BOMB-01] A bomb explodes after three ticks.", "", "### Blast shapes", "", "Every shape is centred on the bomb.", "", "- [SHAPE-01] A cross reaches two tiles.", "", "### Empty", ""].join("\n"),
  });
  const size = documentSize(parse(text));
  assert.deepEqual(size.prose, { count: 1, characters: "Every shape is centred on the bomb.".length, estimatedTokens: 9 });
  assert.equal(size.rules.count, 2);
  assert.equal(size.rules.characters, "A bomb explodes after three ticks.".length + "A cross reaches two tiles.".length);
  assert.equal(sum(size), size.total.characters);
});

test("SIZE-01: the entries of a decisions document are counted as decisions, not as prose, and its Intent stays prose", () => {
  const text = spec({
    id: "app.decisions",
    body: ["## Intent", "The few choices.", "", "## Decisions", "", "### Engine", "", "- **Choice today:** Godot.", "", "```", "### not an entry", "```", "", "### Speech", "", "- **Choice today:** None.", "", "## Open questions", "", "### Late cancel", "", "Nobody decided.", ""].join("\n"),
  }).replace("kind: behavior", "kind: decision");
  const size = documentSize(parse(text));
  assert.equal(size.decisions.count, 3);
  assert.equal(size.prose.count, 1);
  assert.equal(size.prose.characters, "The few choices.".length);
  assert.ok(size.decisions.characters > "- **Choice today:** Godot.".length * 2);
  assert.equal(sum(size), size.total.characters);
});

test("SIZE-01: the project's size is the documents added up, with tokens estimated from the sum; a file that is not UTF-8 is all rest", () => {
  const a = parse(BEHAVIOR);
  const b = parse(spec({ id: "b", body: "## Intent\nWhy.\n\n## Requirements\n- [B-01] One.\n" }), "specs/b.md");
  const broken = parseDocument(new Uint8Array([0xff, 0xfe, 0x41]), "specs/c.md");
  const project = projectSize([a, b, broken]);
  assert.deepEqual(project.documents.map((d) => [d.path, d.id]), [["specs/a.md", "combat.bombs"], ["specs/b.md", "b"], ["specs/c.md", null]]);
  assert.equal(project.tokensAreEstimates, true);
  assert.equal(project.total.rules.count, 3);
  assert.equal(project.total.rules.characters, documentSize(a).rules.characters + 4);
  assert.equal(project.total.total.characters, documentSize(a).total.characters + documentSize(b).total.characters + 3);
  assert.equal(project.total.total.estimatedTokens, Math.round(project.total.total.characters / 4));
  assert.deepEqual(documentSize(broken).rest, { characters: 3, estimatedTokens: 1 });
  assert.deepEqual(addSizes([]).total, { characters: 0, estimatedTokens: 0 });
});

test("SIZE-01: status prints a size line per document and a total, says that tokens are estimates, and carries the same figures under --json", async () => {
  const dir = folder({ "specs/a.md": BEHAVIOR, "specs/b.md": spec({ id: "b", body: "## Intent\nWhy.\n\n## Requirements\n- [B-01] One.\n" }) });
  const model = ReviewModelSchema.parse(JSON.parse((await run(dir, "status", "--json")).out));
  const expected = projectSize([parse(BEHAVIOR), parse(spec({ id: "b", body: "## Intent\nWhy.\n\n## Requirements\n- [B-01] One.\n" }), "specs/b.md")]);
  assert.deepEqual(model.sizes, expected);
  const { out } = await run(dir, "status");
  assert.match(out, /Size by document \(tokens are estimates: characters divided by 4\):/);
  assert.ok(out.includes(`  combat.bombs: ${formatSize(expected.documents[0]!.size)}`));
  assert.ok(out.includes(`  Total in 2 documents: ${formatSize(expected.total)}`));
  assert.match(formatSize(expected.total), /^rules 3 \(55 characters, about 14 tokens\); examples 1 \(.*\); prose 3 \(.*\); rest [\d,]+ characters, about [\d,]+ tokens; total [\d,]+ characters, about [\d,]+ tokens$/);
  // What the workspace reads is the same model.
  assert.deepEqual((await loadReview(await resolveProject(dir))).sizes, expected);
});

test("UI-19: the reader's rows are rules, examples, prose, decisions, the rest and the total, each with characters and estimated tokens, and counts where there is something to count", () => {
  const size = documentSize(parse(BEHAVIOR));
  const rows = sizeRows(size);
  assert.deepEqual(rows.map((r) => [r.part, r.count]), [["rules", 2], ["examples", 1], ["prose", 2], ["decisions", 0], ["rest", null], ["total", null]]);
  assert.equal(rows.slice(0, 5).reduce((n, r) => n + r.characters, 0), rows[5]!.characters);
  assert.deepEqual(rows.map((r) => r.estimatedTokens), rows.map((r) => Math.round(r.characters / 4)));
  assert.equal(sizeLine(size), `2 rules, about 13 tokens of rule text, 10 of examples, 15 of prose, about ${size.total.estimatedTokens.toLocaleString("en-US")} in all`);
});
