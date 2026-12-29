import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseDocument } from "../src/documents/index.ts";
import { EditOperationSchema, applyOperation, applyOperations, createDocument, parseOperation } from "../src/edits/index.ts";
import type { EditFailure, EditOperation, EditResult, EditSuccess } from "../src/edits/index.ts";
import { PROJECT_ROOT, assertSpansExact, spec, text, utf8 } from "./helpers.ts";

const read = (path: string): Buffer => readFileSync(join(PROJECT_ROOT, "fixtures", path));
const json = (path: string): any => JSON.parse(read(path).toString("utf8"));

function ok(result: EditResult): EditSuccess {
  if (!result.ok) assert.fail(`${result.error.reason}: ${result.error.message}`);
  assertSpansExact(result.document);
  assert.ok(Buffer.from(result.document.bytes).equals(Buffer.from(result.bytes)), "the returned document is the returned bytes");
  return result;
}
function refused(result: EditResult): EditFailure {
  if (result.ok) assert.fail(`expected a refusal, got:\n${text(result.bytes)}`);
  return result.error;
}
/** Applies operations to a string and returns the new string. */
function edit(content: string, ...ops: EditOperation[]): string {
  return text(ok(applyOperations(utf8(content), ops)).bytes);
}
function sameBytes(actual: Uint8Array, expected: Uint8Array): void {
  assert.equal(text(actual), text(expected));
  assert.ok(Buffer.from(actual).equals(Buffer.from(expected)));
}
const crlf = (bytes: Uint8Array): Buffer => Buffer.from(text(bytes).replace(/\n/g, "\r\n"), "utf8");

const ADD_LASER: EditOperation = {
  op: "add",
  id: "LASER-01",
  label: "confirmed",
  text: "A valid laser hit applies damage on the firing tick.",
  example: "Given a valid laser hit on tick 42, target health decreases on tick 42.",
};
const proposed = json("drift/response.json").findings[0].proposed as { text: string; example: string };

// --- Fixtures, byte for byte --------------------------------------------------

test("APP-02: patch/before.md plus confirmed LASER-01 is patch/after.md", () => {
  const result = ok(applyOperation(read("patch/before.md"), ADD_LASER));
  sameBytes(result.bytes, read("patch/after.md"));
  assert.deepEqual(result.effects, [{ op: "add", id: "LASER-01", label: "confirmed", changed: true }]);
  assert.equal(result.changed, true);
  // The same with the ID allocated from its prefix.
  const { id: _id, ...rest } = ADD_LASER as Extract<EditOperation, { op: "add" }>;
  sameBytes(ok(applyOperation(read("patch/before.md"), { ...rest, prefix: "LASER" })).bytes, read("patch/after.md"));
});

test("APP-02: the same add on a CRLF copy ends both new lines in CRLF", () => {
  const result = ok(applyOperation(crlf(read("patch/before.md")), ADD_LASER));
  sameBytes(result.bytes, crlf(read("patch/after.md")));
  assert.ok(text(result.bytes).includes("[LASER-01] A valid laser hit applies damage on the firing tick.\r\n"));
  assert.ok(!/[^\r]\n/.test(text(result.bytes)));
});

test("NEW-08: confirming LASER-01 gives document/expected-confirmed.md", () => {
  const result = ok(applyOperation(read("document/expected.md"), { op: "set-marker", id: "LASER-01", label: "confirmed" }));
  sameBytes(result.bytes, read("document/expected-confirmed.md"));
  assert.deepEqual(result.effects, [{ op: "set-marker", id: "LASER-01", from: "observed", to: "confirmed", changed: true }]);
});

test("GIT-05: rewriting observed LASER-01 and its example gives drift/expected-observed.md", () => {
  const op: EditOperation = { op: "rewrite", id: "LASER-01", text: proposed.text, example: proposed.example, expectLabel: "observed" };
  sameBytes(ok(applyOperation(read("document/expected.md"), op)).bytes, read("drift/expected-observed.md"));
  // The guard refuses the same rewrite once the rule is confirmed.
  const error = refused(applyOperation(read("document/expected-confirmed.md"), op));
  assert.deepEqual([error.reason, error.id, error.operationIndex], ["label-mismatch", "LASER-01", 0]);
});

test("GIT-05: disputing confirmed LASER-01 gives drift/expected-disputed.md, and back", () => {
  const disputed = ok(applyOperation(read("document/expected-confirmed.md"), { op: "set-marker", id: "LASER-01", label: "disputed" }));
  sameBytes(disputed.bytes, read("drift/expected-disputed.md"));
  const back = ok(applyOperation(disputed.bytes, { op: "set-marker", id: "LASER-01", label: "confirmed" }));
  sameBytes(back.bytes, read("document/expected-confirmed.md"));
  const observed = ok(applyOperation(disputed.bytes, { op: "set-marker", id: "LASER-01", label: "observed" }));
  sameBytes(observed.bytes, read("document/expected.md"));
});

