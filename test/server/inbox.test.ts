import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recheckTests } from "../../src/checks/index.ts";
import { resolveProject } from "../../src/cli/project.ts";
import { digestText, serializeEvidence } from "../../src/evidence/index.ts";
import { REPLAY_VARIABLE } from "../../src/model/index.ts";
import { ReviewModelSchema } from "../../src/review/index.ts";
import { listRuns } from "../../src/runs/index.ts";
import { API, CSRF_HEADER } from "../../src/server/shared/api.ts";
import {
  ApiErrorSchema,
  ConfirmResponseSchema,
  DismissTestCheckResponseSchema,
  DocumentResponseSchema,
  EditResponseSchema,
  InboxResponseSchema,
  ProjectSummarySchema,
  RejectResponseSchema,
  ReviewModeResponseSchema,
  SessionSchema,
  TestChecksResponseSchema,
} from "../../src/server/shared/model.ts";
import type { InboxResponse, Rule } from "../../src/server/shared/model.ts";
import { specRevision } from "../../src/server/workspace.ts";
import { AUTOCANNON, CODE, EVIDENCE, HIT, HUNK, LASER, PROJECT_TOML, PROPOSED, SPEC, disputed, documented, evidenceOf, fixtureEvidence, fixtureText } from "../documented.ts";
import { spec } from "../helpers.ts";
import { commitAll, folder, git, put, readText, run } from "../temp.ts";
import { testApp } from "./helpers.ts";
import type { TestApp } from "./helpers.ts";

const LASER_TEXT = "A laser hit applies its damage on the tick it is fired.";
const CONFIG = ".speckeeper/project.toml";
const ALL = { [CONFIG]: `${PROJECT_TOML}review = "all"\n` };

const inbox = async (t: TestApp): Promise<InboxResponse> => {
  const { status, body } = await t.get(API.inbox);
  assert.equal(status, 200, JSON.stringify(body));
  return InboxResponseSchema.parse(body);
};
const post = (t: TestApp, url: string, body: unknown, headers: Record<string, string | undefined> = {}): Promise<{ status: number; body: unknown }> => t.post(url, body, headers);
const laser = async (t: TestApp): Promise<Rule> => {
  const { document } = DocumentResponseSchema.parse((await t.get(`${API.document}?key=combat.weapons`)).body);
  return document.rules.find((r) => r.id === "LASER-01")!;
};

test("gate 1 step 6: the inbox's review is what status --json prints, in both review modes", async () => {
  for (const files of [{}, ALL]) {
    const dir = documented({ files });
    const t = testApp(dir);
    const body = (await t.get(API.inbox)).body as { review: unknown };
    const printed = JSON.parse((await run(dir, "status", "--json")).out) as unknown;
    assert.deepEqual(body.review, printed);
    ReviewModelSchema.parse(body.review);
    assert.equal(existsSync(join(dir, ".speckeeper/local")), false, "reading the inbox writes nothing");
  }
});

test("UI-02: LASER-01 is listed under worth confirming, with its reason; full review lists all three observed rules once", async () => {
  const exceptions = await inbox(testApp(documented()));
  assert.equal(exceptions.review.reviewMode, "exceptions");
  assert.deepEqual(exceptions.items.map((i) => [i.id, i.reason]), [
    [`worth-confirming:${LASER}`, "Damage timing is a gameplay decision that the code alone cannot justify."],
    [`worth-confirming:${AUTOCANNON}`, "The cited code is a public interface."],
  ]);
  const [first] = exceptions.items;
  assert.equal(first!.text, LASER_TEXT);
  assert.deepEqual(first!.signals, ["likely-decision", "public-interface"]);
  assert.deepEqual(first!.actions, { confirm: true, edit: true, reject: true, resolve: false });
  assert.deepEqual([first!.docKey, first!.docTitle, first!.blocked], ["combat.weapons", "Weapon resolution", null]);
  assert.deepEqual([exceptions.git, exceptions.configured], [true, false]);

  const all = await inbox(testApp(documented({ files: ALL })));
  assert.equal(all.review.reviewMode, "all");
  assert.equal(all.configured, true);
  assert.deepEqual(all.items.map((i) => i.id), [`worth-confirming:${LASER}`, `worth-confirming:${AUTOCANNON}`, `awaiting-review:${HIT}`]);
  assert.equal(all.review.awaitingReview.length, 3, "the review model itself still lists every observed rule");
});

