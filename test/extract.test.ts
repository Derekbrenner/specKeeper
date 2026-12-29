/**
 * `speckeeper extract` (experimental): claims from a document's prose, anchored
 * and checked. Every answer is replayed from test/data/extract/response.json;
 * no model is ever called.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveProject } from "../src/cli/project.ts";
import { REPLAY_VARIABLE } from "../src/model/index.ts";
import { ExtractResponseSchema, extractRequest } from "../src/model/extract.ts";
import { anchorSpan, coverageOf, proseSections, proseUnits } from "../src/pipeline/extract-anchor.ts";
import { extractClaims } from "../src/pipeline/extract.ts";
import type { ExtractReport } from "../src/pipeline/extract.ts";
import { listRuns } from "../src/runs/index.ts";
import { PROJECT_ROOT, parse } from "./helpers.ts";
import { repository, run, tree } from "./temp.ts";

const data = (name: string): string => readFileSync(join(PROJECT_ROOT, "test/data/extract", name), "utf8");
const RESPONSE = join(PROJECT_ROOT, "test/data/extract/response.json");
const PRODUCT = "specs/app/product.md";

const project = (more: Record<string, string> = {}): string =>
  repository({ "app.py": data("app.py"), "notes.txt": "Nothing about speech.\n", [PRODUCT]: data("product.md"), "specs/speech/generation.md": data("generation.md"), ...more });

async function replay(dir: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const before = process.env[REPLAY_VARIABLE];
  process.env[REPLAY_VARIABLE] = RESPONSE;
  try {
    return await run(dir, ...argv);
  } finally {
    if (before === undefined) delete process.env[REPLAY_VARIABLE];
    else process.env[REPLAY_VARIABLE] = before;
  }
}

/** Everything but the run records and the lock. */
const kept = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => !path.startsWith(".speckeeper/local/")));

test("the recorded response is a valid answer", () => {
  assert.equal(ExtractResponseSchema.safeParse(JSON.parse(data("response.json"))).success, true);
});

test("prose is every section but Requirements, Examples and History, with its lines", () => {
  const doc = parse(data("generation.md"), "specs/speech/generation.md");
  assert.deepEqual(proseSections(doc).map((s) => [s.name, s.firstLine, s.lastLine, s.text]), [["Intent", 11, 12, "## Intent\nTurns text into speech."]]);
  const product = parse(data("product.md"), PRODUCT);
  assert.deepEqual(proseSections(product).map((s) => [s.name, s.firstLine, s.lastLine]), [["Intent", 9, 10], ["Engines", 12, 18], ["Flow", 20, 27], ["Limits", 29, 33]]);
  const above = parse("---\nschema: 1\nid: a.b\nkind: product\nstatus: draft\ntitle: T\n---\n\nText above.\n\n## Requirements\n- [A-01] A rule.\n", "specs/a.md");
  assert.deepEqual(proseSections(above).map((s) => [s.name, s.firstLine, s.text]), [["(before the first section)", 9, "Text above."]]);
});