test("GIT-06: superseding disputed LASER-01 gives drift/expected-intended.md", () => {
  const result = ok(
    applyOperation(read("drift/expected-disputed.md"), { op: "supersede", id: "LASER-01", text: proposed.text, example: proposed.example }),
  );
  sameBytes(result.bytes, read("drift/expected-intended.md"));
  assert.deepEqual(result.effects, [{ op: "supersede", id: "LASER-01", newId: "LASER-02", changed: true }]);
});

test("session: confirming LASER-01 and AUTOCANNON-01 gives session/expected.md", () => {
  const result = ok(
    applyOperations(read("document/expected.md"), [
      { op: "set-marker", id: "LASER-01", label: "confirmed" },
      { op: "set-marker", id: "AUTOCANNON-01", label: "confirmed" },
    ]),
  );
  sameBytes(result.bytes, read("session/expected.md"));
});

test("NEW-04: createDocument gives document/expected.md from the recorded response", () => {
  const d = json("document/response.json").documents[0];
  const input = {
    id: d.id,
    kind: d.kind,
    title: d.title,
    paths: d.paths,
    intent: d.intent,
    rules: d.rules.map((r: any) => ({ prefix: r.prefix, label: "observed", text: r.text, example: r.example })),
  };
  const result = ok(createDocument(input, { path: d.path }));
  sameBytes(result.bytes, read("document/expected.md"));
  assert.deepEqual(result.effects.map((e) => e.op === "add" && e.id), ["HIT-01", "LASER-01", "AUTOCANNON-01"]);
  assert.deepEqual(result.document.diagnostics, []);
  assert.equal(result.document.path, "specs/combat/weapons.md");
  // Deterministic.
  sameBytes(ok(createDocument(input)).bytes, result.bytes);
});

test("createDocument: an empty scaffold, quoting, links and refusals", () => {
  const empty = ok(createDocument({ id: "combat.shields", kind: "behavior", title: "Shields: absorb # first" }));
  assert.equal(
    text(empty.bytes),
    '---\nschema: 1\nid: combat.shields\nkind: behavior\nstatus: draft\ntitle: "Shields: absorb # first"\n---\n\n## Intent\n\n## Requirements\n\n## Examples\n',
  );
  assert.equal(empty.changed, true);
  assert.equal(empty.document.meta?.title, "Shields: absorb # first");

  const linked = ok(
    createDocument({
      id: "a.b",
      kind: "decision",
      title: "T",
      paths: ["**/*.ts", "src/x y/*"],
      links: [{ rel: "depends_on", target: "keeper.format" }],
      intent: "Why.",
      rules: [{ id: "A-01", label: "confirmed", text: "One.", examples: ["e1", "e2"] }],
    }),
  );
  assert.deepEqual(linked.document.meta?.paths, ["**/*.ts", "src/x y/*"]);
  assert.deepEqual(linked.document.links.map((l) => [l.rel, l.target]), [["depends_on", "keeper.format"]]);
  assert.ok(text(linked.bytes).endsWith("## Intent\nWhy.\n\n## Requirements\n- [A-01] One.\n\n## Examples\n- [A-01] e1\n- [A-01] e2\n"));

  assert.equal(refused(createDocument({ id: "Bad ID", kind: "behavior", title: "T" })).reason, "invalid-operation");
  assert.equal(refused(createDocument({ id: "a", kind: "behavior", title: "T", extra: 1 } as never)).reason, "invalid-operation");
  // An accepted document needs an Intent and examples (DOC-04).
  const accepted = refused(
    createDocument({ id: "a", kind: "behavior", status: "accepted", title: "T", intent: "I.", rules: [{ prefix: "A", label: "confirmed", text: "x" }] }),
  );
  assert.deepEqual([accepted.reason, accepted.diagnostics.map((d) => d.code)], ["new-errors", ["missing-example"]]);
  assert.equal(refused(createDocument({ id: "a", kind: "behavior", status: "accepted", title: "T" })).reason, "new-errors");
});

// --- Add ----------------------------------------------------------------------

const BODY = "## Requirements\n- [HIT-01] A miss deals no damage.\n\n## Examples\n- [HIT-01] Given a miss, health is unchanged.\n";

test("add: observed rules, several examples, allocated IDs", () => {
  const out = edit(spec({ body: BODY }), { op: "add", prefix: "HIT", label: "observed", text: "  Two.  ", examples: ["e1", "e2"] });
  assert.ok(
    out.endsWith(
      "## Requirements\n- [HIT-01] A miss deals no damage.\n- [HIT-02] {observed} Two.\n\n## Examples\n- [HIT-01] Given a miss, health is unchanged.\n- [HIT-02] e1\n- [HIT-02] e2\n",
    ),
  );
  // An add with no example is allowed where the document allows it.
  assert.ok(edit(spec({ body: BODY }), { op: "add", prefix: "BEAM", label: "confirmed", text: "B." }).includes("- [BEAM-01] B.\n\n## Examples"));
});