test("UI-03: LASER-01 opens to lines 14 to 17 of the cited commit, the quoted line marked, the test named as a pointer", async () => {
  const dir = documented();
  const head = git(dir, "rev-parse", "HEAD").trim();
  // The working tree moves on; the citation is of the commit.
  writeFileSync(join(dir, "src/combat/weapons.ts"), "// rewritten\n");
  const t = testApp(dir);
  const rule = await laser(t);
  assert.deepEqual(rule.evidence, {
    origin: "document",
    commit: head,
    time: "2026-01-02T03:04:05.000Z",
    model: "replay",
    sources: [
      {
        path: "src/combat/weapons.ts",
        startLine: 14,
        endLine: 17,
        quote: "target.health -= LASER_DAMAGE;",
        excerpt: {
          startLine: 14,
          lines: ["export function fireLaser(world: World, target: Target, hit: boolean): void {", "  if (!hit) return;", "  target.health -= LASER_DAMAGE;", "}"],
          quoteLines: [16],
          readFrom: "commit",
          truncated: false,
        },
      },
    ],
    tests: [{ path: "src/combat/weapons.test.ts", name: "laser damages on the firing tick" }],
    confirmHint: "Damage timing is a gameplay decision that the code alone cannot justify.",
    provenance: "recorded",
    handEdited: false,
    runId: null,
  });
  assert.equal(rule.dispute, null);
  // The inbox item carries the same rule, so the page draws one thing.
  assert.deepEqual((await inbox(t)).items[0]!.rule, rule);
  const session = SessionSchema.parse((await t.get(API.session)).body);
  assert.deepEqual(session.capabilities, { reader: true, evidence: true, inbox: true, activity: true, runs: true, startRuns: true, automaticSync: true });
});

test("a citation that cannot be read is unavailable, never guessed; a rule without evidence has none", async () => {
  // The cited commit is unknown and the quote is no longer in the file.
  const gone = documented({ change: (file) => void (file.rules["LASER-01"]!.commit = "unknown") });
  writeFileSync(join(gone, "src/combat/weapons.ts"), "// rewritten\n");
  const unknown = (await laser(testApp(gone))).evidence!;
  assert.equal(unknown.commit, null);
  assert.deepEqual(unknown.sources.map((s) => [s.startLine, s.endLine, s.quote, s.excerpt]), [[14, 17, "target.health -= LASER_DAMAGE;", null]]);

  // Unknown commit, quote still there: the working tree is shown and said to be.
  const present = documented({ change: (file) => void (file.rules["LASER-01"]!.commit = "unknown") });
  const shown = (await laser(testApp(present))).evidence!.sources[0]!.excerpt!;
  assert.deepEqual([shown.readFrom, shown.quoteLines, shown.lines.length], ["working-tree", [16], 4]);

  // Excluded by project.toml: not read, whatever Git has (PRV-01).
  const excluded = documented({ files: { [CONFIG]: `${PROJECT_TOML}exclude = ["src/combat/**"]\n` } });
  assert.equal((await laser(testApp(excluded))).evidence!.sources[0]!.excerpt, null);

  // Evidence deleted: the document is still valid and the rule reads as hand-written (DOC-07).
  const bare = documented();
  rmSync(join(bare, EVIDENCE));
  assert.equal((await laser(testApp(bare))).evidence, null);

  // A reworded observed rule is reported as edited by hand (DOC-08).
  const edited = documented({ content: fixtureText("document/expected.md").replace(LASER_TEXT, "A laser hit lands at once.") });
  const t = testApp(edited);
  assert.deepEqual([(await laser(t)).evidence!.provenance, (await laser(t)).evidence!.handEdited], ["hand-edited", true]);
  assert.deepEqual((await inbox(t)).items.map((i) => i.id), [`worth-confirming:${AUTOCANNON}`, `hand-edited:${LASER}`]);
  const summary = ProjectSummarySchema.parse((await t.get(API.project)).body);
  assert.deepEqual(summary.attention.handEdited!.map((r) => r.address), [LASER]);
  assert.deepEqual(summary.attention.worthConfirming!.map((r) => r.address), [AUTOCANNON]);
  assert.equal(summary.reviewMode, "exceptions");
});

test("UI-01, NEW-08: a confirm request for LASER-01 gives expected-confirmed.md byte for byte, as the CLI does", async () => {
  const dir = documented();
  const t = testApp(dir);
  const before = await inbox(t);
  const { status, body } = await post(t, API.confirm, { targets: [{ address: LASER, expectText: before.items[0]!.text }] });
  assert.equal(status, 200, JSON.stringify(body));
  const result = ConfirmResponseSchema.parse(body);
  assert.deepEqual(result.results, [{ address: LASER, outcome: "confirmed", message: null }]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.filesWritten, [SPEC, EVIDENCE]);
  // Neither file has ever been committed: Git cannot bring the earlier contents back, and the page says so.
  assert.deepEqual(result.undo, { git: true, restorable: [], unrestorable: [SPEC, EVIDENCE] });
  assert.ok(Buffer.from(readFileSync(join(dir, SPEC))).equals(readFileSync(join(import.meta.dirname, "../../fixtures/document/expected-confirmed.md"))));

  const cli = documented();
  assert.equal((await run(cli, "confirm", LASER)).code, 0);
  assert.equal(readText(cli, SPEC), readText(dir, SPEC));
  // The two repositories were committed at different moments; everything but the commit's name is the same.
  const sameCommit = (text: string): string => text.replace(/"commit": "[0-9a-f]{40}"/g, '"commit": "x"');
  assert.equal(sameCommit(readText(cli, EVIDENCE)), sameCommit(readText(dir, EVIDENCE)), "and the same evidence");

  // The inbox and the reader have moved on, at a new revision.
  const after = await inbox(t);
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.revision, result.revision);
  assert.deepEqual(after.items.map((i) => i.id), [`worth-confirming:${AUTOCANNON}`]);
  assert.deepEqual([(await laser(t)).label, (await laser(t)).evidence!.confirmHint], ["confirmed", null]);
  // The decision is recorded as a run, like the command's.
  const { runs } = await listRuns({ projectRoot: dir, specRoot: "specs" });
  assert.deepEqual(runs.map((r) => [r.command, r.outcome, r.touched.map((x) => `${x.change} ${x.address}`)]), [["confirm", "succeeded", [`confirmed ${LASER}`]]]);
});