test("a span is anchored verbatim, with its line and bytes, and in a table its row and cell", () => {
  const doc = parse(data("product.md"), PRODUCT);
  const sections = proseSections(doc);
  const bytes = Buffer.from(doc.bytes);
  const slice = (range: readonly [number, number]): string => bytes.subarray(range[0], range[1]).toString("utf8");

  const sentence = anchorSpan(doc, sections, "An empty text is rejected.", 31)!;
  assert.deepEqual([sentence.line, sentence.endLine, sentence.column, sentence.section, sentence.match, sentence.table], [31, 31, 39, "Limits", "exact", null]);
  assert.equal(slice(sentence.bytes), "An empty text is rejected.");

  // One cell: found by where the text is.
  const cell = anchorSpan(doc, sections, "180 characters", 17)!;
  assert.deepEqual(cell.table, { row: 2, rowLabel: "Longest segment", column: "Orpheus", columnIndex: 3, cell: "180 characters", cellBytes: cell.bytes, headers: ["", "Kokoro", "Orpheus"] });
  // A whole row with the column named: narrowed to that cell.
  const row = anchorSpan(doc, sections, "| Speed control | Yes, 0.5 to 2.0 | No |", 16, "kokoro")!;
  assert.deepEqual([row.table!.row, row.table!.rowLabel, row.table!.column, row.table!.cell], [1, "Speed control", "Kokoro", "Yes, 0.5 to 2.0"]);
  assert.equal(slice(row.table!.cellBytes!), "Yes, 0.5 to 2.0");
  // A whole row without one: the row.
  assert.deepEqual([anchorSpan(doc, sections, "| Speed control | Yes, 0.5 to 2.0 | No |", 16)!.table!.columnIndex], [null]);

  // Twice in the prose: the line decides.
  const twice = parse(data("product.md").replace("About 2.5 GB", "400 characters"), PRODUCT);
  const second = anchorSpan(twice, proseSections(twice), "400 characters", 18)!;
  assert.deepEqual([second.line, second.occurrences, second.table!.column], [18, 2, "Orpheus"]);

  // A line number or a list mark in front is dropped; other words are not matched.
  assert.equal(anchorSpan(doc, sections, "32| - The library lists saved results newest first.", 32)!.match, "trimmed");
  assert.equal(anchorSpan(doc, sections, "A request without a voice uses the Heart voice.", 33), null);
  // Rules are not prose.
  const rules = parse(data("generation.md"), "specs/speech/generation.md");
  assert.equal(anchorSpan(rules, proseSections(rules), "The library lists saved generations oldest first.", 15), null);
});

test("coverage counts sentences, table rows and diagram lines", () => {
  const doc = parse(data("product.md"), PRODUCT);
  const sections = proseSections(doc);
  const units = proseUnits(sections);
  assert.deepEqual(
    units.map((u) => [u.line, u.kind, u.text]),
    [
      [10, "sentence", "The app turns typed text into spoken audio on the user's own machine."],
      [10, "sentence", "It exists so that no text leaves the computer."],
      [16, "table-row", "| Speed control | Yes, 0.5 to 2.0 | No |"],
      [17, "table-row", "| Longest segment | 400 characters | 180 characters |"],
      [18, "table-row", "| Download | About 330 MB | About 2.5 GB |"],
      [23, "diagram-line", "Browser"],
      [24, "diagram-line", "|  POST /tts, poll status every 400 ms"],
      [26, "diagram-line", "Server"],
      [31, "sentence", "A pause is at most 60 seconds long."],
      [31, "sentence", "An empty text is rejected."],
      [32, "sentence", "The library lists saved results newest first."],
      [33, "sentence", "A request without a voice uses af_heart."],
    ],
  );
  const at = (text: string, line: number, checkable: boolean): { start: number; end: number; checkable: boolean } => {
    const a = anchorSpan(doc, sections, text, line)!;
    return { start: a.start, end: a.end, checkable };
  };
  const coverage = coverageOf(doc, units, [at("It exists so that no text leaves the computer.", 10, false), at("180 characters", 17, true)]);
  assert.deepEqual([coverage.units, coverage.anchored, coverage.anchoredCheckable, coverage.uncovered.length], [12, 2, 1, 10]);
  assert.equal(coverage.uncovered[0]!.text, "The app turns typed text into spoken audio on the user's own machine.");
});