test("add: copies the list marker, indentation and gap of the preceding item; ordered lists count on", () => {
  const body = "## Requirements\n  *   [A-01] One.\n\n## Examples\n9) [A-01] e\n";
  const out = edit(spec({ body }), { op: "add", prefix: "A", label: "confirmed", text: "Two.", example: "e2" });
  assert.ok(out.endsWith("## Requirements\n  *   [A-01] One.\n  *   [A-02] Two.\n\n## Examples\n9) [A-01] e\n10) [A-02] e2\n"));
});

test("add: empty and missing sections", () => {
  const add: EditOperation = { op: "add", prefix: "A", label: "confirmed", text: "One.", example: "e" };
  // Empty sections: the item goes directly under the heading.
  assert.ok(edit(spec({ body: "## Requirements\n\n## Examples\n" }), add).endsWith("\n\n## Requirements\n- [A-01] One.\n\n## Examples\n- [A-01] e\n"));
  // After a comment that is the section's only content.
  assert.ok(
    edit(spec({ body: "## Requirements\n<!-- rules -->\n\n## Examples\n\n## Rationale\nWhy.\n" }), add).endsWith(
      "## Requirements\n<!-- rules -->\n- [A-01] One.\n\n## Examples\n- [A-01] e\n\n## Rationale\nWhy.\n",
    ),
  );
  // No sections at all: both are created at the end.
  assert.ok(edit(spec({ body: "" }), add).endsWith("title: Weapon resolution\n---\n\n## Requirements\n- [A-01] One.\n\n## Examples\n- [A-01] e\n"));
  // Requirements goes after Intent; Examples after Requirements, before what follows.
  assert.ok(
    edit(spec({ body: "## Intent\nWhy.\n\n## Rationale\nBecause.\n" }), add).endsWith(
      "## Intent\nWhy.\n\n## Requirements\n- [A-01] One.\n\n## Examples\n- [A-01] e\n\n## Rationale\nBecause.\n",
    ),
  );
  // Tight headings get the blank lines they need.
  assert.ok(
    edit(spec({ body: "## Intent\nWhy.\n## Rationale\nBecause." }), add).endsWith(
      "## Intent\nWhy.\n\n## Requirements\n- [A-01] One.\n\n## Examples\n- [A-01] e\n\n## Rationale\nBecause.",
    ),
  );
  // Without Intent, Requirements goes before Examples.
  assert.ok(
    edit(spec({ body: "## Examples\n\n## History\n- [B-01] {retired} Old.\n" }), add).endsWith(
      "---\n\n## Requirements\n- [A-01] One.\n\n## Examples\n- [A-01] e\n\n## History\n- [B-01] {retired} Old.\n",
    ),
  );
  // A new list copies the style of the other one.
  assert.ok(
    edit(spec({ body: "## Requirements\n3. [A-01] One.\n" }), { op: "rewrite", id: "A-01", example: "e" }).endsWith(
      "## Requirements\n3. [A-01] One.\n\n## Examples\n1. [A-01] e\n",
    ),
  );
});

test("add: a last item at the end of the file without a newline", () => {
  const add: EditOperation = { op: "add", prefix: "A", label: "confirmed", text: "Two.", example: "e2" };
  const out = edit(spec({ body: "## Requirements\n- [A-01] One.\n\n## Examples\n- [A-01] e" }), add);
  assert.ok(out.endsWith("## Requirements\n- [A-01] One.\n- [A-02] Two.\n\n## Examples\n- [A-01] e\n- [A-02] e2"));
  // CRLF file: the line break added before the new item is CRLF.
  const win = edit(spec({ body: "## Requirements\n- [A-01] One.\n\n## Examples\n- [A-01] e" }).replace(/\n/g, "\r\n"), add);
  assert.ok(win.endsWith("\r\n- [A-01] e\r\n- [A-02] e2"));
  // Sections created at such an end.
  const made = edit(spec({ body: "## Intent\nWhy." }), add);
  assert.ok(made.endsWith("## Intent\nWhy.\n\n## Requirements\n- [A-02] Two.\n\n## Examples\n- [A-02] e2") === false);
  assert.ok(made.endsWith("## Intent\nWhy.\n\n## Requirements\n- [A-01] Two.\n\n## Examples\n- [A-01] e2"));
});