test("UI-04: bulk confirm of a selection removes three markers in one write; a whole document does the same", async () => {
  for (const targets of [[HIT, LASER, AUTOCANNON].map((address) => ({ address })), [{ address: "combat.weapons" }]]) {
    const dir = documented({ files: ALL });
    const t = testApp(dir);
    const result = ConfirmResponseSchema.parse((await post(t, API.confirm, { targets })).body);
    assert.deepEqual(result.results.map((r) => [r.address, r.outcome]), [[HIT, "confirmed"], [LASER, "confirmed"], [AUTOCANNON, "confirmed"]]);
    assert.ok(!readText(dir, SPEC).includes("{observed}"));
    assert.equal(readText(dir, SPEC), fixtureText("document/expected.md").replaceAll("{observed} ", ""));
    const { runs } = await listRuns({ projectRoot: dir, specRoot: "specs" });
    assert.equal(runs.length, 1, "one write, one run");
    assert.deepEqual(runs[0]!.write.filesWritten, [SPEC, EVIDENCE]);
    assert.equal(runs[0]!.touched.length, 3);
    const after = await inbox(t);
    assert.deepEqual([after.items, after.review.totals.rules], [[], { confirmed: 3, observed: 0, disputed: 0, awaitingReview: 0 }]);
    assert.equal((await run(dir, "status", "--strict")).code, 0);
  }
});

test("UI-04, NEW-10: rejecting AUTOCANNON-01 removes it and records the rejection with its reason", async () => {
  const dir = documented();
  const t = testApp(dir);
  const result = RejectResponseSchema.parse((await post(t, API.reject, { address: AUTOCANNON, reason: "  Travel time is being reworked.  " })).body);
  assert.deepEqual([result.ok, result.rejected, result.message], [true, true, null]);
  assert.deepEqual(result.removed, {
    text: "An autocannon hit applies its damage three ticks after it is fired.",
    examples: ["Given an autocannon hit on tick 42, target health drops by 4 on tick 45."],
  });
  assert.deepEqual(result.unreadSources, []);
  assert.equal(readText(dir, SPEC), fixtureText("document/expected.md").replace(/^.*AUTOCANNON-01.*\n/gm, ""));
  const { rules, rejected } = evidenceOf(dir);
  assert.deepEqual(Object.keys(rules), ["HIT-01", "LASER-01"]);
  assert.deepEqual(rejected.map((r) => [r.id, r.reason, r.sources.map((s) => [s.path, s.lines])]), [
    ["AUTOCANNON-01", "Travel time is being reworked.", [["src/combat/weapons.ts", [19, 22]]]],
  ]);
  assert.deepEqual((await inbox(t)).items.map((i) => i.address), [LASER]);

  // A confirmed rule is a decision: reject refuses it and says what to do instead.
  ConfirmResponseSchema.parse((await post(t, API.confirm, { targets: [{ address: LASER }] })).body);
  const kept = readText(dir, SPEC);
  const refused = RejectResponseSchema.parse((await post(t, API.reject, { address: LASER })).body);
  assert.deepEqual([refused.ok, refused.rejected], [false, false]);
  assert.match(refused.message!, /confirmed/);
  assert.equal(readText(dir, SPEC), kept);
  assert.equal((await post(t, API.reject, { address: HIT, reason: "two\nlines" })).status, 400);
});

test("UI-04: edit then confirm rewords the rule and makes it a decision in one write", async () => {
  const dir = documented();
  const t = testApp(dir);
  const text = "A laser hit applies its damage at once, on the firing tick.";
  const result = EditResponseSchema.parse((await post(t, API.edit, { address: LASER, expectText: LASER_TEXT, text: `  ${text} ` })).body);
  assert.deepEqual([result.ok, result.outcome, result.message, result.reworded], [true, "confirmed", null, true]);
  assert.deepEqual(result.filesWritten, [SPEC, EVIDENCE]);
  assert.equal(readText(dir, SPEC), fixtureText("document/expected.md").replace(`{observed} ${LASER_TEXT}`, text));
  const entry = evidenceOf(dir).rules["LASER-01"]!;
  assert.deepEqual([entry.origin, entry.model, entry.confirm_hint, entry.sources.length, entry.tests.length, entry.replaces?.sources.length, entry.replaces?.tests.length], ["hand", null, undefined, 0, 0, 1, 1]);
  const rule = await laser(t);
  assert.deepEqual([rule.label, rule.text, rule.evidence!.provenance, rule.examples.length], ["confirmed", text, "hand", 1]);
  const { runs } = await listRuns({ projectRoot: dir, specRoot: "specs" });
  assert.deepEqual(runs.map((r) => [r.command, r.touched.map((x) => x.change).sort()]), [["confirm", ["confirmed", "rewritten"]]]);

  // Wording that is not one line of rule text is refused, and so is a rule that is no longer observed.
  const bad = EditResponseSchema.parse((await post(t, API.edit, { address: HIT, expectText: "A shot that misses deals no damage.", text: "{observed} sneaky" })).body);
  assert.deepEqual([bad.ok, bad.outcome], [false, "refused"]);
  assert.match(bad.message!, /braces/);
  const again = EditResponseSchema.parse((await post(t, API.edit, { address: LASER, expectText: text, text: "Something else." })).body);
  assert.match(again.message!, /confirmed already/);
  assert.equal(readText(dir, SPEC), fixtureText("document/expected.md").replace(`{observed} ${LASER_TEXT}`, text));
  // The wording unchanged is a plain confirm.
  const same = EditResponseSchema.parse((await post(t, API.edit, { address: HIT, expectText: "A shot that misses deals no damage.", text: "A shot that misses deals no damage." })).body);
  assert.deepEqual([same.outcome, same.reworded], ["confirmed", false]);
});