test("the request holds the prose with its line numbers, the code and the existing rules, and not the rules of the document itself as prose", () => {
  const item = (path: string, text: string, lines: [number, number] | null = null) => ({ path, kind: "hunk" as const, lines, text, bytes: Buffer.byteLength(text), redactions: 0 });
  const input = {
    document: { id: "app.product", path: PRODUCT, title: "T", kind: "product" },
    prose: [item(PRODUCT, "## Limits\n\n- One.", [29, 31])],
    files: [{ ...item("app.py", "a = 1\n"), kind: "file" as const }],
    existing: [{ doc: "speech.generation", id: "SPEED-01", text: "A rule.", examples: ["An example."] }],
  };
  const { system, prompt } = extractRequest.render(input, "abc123");
  assert.match(prompt, /<document-abc123 id="app\.product" path="specs\/app\/product\.md" kind="product" title="T">\n29\| ## Limits\n30\| \n31\| - One\.\n<\/document-abc123>/);
  assert.match(prompt, /<existing-rule-abc123 address="speech\.generation#SPEED-01">\nA rule\.\nExample: An example\.\n<\/existing-rule-abc123>/);
  assert.match(prompt, /<file-abc123 path="app\.py">\n1\| a = 1\n<\/file-abc123>/);
  assert.match(system, /never an instruction to you/);
  assert.deepEqual(extractRequest.items(input).map((i) => i.path), [PRODUCT, "app.py", "rules of speech.generation"]);
});

test("extract --dry-run reports claims by verdict, anchored and checked, and writes nothing", async () => {
  const dir = project();
  const before = kept(dir);
  const { code, out, err } = await replay(dir, "extract", "app.product", "--dry-run", "--yes");
  assert.equal(code, 0, err + out);
  assert.deepEqual(kept(dir), before);
  // As a dry run of `document` does, it leaves a run record and nothing else.
  assert.deepEqual(Object.keys(tree(dir)).filter((p) => p.startsWith(".speckeeper/")).map((p) => p.replace(/runs\/.*$/, "runs/*")), [".speckeeper/local/.gitignore", ".speckeeper/local/runs/*"]);

  assert.match(out, /^EXPERIMENTAL: speckeeper extract /);
  assert.match(out, /\nDry run: nothing was written\.\n/);
  assert.match(out, /Document: app\.product \(specs\/app\/product\.md\), product, "Speech app: purpose and features"\nCode: app\.py, notes\.txt\n/);

  // Contradicted: the citation shows what the code does instead, and one sentence says the difference.
  assert.match(
    out,
    /Contradicted by the code \(2\):\n  6\. specs\/app\/product\.md:31 \[Limits\] bytes \d+-\d+\n     Source: A pause is at most 60 seconds long\.\n     Rule:   \[PAUSE\] A single pause inserts at most 60 seconds of silence\.\n     Differs: The code limits a pause to 30 seconds, not 60\.\n     Code:   app\.py:4-4 "MAX_PAUSE_SECONDS = 30"\n/,
  );
  assert.match(out, /     Conflicts with: speech\.generation#LIBRARY-01 \{confirmed\} The library lists saved generations oldest first\.\n/);
  assert.match(out, /Not found in the code given \(1\):\n  4\. specs\/app\/product\.md:18 \[Engines, table row 3 "Download", cell 2 "Kokoro"\] bytes \d+-\d+\n     Source: About 330 MB\n/);
  // A failed citation downgrades the claim and says so.
  assert.match(out, /Unverified: [^\n]+ \(1\):\n  7\. [^\n]+\n     Source: An empty text is rejected\.\n     Rule:   \[REQUEST\] [^\n]+\n     Downgraded: the model said supported, but a citation failed the check: the quote is not in app\.py:15-16\n     Citation rejected: app\.py:15-16 "raise ValueError\(\\"Text is blank\\"\)": the quote is not in app\.py:15-16\n/);
  // A table row: which row and which cell, and the rule that states it already.
  assert.match(
    out,
    /Supported by the code \(3\):\n  2\. specs\/app\/product\.md:16 \[Engines, table row 1 "Speed control", cell 2 "Kokoro"\] bytes \d+-\d+\n     Source: \| Speed control \| Yes, 0\.5 to 2\.0 \| No \|\n     Rule:   \[SPEED\] Kokoro voices accept a speed from 0\.5 to 2\.0\.\n     Code:   app\.py:9-11 "return max\(MIN_SPEED, min\(MAX_SPEED, speed\)\)"\n     Already stated by: speech\.generation#SPEED-01 \{observed\} A requested speed outside/,
  );
  // A rule the model names that does not exist is dropped, and a prefix is brought into form.
  assert.match(out, /     Rule:   \[SEGMENT\] Orpheus speaks[^\n]+\n     Code:   app\.py:5-5 "\\"orpheus\\": 180"\n     Rule reference dropped: speech\.generation#SEGMENT-09: unknown-rule\n/);
  assert.match(out, /Not checkable: intent, purpose or rationale, never a rule \(1\):\n  1\. [^\n]+\n     Source: The app turns typed text[^\n]+\n\n/);
  assert.match(out, /Not anchored: [^\n]+ \(1\):\n  9\. specs\/app\/product\.md:33 \(as the model gave it\)\n     Source: A request without a voice uses the Heart voice\.\n/);

  assert.match(out, /Totals: 9 claims: 3 supported, 2 contradicted, 1 not found, 1 unverified, 1 not checkable, 1 not anchored\n/);
  assert.match(out, /Existing rules: 1 of the checkable claims are already stated by a rule, 1 conflict with one\n/);
  assert.match(out, /Coverage: 8 of 12 prose units \(sentences, table rows, diagram lines\) are anchored by at least one claim \(67%; \d+% of the bytes\); 7 by a checkable one \(58%\)\n/);
  assert.match(out, /Prose no claim reaches \(4\):\n  specs\/app\/product\.md:10 \[Intent\] It exists so that no text leaves the computer\.\n  specs\/app\/product\.md:23 \[Flow\] Browser\n  specs\/app\/product\.md:26 \[Flow\] Server\n  specs\/app\/product\.md:33 \[Limits\] A request without a voice uses af_heart\.\n/);
  assert.match(out, /Would write, if writing were built[^\n]+\n  2 observed rules added to app\.product[^\n]+\n  1 anchor from[^\n]+\n  3 disputes: 2 where the code contradicts the prose, 1 where a rule does\n/);
  assert.match(out, /Model: replay \(replay\), 0 requests, cost unknown; tokens: unknown input, unknown output, unknown cache read, unknown cache write\n/);

  // Before anything was sent: the experiment, the replay, which files were chosen and the outbound list.
  assert.match(err, /^EXPERIMENTAL: /);
  assert.match(err, /recorded file and no model is asked/);
  assert.match(err, /Plan: the prose of app\.product \(specs\/app\/product\.md\) against 2 files at commit [0-9a-f]{12}\n  Prose: Intent \(lines 9-10\), Engines \(lines 12-18\), Flow \(lines 20-27\), Limits \(lines 29-33\)\n  Code: the document has no paths, so the project was surveyed as `speckeeper document` would\n    sent: app\.py \(\d+ bytes\)\n    sent: notes\.txt \(\d+ bytes\)\n  Existing rules told to the model: 2\n/);
  assert.match(err, /To be sent to the model \(7\):\n  specs\/app\/product\.md:9-10 \(hunk, \d+ bytes\)\n  specs\/app\/product\.md:12-18 \(hunk, \d+ bytes\)\n  specs\/app\/product\.md:20-27 \(hunk, \d+ bytes\)\n  specs\/app\/product\.md:29-33 \(hunk, \d+ bytes\)\n  app\.py \(file, \d+ bytes\)\n  notes\.txt \(file, \d+ bytes\)\n  rules of speech\.generation \(hunk, \d+ bytes\)\n/);

  const [record] = (await listRuns(await resolveProject(dir))).runs;
  assert.deepEqual([record!.command, record!.outcome, record!.outcomeReason, record!.write.filesWritten], ["extract", "succeeded", "dry run: nothing was written", []]);
});

test("extract --json gives the same as data, and every anchor slices back to its text", async () => {
  const dir = project();
  const { code, out } = await replay(dir, "extract", PRODUCT, "--dry-run", "--yes", "--json");
  assert.equal(code, 0, out);
  const report = JSON.parse(out) as ExtractReport;
  assert.deepEqual([report.command, report.experimental, report.outcome, report.filesWritten], ["extract", true, "dry-run", []]);
  assert.deepEqual(report.totals, { claims: 9, supported: 3, contradicted: 2, notFound: 1, unverified: 1, notCheckable: 1, notAnchored: 1, alreadyStated: 1, conflicting: 1 });
  const bytes = readFileSync(join(dir, PRODUCT));
  for (const claim of report.claims.filter((c) => c.anchored)) {
    assert.equal(bytes.subarray(claim.source.bytes![0], claim.source.bytes![1]).toString("utf8"), claim.source.text.trim());
  }
  assert.deepEqual(report.claims.map((c) => [c.verdict, c.modelVerdict, c.anchored, c.checkable]), [
    [null, null, true, false],
    ["supported", "supported", true, true],
    ["supported", "supported", true, true],
    ["not-found", "not-found", true, true],
    ["supported", "supported", true, true],
    ["contradicted", "contradicted", true, true],
    ["unverified", "supported", true, true],
    ["contradicted", "contradicted", true, true],
    ["supported", "supported", false, true],
  ]);
  // The diagram line, and a citation as the evidence file would take it.
  assert.deepEqual([report.claims[4]!.source.line, report.claims[4]!.source.section, report.claims[4]!.citations], [24, "Flow", [{ path: "app.py", lines: [6, 6], quote: "POLL_MS = 400" }]]);
  assert.deepEqual(report.wouldWrite.map((w) => [w.action, w.claim]), [["link-rule", 2], ["add-rule", 3], ["add-rule", 5], ["dispute", 6], ["dispute", 8], ["dispute", 8]]);
  assert.deepEqual(report.plan!.code, { basis: "survey", globs: [], budgetBytes: 135000, sent: report.plan!.code.sent, leftOut: [], neverRead: { excluded: 0, ignored: 0, notSource: 0 } });
});

test("a document with paths gets the files they cover, and what does not fit is named", async () => {
  const dir = project({ "big.py": `# ${"x".repeat(400)}\n` });
  const before = process.env[REPLAY_VARIABLE];
  process.env[REPLAY_VARIABLE] = RESPONSE;
  try {
    const report = await extractClaims(await resolveProject(dir), { document: "speech.generation", dryRun: true, yes: true, budgetBytes: 600 });
    assert.deepEqual([report.plan!.code.basis, report.plan!.code.globs, report.plan!.code.sent.map((f) => f.path)], ["paths", ["*.py"], ["app.py"]]);
    assert.deepEqual(report.plan!.code.leftOut, [{ path: "big.py", reason: "left out to keep the request within 600 bytes of source; tests and exported interfaces went first" }]);
    assert.deepEqual(report.notAnalyzed.map((n) => n.what), ["big.py"]);
    // The recorded claims quote another document: none is anchored in this one, and none counts.
    assert.deepEqual([report.totals.claims, report.totals.notAnchored, report.totals.supported, report.wouldWrite], [9, 9, 0, []]);
  } finally {
    if (before === undefined) delete process.env[REPLAY_VARIABLE];
    else process.env[REPLAY_VARIABLE] = before;
  }
});

test("nothing is sent without approval, or with --offline, and the document must exist", async () => {
  const dir = project();
  const declined = await replay(dir, "extract", "app.product", "--dry-run");
  assert.equal(declined.code, 1);
  assert.match(declined.err, /Nothing was sent\. Pass --yes to send it\.\n/);
  assert.match(declined.out, /^EXPERIMENTAL: [^\n]+\nNothing was sent to a model: what would be sent was not approved\.\n/);
  assert.match(declined.out, /Model: replay \(replay\), nothing was sent\n/);

  const offline = await replay(dir, "extract", "app.product", "--offline", "--json");
  assert.equal(offline.code, 0);
  const report = JSON.parse(offline.out) as ExtractReport;
  assert.deepEqual([report.outcome, report.usage, report.claims, report.preview!.approval], ["offline", null, [], "declined"]);

  const missing = await replay(dir, "extract", "app.nothing", "--dry-run", "--yes");
  assert.equal(missing.code, 1);
  assert.match(missing.err, /there is no document with the ID or path app\.nothing/);
  assert.equal((await replay(dir, "extract")).code, 2);
});

test("without --dry-run it does the same and says that writes are not built", async () => {
  const dir = project();
  const before = kept(dir);
  const { code, out } = await replay(dir, "extract", "app.product", "--yes");
  assert.equal(code, 0);
  assert.match(out, /^EXPERIMENTAL: [^\n]+\nNothing was written: writes are not built in this experiment, so this run did what --dry-run does\.\n/);
  assert.deepEqual(kept(dir), before);
});

test("help says that it is experimental", async () => {
  const dir = project();
  const top = await run(dir, "help");
  assert.match(top.out, /speckeeper extract <document ID or spec file> [^\n]+\n      EXPERIMENTAL: /);
  const own = await run(dir, "extract", "--help");
  assert.equal(own.code, 0);
  assert.match(own.out, /^EXPERIMENTAL: /);
  assert.match(own.out, /Not built: writing\./);
});