test("DOC-06: mixed line endings, BOM, comments, unknown fields and sections survive every edit", () => {
  const original =
    "\uFEFF---\r\nschema: 1\nid: combat.weapons\nkind: behavior\nstatus: draft\ntitle: Weapon resolution\nowner: someone # unknown field\n---\n\n" +
    "## Intent\r\nTiming.  \n\n<!-- keep -->\n## Requirements\r\n- [A-01] {observed} One.\r\n- [B-01] Two.\n\n" +
    "## Notes\n- [A-01] not an item\r\n\n## Examples\n- [A-01] e1\r\n- [B-01] e2\n\n\n";
  const added = edit(original, { op: "add", prefix: "A", label: "observed", text: "Three.", example: "e3" });
  // Each new line copies the ending of the item before it: LF after B-01 in both lists.
  assert.equal(added, original.replace("- [B-01] Two.\n", "- [B-01] Two.\n- [A-02] {observed} Three.\n").replace("- [B-01] e2\n", "- [B-01] e2\n- [A-02] e3\n"));

  const all = edit(
    original,
    { op: "set-marker", id: "A-01", label: "confirmed" },
    { op: "rewrite", id: "A-01", text: "Uno.", example: "eins" },
    { op: "set-marker", id: "B-01", label: "disputed" },
  );
  assert.equal(
    all,
    original
      .replace("- [A-01] {observed} One.\r\n", "- [A-01] Uno.\r\n")
      .replace("- [A-01] e1\r\n", "- [A-01] eins\r\n")
      .replace("- [B-01] Two.\n", "- [B-01] {disputed} Two.\n"),
  );

  // Retiring A-01 creates History after the trailing blank lines, with the ending of the line above.
  const retired = edit(original, { op: "retire", id: "A-01" });
  assert.equal(
    retired,
    original.replace("- [A-01] {observed} One.\r\n", "").replace("- [A-01] e1\r\n", "") + "## History\n- [A-01] {retired} One.\n- [A-01] e1\n",
  );
});

test("emoji and combining characters: spans stay exact in UTF-8", () => {
  const body =
    "## Requirements\n- [A-01] {observed} Cafe\u0301 🚀 before.\n- [B-01] 👩‍👩‍👧 family.\n\n## Examples\n- [A-01] Given 🎯, e\u0301.\n- [B-01] 🇳🇿 flag.\n";
  const original = spec({ body });
  const out = edit(
    original,
    { op: "rewrite", id: "A-01", text: "Zoe\u0308 🛰️ after.", example: "Given 🧪, n\u0303." },
    { op: "set-marker", id: "A-01", label: "disputed" },
    { op: "add", prefix: "B", label: "confirmed", text: "नमस्ते 🙏", example: "🙂‍↔️ ok" },
    { op: "retire", id: "B-01" },
  );
  assert.equal(
    out,
    spec({
      body:
        "## Requirements\n- [A-01] {disputed} Zoe\u0308 🛰️ after.\n- [B-02] नमस्ते 🙏\n\n## Examples\n- [A-01] Given 🧪, n\u0303.\n- [B-02] 🙂‍↔️ ok\n\n" +
        "## History\n- [B-01] {retired} 👩‍👩‍👧 family.\n- [B-01] 🇳🇿 flag.\n",
    }),
  );
});

// --- Rewrite and markers ------------------------------------------------------

test("rewrite: only the item's own text bytes change; multi-line items; several examples", () => {
  const body = "## Requirements\n-   [A-01]   {observed}   Old   \n    continued.\n- [B-01] Keep.\n\n## Examples\n- [A-01] e1\n- [B-01] k\n- [A-01] e2\n";
  const out = edit(spec({ body }), { op: "rewrite", id: "A-01", text: "New.", examples: ["e1", "E2", "e3"] });
  assert.equal(
    out,
    spec({ body: "## Requirements\n-   [A-01]   {observed}   New.\n- [B-01] Keep.\n\n## Examples\n- [A-01] e1\n- [B-01] k\n- [A-01] E2\n- [A-01] e3\n" }),
  );
  // Nothing to change: the input bytes come back.
  const input = utf8(spec({ body }));
  const same = ok(applyOperation(input, { op: "rewrite", id: "B-01", text: "Keep.", example: "k" }));
  assert.equal(same.changed, false);
  assert.equal(same.bytes, input);
  // An item with no text yet.
  assert.ok(edit(spec({ body: "## Requirements\n- [A-01]\n" }), { op: "rewrite", id: "A-01", text: "Now." }).endsWith("- [A-01] Now.\n"));
});