test("an action is refused when the rule was reworded since the person saw it, and nothing is written", async () => {
  const dir = documented();
  const t = testApp(dir);
  const seen = (await inbox(t)).items[0]!.text;
  put(dir, { [SPEC]: fixtureText("document/expected.md").replace(LASER_TEXT, "A laser hit lands at once.") });
  const before = readText(dir, SPEC);
  const evidence = readText(dir, EVIDENCE);

  const confirm = ConfirmResponseSchema.parse((await post(t, API.confirm, { targets: [{ address: LASER, expectText: seen }, { address: HIT }] })).body);
  assert.equal(confirm.ok, false);
  assert.deepEqual(confirm.results.map((r) => [r.address, r.outcome]), [[LASER, "refused"], [HIT, "confirmed"]]);
  assert.match(confirm.results[0]!.message!, /reworded since it was read/);
  assert.match(readText(dir, SPEC), /\[LASER-01\] \{observed\} A laser hit lands at once\./);
  assert.match(readText(dir, SPEC), /\[HIT-01\] A shot/, "the others go ahead");

  put(dir, { [SPEC]: before, [EVIDENCE]: evidence });
  const edit = EditResponseSchema.parse((await post(t, API.edit, { address: LASER, expectText: seen, text: "Mine." })).body);
  assert.deepEqual([edit.ok, edit.outcome, edit.filesWritten], [false, "refused", []]);
  assert.match(edit.message!, /reworded since it was read/);
  const reject = RejectResponseSchema.parse((await post(t, API.reject, { address: LASER, expectText: seen })).body);
  assert.deepEqual([reject.ok, reject.rejected, reject.removed], [false, false, null]);
  assert.match(reject.message!, /reworded since it was read/);
  assert.equal(readText(dir, SPEC), before);
  assert.equal(readText(dir, EVIDENCE), evidence);

  // A rule that is gone, and an address that is none, are refused one by one.
  const missing = ConfirmResponseSchema.parse((await post(t, API.confirm, { targets: [{ address: "combat.weapons#NOPE-01" }, { address: "not an address" }] })).body);
  assert.deepEqual(missing.results.map((r) => r.outcome), ["refused", "refused"]);
  assert.match(missing.results[0]!.message!, /no rule \[NOPE-01\]/);
});

test("PRV-05: every new mutation fails from another origin, without the CSRF token or the session, and writes nothing", async () => {
  const dir = documented({ files: { [CONFIG]: PROJECT_TOML } });
  const t = testApp(dir);
  const before = [readText(dir, SPEC), readText(dir, EVIDENCE), readText(dir, CONFIG)];
  const requests: [string, unknown][] = [
    [API.confirm, { targets: [{ address: LASER }] }],
    [API.edit, { address: LASER, expectText: LASER_TEXT, text: "Changed." }],
    [API.reject, { address: LASER }],
    [API.reviewMode, { mode: "all" }],
  ];
  for (const [url, body] of requests) {
    const refused = async (name: string, headers: Record<string, string | undefined>, status: number): Promise<void> => {
      const res = await post(t, url, body, headers);
      assert.equal(res.status, status, `${url}: ${name}`);
      assert.equal(ApiErrorSchema.parse(res.body).ok, false);
    };
    await refused("cross-origin", { origin: "http://evil.example" }, 403);
    await refused("another local port", { origin: "http://127.0.0.1:9999" }, 403);
    await refused("no origin", { origin: undefined }, 403);
    await refused("cross-site fetch", { "sec-fetch-site": "cross-site" }, 403);
    await refused("no CSRF token", { [CSRF_HEADER]: undefined }, 403);
    await refused("wrong CSRF token", { [CSRF_HEADER]: "nope" }, 403);
    await refused("a form post", { "content-type": "application/x-www-form-urlencoded" }, 403);
    await refused("no session", { cookie: undefined }, 401);
    assert.equal((await post(t, url, { nonsense: true })).status, 400, `${url}: a body of another shape`);
    assert.equal((await t.app.inject({ method: "GET", url: t.url(url), headers: t.page })).statusCode, 404, `${url} only changes things by POST`);
  }
  assert.deepEqual([readText(dir, SPEC), readText(dir, EVIDENCE), readText(dir, CONFIG)], before);
  assert.equal(existsSync(join(dir, ".speckeeper/local")), false);
  // And the inbox itself is not readable from elsewhere.
  assert.equal((await t.app.inject({ method: "GET", url: t.url(API.inbox), headers: { ...t.page, origin: "http://evil.example" } })).statusCode, 403);
  assert.equal((await t.app.inject({ method: "GET", url: t.url(API.inbox), headers: { host: t.page["host"]! } })).statusCode, 401);
});

