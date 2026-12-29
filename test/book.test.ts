/**
 * `speckeeper book`, the generated combined view (DOC-10, BOOK-01): one
 * read-only Markdown text of every document, made from one reading of the
 * files, that is never itself read as a source.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { GENERATED_MARKER, isGeneratedBook, loadSpecSet, renderBook } from "../src/documents/index.ts";
import type { Book } from "../src/documents/index.ts";
import { readSources } from "../src/model/index.ts";
import { createRedactor } from "../src/redact/index.ts";
import { CODE, LASER, PROJECT_TOML, SPEC, documented, fixtureText } from "./documented.ts";
import { spec, utf8 } from "./helpers.ts";
import { commitAll, folder, git, put, readText, run, tree } from "./temp.ts";

const PRODUCT = ["---", "schema: 1", "id: game.product", "kind: product", "status: draft", "title: The game", "---", "", "## Intent", "Ships fight.", "", "## Requirements", "- [FUN-01] Every fight ends.", ""].join("\n");
const doc = (id: string, title: string, body: string): string => spec({ id, body }).replace("title: Weapon resolution", `title: ${title}`);

test("DOC-10: the fixture's combined view has a contents list, a source link, and every rule under its qualified ID with its label", async () => {
  const dir = documented();
  const before = tree(dir);
  const { code, out, err } = await run(dir, "book");
  assert.equal(code, 0, err);
  assert.equal(out.split("\n")[0]!.startsWith(GENERATED_MARKER), true);
  assert.match(out, /^## Contents\n\n1\. \[Weapon resolution\]\(#combat\.weapons\) · combat\.weapons$/m);
  assert.match(out, /^<a id="combat\.weapons"><\/a>\n\n## 1\. Weapon resolution\n\n\[Source\]\(specs\/combat\/weapons\.md\) · combat\.weapons · behavior · draft · 0 confirmed, 3 observed, 0 disputed$/m);
  // The example of DOC-10: a reader searches for combat.weapons#LASER-01 and finds the rule, its label and its example.
  assert.ok(out.includes(`- **${LASER}** (observed) A laser hit applies its damage on the tick it is fired.\n`), out);
  assert.ok(out.includes(`- **${LASER}** Given a laser hit on tick 42, target health drops by 10 on tick 42.\n`));
  assert.ok(out.includes("### Intent\nResolve weapon fire into damage at a predictable tick.\n"));
  assert.equal(out.includes("[LASER-01]"), false, "no unqualified ID is left");
  assert.equal(out.includes("{observed}"), false);
  // It only reads: nothing is written anywhere.
  assert.deepEqual(tree(dir), before);

  // Regenerating unchanged inputs produces identical output.
  assert.equal((await run(dir, "book")).out, out);
  const json = JSON.parse((await run(dir, "book", "--json")).out) as Book & { command: string; ok: boolean };
  assert.deepEqual([json.command, json.ok, json.markdown, json.totals], ["book", true, out, { confirmed: 0, observed: 3, disputed: 0 }]);
  assert.deepEqual(json.documents, [{ number: 1, id: "combat.weapons", title: "Weapon resolution", path: SPEC, anchor: "combat.weapons", kind: "behavior", status: "draft", rules: { confirmed: 0, observed: 3, disputed: 0 } }]);

  // Kept one folder below the root, its links still lead to the sources.
  assert.ok((await run(dir, "book", "--link-base", "../")).out.includes("[Source](../specs/combat/weapons.md)"));
  assert.equal((await run(dir, "book", "--link-base", "docs")).code, 2);
  assert.equal((await run(dir, "book", "extra")).code, 2);
});

test("DOC-10: product intent comes first, then documents grouped by folder in path order, whatever order they are found in", async () => {
  const files = {
    ".speckeeper/project.toml": PROJECT_TOML,
    "specs/zeta.md": doc("zeta", "Zeta", "## Intent\nZ.\n\n## Requirements\n- [Z-01] {observed} Z holds.\n"),
    "specs/combat/weapons.md": fixtureText("drift/expected-intended.md"),
    "specs/combat/armor.md": doc("combat.armor", "Armor", "## Intent\nA.\n\n## Requirements\n- [ARMOR-01] {disputed} Armor halves damage.\n\n## Examples\n- [ARMOR-01] A hit of 10 does 5.\n"),
    "specs/alpha.md": doc("alpha", "Alpha *first*", "## Intent\nA.\n\n## Notes\n### Detail\n```md\n## not a heading\n```\n"),
    "specs/overview.md": PRODUCT,
  };
  const dir = folder(files);
  const book = renderBook(await loadSpecSet({ projectRoot: dir, specRoot: "specs" }));
  assert.deepEqual(book.documents.map((d) => [d.number, d.path]), [[1, "specs/overview.md"], [2, "specs/alpha.md"], [3, "specs/zeta.md"], [4, "specs/combat/armor.md"], [5, "specs/combat/weapons.md"]]);
  assert.deepEqual(book.totals, { confirmed: 2, observed: 3, disputed: 1 });
  const text = book.markdown;
  assert.match(text, /^# The game · Complete project specification$/m);
  assert.match(text, /\*\*Read-only copy\*\* of 5 documents: 2 confirmed, 3 observed, 1 disputed rules\./);
  // The contents list names the folders once there is more than one.
  assert.ok(text.includes("1. [The game](#game.product) · game.product\n\nspecs/\n\n2. [Alpha \\*first\\*](#alpha) · alpha\n3. [Zeta](#zeta) · zeta\n\nspecs/combat/\n\n4. [Armor](#combat.armor) · combat.armor\n5. [Weapon resolution](#combat.weapons) · combat.weapons\n"), text);
  const at = (needle: string): number => {
    const index = text.indexOf(needle);
    assert.ok(index >= 0, needle);
    return index;
  };
  assert.ok(at("## 1. The game") < at("## 2. Alpha") && at("## 2. Alpha") < at("## 3. Zeta") && at("## 3. Zeta") < at("## 4. Armor") && at("## 4. Armor") < at("## 5. Weapon resolution"));
  // Every label, and what History holds.
  assert.ok(text.includes("- **game.product#FUN-01** (confirmed) Every fight ends."));
  assert.ok(text.includes("- **combat.armor#ARMOR-01** (disputed) Armor halves damage."));
  assert.ok(text.includes("- **zeta#Z-01** (observed) Z holds."));
  assert.ok(text.includes("- **combat.weapons#LASER-02** (confirmed) A laser hit applies its damage one tick after it is fired."));
  assert.ok(text.includes("- **combat.weapons#LASER-01** (superseded by combat.weapons#LASER-02) A laser hit applies its damage on the tick it is fired."));
  // A section of the person's own is kept, one level down, and a fenced line is left as it is.
  assert.ok(text.includes("### Notes\n#### Detail\n```md\n## not a heading\n```\n"), text);

  // The same files written in another order give the same bytes, from the function and from the command.
  const other = folder(Object.fromEntries(Object.entries(files).reverse()));
  assert.equal(renderBook(await loadSpecSet({ projectRoot: other, specRoot: "specs" })).markdown, text);
  assert.equal((await run(dir, "book")).out, text);
});

test("DOC-10: a file that cannot be read as a document is named and not guessed at, and CRLF sources read the same", async () => {
  const good = doc("combat.armor", "Armor", "## Intent\nA.\n\n## Requirements\n- [ARMOR-01] Armor halves damage.\n\n## Examples\n- [ARMOR-01] A hit of 10 does 5.\n");
  const dir = folder({ "specs/armor.md": good.replaceAll("\n", "\r\n"), "specs/broken.md": "# no front matter\n", "specs/copy.md": good });
  const book = renderBook(await loadSpecSet({ projectRoot: dir, specRoot: "specs" }));
  // Two files claim one ID: neither is shown as the document.
  assert.deepEqual(book.documents, []);
  assert.deepEqual(book.notIncluded.map((n) => n.path), ["specs/armor.md", "specs/broken.md", "specs/copy.md"]);
  assert.match(book.markdown, /## Not included\n/);
  assert.ok(book.markdown.includes("- [specs/armor.md](specs/armor.md): "), book.markdown);

  const one = folder({ "specs/armor.md": good.replaceAll("\n", "\r\n") });
  const text = renderBook(await loadSpecSet({ projectRoot: one, specRoot: "specs" })).markdown;
  assert.equal(text.includes("\r"), false);
  assert.ok(text.includes("### Requirements\n- **combat.armor#ARMOR-01** (confirmed) Armor halves damage.\n\n### Examples\n- **combat.armor#ARMOR-01** A hit of 10 does 5.\n"), text);
  assert.equal(renderBook(await loadSpecSet({ projectRoot: folder({ "specs/armor.md": good }), specRoot: "specs" })).markdown, text);
});

test("DOC-10: the generated copy is never indexed as a source: not as a spec document, and not as code to send", async () => {
  const dir = documented();
  const generated = (await run(dir, "book")).out;
  assert.equal(isGeneratedBook(utf8(generated)), true);
  assert.equal(isGeneratedBook(utf8("\ufeff" + generated)), true);
  assert.equal(isGeneratedBook(utf8(readText(dir, SPEC))), false);

  // Saved under the spec root by mistake, it is passed over with a note, and every command sees the same documents as before.
  const status = (await run(dir, "status", "--json")).out;
  put(dir, { "specs/Project-spec.md": generated, "Project-spec.md": generated });
  const check = await run(dir, "check");
  assert.equal(check.code, 0, check.out);
  assert.ok(check.out.includes("specs/Project-spec.md:1:1: note: a combined view generated by `speckeeper book` is not read as a source; keep it outside the spec root [generated-copy]\n"), check.out);
  assert.match(check.out, /OK: 1 document under specs\/, 0 errors, 1 note\n$/);
  assert.equal((await run(dir, "status", "--json")).out, status);
  assert.equal((await run(dir, "book")).out, generated, "and it is not copied into the next one");

  // As code: `document` and `sync` read sources through here, and it is refused whether committed or not.
  commitAll(dir);
  const head = git(dir, "rev-parse", "HEAD").trim();
  const redactor = createRedactor({ literals: [], patterns: [], env: [] } as never, {});
  const code = Object.keys(CODE)[0]!;
  for (const commit of [head, "unknown"]) {
    const sources = await readSources({ projectRoot: dir, exclude: [] }, commit, ["Project-spec.md", code], redactor);
    assert.deepEqual(sources.get("Project-spec.md"), { ok: false, reason: "generated" }, commit);
    assert.equal(sources.get(code)!.ok, true);
  }
});