test("set-marker: every transition, tight spacing, and no change", () => {
  const doc = (line: string): string => spec({ body: `## Requirements\n${line}\n\n## Examples\n- [A-01] e\n` });
  const to = (line: string, label: "confirmed" | "observed" | "disputed"): string =>
    /## Requirements\n(.*)\n/.exec(edit(doc(line), { op: "set-marker", id: "A-01", label }))![1]!;
  assert.equal(to("- [A-01] Text.", "observed"), "- [A-01] {observed} Text.");
  assert.equal(to("- [A-01] Text.", "disputed"), "- [A-01] {disputed} Text.");
  assert.equal(to("- [A-01] {observed} Text.", "disputed"), "- [A-01] {disputed} Text.");
  assert.equal(to("- [A-01] {disputed} Text.", "observed"), "- [A-01] {observed} Text.");
  assert.equal(to("- [A-01] {observed} Text.", "confirmed"), "- [A-01] Text.");
  assert.equal(to("- [A-01]{observed} Text.", "confirmed"), "- [A-01] Text.");
  assert.equal(to("- [A-01]  { observed }  Text.", "confirmed"), "- [A-01]  Text.");
  assert.equal(to("- [A-01]  { observed }  Text.", "disputed"), "- [A-01]  {disputed}  Text.");
  assert.equal(to("- [A-01]Text.", "disputed"), "- [A-01] {disputed} Text.");
  assert.equal(to("- [A-01]", "observed"), "- [A-01] {observed}");
  assert.equal(to("- [A-01] {observed}", "confirmed"), "- [A-01] ");
  const same = ok(applyOperation(utf8(doc("- [A-01] Text.")), { op: "set-marker", id: "A-01", label: "confirmed" }));
  assert.deepEqual([same.changed, same.effects], [false, [{ op: "set-marker", id: "A-01", from: "confirmed", to: "confirmed", changed: false }]]);
});

// --- History ------------------------------------------------------------------

test("retire: with an existing History section, and creating one", () => {
  const body =
    "## Requirements\n- [A-01] {observed} One.\n- [B-01] Two.\n\n## Examples\n- [A-01] e1\n- [B-01] e2\n- [A-01] e3\n\n" +
    "## History\n* [C-01] {retired} Old.\n* [C-01] old e\n\n## Rationale\nWhy.\n";
  assert.equal(
    edit(spec({ body }), { op: "retire", id: "A-01" }),
    spec({
      body:
        "## Requirements\n- [B-01] Two.\n\n## Examples\n- [B-01] e2\n\n" +
        "## History\n* [C-01] {retired} Old.\n* [C-01] old e\n* [A-01] {retired} One.\n* [A-01] e1\n* [A-01] e3\n\n## Rationale\nWhy.\n",
    }),
  );
  // No History: created at the end of the document, after other sections.
  const without = "## Requirements\n- [A-01] One.\n\n## Examples\n- [A-01] e1\n\n## Rationale\nWhy.";
  assert.equal(
    edit(spec({ body: without }), { op: "retire", id: "A-01" }),
    spec({ body: "## Requirements\n\n## Examples\n\n## Rationale\nWhy.\n\n## History\n- [A-01] {retired} One.\n- [A-01] e1" }),
  );
  // An empty History section is used as it is.
  const emptyHistory = "## Requirements\n1. [A-01] One.\n2. [B-01] Two.\n\n## History\n";
  assert.equal(
    edit(spec({ body: emptyHistory }), { op: "retire", id: "B-01" }, { op: "retire", id: "A-01" }),
    spec({ body: "## Requirements\n\n## History\n1. [B-01] {retired} Two.\n2. [A-01] {retired} One.\n" }),
  );
});

test("retire: a multi-line item keeps its continuation lines", () => {
  const body = "## Requirements\n- [A-01] {disputed} One\n  and more.\n- [B-01] Two.\n";
  assert.equal(
    edit(spec({ body }), { op: "retire", id: "A-01" }),
    spec({ body: "## Requirements\n- [B-01] Two.\n\n## History\n- [A-01] {retired} One\n  and more.\n" }),
  );
});

test("supersede: a fresh ID that never reuses an archived one", () => {
  const body =
    "## Requirements\n- [LASER-02] Two.\n\n## Examples\n- [LASER-02] e2\n\n## History\n- [LASER-01] {superseded LASER-02} One.\n- [LASER-01] e1\n";
  const result = ok(applyOperation(utf8(spec({ status: "accepted", body: "## Intent\nI.\n\n" + body })), { op: "supersede", id: "LASER-02", text: "Three.", example: "e3" }));
  assert.ok(
    text(result.bytes).endsWith(
      "## Requirements\n- [LASER-03] Three.\n\n## Examples\n- [LASER-03] e3\n\n" +
        "## History\n- [LASER-01] {superseded LASER-02} One.\n- [LASER-01] e1\n- [LASER-02] {superseded LASER-03} Two.\n- [LASER-02] e2\n",
    ),
  );
  assert.deepEqual(result.document.diagnostics, []);
  // An observed rule is rewritten, never superseded (DOC-03).
  const error = refused(applyOperation(read("document/expected.md"), { op: "supersede", id: "LASER-01", text: "x" }));
  assert.equal(error.reason, "label-mismatch");
});

// --- Allocation ---------------------------------------------------------------