test("PRV-05: script markup in a rule or a cited source line travels as inert text", async () => {
  const hostileLine = `  target.health -= LASER_DAMAGE; // </pre><script>alert(1)</script><img src=x onerror=alert(2)> \u202e`;
  const code = { ...CODE, "src/combat/weapons.ts": CODE["src/combat/weapons.ts"].replace("  target.health -= LASER_DAMAGE;", hostileLine) };
  const text = 'A laser <script>alert(3)</script> hit [x](javascript:alert(4)) <img src=x onerror="alert(5)">.';
  const dir = documented({
    code,
    content: fixtureText("document/expected.md").replace(LASER_TEXT, text),
    change: (file) => {
      const laserEntry = file.rules["LASER-01"]!;
      file.rules["LASER-01"] = { ...laserEntry, digest: digestText(text), tests: [{ path: "src/combat/weapons.test.ts", name: "<b onmouseover=alert(6)>laser</b>" }], confirm_hint: "<svg onload=alert(7)>" };
    },
  });
  const t = testApp(dir);
  const res = await t.app.inject({ method: "GET", url: t.url(API.inbox), headers: t.page });
  assert.match(String(res.headers["content-type"]), /^application\/json/);
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  assert.match(String(res.headers["content-security-policy"]), /script-src 'self'/);
  const body = InboxResponseSchema.parse(res.json());
  const item = body.items.find((i) => i.address === LASER)!;

  // Source lines are plain strings in a field the page draws as text. Nothing in the model is HTML.
  const excerpt = item.rule!.evidence!.sources[0]!.excerpt!;
  assert.equal(excerpt.lines[2], hostileLine);
  assert.deepEqual(excerpt.quoteLines, [16]);
  const fields = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      fields.add(key.toLowerCase());
      walk(value);
    }
  };
  walk(body);
  for (const key of fields) assert.ok(!/html|markup|script/.test(key), key);

  // Rule text is a closed set of nodes: markup is a raw text node and a javascript: link is dead.
  const rich = JSON.stringify(item.rule!.rich);
  assert.ok(rich.includes('"t":"raw","v":"<script>"'));
  assert.ok(rich.includes('"t":"dead","url":"javascript:alert(4)"'));
  assert.ok(!rich.includes('"t":"link"'));
  assert.equal(item.reason, "<svg onload=alert(7)>");
  assert.equal(item.rule!.evidence!.tests[0]!.name, "<b onmouseover=alert(6)>laser</b>");

  // The hostile text can still be acted on as the words it is.
  const confirmed = ConfirmResponseSchema.parse((await post(t, API.confirm, { targets: [{ address: LASER, expectText: item.text }] })).body);
  assert.equal(confirmed.ok, true);
});

test("UI-03: a dispute is shown whole from the evidence, and can be resolved; the other actions refuse it", async () => {
  const t = testApp(disputed());
  const body = await inbox(t);
  assert.deepEqual(body.items.map((i) => i.id), [`dispute:${LASER}`, `worth-confirming:${AUTOCANNON}`]);
  const item = body.items[0]!;
  assert.deepEqual(item.rule!.dispute, {
    status: "open",
    kind: "changed",
    before: "Damage lands on the firing tick.",
    after: "Damage lands on the next tick.",
    commit: "b".repeat(40),
    path: "src/combat/weapons.ts",
    hunk: HUNK,
    proposed: { address: "combat.weapons#LASER-02", text: PROPOSED.text, example: PROPOSED.example },
    runId: null,
  });
  assert.equal(item.rule!.label, "disputed");
  // Resolving is what a dispute is for (test/server/sync.test.ts resolves one each way).
  assert.deepEqual(item.actions, { confirm: false, edit: false, reject: false, resolve: true });
  assert.equal(item.blocked, null);
  assert.deepEqual(body.review.disputes[0]!.commands, {
    regression: `speckeeper resolve ${LASER} --regression`,
    intended: `speckeeper resolve ${LASER} --intended`,
    dismiss: `speckeeper resolve ${LASER} --dismiss <reason>`,
  });
  // The actions that do exist refuse a disputed rule and name the way out.
  const confirm = ConfirmResponseSchema.parse((await post(t, API.confirm, { targets: [{ address: LASER }] })).body);
  assert.match(confirm.results[0]!.message!, /disputed; settle it with/);
  assert.match(RejectResponseSchema.parse((await post(t, API.reject, { address: LASER })).body).message!, /resolve/);
  assert.match(EditResponseSchema.parse((await post(t, API.edit, { address: LASER, expectText: LASER_TEXT, text: "New." })).body).message!, /disputed/);

  // A known regression has its own list, in the inbox and in the reader's needs attention.
  const regression = testApp(disputed("regression"));
  assert.deepEqual((await inbox(regression)).items.map((i) => i.id), [`regression:${LASER}`, `worth-confirming:${AUTOCANNON}`]);
  const summary = ProjectSummarySchema.parse((await regression.get(API.project)).body);
  assert.deepEqual([summary.attention.disputes.map((r) => r.address), summary.attention.regressions!.map((r) => r.address)], [[], [LASER]]);
  const open = ProjectSummarySchema.parse((await t.get(API.project)).body);
  assert.deepEqual([open.attention.disputes.map((r) => r.address), open.attention.regressions], [[LASER], []]);
});

