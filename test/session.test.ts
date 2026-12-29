/**
 * `speckeeper session` (CAP-01 to CAP-05, PRV-04), in temporary Git
 * repositories. Every answer is recorded or comes from a stand-in executable:
 * no model is ever called.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveProject } from "../src/cli/project.ts";
import { REPLAY_VARIABLE, segments } from "../src/model/index.ts";
import { importSession, namesPath, namesRule } from "../src/pipeline/index.ts";
import type { SessionReport } from "../src/pipeline/index.ts";
import { createRedactor } from "../src/redact/index.ts";
import { getRun, listRuns } from "../src/runs/index.ts";
import { SESSIONS_DIR, parseSessionExport, readSession, sessionPath, sliceBytes } from "../src/sessions/index.ts";
import { AUTOCANNON, CODE, HIT, HUNK, LASER, PROJECT_TOML, SPEC, documented, disputed, evidenceOf, fixtureText } from "./documented.ts";
import { FakeClaude } from "./fake-claude.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const EXPORT = join(PROJECT_ROOT, "fixtures/session/session.jsonl");
const RESPONSE = join(PROJECT_ROOT, "test/data/session/response.json");
type Line = { event_id: string; actor: string; text: string } & Record<string, unknown>;
const FIXTURE = readFileSync(EXPORT, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Line);

const kept = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([p]) => !p.startsWith(".speckeeper/local/")));
const head = (dir: string): string => git(dir, "rev-parse", "HEAD").trim();

async function replay(file: string, dir: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const before = process.env[REPLAY_VARIABLE];
  process.env[REPLAY_VARIABLE] = file;
  try {
    return await run(dir, ...argv);
  } finally {
    if (before === undefined) delete process.env[REPLAY_VARIABLE];
    else process.env[REPLAY_VARIABLE] = before;
  }
}
const answer = (...statements: unknown[]): string => join(folder({ "a.json": JSON.stringify({ statements }) }), "a.json");
/** An export of `lines`, numbered in the order given unless they say otherwise. */
const exported = (...lines: Record<string, unknown>[]): string =>
  join(folder({ "s.jsonl": lines.map((l, i) => JSON.stringify({ session_id: "s1", event_id: `e${i + 1}`, sequence: i + 1, actor: "user", ...l })).join("\n") + "\n" }), "s.jsonl");
const json = async (response: string, dir: string, file: string, ...flags: string[]): Promise<SessionReport> =>
  JSON.parse((await replay(response, dir, "session", file, "--yes", "--allow-dirty", "--json", ...flags)).out) as SessionReport;

/** A citation of `quote` in `text`, with its real byte offsets. */
function cite(event: string, text: string, quote: string): { event: string; bytes: [number, number]; quote: string } {
  const at = Buffer.from(text).indexOf(Buffer.from(quote));
  assert.ok(at >= 0);
  return { event, bytes: [at, at + Buffer.byteLength(quote)], quote };
}
const about = (kind: string, rule: string, cites: unknown, rationale: string | null = null): Record<string, unknown> => ({ kind, doc: "combat.weapons", rule, cites, rationale, withdraws: null });
const withdrawal = (cites: unknown, withdraws: unknown): Record<string, unknown> => ({ kind: "withdrawal", doc: null, rule: null, cites, rationale: null, withdraws });
const DECIDED = "A laser hit applies damage on the firing tick.";