test("NEW-07: [SHIELD] on a rule and its example becomes SHIELD-01 and the rule is confirmed", () => {
  const hand = text(read("document/expected-confirmed.md"))
    .replace("\n\n## Examples", "\n- [SHIELD] Shields absorb damage before health.\n\n## Examples")
    .concat("- [SHIELD] Given 5 shield and 3 damage, health is unchanged.\n");
  const result = ok(applyOperation(utf8(hand), { op: "allocate-ids" }));
  assert.equal(text(result.bytes), hand.replaceAll("[SHIELD]", "[SHIELD-01]"));
  assert.deepEqual(result.effects, [{ op: "allocate-ids", allocated: [{ from: "SHIELD", to: "SHIELD-01" }], changed: true }]);
  assert.equal(result.document.rules.at(-1)!.label, "confirmed");
  assert.deepEqual(result.document.diagnostics, []);
  // Again: nothing to do.
  assert.equal(ok(applyOperation(result.bytes, { op: "allocate-ids" })).changed, false);
});

test("allocate-ids: several prefixes, numbers above archived IDs, one prefix on request", () => {
  const body =
    "## Requirements\n- [LASER] New laser.\n- [HIT-01] Hit.\n- [BEAM] {observed} Beam.\n\n## Examples\n- [BEAM] b1\n- [LASER] l1\n- [BEAM] b2\n\n" +
    "## History\n- [LASER-04] {retired} Old.\n";
  assert.equal(
    edit(spec({ body }), { op: "allocate-ids" }),
    spec({ body: body.replaceAll("[LASER]", "[LASER-05]").replaceAll("[BEAM]", "[BEAM-01]") }),
  );
  assert.equal(edit(spec({ body }), { op: "allocate-ids", prefix: "BEAM" }), spec({ body: body.replaceAll("[BEAM]", "[BEAM-01]") }));
  // Two rules with the same bare tag cannot be told apart for their examples: the file is refused.
  const twice = "## Requirements\n- [S] a\n- [S] b\n";
  assert.equal(refused(applyOperation(utf8(spec({ body: twice })), { op: "allocate-ids" })).reason, "not-writable");
});

// --- Refusals -----------------------------------------------------------------

test("refusals carry a typed reason and produce nothing", () => {
  const good = read("drift/expected-intended.md");
  const reason = (bytes: Uint8Array, op: unknown): string => refused(applyOperation(bytes, op as EditOperation)).reason;

  assert.equal(reason(good, { op: "rewrite", id: "NOPE-01", text: "x" }), "unknown-rule");
  assert.equal(reason(good, { op: "rewrite", id: "LASER-01", text: "x" }), "rule-archived");
  assert.equal(reason(good, { op: "set-marker", id: "LASER-01", label: "confirmed" }), "rule-archived");
  assert.equal(reason(good, { op: "retire", id: "LASER-01" }), "rule-archived");
  assert.equal(reason(good, { op: "add", id: "LASER-01", label: "confirmed", text: "x" }), "duplicate-id");
  assert.equal(reason(good, { op: "add", id: "HIT-01", label: "confirmed", text: "x" }), "duplicate-id");
  assert.equal(reason(good, { op: "retire", id: "HIT-01", expectLabel: ["confirmed", "disputed"] }), "label-mismatch");

  // Operations that do not match the schema.
  for (const bad of [
    { op: "explode" },
    { op: "add", label: "confirmed", text: "x" },
    { op: "add", id: "A-01", prefix: "A", label: "confirmed", text: "x" },
    { op: "add", id: "A", label: "confirmed", text: "x" },
    { op: "add", prefix: "A-01", label: "confirmed", text: "x" },
    { op: "add", prefix: "A", label: "disputed", text: "x" },
    { op: "add", prefix: "A", label: "confirmed", text: "two\nlines" },
    { op: "add", prefix: "A", label: "confirmed", text: "   " },
    { op: "add", prefix: "A", label: "confirmed", text: "{observed} sneaky" },
    { op: "add", prefix: "A", label: "confirmed", text: "x", example: "e", examples: ["e"] },
    { op: "add", prefix: "A", label: "confirmed", text: "x", extra: true },
    { op: "rewrite", id: "A-01" },
    { op: "rewrite", id: "lower", text: "x" },
    { op: "set-marker", id: "A-01", label: "retired" },
    { op: "supersede", id: "A", text: "x" },
    null,
  ]) {
    assert.equal(EditOperationSchema.safeParse(bad).success, false, JSON.stringify(bad));
    assert.equal(reason(good, bad), "invalid-operation", JSON.stringify(bad));
    const parsed = parseOperation(bad);
    assert.equal(!parsed.ok && parsed.error.reason, "invalid-operation");
  }
  const parsed = parseOperation({ op: "retire", id: "HIT-01" });
  assert.deepEqual(parsed.ok && parsed.operation, { op: "retire", id: "HIT-01" });
});