test("UI-01: evidence files and project.toml are part of the revision, and an open page hears of an action at once", async () => {
  const dir = documented({ files: { [CONFIG]: PROJECT_TOML } });
  const location = { projectRoot: dir, specRoot: "specs" };
  const first = await specRevision(location);
  const file = fixtureEvidence(git(dir, "rev-parse", "HEAD").trim());
  delete file.rules["LASER-01"]!.confirm_hint;
  put(dir, { [EVIDENCE]: serializeEvidence(file) });
  const second = await specRevision(location);
  put(dir, { [CONFIG]: `${PROJECT_TOML}review = "all"\n` });
  const third = await specRevision(location);
  assert.equal(new Set([first, second, third]).size, 3);

  // A slow poll: only the action's own notice can arrive in time.
  const t = testApp(dir, { pollMs: 60_000 });
  const { workspace } = await t.host.open(t.id);
  const heard: string[] = [];
  const stop = workspace.subscribe((revision) => heard.push(revision));
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = ConfirmResponseSchema.parse((await post(t, API.confirm, { targets: [{ address: LASER }] })).body);
    for (let i = 0; i < 40 && heard.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(heard, [result.revision]);
  } finally {
    stop();
  }
});

test("REV-08: the review mode is switched by a checked edit of project.toml, the same as `speckeeper review`", async () => {
  const toml = `# Settings.\nschema = 1\nid = "game"\n\n# How much waits.\nreview = "exceptions" # for now\nexclude = []\n`;
  const dir = documented({ files: { [CONFIG]: toml } });
  const t = testApp(dir);
  assert.equal((await inbox(t)).items.length, 2);
  const result = ReviewModeResponseSchema.parse((await post(t, API.reviewMode, { mode: "all" })).body);
  assert.deepEqual([result.mode, result.changed], ["all", true]);
  assert.equal(readText(dir, CONFIG), toml.replace('review = "exceptions"', 'review = "all"'), "one value changes; comments and the rest stay");
  const all = await inbox(t);
  assert.deepEqual([all.review.reviewMode, all.items.length, all.revision], ["all", 3, result.revision]);
  assert.equal(ReviewModeResponseSchema.parse((await post(t, API.reviewMode, { mode: "all" })).body).changed, false);
  assert.equal((await post(t, API.reviewMode, { mode: "everything" })).status, 400);
  assert.equal(existsSync(join(dir, ".speckeeper/local/lock")), false, "the lock is released");

  // The command does the same, shows the mode, and adds the line when the file leaves it to the default.
  const cli = documented({ files: { [CONFIG]: `${PROJECT_TOML}\n[model]\nname = "sonnet"\n` } });
  assert.match((await run(cli, "review")).out, /^Review mode: exceptions /);
  assert.equal((await run(cli, "review", "all", "--dry-run")).code, 0);
  assert.equal(readText(cli, CONFIG), `${PROJECT_TOML}\n[model]\nname = "sonnet"\n`);
  const set = await run(cli, "review", "all", "--json");
  assert.deepEqual(JSON.parse(set.out), { command: "review", ok: true, mode: "all", previous: "exceptions", changed: true });
  assert.equal(readText(cli, CONFIG), `${PROJECT_TOML}\nreview = "all"\n\n[model]\nname = "sonnet"\n`);
  assert.equal((await run(cli, "status", "--json")).out.includes('"reviewMode": "all"'), true);
  assert.equal((await run(cli, "review", "sometimes")).code, 2);

  // Without project.toml there is nothing to edit: the page is told, and nothing is created.
  const bare = documented();
  const refused = await post(testApp(bare), API.reviewMode, { mode: "all" });
  assert.equal(refused.status, 409);
  assert.match(ApiErrorSchema.parse(refused.body).error.message, /speckeeper init/);
  assert.equal(existsSync(join(bare, CONFIG)), false);
  assert.equal((await run(bare, "review", "all")).code, 1);
});

