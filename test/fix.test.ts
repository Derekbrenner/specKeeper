import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { CheckReport } from "../src/cli/check.ts";
import { digestText, serializeEvidence } from "../src/evidence/index.ts";
import type { RuleEvidence } from "../src/evidence/index.ts";
import { spec, withoutAdvice } from "./helpers.ts";
import { folder, put, readText, repository, run, tree } from "./temp.ts";

const PATH = "specs/combat/weapons.md";
const EVIDENCE = ".speckeeper/evidence/combat.weapons.json";
const BASE = spec({ body: "## Intent\nWhy.\n\n## Requirements\n- [HIT-01] {observed} A miss deals no damage.\n\n## Examples\n- [HIT-01] Given a miss, health is unchanged.\n" });
const SHIELD = BASE.replace("no damage.\n", "no damage.\n- [SHIELD] Shields absorb damage before health.\n") + "- [SHIELD] Given 5 shield and 8 damage, health drops by 3.\n";
const entry = (text: string): RuleEvidence => ({ origin: "document", commit: "unknown", time: null, model: "m", digest: digestText(text), sources: [], tests: [] });
const evidence = (rules: Record<string, RuleEvidence>): string => serializeEvidence({ schema: 1, document: "combat.weapons", rules, rejected: [] });
const HIT = evidence({ "HIT-01": entry("A miss deals no damage.") });

test("NEW-07: check --fix numbers a [SHIELD] rule and example someone just typed", async () => {
  const dir = repository({ [PATH]: BASE, [EVIDENCE]: HIT });
  put(dir, { [PATH]: SHIELD });
  const before = tree(dir);
  const dry = await run(dir, "check", "--fix", "--dry-run");
  assert.equal(dry.code, 0);
  assert.match(dry.out, /\+- \[SHIELD-01\] Shields absorb/);
  assert.deepEqual(tree(dir), before);

  const { code, out } = await run(dir, "check", "--fix", "--json");
  assert.equal(code, 0, out);
  const report = JSON.parse(out) as CheckReport;
  assert.deepEqual(report.fix!.rules.allocated, [{ from: "combat.weapons#SHIELD", to: "combat.weapons#SHIELD-01" }]);
  assert.deepEqual(report.fix!.filesWritten, [PATH]);
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(report.documents[0]!.rules, { confirmed: 1, observed: 1, disputed: 0, archived: 0 });
  assert.equal(readText(dir, PATH), SHIELD.replaceAll("[SHIELD]", "[SHIELD-01]"));
  assert.equal(readText(dir, EVIDENCE), HIT, "a confirmed rule needs no evidence");
  assert.equal(withoutAdvice((await run(dir, "check", "--fix")).out), "Nothing was written.\nOK: 1 document under specs/, 0 errors, 0 notes\n");
});

test("check --fix keeps CRLF", async () => {
  const dir = repository({ [PATH]: SHIELD.replaceAll("\n", "\r\n"), [EVIDENCE]: HIT });
  assert.equal((await run(dir, "check", "--fix")).code, 0);
  assert.equal(readText(dir, PATH), SHIELD.replaceAll("[SHIELD]", "[SHIELD-01]").replaceAll("\n", "\r\n"));
});

test("two rules sharing one bare tag are explained, not guessed at, and other files are still fixed", async () => {
  const twice = SHIELD.replace("## Examples", "- [SHIELD] Shields recharge.\n\n## Examples");
  const other = "specs/z.md";
  const dir = repository({ [PATH]: twice, [EVIDENCE]: HIT, [other]: spec({ id: "z", body: "## Requirements\n- [ONE] One.\n" }) });
  const { code, out } = await run(dir, "check", "--fix");
  assert.equal(code, 1);
  assert.match(out, /several rules are tagged \[SHIELD\][^\n]*number them by hand/);
  assert.equal(readText(dir, PATH), twice);
  assert.match(readText(dir, other), /\[ONE-01\]/);
});

test("check reports evidence that no longer matches and --fix repairs it from the Markdown", async () => {
  const sure = BASE.replace("[HIT-01] {observed} A miss deals no damage.", "[HIT-01] A miss does no harm.");
  const stale = evidence({ "HIT-01": entry("A miss deals no damage."), "GONE-01": entry("Gone.") });
  const orphan = serializeEvidence({ schema: 1, document: "old.doc", rules: { "A-01": entry("A.") }, rejected: [] });
  const dir = repository({ [PATH]: sure, [EVIDENCE]: stale, ".speckeeper/evidence/old.doc.json": orphan });
  const before = tree(dir);
  const plain = await run(dir, "check", "--json");
  assert.equal(plain.code, 0, "Markdown is authoritative, so these are notes");
  assert.deepEqual((JSON.parse(plain.out) as CheckReport).diagnostics.map((d) => `${d.path}:${d.line} ${d.code}`), [
    `${EVIDENCE}:1 evidence-without-rule`,
    ".speckeeper/evidence/old.doc.json:1 evidence-without-document",
    `${PATH}:13 evidence-mismatch`,
  ]);
  assert.deepEqual(tree(dir), before);
  const fixed = await run(dir, "check", "--fix", "--json");
  assert.equal(fixed.code, 0);
  const report = JSON.parse(fixed.out) as CheckReport;
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.fix!.evidenceRepaired.length, 3);
  assert.deepEqual(report.fix!.filesWritten, [EVIDENCE, ".speckeeper/evidence/old.doc.json"]);
  // The document is gone and so is the evidence of its rule. The ID stays spent, should the document be written again (DOC-03).
  assert.deepEqual(JSON.parse(readText(dir, ".speckeeper/evidence/old.doc.json")), { schema: 1, document: "old.doc", rules: {}, spent: ["A-01"] });
  assert.equal(readText(dir, PATH), sure);
});