test("DOC-06: documents that are not writable are refused before any operation", () => {
  const op: EditOperation = { op: "add", prefix: "A", label: "confirmed", text: "x" };
  const cases: [string, string][] = [
    ["no front matter", "## Requirements\n- [A-01] x\n"],
    ["schema 2", spec({ body: BODY }).replace("schema: 1", "schema: 2")],
    ["unknown marker", spec({ body: "## Requirements\n- [A-01] {maybe} x\n" })],
    ["duplicate ID", spec({ body: "## Requirements\n- [A-01] x\n- [A-01] y\n" })],
    ["duplicate section", spec({ body: "## Requirements\n\n## Requirements\n" })],
  ];
  for (const [name, content] of cases) {
    const error = refused(applyOperation(utf8(content), op));
    assert.deepEqual([error.reason, error.operationIndex], ["not-writable", null], name);
    assert.ok(error.diagnostics.length > 0 && error.diagnostics.every((d) => d.blocksWrites), name);
  }
  const notUtf8 = Buffer.concat([utf8(spec({ body: BODY })), Buffer.from([0xff])]);
  assert.equal(refused(applyOperation(notUtf8, op)).reason, "not-writable");
});

test("DOC-04: an edit that would add an error is refused; existing errors do not block other edits", () => {
  const accepted = read("patch/before.md");
  const noExample = refused(applyOperation(accepted, { op: "add", prefix: "LASER", label: "confirmed", text: "x" }));
  assert.deepEqual([noExample.reason, noExample.diagnostics.map((d) => d.code)], ["new-errors", ["missing-example"]]);
  // The same rule as observed only earns a note.
  ok(applyOperation(accepted, { op: "add", prefix: "LASER", label: "observed", text: "x" }));

  // An orphan example is an error already there; a later edit goes through and leaves it.
  const orphan = spec({ body: BODY + "- [GONE-01] orphan\n" });
  const result = ok(applyOperation(utf8(orphan), { op: "set-marker", id: "HIT-01", label: "disputed" }));
  assert.deepEqual(result.document.diagnostics.map((d) => d.code), ["orphan-example"]);
  // An ID that only an orphan example uses is still taken.
  assert.equal(refused(applyOperation(utf8(orphan), { op: "add", id: "GONE-01", label: "confirmed", text: "x" })).reason, "duplicate-id");
});

test("text that looks like Markdown structure is written on the item's line and reads back unchanged", () => {
  const original = spec({ body: BODY });
  for (const odd of ["```", "<!-- open", "## Heading", "[B-01] {retired} x", "1. one", "- dash", "a | b", "*", "\\"]) {
    const result = ok(
      applyOperations(utf8(original), [
        { op: "rewrite", id: "HIT-01", text: odd, example: odd },
        { op: "add", prefix: "ODD", label: "observed", text: odd, example: odd },
      ]),
    );
    assert.deepEqual(result.document.rules.map((r) => r.text), [odd, odd], odd);
    assert.deepEqual(result.document.examples.map((r) => r.text), [odd, odd], odd);
    assert.equal(text(result.bytes), original.replace("A miss deals no damage.", odd).replace("- [HIT-01] Given a miss, health is unchanged.\n", `- [HIT-01] ${odd}\n- [ODD-01] ${odd}\n`).replace("\n\n## Examples", `\n- [ODD-01] {observed} ${odd}\n\n## Examples`));
  }
});

test("a sequence is all or nothing and names the operation that failed", () => {
  const input = read("document/expected.md");
  const error = refused(
    applyOperations(input, [
      { op: "set-marker", id: "LASER-01", label: "confirmed" },
      { op: "retire", id: "NOPE-01" },
    ]),
  );
  assert.deepEqual([error.reason, error.operationIndex, error.id], ["unknown-rule", 1, "NOPE-01"]);
  // Later operations see earlier ones: add, then act on the allocated ID.
  const out = ok(
    applyOperations(input, [
      { op: "add", prefix: "LASER", label: "observed", text: "Second.", example: "e" },
      { op: "set-marker", id: "LASER-02", label: "confirmed" },
      { op: "retire", id: "LASER-01" },
      { op: "add", prefix: "LASER", label: "observed", text: "Third." },
    ]),
  );
  assert.deepEqual(out.document.rules.map((r) => `${r.id}:${r.label}`), ["HIT-01:observed", "AUTOCANNON-01:observed", "LASER-02:confirmed", "LASER-03:observed"]);
  assert.deepEqual(out.document.history.map((r) => `${r.id}:${r.role}`), ["LASER-01:rule", "LASER-01:example"]);
  assert.deepEqual(applyOperations(input, []).ok && applyOperations(input, []), { ok: true, bytes: input, changed: false, document: parseDocument(input, "document.md"), effects: [] });
});