test("without Git a decision is written only when the person accepted that it cannot be undone", async () => {
  const dir = folder({ [SPEC]: fixtureText("document/expected.md") });
  const t = testApp(dir);
  const body = await inbox(t);
  assert.equal(body.git, false);
  const before = readText(dir, SPEC);
  const declined = ConfirmResponseSchema.parse((await post(t, API.confirm, { targets: [{ address: LASER }] })).body);
  assert.deepEqual([declined.ok, declined.results[0]!.outcome, declined.filesWritten], [false, "refused", []]);
  assert.equal(readText(dir, SPEC), before);
  const accepted = ConfirmResponseSchema.parse((await post(t, API.confirm, { targets: [{ address: LASER }], acceptNoUndo: true })).body);
  assert.equal(accepted.ok, true);
  assert.deepEqual(accepted.undo, { git: false, restorable: [], unrestorable: [SPEC] });
  assert.equal(readText(dir, SPEC), fixtureText("document/expected-confirmed.md"));
});

test("a committed spec can be restored with Git, and the answer says so; unusable settings are reported, not guessed around", async () => {
  const dir = documented();
  commitAll(dir);
  const t = testApp(dir);
  const result = RejectResponseSchema.parse((await post(t, API.reject, { address: AUTOCANNON })).body);
  assert.deepEqual(result.undo, { git: true, restorable: [SPEC, EVIDENCE], unrestorable: [] });
  git(dir, "checkout", "--", SPEC, EVIDENCE);
  assert.equal(readText(dir, SPEC), fixtureText("document/expected.md"));
  assert.deepEqual((await inbox(t)).items.map((i) => i.address), [LASER, AUTOCANNON]);

  put(dir, { [CONFIG]: "schema = 1\nid = \"game\"\nreview = \"sometimes\"\n" });
  const broken = await t.get(API.inbox);
  assert.equal(broken.status, 409);
  assert.match(ApiErrorSchema.parse(broken.body).error.message, /review: must be one of/);
  const summary = ProjectSummarySchema.parse((await t.get(API.project)).body);
  assert.deepEqual([summary.reviewMode, summary.attention.worthConfirming, summary.totals.rules.observed], [null, null, 3], "the reader still reads");
  assert.equal((await laser(t)).evidence!.sources[0]!.excerpt, null, "and no source line is read while the exclusions are unknown");
  assert.equal((await post(t, API.confirm, { targets: [{ address: LASER }] })).status, 409);
});

test("a project with no evidence and no settings still has an inbox", async () => {
  const t = testApp(folder({ "specs/a.md": spec({ body: "## Requirements\n- [A-01] {observed} One.\n- [A-02] Two.\n" }) }));
  const body = await inbox(t);
  assert.deepEqual(body.items.map((i) => [i.id, i.reason, i.rule?.evidence ?? null]), [["worth-confirming:combat.weapons#A-01", "No covering test is recorded.", null]]);
});

const TEST_FILE = "src/combat/weapons.test.ts";
const LASER_TEST = "laser damages on the firing tick";

/** The fixture with LASER-01's test compared, then changed and found to check the rule no longer. */
async function withFinding(): Promise<{ dir: string; before: string }> {
  const dir = documented();
  commitAll(dir);
  const project = await resolveProject(dir);
  const recheck = async (verdict: string, quote: string): Promise<void> => {
    const line = readText(dir, TEST_FILE).split("\n").findIndex((l) => l.includes(quote)) + 1;
    const recording = join(folder({ "a.json": JSON.stringify({ answers: [{ pair: 1, verdict, evidence: [{ lines: [line, line], quote }], reason: "It expects 12 damage." }] }) }), "a.json");
    const report = await recheckTests(project, { targets: [LASER], yes: true, env: { ...process.env, [REPLAY_VARIABLE]: recording } });
    assert.equal(report.results[0]!.result, verdict, JSON.stringify(report));
  };
  const before = readText(dir, TEST_FILE);
  const assertion = before.slice(before.indexOf(LASER_TEST)).split("\n").find((l) => l.includes("assert") || l.includes("expect"))!;
  await recheck("still-checks", assertion.trim());
  writeFileSync(join(dir, TEST_FILE), before.replace(assertion, `${assertion.replace(/\S.*/, "")}assert.equal(12, 12);`));
  await recheck("no-longer", "assert.equal(12, 12);");
  return { dir, before: assertion };
}

test("CHECK-04, CHECK-05: a test that no longer checks its rule waits in the inbox with the test before and now, beside the rule's own item", async () => {
  const { dir, before } = await withFinding();
  const t = testApp(dir);
  const { items, review } = await inbox(t);
  assert.deepEqual(items.map((i) => i.kind), ["test-check", "worth-confirming", "worth-confirming"]);
  assert.deepEqual(review, JSON.parse((await run(dir, "status", "--json")).out));
  const [item] = items;
  assert.equal(item!.id, `test-check:${LASER}:${TEST_FILE}::${LASER_TEST}`);
  const finding = item!.test!;
  assert.deepEqual([finding.result, finding.reason, finding.wholeFile, finding.testUnchanged, finding.beforeMissing], ["no-longer", "It expects 12 damage.", false, false, null]);
  assert.ok(finding.before!.lines.includes(before));
  assert.match(finding.before!.commit!, /^[0-9a-f]{40}$/);
  assert.equal(finding.now.lines.includes(before), false);
  assert.equal(finding.now.lines[finding.quotedLines[0]! - finding.now.startLine]!.trim(), "assert.equal(12, 12);");
  assert.equal(finding.phrase, "test no longer checks this rule (not run)");
  const checks = TestChecksResponseSchema.parse((await t.get(`${API.testChecks}?address=${encodeURIComponent(LASER)}`)).body).checks;
  assert.deepEqual(checks, item!.testChecks);
  assert.deepEqual(checks.map((c) => c.state), ["no-longer"]);
  assert.deepEqual((await inbox(t)).items.find((i) => i.address === HIT || i.address === AUTOCANNON)!.testChecks.every((c) => c.state === "never-checked"), true);

  // Changing the test again takes it off the list without a decision.
  writeFileSync(join(dir, TEST_FILE), readText(dir, TEST_FILE).replace("assert.equal(12, 12);", "assert.equal(11, 11);"));
  assert.equal((await inbox(t)).items.some((i) => i.kind === "test-check"), false);
});