test("evidence of a document that cannot be read is not taken for orphaned", async () => {
  const dir = repository({ [PATH]: "---\nid: [broken\n---\n", [EVIDENCE]: HIT });
  const { code } = await run(dir, "check", "--fix");
  assert.equal(code, 1);
  assert.equal(readText(dir, EVIDENCE), HIT);
  // Nor is it when the whole spec root is missing.
  rmSync(join(dir, "specs"), { recursive: true });
  await run(dir, "check", "--fix");
  assert.equal(readText(dir, EVIDENCE), HIT);
});

test("DOC-07: deleting the evidence leaves the document valid and check silent", async () => {
  const dir = repository({ [PATH]: BASE });
  assert.equal(withoutAdvice((await run(dir, "check")).out), "OK: 1 document under specs/, 0 errors, 0 notes\n");
});

test("without Git check --fix shows the diff and needs --yes", async () => {
  const dir = folder({ [PATH]: SHIELD, [EVIDENCE]: HIT });
  const no = await run(dir, "check", "--fix");
  assert.equal(no.code, 1);
  assert.match(no.err, /\+- \[SHIELD-01\][\s\S]*Pass --yes/);
  assert.equal(readText(dir, PATH), SHIELD);
  assert.equal((await run(dir, "check", "--fix", "--yes")).code, 0);
  assert.match(readText(dir, PATH), /SHIELD-01/);
  assert.equal((await run(dir, "check", "--dry-run")).code, 2);
});

test("check --fix takes out rule_tags entries that name no rule, and leaves every other tag as it was", async () => {
  const tags = "tags:\n  feature: combat\nrule_tags:\n  # kept\n  HIT-01: { layer: domain }\n  GONE-01: { layer: ui }\n  OLD-01: { layer: old }\n  SHIELD: { layer: shields }\n  GONE-02:\n    layer: ui";
  const body = "## Intent\nWhy.\n\n## Requirements\n- [HIT-01] {observed} A miss deals no damage.\n- [SHIELD] Shields absorb damage before health.\n\n## Examples\n- [HIT-01] Given a miss, health is unchanged.\n- [SHIELD] Given 5 shield and 8 damage, health drops by 3.\n\n## History\n- [OLD-01] {retired} Old.\n";
  const dir = repository({ [PATH]: spec({ extra: tags, body }), [EVIDENCE]: HIT });
  const noted = await run(dir, "check");
  assert.equal(noted.out.match(/\[tags-without-rule\]/g)?.length, 2, noted.out);

  const dry = await run(dir, "check", "--fix", "--dry-run");
  assert.match(dry.out, /-  GONE-01: \{ layer: ui \}\n/);
  assert.equal(readText(dir, PATH), spec({ extra: tags, body }));

  const { code, out } = await run(dir, "check", "--fix", "--json");
  assert.equal(code, 0, out);
  const report = JSON.parse(out) as CheckReport;
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(report.fix!.rules.tagged, ["combat.weapons"]);
  // A rule in History keeps its entry, a rule that just got its number takes its entry along, and the comment stays.
  const kept = "tags:\n  feature: combat\nrule_tags:\n  # kept\n  HIT-01: { layer: domain }\n  OLD-01: { layer: old }\n  SHIELD-01: { layer: shields }";
  assert.equal(readText(dir, PATH), spec({ extra: kept, body: body.replaceAll("[SHIELD]", "[SHIELD-01]") }));
  assert.equal(withoutAdvice((await run(dir, "check", "--fix")).out), "Nothing was written.\nOK: 1 document under specs/, 0 errors, 0 notes\n");

  // Left with nothing in it, rule_tags goes too.
  const only = repository({ [PATH]: spec({ extra: "rule_tags:\n  GONE-01: { layer: ui }", body: body.replaceAll("SHIELD", "SHIELD-01") }), [EVIDENCE]: HIT });
  assert.equal((await run(only, "check", "--fix")).code, 0);
  assert.equal(readText(only, PATH), spec({ body: body.replaceAll("SHIELD", "SHIELD-01") }));
});

test("DOC-01: two files with one document ID fail validation, and no command writes to either", async () => {
  const other = "specs/combat/copy.md";
  const dir = repository({ [PATH]: SHIELD, [other]: SHIELD, [EVIDENCE]: HIT });
  const before = tree(dir);
  const check = await run(dir, "check");
  assert.equal(check.code, 1);
  assert.match(check.out, /document ID combat\.weapons is used by 2 files/);
  // Numbering the bare tags, confirming and adding would each write to one of the two.
  for (const argv of [["check", "--fix", "--yes"], ["confirm", "combat.weapons#HIT-01", "--yes"], ["add", "combat.weapons", "--text", "A new rule.", "--example", "An example.", "--prefix", "NEW", "--yes"]]) {
    const { code, out, err } = await run(dir, ...argv);
    assert.notEqual(code, 0, argv.join(" ") + out + err);
    assert.deepEqual(Object.fromEntries(Object.entries(tree(dir)).filter(([p]) => !p.startsWith(".speckeeper/local/"))), before, argv.join(" "));
  }
});