test("identical inputs give identical bytes, and the input is never modified", () => {
  const input = read("drift/expected-disputed.md");
  const copy = Buffer.from(input);
  const ops: EditOperation[] = [
    { op: "supersede", id: "LASER-01", text: proposed.text, example: proposed.example },
    { op: "retire", id: "HIT-01" },
    { op: "add", prefix: "BEAM", label: "observed", text: "Beam.", example: "b" },
  ];
  const a = ok(applyOperations(input, ops));
  const b = ok(applyOperations(Buffer.from(copy), structuredClone(ops)));
  sameBytes(a.bytes, b.bytes);
  assert.ok(input.equals(copy));
});

// --- remove -------------------------------------------------------------------

test("NEW-10: removing AUTOCANNON-01 takes out its two lines and nothing else", () => {
  const content = text(read("document/expected.md"));
  const without = content.split("\n").filter((l) => !l.includes("AUTOCANNON")).join("\n");
  for (const convert of [(s: string) => s, (s: string) => s.replaceAll("\n", "\r\n")]) {
    const result = ok(applyOperation(utf8(convert(content)), { op: "remove", id: "AUTOCANNON-01" }));
    assert.equal(text(result.bytes), convert(without));
    assert.deepEqual(result.effects, [{ op: "remove", id: "AUTOCANNON-01", changed: true }]);
    assert.equal(result.document.history.length, 0);
  }
});

test("remove: multi-line items, several examples, emoji, comments and the last rule of a section", () => {
  const content = spec({
    body: "## Requirements\n<!-- keep \u{1F600} -->\n* [A-01] {observed} One\n  goes on.\n\n* [B-01] Two \u{1F680}.\n\n## Notes\nKeep.\n\n## Examples\n* [A-01] Given one.\n* [B-01] Given two.\n* [A-01] Given e\u0301.",
  });
  const after = edit(content, { op: "remove", id: "A-01" });
  assert.equal(after, content.replace("* [A-01] {observed} One\n  goes on.\n", "").replace("* [A-01] Given one.\n", "").replace("* [A-01] Given e\u0301.", ""));
  const only = spec({ body: "## Requirements\n- [A-01] {observed} One.\n" });
  assert.equal(edit(only, { op: "remove", id: "A-01" }), only.replace("- [A-01] {observed} One.\n", ""));
});

test("remove: only observed rules, and not one that History points to", () => {
  const content = utf8(spec({ body: "## Requirements\n- [A-01] One.\n- [B-02] {observed} Two.\n- [C-01] {disputed} Three.\n\n## History\n- [B-01] {superseded B-02} Old.\n- [D-01] {retired} Gone.\n" }));
  const reason = (id: string): string => refused(applyOperation(content, { op: "remove", id })).reason;
  assert.deepEqual(["A-01", "B-02", "C-01", "D-01", "E-01"].map(reason), ["label-mismatch", "new-errors", "label-mismatch", "rule-archived", "unknown-rule"]);
});

test("DOC-11: reserved IDs are never given out, by any operation that allocates", () => {
  const content = utf8(spec({ body: "## Requirements\n- [A-01] One.\n- [B] Two.\n" }));
  const reservedIds = ["A-04", "B-01", "C-02"];
  const after = ok(applyOperations(content, [
    { op: "add", prefix: "C", label: "observed", text: "Three." },
    { op: "allocate-ids" },
    { op: "supersede", id: "A-01", text: "One again." },
  ], { reservedIds }));
  assert.deepEqual(after.document.rules.map((r) => r.id), ["B-02", "C-03", "A-05"]);
  assert.equal(refused(applyOperation(content, { op: "add", id: "C-02", label: "observed", text: "X." }, { reservedIds })).reason, "duplicate-id");
});

test("paths and links can be given to a document that has none, whatever else its front matter holds", () => {
  const own = "links:\n  - {rel: related_to, target: c.d}\n";
  const tags = "rule_tags:\n  A-01: { feature: [x, y] }\n";
  for (const eol of ["\n", "\r\n"]) {
    for (const more of ["", own, tags, own + tags]) {
      const text = `---\nschema: 1\nid: a.b\nkind: behavior\nstatus: draft\ntitle: T\n${more}---\n\n## Intent\nx\n`.replaceAll("\n", eol);
      const result = applyOperations(new TextEncoder().encode(text), [{ op: "set-meta", paths: ["src/a.ts", "src/b/**"], links: [{ rel: "depends_on", target: "e.f" }] }]);
      assert.ok(result.ok, `${JSON.stringify(more)}: ${result.ok ? "" : result.error.message}`);
      const { meta } = parseDocument(result.bytes, "specs/a.md");
      assert.deepEqual([meta?.paths, meta?.links], [["src/a.ts", "src/b/**"], [{ rel: "depends_on", target: "e.f" }]]);
    }
  }
});