test("CHECK-04: a finding about a test is dismissed with a reason, and only the one the person saw", async () => {
  const { dir } = await withFinding();
  const t = testApp(dir);
  const { path, name, digests } = (await inbox(t)).items[0]!.test!;
  const body = { address: LASER, path, name, reason: "the amount is checked elsewhere", expect: digests };
  assert.equal((await post(t, API.dismissTestCheck, body, { [CSRF_HEADER]: undefined })).status, 403);
  assert.equal((await post(t, API.dismissTestCheck, { ...body, reason: "" })).status, 400);
  const other = DismissTestCheckResponseSchema.parse((await post(t, API.dismissTestCheck, { ...body, expect: { ...digests, test: digestText("x") } })).body);
  assert.deepEqual([other.dismissed, other.filesWritten], [false, []]);
  const spec = readText(dir, SPEC);
  const done = DismissTestCheckResponseSchema.parse((await post(t, API.dismissTestCheck, body)).body);
  assert.deepEqual([done.ok, done.dismissed, done.filesWritten], [true, true, [EVIDENCE]]);
  assert.equal(readText(dir, SPEC), spec);
  assert.equal(evidenceOf(dir).rules["LASER-01"]!.checks![0]!.dismissed!.reason, "the amount is checked elsewhere");
  assert.deepEqual((await inbox(t)).items.map((i) => i.kind), ["worth-confirming", "worth-confirming"]);
});

test("ONT-03: a dispute on DOC-03 names LocalId and the other invariant of that concept in the inbox, and the model adds nothing to decide", async () => {
  const front = (id: string, kind: string): string => `---\nschema: 1\nid: ${id}\nkind: ${kind}\nstatus: draft\ntitle: ${id}\n---\n\n`;
  const files = {
    "specs/format.md": `${front("keeper.format", "behavior")}## Requirements\n- [DOC-03] {disputed} A LocalId is never reused within a document.\n- [DOC-05] A LocalId is a prefix, a hyphen and a number.\n- [DOC-06] {observed} The next LocalId is one more than the highest in use.\n`,
    "specs/domain.md": `${front("keeper.domain", "domain")}## Model\n\n\`\`\`yaml\nconcepts:\n  local-id:\n    kind: value\n    name: LocalId\n    state:\n      use: [free, taken]\n    invariants:\n      - keeper.format#DOC-03\n      - keeper.format#DOC-05\n  document:\n    kind: entity\nactors:\n  agent:\ntransitions:\n  allocate:\n    concept: document\n    actors: [agent]\n    touches: [local-id]\n    rules: [keeper.format#DOC-03]\n\`\`\`\n\n## Requirements\n`,
  };
  const body = await inbox(testApp(folder(files)));
  // The same items as without a model: the dispute, and the observed rule worth confirming. No entry of the model is an item.
  assert.deepEqual(body.items.map((i) => i.id), ["dispute:keeper.format#DOC-03", "worth-confirming:keeper.format#DOC-06"]);
  const [dispute, observed] = body.items;
  assert.deepEqual(dispute!.domain, {
    entries: [
      { type: "concept", slug: "local-id", name: "LocalId", via: ["invariant", "mention"] },
      { type: "concept", slug: "document", name: "document", via: ["transition"] },
    ],
    invariants: [{ address: "keeper.format#DOC-05", docKey: "keeper.format", ruleKey: "DOC-05", label: "confirmed", concepts: ["LocalId"] }],
  });
  assert.deepEqual(dispute!.rule!.domain!.invariantOf, [{ type: "concept", slug: "local-id", name: "LocalId" }]);
  // Only a dispute says what it affects; what can be done to an item is what it was.
  assert.equal(observed!.domain, null);
  assert.deepEqual([dispute!.actions, observed!.actions], [{ confirm: false, edit: false, reject: false, resolve: true }, { confirm: true, edit: true, reject: true, resolve: false }]);
  assert.deepEqual(Object.keys(body.review).sort(), Object.keys((await inbox(testApp(folder({ "specs/format.md": files["specs/format.md"] })))).review).sort(), "the review lists have no list for the model");

  // Without a model a dispute is shown as before.
  const plain = await inbox(testApp(folder({ "specs/format.md": files["specs/format.md"] })));
  assert.deepEqual(plain.items.map((i) => [i.id, i.domain]), [["dispute:keeper.format#DOC-03", null], ["worth-confirming:keeper.format#DOC-06", null]]);
});