test("the fixture: e3 confirms LASER-01 and AUTOCANNON-01, byte for byte, and nothing else changes", async () => {
  const dir = documented();
  commitAll(dir);
  const before = kept(dir);
  const result = await replay(RESPONSE, dir, "session", EXPORT, "--yes");
  assert.equal(result.code, 0, result.err + result.out);
  assert.equal(readText(dir, SPEC), fixtureText("session/expected.md"));
  const { rules } = evidenceOf(dir);
  assert.deepEqual(rules["LASER-01"]!.sessions, [{ session: "weapons", event: "e3", bytes: [22, 74], use: "confirmation" }]);
  assert.deepEqual(rules["AUTOCANNON-01"]!.sessions, [{ session: "weapons", event: "e3", bytes: [75, 110], use: "confirmation" }]);
  assert.equal(rules["HIT-01"]!.sessions, undefined);
  assert.deepEqual([rules["LASER-01"]!.origin, rules["LASER-01"]!.confirm_hint], ["document", undefined]);
  assert.deepEqual(Object.keys(kept(dir)).filter((p) => kept(dir)[p] !== before[p]).sort(), [".speckeeper/evidence/combat.weapons.json", SPEC]);
  const e3 = FIXTURE[2]!.text;
  assert.deepEqual([sliceBytes(e3, [22, 74]), sliceBytes(e3, [75, 110])], ["A valid laser hit applies damage on the firing tick.", "Autocannon rounds travel over time."]);
  assert.deepEqual(segments(e3).map((s) => s.bytes), [[0, 21], [22, 74], [75, 110]]);
  assert.match(result.out, /Taken back later in the session:\n {2}combat\.weapons#LASER-01 \(conflict\): event e1 .*taken back in event e3 bytes 0-21/);
  assert.match(result.err, /Matched commit [0-9a-f]{12}: work\n {4}on branch/);
  assert.equal(git(dir, "status", "--porcelain", "--", ".speckeeper/local"), "", "local files are out of Git");
  assert.equal((await run(dir, "check")).code, 0);

  // Again: three events, nothing new, no changed byte (CAP-01).
  const after = kept(dir);
  const again = await json(RESPONSE, dir, EXPORT);
  assert.deepEqual([again.outcome, again.import!.events, again.import!.added, again.import!.known, again.confirmed], ["unchanged", 3, 0, 3, []]);
  assert.equal(readdirSync(join(dir, SESSIONS_DIR)).length, 1);
  assert.equal(readSession(await resolveProject(dir), "weapons")!.events.length, 3);
  assert.deepEqual(kept(dir), after);
});

test("CAP-02: the fixture matches the commit that added src/combat, not a later one; an unrelated repository has no match", async () => {
  const dir = repository({ "README.md": "game\n" });
  put(dir, CODE);
  const added = commitAll(dir);
  put(dir, { ...Object.fromEntries(Object.entries(kept(documented())).filter(([p]) => !(p in CODE))) });
  put(dir, { "src/combat/weapons.ts": `${CODE["src/combat/weapons.ts"]}// A note.\n` });
  commitAll(dir);
  const report = await json(RESPONSE, dir, EXPORT);
  assert.deepEqual(report.match!.commits.map((c) => [c.id, [...c.files].sort()]), [[added, Object.keys(CODE).sort()]]);
  assert.match(report.match!.commits[0]!.basis.join("; "), /cited by .*LASER-01.*which the user names; the newest commit that wrote cited lines, as the session has no times/);
  assert.equal(report.confirmed.length, 2);
  assert.match((await getRun(await resolveProject(dir), report.runId!) as { outcomeReason: string }).outcomeReason, new RegExp(`matched to commit ${added.slice(0, 12)}`));

  const other = repository({ "src/index.ts": "export const x = 1;\n" });
  const before = tree(other);
  const none = await replay(answer(), other, "session", EXPORT, "--yes");
  assert.equal(none.code, 0);
  assert.match(none.out, /No matching commit: the session names no file/);
  assert.deepEqual(tree(other), before, "not even a run record");
  assert.equal((await json(answer(), other, EXPORT)).runId, null);
});

test("CAP-02: time window, files, revision and --commit", async () => {
  const dir = documented();
  const [code] = [head(dir)];
  put(dir, { "src/other.ts": "export const other = 1;\n" });
  const other = commitAll(dir);
  const now = Date.now();
  const at = (ms: number): string => new Date(now + ms).toISOString();
  const said = { text: "Edited src/combat/weapons.ts", actor: "tool" };
  const minute = 60_000;
  const inTime = await json(answer(), dir, exported({ ...said, timestamp: at(-5 * minute) }, { text: DECIDED, timestamp: at(-4 * minute) }));
  assert.deepEqual([inTime.outcome, inTime.match!.commits.map((c) => c.id), inTime.match!.window !== null], ["unchanged", [code], true], "the other commit is in time but changed no file the session names");
  const late = await json(answer(), dir, exported({ ...said, session_id: "x0", timestamp: at(60 * minute) }));
  assert.deepEqual([late.outcome, late.runId], ["no-match", null]);
  assert.match(late.reason!, /has no commit made between/);
  const old = await json(answer(), dir, exported({ ...said, session_id: "x1", timestamp: at(-3 * 24 * 60 * minute) }));
  assert.equal(old.outcome, "no-match");
  const elsewhere = await json(answer(), dir, exported({ ...said, session_id: "x2", revision: "ab".repeat(20) }));
  assert.match(elsewhere.reason!, /none of them is a commit of this repository/);
  const since = await json(answer(), dir, exported({ session_id: "x3", text: "see src/other.ts and src/combat/weapons.ts", revision: code }));
  assert.deepEqual(since.match!.commits.map((c) => c.id), [other], "only what came after the revision");

  const named = await json(answer(about("decision", "LASER-01", cite("e1", DECIDED, DECIDED))), dir, exported({ session_id: "x4", text: DECIDED, timestamp: at(60 * minute) }), "--commit", code);
  assert.deepEqual([named.outcome, named.match!.explicit, named.confirmed.map((c) => c.address)], ["written", true, [LASER]]);
  const nothing = await json(answer(), dir, EXPORT, "--commit", other);
  assert.deepEqual([nothing.outcome, nothing.usage, nothing.plan!.rules], ["unchanged", null, []]);
  const wrong = await replay(answer(), dir, "session", EXPORT, "--commit", "nope");
  assert.deepEqual([wrong.code, /does not name a commit/.test(wrong.err)], [1, true]);
  assert.equal((await run(dir, "session")).code, 2);
  assert.match((await run(folder(), "session", EXPORT)).err, /not in a Git repository/);

  assert.deepEqual(
    ["in src/a.ts.", "/x/src/a.ts", "/p/src/a.ts", "./src/a.ts", "lib/src/a.ts", "src/a.tsx", "src/a.ts.bak", "(src/a.ts)"].map((t) => namesPath(t, "src/a.ts", "/p")),
    [true, false, true, true, false, false, false, true],
  );
  assert.deepEqual(["the lasers", "LASER-01", "a#LASER-01", "laserbeam"].map((t) => namesRule(t, "a#LASER-01", "LASER-01")), [true, true, true, false]);
  assert.ok(namesRule("friendly fire is off", "a#FRIENDLY-FIRE-01", "FRIENDLY-FIRE-01"));
});

test("CAP-01: malformed lines are named and refuse the whole export; order and duplicates are settled", async () => {
  const dir = documented();
  const before = tree(dir);
  const secretish = "do not repeat this sentence";
  const good = { session_id: "s", event_id: "a", sequence: 0, actor: "user", text: secretish };
  const lines = [good, `{"text":"${secretish}`, [1], { ...good, event_id: "b", sequence: -1 }, { ...good, event_id: "c", sequence: 1.5, actor: "robot" }, { event_id: "d", sequence: 4, actor: "user", text: "x", session_id: "s", timestamp: "yesterday" }, { session_id: "s", sequence: 9, actor: "user", text: 5, event_id: "e" }, { ...good, session_id: "t", event_id: "f", sequence: 10 }, { ...good, event_id: "g" }, { ...good, text: "other" }, { ...good, event_id: "two words", sequence: 11 }, { sequence: 12 }];
  const file = join(folder({ "bad.jsonl": lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\r\n") }), "bad.jsonl");
  const result = await replay(answer(), dir, "session", file, "--yes");
  assert.equal(result.code, 1);
  for (const expected of ["2: is not valid JSON", "3: must be a JSON object", "4: sequence: must be a nonnegative integer", "5: sequence: must be", "5: actor: must be one of user, assistant, tool", "6: timestamp: must be a time", "7: text: must be a string", "8: belongs to another session than line 1", "9: sequence 0 is taken by event a on line 1", "10: event a is on line 1 with other content", "11: event_id: must be an identifier", "12: session_id is missing"]) {
    assert.ok(result.out.includes(`bad.jsonl:${expected}`), `${expected}\n${result.out}`);
  }
  assert.ok(!result.out.includes(secretish));
  assert.deepEqual(tree(dir), before);
  assert.equal((await json(answer(), dir, join(folder({ "e.jsonl": "\n" }), "e.jsonl"))).outcome, "invalid-export");
  assert.match((await run(dir, "session", "missing.jsonl")).err, /there is no such file/);

  const redactor = createRedactor({ env: [], patterns: [] });
  const [e1, e2, e3] = FIXTURE as [Line, Line, Line];
  const mixed = parseSessionExport(Buffer.from([e3, e1, { ...e2, cost: 1 }, e1].map((e) => JSON.stringify(e)).join("\n")), "x", redactor);
  assert.ok(mixed.ok);
  assert.deepEqual([mixed.session.events.map((e) => e.event), mixed.session.duplicates, mixed.session.ignoredFields], [["e1", "e2", "e3"], 1, ["cost"]]);
});

test("CAP-01: a second export adds events; one that contradicts what is stored is refused", async () => {
  const dir = documented();
  const first = exported({ text: DECIDED });
  assert.equal((await json(answer(), dir, first)).import!.events, 1);
  const more = await json(answer(), dir, exported({ text: DECIDED }, { text: "Autocannon rounds are slow." }));
  assert.deepEqual([more.import!.events, more.import!.added, more.import!.known], [2, 1, 1]);
  const before = tree(dir);
  const other = await json(answer(), dir, exported({ text: "A laser is late." }));
  assert.deepEqual([other.ok, other.outcome], [false, "invalid-export"]);
  assert.match(other.reason!, /event e1 was imported before with other content/);
  assert.deepEqual(tree(dir), before);
});

test("CAP-04: citations that do not hold are rejected with a reason and confirm nothing", async () => {
  const dir = documented();
  const before = kept(dir);
  const text = `Fine 👍. ${DECIDED}`;
  const file = exported({ text }, { text: DECIDED, actor: "assistant" }, { text: DECIDED, actor: "tool" });
  const good = cite("e1", text, DECIDED);
  const report = await json(
    answer(
      about("decision", "LASER-01", cite("e2", DECIDED, DECIDED)),
      about("decision", "LASER-01", cite("e3", DECIDED, DECIDED)),
      about("decision", "LASER-01", { ...good, bytes: [good.bytes[0], 5000] }),
      about("decision", "LASER-01", { ...good, bytes: [good.bytes[1], good.bytes[0]] }),
      // UTF-16 indexes are not byte offsets, and half an emoji is no text.
      about("decision", "LASER-01", { ...good, bytes: [text.indexOf(DECIDED), text.indexOf(DECIDED) + DECIDED.length] }),
      about("decision", "LASER-01", { ...good, bytes: [6, good.bytes[1]] }),
      about("decision", "LASER-01", { ...good, quote: "A laser hit applies damage on the next tick." }),
      about("decision", "SHIELD-01", good),
      about("decision", "LASER-01", { ...good, event: "e9" }),
    ),
    dir,
    file,
  );
  assert.equal(report.outcome, "unchanged");
  assert.deepEqual(report.rejected.map((r) => r.reason), [
    "event e2 is the assistant's, not the user's",
    'event "e3" is not one that was sent',
    `event e1 bytes ${good.bytes[0]}-5000 is not a range of whole characters inside the event's ${Buffer.byteLength(text)} bytes`,
    `event e1 bytes ${good.bytes[1]}-${good.bytes[0]} is not a range of whole characters inside the event's ${Buffer.byteLength(text)} bytes`,
    `the quote is not what event e1 bytes ${text.indexOf(DECIDED)}-${text.indexOf(DECIDED) + DECIDED.length} holds`,
    `event e1 bytes 6-${good.bytes[1]} is not a range of whole characters inside the event's ${Buffer.byteLength(text)} bytes`,
    `the quote is not what event e1 bytes ${good.bytes.join("-")} holds`,
    "it is not one of the rules asked about",
    'event "e9" is not one that was sent',
  ]);
  assert.deepEqual(kept(dir), before);

  // The fixture's own case: e2's words given to the user.
  const beam = await json(answer(about("decision", "LASER-01", { event: "e3", bytes: [0, 35], quote: "The beam must disappear immediately." })), dir, EXPORT);
  assert.deepEqual([beam.rejected.length, beam.confirmed], [1, []]);
  assert.deepEqual(kept(dir), before);
});

test("CAP-04: offsets are UTF-8 bytes into the redacted text", async () => {
  const dir = documented({ files: { ".speckeeper/project.toml": `${PROJECT_TOML}\n[redact]\npatterns = ["hunter[0-9]+"]\n` } });
  const quote = "Der Laser trifft im selben Tick 🎯, cafe\u0301 ist egal: laser hit.";
  const raw = `🚀 pw hunter123456789 e\u0301! ${quote} 👩‍🚀`;
  const redacted = raw.replace("hunter123456789", "[redacted]");
  const report = await json(answer(about("decision", "LASER-01", cite("e1", redacted, quote))), dir, exported({ text: raw }));
  assert.deepEqual(report.confirmed.map((c) => c.address), [LASER], JSON.stringify(report.rejected));
  const { bytes } = evidenceOf(dir).rules["LASER-01"]!.sessions![0]!;
  const stored = readSession(await resolveProject(dir), "s1")!.events[0]!;
  assert.deepEqual([stored.text, stored.redactions, sliceBytes(stored.text, bytes)], [redacted, 1, quote]);
  assert.notEqual(bytes[0], redacted.indexOf(quote));
  assert.notEqual(bytes[0], Buffer.from(raw).indexOf(quote));
  assert.equal(report.preview!.items[0]!.redactions, 1);
  assert.ok(!JSON.stringify(tree(dir)).includes("hunter1"));
  for (const s of segments(`  a. 🎯 b!\r\n\r\ne\u0301 c `)) assert.equal(sliceBytes(`  a. 🎯 b!\r\n\r\ne\u0301 c `, s.bytes), s.text);
});

test("CAP-04: a later change of mind cancels, and one that cannot be cited holds back", async () => {
  const later = "No, forget that. Laser damage lands a tick later.";
  const file = exported({ text: DECIDED }, { text: later });
  const decision = about("decision", "LASER-01", cite("e1", DECIDED, DECIDED));
  const cases: [unknown[], "cancelled" | "ignored", RegExp][] = [
    [[withdrawal(cite("e2", later, "No, forget that."), cite("e1", DECIDED, DECIDED)), decision], "cancelled", /taken back in event e2 bytes 0-16/],
    [[decision, about("conflict", "LASER-01", cite("e2", later, "Laser damage lands a tick later."))], "cancelled", /replaced in event e2/],
    [[decision, withdrawal({ event: "e2", bytes: [0, 9], quote: "No, forget that." }, cite("e1", DECIDED, DECIDED))], "ignored", /changed their mind later/],
    [[decision, about("conflict", "LASER-01", { event: "e2", bytes: [0, 9], quote: "wrong" })], "ignored", /changed their mind later/],
  ];
  for (const [statements, where, reason] of cases) {
    const dir = documented();
    const before = kept(dir);
    const report = await json(answer(...statements), dir, file);
    assert.deepEqual(report.confirmed, []);
    assert.match(report[where].find((s) => s.kind === "decision")!.reason, reason);
    assert.deepEqual(kept(dir), before);
  }
  // Within one event too, and the other way round the decision stands.
  const dir = documented();
  const both = `Laser damage lands a tick later. Wait: ${DECIDED}`;
  const report = await json(answer(about("conflict", "LASER-01", cite("e1", both, "Laser damage lands a tick later.")), about("decision", "LASER-01", cite("e1", both, DECIDED))), dir, exported({ text: both }));
  assert.deepEqual([report.confirmed.length, report.cancelled.length], [1, 1]);
});

test("CAP-04: a question or a bare yes confirms nothing, whatever the model says", async () => {
  const dir = documented();
  const question = "Should a laser hit apply damage on the firing tick?";
  const yes = "Yes, do that.";
  const report = await json(answer(about("decision", "LASER-01", cite("e1", question, question)), about("decision", "LASER-01", cite("e2", yes, yes))), dir, exported({ text: question }, { text: yes }));
  assert.deepEqual([report.confirmed, report.ignored.map((i) => i.reason)], [[], ["it is a question, not a decision", "it does not say what the rule says: it shares no word with it"]]);
});

test("CAP-05: talk about shields with no shield code changes no file", async () => {
  const text = "Shields absorb half of all damage.";
  for (const flags of [[], ["--commit", "HEAD"]]) {
    const dir = documented();
    const before = kept(dir);
    const report = await json(answer(about("decision", "SHIELD-01", cite("e1", text, text))), dir, exported({ text }), ...flags);
    assert.equal(report.outcome, flags.length === 0 ? "no-match" : "unchanged");
    assert.deepEqual(kept(dir), before);
  }
});

test("CAP-05: a conflict goes beside an open dispute and is ignored otherwise", async () => {
  const text = "Laser damage should land on the next tick.";
  const response = answer(about("conflict", "LASER-01", cite("e1", text, text)));
  const file = exported({ text });
  const open = disputed();
  const spec = readText(open, SPEC);
  const report = await json(response, open, file);
  assert.deepEqual([report.outcome, report.context.map((c) => c.address), readText(open, SPEC)], ["written", [LASER], spec]);
  const entry = evidenceOf(open).rules["LASER-01"]!;
  assert.deepEqual([entry.sessions, entry.dispute!.hunk], [[{ session: "s1", event: "e1", bytes: [0, 42], use: "context" }], HUNK]);
  assert.match((await run(open, "context", "src/combat/weapons.ts")).out, /Session: contradicted in session s1, event e1, bytes 0-42\n/);
  assert.equal((await json(response, open, file)).outcome, "unchanged");

  for (const dir of [documented({ content: fixtureText("document/expected-confirmed.md") }), disputed("regression"), documented()]) {
    const before = kept(dir);
    const ignored = await json(response, dir, file);
    assert.deepEqual([ignored.outcome, ignored.context, ignored.ignored.length], ["unchanged", [], 1]);
    assert.deepEqual(kept(dir), before);
  }
});

test("CAP-03: a reason becomes a proposed line in the report and a citation in evidence, for a rule the commit changed", async () => {
  const dir = documented();
  const reason = "Lasers hit at once so that players can lead with them.";
  const line = "Players lead with lasers, so they hit at once.";
  const response = answer(about("reason", "LASER-01", cite("e1", reason, reason), line));
  const spec = readText(dir, SPEC);
  const report = await json(response, dir, exported({ text: reason }));
  assert.deepEqual(report.rationale.map((r) => [r.address, r.line]), [[LASER, line]]);
  assert.equal(readText(dir, SPEC), spec, "a person adds it to the document");
  assert.deepEqual(evidenceOf(dir).rules["LASER-01"]!.sessions!.map((s) => s.use), ["rationale"]);
  const local = JSON.stringify(await getRun(await resolveProject(dir), report.runId!)) + JSON.stringify(kept(dir));
  assert.ok(!local.includes("lead with"));

  commitAll(dir);
  put(dir, { "src/combat/weapons.ts": `${readText(dir, "src/combat/weapons.ts")}// A note.\n` });
  const note = commitAll(dir);
  const other = await json(response, dir, exported({ text: reason, session_id: "s2" }), "--commit", note);
  assert.deepEqual([other.outcome, other.rationale, other.ignored.map((i) => i.reason)], ["unchanged", [], ["the matched commit wrote none of the lines the rule cites"]]);
});

test("a hand-edited observed rule, uncommitted specs and an accepted document without an example are left alone", async () => {
  const response = answer(about("decision", "LASER-01", cite("e1", DECIDED, DECIDED)));
  const file = exported({ text: DECIDED });
  const edited = documented({ content: fixtureText("document/expected.md").replace("on the tick it is fired.", "at once.") });
  const before = kept(edited);
  assert.match((await json(response, edited, file)).ignored[0]!.reason, /a person worded this rule.*speckeeper confirm combat\.weapons#LASER-01/);
  assert.deepEqual(kept(edited), before);

  const dirty = documented();
  const untouched = kept(dirty);
  const refused = await replay(response, dirty, "session", file, "--yes");
  assert.equal(refused.code, 1);
  assert.match(refused.out, /commit it or pass --allow-dirty/);
  assert.ok(!refused.out.includes("Confirmed by"));
  assert.deepEqual(kept(dirty), untouched);

  const bare = documented({ content: fixtureText("document/expected.md").replace("status: draft", "status: accepted").replace(/^- \[LASER-01\] Given.*\n/m, "") });
  assert.match((await json(response, bare, file)).ignored[0]!.reason, /needs an example/);
});

test("PRV-04: no session text, secret or local path is committed or recorded; after purge the rule stays and its citation is unavailable", async () => {
  const dir = documented({ files: { ".speckeeper/project.toml": PROJECT_TOML } });
  const key = `sk-ant-${"a1B2".repeat(8)}`;
  const text = `My key is ${key} in ${dir}/.env. ${DECIDED}`;
  const stored = text.replace(key, "[redacted]");
  const file = exported({ text }, { text: "I will do as you ask.", actor: "assistant" }, { text: "exit code 0 from a build", actor: "tool" });
  const result = await replay(answer(about("decision", "LASER-01", cite("e1", stored, DECIDED))), dir, "session", file, "--yes", "--allow-dirty");
  assert.equal(result.code, 0, result.out);
  assert.match(result.err, /session s1, event e1 \(user\) \(hunk, \d+ bytes, 1 redacted\)/);
  assert.match(result.err, /Not sent: 1 tool event/);
  assert.ok(!result.err.includes("event e3"));
  const files = Object.entries(tree(dir));
  assert.ok(files.every(([, c]) => !c.includes(key)));
  for (const [path, content] of files) {
    if (path === sessionPath("s1")) continue;
    for (const words of [DECIDED, "My key", "as you ask", "exit code", dir]) assert.ok(!content.includes(words), `${path} holds ${words}`);
  }

  const shown = async (): Promise<string[]> => [(await run(dir, "requirements")).out, (await run(dir, "context", "laser")).out].map((o) => /Session: .*/.exec(o)![0]);
  for (const line of await shown()) assert.match(line, /^Session: confirmed by session s1, event e1, bytes \d+-\d+$/);
  const spec = readText(dir, SPEC);
  assert.equal((await run(dir, "purge", "--yes")).code, 0);
  assert.equal(readText(dir, SPEC), spec);
  for (const line of await shown()) assert.match(line, /unavailable: the session is not stored on this machine/);
  const model = JSON.parse((await run(dir, "requirements", "--json", "--label", "confirmed")).out) as { requirements: { address: string; sessions: { state: string }[] }[] };
  assert.deepEqual(model.requirements.map((r) => [r.address, r.sessions.map((s) => s.state)]), [[LASER, ["unavailable"]]]);
  assert.equal((await run(dir, "check")).code, 0);
});

test("PRV-02: nothing is sent without approval or with --offline; a dry run keeps nothing", async () => {
  const claude = new FakeClaude({ output: { statements: [] } });
  const dir = documented();
  const project = await resolveProject(dir);
  const before = kept(dir);
  const options = { env: claude.env, allowDirty: true };
  const declined = await importSession(project, EXPORT, options);
  assert.deepEqual([declined.outcome, declined.preview!.approval, declined.import!.stored], ["declined", "declined", sessionPath("weapons")]);
  const offline = await importSession(project, EXPORT, { ...options, offline: true, yes: true });
  assert.deepEqual([offline.outcome, offline.ok, offline.usage], ["offline", true, null]);
  const asked = await importSession(project, EXPORT, options, { approve: async ({ preview, plan }) => plan.sent.length !== 3 || preview.items.length !== 4 });
  assert.equal(asked.outcome, "declined");
  assert.equal(claude.calls.length, 0);
  const sent = await importSession(project, EXPORT, options, { approve: async () => true });
  assert.deepEqual([sent.outcome, sent.usage!.requests, claude.calls.length], ["unchanged", 1, 1]);
  const prompt = claude.calls[0]!.stdin;
  assert.match(prompt, /<event-[0-9a-f]+ id="e3" actor="user">\n0-21\| Replace the proposal\.\n22-74\| A valid laser hit/);
  assert.ok(!prompt.includes("{observed}"));
  assert.deepEqual(kept(dir), before);

  const dry = documented();
  const untouched = kept(dry);
  const result = await replay(RESPONSE, dry, "session", EXPORT, "--yes", "--dry-run", "--allow-dirty", "--json");
  const report = JSON.parse(result.out) as SessionReport;
  assert.deepEqual([report.outcome, report.confirmed.length, report.import!.stored], ["dry-run", 2, null]);
  assert.match(report.write.diff, /^\+- \[LASER-01\] A laser/m);
  assert.deepEqual(kept(dry), untouched);
  assert.ok(!Object.keys(tree(dry)).some((p) => p.startsWith(SESSIONS_DIR)));
});

test("GIT-08: a provider that fails, an unusable answer and a session too long are not analyzed", async () => {
  const dir = documented();
  const project = await resolveProject(dir);
  const before = kept(dir);
  const leak = "applies damage on the firing tick";
  const cases = [new FakeClaude({ auth: { loggedIn: false, authMethod: "none" } }), new FakeClaude({ result: { result: `You said ${leak}` } }), new FakeClaude({ output: { statements: [{ kind: "vote" }] } })];
  for (const claude of cases) {
    const report = await importSession(project, EXPORT, { env: claude.env, yes: true, allowDirty: true });
    assert.deepEqual([report.outcome, report.ok, report.notAnalyzed.length], ["not-analyzed", false, 1]);
    assert.ok(!JSON.stringify(await getRun(project, report.runId!)).includes(leak));
  }
  const long = await importSession(project, EXPORT, { env: cases[2]!.env, yes: true, budgetBytes: 100 });
  assert.match(long.reason!, /could miss a change of mind/);
  const tight = await importSession(project, EXPORT, { env: new FakeClaude({ output: { statements: [] } }).env, yes: true, budgetBytes: 160 });
  assert.deepEqual([tight.outcome, tight.plan!.sent, tight.plan!.assistantEventsLeftOut], ["unchanged", ["e1", "e3"], 1]);
  assert.deepEqual(kept(dir), before);
  const { runs } = await listRuns(project, { command: "session" });
  assert.equal(runs.length, 5);
  const stop = new AbortController();
  const cancelled = await importSession(project, EXPORT, { signal: stop.signal }, { approve: () => new Promise(() => stop.abort()) });
  assert.equal(cancelled.outcome, "cancelled");
});

test("HIT-01 and AUTOCANNON-01 follow their own statements only", async () => {
  const dir = documented();
  const text = "A shot that misses deals no damage.";
  const report = await json(answer(about("decision", "HIT-01", cite("e1", text, text))), dir, exported({ text }), "--commit", "HEAD");
  assert.deepEqual(report.confirmed.map((c) => c.address), [HIT]);
  assert.ok(readText(dir, SPEC).includes("[AUTOCANNON-01] {observed}"));
  assert.ok(report.plan!.rules.includes(AUTOCANNON));
});

test("CAP-02: a merge into the checked-out branch matches with the files it brought; an unmerged branch does not", async () => {
  const dir = documented();
  commitAll(dir);
  const main = git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "side");
  put(dir, { "src/a dir/é.ts": "export const side = 1;\n", "src/side.ts": "export const side = 1;\n" });
  // The session comes before the commit it led to. Taken after the commit, its time fell into the
  // next second whenever one began in between, and the commit was then, rightly, outside its window.
  const said = new Date().toISOString();
  const side = commitAll(dir);
  git(dir, "checkout", "-q", main);
  const file = exported({ text: "wrote src/side.ts and src/a dir/é.ts", timestamp: said });
  assert.equal((await json(answer(), dir, file)).outcome, "no-match");
  git(dir, "merge", "-q", "--no-ff", "-m", "merge", "side");
  const { match } = await json(answer(), dir, file);
  assert.deepEqual(match!.commits.map((c) => [c.id, c.files]).sort(), [[side, ["src/a dir/é.ts", "src/side.ts"]], [head(dir), ["src/a dir/é.ts", "src/side.ts"]]].sort());
});
