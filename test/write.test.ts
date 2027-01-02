import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { digestText, loadEvidence, parseEvidence } from "../src/evidence/index.ts";
import type { EvidenceFile, RuleEvidence } from "../src/evidence/index.ts";
import { LOCK_PATH, LockHeldError, PathRejectedError, acquireLock, applyChanges, checkWritePath, formatWriteSummary, unifiedDiff } from "../src/write/index.ts";
import type { ChangeStep, EvidenceDraft, WriteOptions } from "../src/write/index.ts";
import { PROJECT_ROOT, spec, utf8, withoutAdvice } from "./helpers.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const PATH = "specs/combat/weapons.md";
const EVIDENCE = ".speckeeper/evidence/combat.weapons.json";
const DOC = spec({ body: "## Intent\nWhy.\n\n## Requirements\n- [HIT-01] A miss deals no damage.\n\n## Examples\n- [HIT-01] Given a miss, health is unchanged.\n" });
const at = (dir: string) => ({ projectRoot: dir, specRoot: "specs" });
const draft = (extra: Partial<EvidenceDraft> = {}): EvidenceDraft => ({
  origin: "document",
  commit: "unknown",
  time: "2026-01-01T00:00:00.000Z",
  model: "test-model",
  sources: [{ path: "src/combat/weapons.ts", lines: [14, 17] }],
  tests: [],
  ...extra,
});
const LASER: ChangeStep = {
  operation: { op: "add", prefix: "LASER", label: "observed", text: "A laser hits at once.", example: "Given a hit, health drops." },
  evidence: draft(),
};
const options = (extra: Partial<WriteOptions> = {}): WriteOptions => ({ command: "test", now: () => new Date("2026-03-04T05:06:07Z"), ...extra });
const evidenceOf = (dir: string): EvidenceFile => {
  const parsed = parseEvidence(readFileSync(join(dir, EVIDENCE)), "combat.weapons");
  assert.ok(parsed.ok);
  return parsed.file;
};
/** A repository with one recorded observed rule, LASER-01. */
async function recorded(): Promise<string> {
  const dir = repository({ [PATH]: DOC });
  await applyChanges(at(dir), { documents: [{ path: PATH, steps: [LASER] }] }, options());
  commitAll(dir);
  return dir;
}

test("a change writes Markdown, then evidence with the digest, and says what it did", async () => {
  const dir = repository({ [PATH]: DOC, "src/x.ts": "1\n" });
  const steps: string[] = [];
  const summary = await applyChanges(at(dir), { documents: [{ path: PATH, steps: [LASER] }] }, options({ observe: (s, p) => steps.push(`${s} ${p}`) }));
  assert.equal(summary.outcome, "written");
  assert.equal(summary.revision, git(dir, "rev-parse", "HEAD").trim());
  assert.deepEqual(summary.filesWritten, [PATH, EVIDENCE]);
  assert.deepEqual(summary.rules.added, ["combat.weapons#LASER-01"]);
  assert.deepEqual(steps, [`before-rename ${PATH}`, `after-rename ${PATH}`, `before-rename ${EVIDENCE}`, `after-rename ${EVIDENCE}`]);
  assert.equal(evidenceOf(dir).rules["LASER-01"]!.digest, digestText("A laser hits at once."));
  assert.deepEqual(Object.keys(tree(dir)).sort(), [EVIDENCE, PATH, "src/x.ts"].sort());
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "");
  assert.match(formatWriteSummary(summary), /Rules added:\n  combat\.weapons#LASER-01/);

  // The diff is one Git accepts: applied to the old commit it gives the same files.
  const after = tree(dir);
  const clone = repository({ [PATH]: DOC, "src/x.ts": "1\n" });
  writeFileSync(join(clone, "x.patch"), summary.diff);
  git(clone, "apply", "x.patch");
  rmSync(join(clone, "x.patch"));
  assert.deepEqual(tree(clone), after);
});

test("a document is created with its rules and evidence, and never over a file that exists", async () => {
  const dir = repository({ "src/x.ts": "1\n" });
  const create = { id: "combat.weapons", kind: "behavior" as const, title: "Weapons", intent: "Why." };
  const request = { documents: [{ path: PATH, create, steps: [LASER] }] };
  const first = await applyChanges(at(dir), request, options());
  assert.deepEqual(first.filesWritten, [PATH, EVIDENCE]);
  assert.match(readText(dir, PATH), /- \[LASER-01\] \{observed\} A laser hits at once\./);
  const again = await applyChanges(at(dir), request, options());
  assert.deepEqual(again.filesSkipped.map((f) => f.reason), ["already-exists"]);
  // A second document may not take the ID either, nor may two in one request.
  const other = await applyChanges(at(dir), { documents: [{ path: "specs/other.md", create }] }, options());
  assert.deepEqual(other.filesSkipped.map((f) => f.reason), ["new-errors"]);
  const both = { ...create, id: "both" };
  const pair = await applyChanges(at(dir), { documents: [{ path: "specs/a.md", create: both }, { path: "specs/b.md", create: both }] }, options());
  assert.equal(pair.outcome, "unchanged");
  assert.equal(pair.filesSkipped.length, 2);
});

test("evidence is deterministic: the same change gives the same bytes, and repeating a fact changes none", async () => {
  const [one, two] = [await recorded(), await recorded()];
  assert.equal(readText(one, EVIDENCE), readText(two, EVIDENCE));
  const before = readText(one, EVIDENCE);
  const { digest: _, ...same } = evidenceOf(one).rules["LASER-01"]!;
  const again = await applyChanges(
    at(one),
    { documents: [{ path: PATH, evidence: { "LASER-01": { ...same, time: "2027-01-01T00:00:00.000Z" } } }] },
    options(),
  );
  assert.equal(again.outcome, "unchanged");
  assert.equal(readText(one, EVIDENCE), before);
});

test("APP-01: paths that escape, by name or by symbolic link, are rejected and nothing is written", async () => {
  const outside = folder({ "victim.md": DOC });
  const dir = repository({ [PATH]: DOC, "src/main.ts": "1\n", "src/notes.md": "n\n" });
  symlinkSync(outside, join(dir, "specs/link"));
  symlinkSync(join(outside, "victim.md"), join(dir, "specs/victim.md"));
  const before = tree(dir);
  const bad = ["specs/../src/main.ts", "specs/../src/notes.md", "src/notes.md", "/etc/x.md", `${dir}/specs/x.md`, "specs//x.md", "specs\\x.md", "specs/main.ts", "specs/.hidden/x.md", ".git/config", "specs/link/new.md", "specs/link/victim.md", "specs/victim.md", ".speckeeper/project.toml"];
  const summary = await applyChanges(
    at(dir),
    { documents: bad.map((path, i) => ({ path, create: { id: `x${i}`, kind: "behavior", title: "X" } })) },
    options({ allowDirty: true }),
  );
  assert.deepEqual(summary.filesSkipped.map((f) => [f.path, f.reason]), bad.map((p) => [p, "path-rejected"]));
  assert.equal(summary.outcome, "unchanged");
  assert.deepEqual(tree(dir), before);
  assert.deepEqual(tree(outside), { "victim.md": DOC });
  assert.throws(() => checkWritePath(at(dir), ".speckeeper/../src/main.ts", "state"), PathRejectedError);
});

test("APP-01: a spec root or evidence folder that links out of the project is rejected", async () => {
  const outside = folder({ "weapons.md": DOC });
  const dir = folder();
  symlinkSync(outside, join(dir, "specs"));
  const step = { documents: [{ path: "specs/weapons.md", steps: [LASER] }] };
  assert.deepEqual((await applyChanges(at(dir), step, options({ yes: true }))).filesSkipped.map((f) => f.reason), ["path-rejected"]);
  assert.equal(readText(outside, "weapons.md"), DOC);

  const second = repository({ [PATH]: DOC });
  mkdirSync(join(second, ".speckeeper"));
  symlinkSync(outside, join(second, ".speckeeper/evidence"));
  const summary = await applyChanges(at(second), { documents: [{ path: PATH, steps: [LASER] }] }, options());
  assert.deepEqual(summary.filesSkipped.map((f) => f.reason), ["path-rejected"]);
  assert.equal(readText(second, PATH), DOC);
  assert.deepEqual(tree(outside), { "weapons.md": DOC });

  // Swapped for a link between the check and the rename.
  const third = repository({ [PATH]: DOC });
  const swapped = await applyChanges(at(third), { documents: [{ path: PATH, steps: [LASER] }] }, options({
    observe: (s) => {
      if (s !== "before-rename") return;
      rmSync(join(third, "specs/combat"), { recursive: true });
      symlinkSync(outside, join(third, "specs/combat"));
    },
  }));
  assert.deepEqual(swapped.filesSkipped.map((f) => f.reason), ["path-rejected"]);
  assert.equal(readText(outside, "weapons.md"), DOC);
});

test("APP-03: a save between read and rename keeps both changes", async () => {
  const dir = repository({ [PATH]: DOC });
  let saved = false;
  const summary = await applyChanges(at(dir), { documents: [{ path: PATH, steps: [LASER] }] }, options({
    observe: (s, p) => {
      if (saved || s !== "before-rename" || p !== PATH) return;
      saved = true;
      // The person also takes the ID the tool had in mind.
      put(dir, { [PATH]: DOC.replace("Why.", "Why, in other words.").replace("- [HIT-01] A miss deals no damage.\n", "$&- [LASER-01] Mine.\n") });
    },
  }));
  assert.deepEqual(summary.filesWritten, [PATH, EVIDENCE]);
  assert.deepEqual(summary.rules.added, ["combat.weapons#LASER-02"]);
  const now = readText(dir, PATH);
  assert.match(now, /Why, in other words\./);
  assert.match(now, /- \[LASER-01\] Mine\.\n- \[LASER-02\] \{observed\} A laser hits at once\.\n/);
  assert.deepEqual(Object.keys(evidenceOf(dir).rules), ["LASER-02"]);
  assert.deepEqual(Object.keys(tree(dir)).filter((f) => f.endsWith(".tmp")), []);
});

test("APP-03: a file that breaks, vanishes or keeps changing is skipped and the rest go ahead", async () => {
  for (const [interfere, reason] of [
    [(dir: string) => put(dir, { [PATH]: "---\nbroken" }), "not-writable"],
    [(dir: string) => rmSync(join(dir, PATH)), "changed-during-write"],
    [(dir: string) => put(dir, { [PATH]: readText(dir, PATH) + "\n" }), "changed-during-write"],
  ] as const) {
    const dir = repository({ [PATH]: DOC, "specs/z.md": spec({ id: "z", body: "## Requirements\n" }) });
    const summary = await applyChanges(at(dir), { documents: [{ path: PATH, steps: [LASER] }, { path: "specs/z.md", steps: [LASER] }] }, options({
      observe: (s, p) => void (s === "before-rename" && p === PATH && interfere(dir)),
    }));
    assert.deepEqual(summary.filesSkipped.map((f) => [f.path, f.reason]), [[PATH, reason]]);
    // The skipped document was planned first, so its number is a gap (ADDR-04).
    assert.deepEqual(summary.rules.added, ["z#LASER-02"]);
    assert.deepEqual(Object.keys(tree(dir)).filter((f) => f.endsWith(".tmp")), []);
  }
});

test("APP-04: a file with uncommitted changes is skipped, others are written, --allow-dirty overrides", async () => {
  const z = spec({ id: "z", body: "## Requirements\n" });
  const dir = repository({ [PATH]: DOC, "specs/z.md": z });
  const dirty = DOC + "\n<!-- note -->\n";
  put(dir, { [PATH]: dirty, "specs/new.md": spec({ id: "new", body: "## Requirements\n" }) });
  const request = { documents: [PATH, "specs/new.md", "specs/z.md"].map((path) => ({ path, steps: [LASER] })) };
  const summary = await applyChanges(at(dir), request, options());
  assert.deepEqual(summary.filesSkipped.map((f) => [f.path, f.reason]), [[PATH, "uncommitted-changes"], ["specs/new.md", "uncommitted-changes"]]);
  assert.deepEqual(summary.filesWritten, ["specs/z.md", ".speckeeper/evidence/z.json"]);
  assert.equal(readText(dir, PATH), dirty);
  git(dir, "checkout", "specs/z.md");
  assert.equal(readText(dir, "specs/z.md"), z);

  const forced = await applyChanges(at(dir), { documents: request.documents.slice(0, 2) }, options({ allowDirty: true }));
  assert.deepEqual(forced.filesSkipped, []);
  assert.match(readText(dir, PATH), /LASER-01[\s\S]*<!-- note -->/);
});

test("APP-04: without Git the diff is shown and must be confirmed", async () => {
  const dir = folder({ [PATH]: DOC });
  const request = { documents: [{ path: PATH, steps: [LASER] }] };
  let shown = "";
  const refuse = await applyChanges(at(dir), request, options({ confirm: async (d) => ((shown = d), false) }));
  assert.equal(refuse.outcome, "declined");
  assert.match(shown, /^\+- \[LASER-01\]/m);
  assert.equal((await applyChanges(at(dir), request, options())).outcome, "declined");
  assert.deepEqual(tree(dir), { [PATH]: DOC });
  const agree = await applyChanges(at(dir), request, options({ confirm: async () => true }));
  assert.equal(agree.outcome, "written");
  assert.equal(agree.revision, "unknown");
  const yes = folder({ [PATH]: DOC });
  assert.equal((await applyChanges(at(yes), request, options({ yes: true }))).outcome, "written");
});

test("--dry-run gives the same diff and writes nothing, not even a lock", async () => {
  const dir = repository({ [PATH]: DOC });
  const request = { documents: [{ path: PATH, steps: [LASER] }] };
  const dry = await applyChanges(at(dir), request, options({ dryRun: true }));
  assert.equal(dry.outcome, "dry-run");
  assert.deepEqual(tree(dir), { [PATH]: DOC });
  assert.equal(existsSync(join(dir, ".speckeeper")), false);
  const wet = await applyChanges(at(dir), request, options());
  assert.equal(wet.diff, dry.diff);
  assert.ok(formatWriteSummary(dry).startsWith(dry.diff));
});

test("CRLF, file mode and a missing final newline survive the write path", async () => {
  const crlf = DOC.trimEnd().replaceAll("\n", "\r\n");
  const dir = repository({ [PATH]: crlf });
  chmodSync(join(dir, PATH), 0o640);
  await applyChanges(at(dir), { documents: [{ path: PATH, steps: [LASER] }] }, options({ allowDirty: true }));
  const now = readText(dir, PATH);
  assert.equal(now.replaceAll("\r\n", "").includes("\n"), false);
  assert.ok(now.endsWith("health drops."));
  assert.equal(statSync(join(dir, PATH)).mode & 0o777, 0o640);
});

test("APP-05: a second command is told who holds the lock; a dead process's lock is recovered", async () => {
  const dir = repository({ [PATH]: DOC });
  const request = { documents: [{ path: PATH, steps: [LASER] }] };
  const lock = acquireLock(at(dir), "sync");
  await assert.rejects(applyChanges(at(dir), request, options()), (e) => e instanceof LockHeldError && e.pid === process.pid && e.message.includes(String(process.pid)));
  const cli = spawnSync(process.execPath, [join(PROJECT_ROOT, "bin/speckeeper.js"), "check", "--fix"], { cwd: dir, encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, new RegExp(`sync, process ${process.pid},`));
  assert.equal(readText(dir, PATH), DOC);
  // The holder itself writes under its lock.
  assert.equal((await applyChanges(at(dir), request, options({ lock }))).outcome, "written");
  lock.release();
  assert.equal(existsSync(join(dir, LOCK_PATH)), false);
  await assert.rejects(applyChanges(at(dir), request, options({ lock })), /not held/);

  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  for (const pid of [gone, process.pid]) {
    put(dir, { [LOCK_PATH]: JSON.stringify({ pid, command: "sync", started: "2026-01-01T00:00:00Z", token: "old" }) });
    const recovered = acquireLock(at(dir), "test");
    assert.equal(recovered.recovered, true);
    recovered.release();
  }
  put(dir, { [LOCK_PATH]: "" });
  assert.throws(() => acquireLock(at(dir), "test"), LockHeldError);
});

test("APP-06: killed after the Markdown rename, check --fix records the rule as hand origin", async () => {
  const dir = repository({ [PATH]: DOC });
  const script = `
    import { applyChanges } from ${JSON.stringify(join(PROJECT_ROOT, "src/write/index.ts"))};
    await applyChanges({ projectRoot: process.argv[1], specRoot: "specs" }, { documents: [{ path: ${JSON.stringify(PATH)}, steps: [${JSON.stringify(LASER)}] }] },
      { command: "document", observe: (s) => { if (s === "after-rename") process.kill(process.pid, "SIGKILL"); } });`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, dir], { encoding: "utf8" });
  assert.equal(child.signal, "SIGKILL", child.stderr);
  assert.match(readText(dir, PATH), /LASER-01\] \{observed\}/);
  assert.equal(existsSync(join(dir, EVIDENCE)), false);
  assert.equal(existsSync(join(dir, LOCK_PATH)), true);

  const { code, out } = await run(dir, "check", "--fix");
  assert.equal(code, 0, out);
  assert.match(out, /Evidence repaired:\n  recorded combat\.weapons#LASER-01, which had no evidence, as hand origin/);
  assert.equal(evidenceOf(dir).rules["LASER-01"]!.origin, "hand");
  assert.equal(existsSync(join(dir, LOCK_PATH)), false);
  assert.match((await run(dir, "check", "--fix")).out, /Nothing was written/);
});

test("a tool run leaves confirmed, reworded and hand-written rules alone; a person may change them", async () => {
  const dir = await recorded();
  const rewrite = (id: string, extra: Partial<ChangeStep> = {}): ChangeStep => ({ operation: { op: "rewrite", id, text: "New words." }, ...extra });
  const attempt = async (steps: ChangeStep[], extra: Partial<WriteOptions> = {}) =>
    (await applyChanges(at(dir), { documents: [{ path: PATH, steps }] }, options({ dryRun: true, ...extra }))).rules;
  assert.deepEqual((await attempt([rewrite("LASER-01")])).rewritten, ["combat.weapons#LASER-01"]);
  assert.deepEqual((await attempt([rewrite("HIT-01"), rewrite("NOPE-01"), rewrite("LASER-01", { expectText: "Other." })])).skipped.map((s) => s.reason), ["human-decision", "unknown-rule", "rule-changed"]);

  // DOC-08: the developer rewords the observed rule while the run is going on.
  const summary = await applyChanges(at(dir), { documents: [{ path: PATH, steps: [rewrite("LASER-01")] }] }, options({
    observe: (s, p) => void (s === "before-rename" && p === PATH && put(dir, { [PATH]: readText(dir, PATH).replace("hits at once", "hits on the same tick") })),
  }));
  assert.equal(summary.outcome, "unchanged");
  assert.deepEqual(summary.rules.skipped.map((s) => s.reason), ["hand-edited"]);
  assert.match(readText(dir, PATH), /hits on the same tick/);
  assert.match(withoutAdvice((await run(dir, "check")).out), /was edited by hand and will not be rewritten[^\n]*\[hand-edited-rule\]\nOK/);
  assert.match((await run(dir, "check", "--fix")).out, /Nothing was written/);

  const person = await applyChanges(at(dir), { documents: [{ path: PATH, steps: [rewrite("LASER-01")] }] }, options({ actor: "person", allowDirty: true }));
  assert.deepEqual(person.rules.rewritten, ["combat.weapons#LASER-01"]);
  assert.equal(evidenceOf(dir).rules["LASER-01"]!.origin, "hand");
});

test("dispute details live beside the rule and go when the marker does; retired rules keep their entry", async () => {
  const dir = await recorded();
  const dispute: RuleEvidence["dispute"] = {
    status: "open", kind: "changed", commit: "b".repeat(40), path: "src/combat/weapons.ts", hunk: "@@", before: "a", after: "b", sources: [], tests: [], proposed: { text: "Later." }, time: null,
  };
  const go = (steps: ChangeStep[], extra: Partial<WriteOptions> = {}) => applyChanges(at(dir), { documents: [{ path: PATH, steps }] }, options({ allowDirty: true, ...extra }));
  await go([{ operation: { op: "set-marker", id: "LASER-01", label: "confirmed" } }], { actor: "person" });
  const raised = await go([{ operation: { op: "set-marker", id: "LASER-01", label: "disputed" }, evidence: (current) => ({ ...current!, dispute }) }]);
  assert.deepEqual(raised.rules.disputed, ["combat.weapons#LASER-01"]);
  assert.deepEqual(evidenceOf(dir).rules["LASER-01"]!.dispute, dispute);
  const settled = await go(
    [{ operation: { op: "supersede", id: "LASER-01", text: "Later." }, evidence: draft({ origin: "sync" }) }],
    { actor: "person" },
  );
  assert.deepEqual(settled.rules.superseded, [{ from: "combat.weapons#LASER-01", to: "combat.weapons#LASER-02" }]);
  const { rules } = evidenceOf(dir);
  assert.equal(rules["LASER-01"]!.dispute, undefined);
  assert.equal(rules["LASER-02"]!.digest, digestText("Later."));
  assert.equal((await run(dir, "check")).code, 0);
  assert.match((await run(dir, "check")).out, /0 errors, 1 note/);
});

test("unreadable evidence blocks writes to its document and is never overwritten", async () => {
  const dir = repository({ [PATH]: DOC, [EVIDENCE]: "<<<<<<< ours\n" });
  const summary = await applyChanges(at(dir), { documents: [{ path: PATH, steps: [LASER] }] }, options());
  assert.deepEqual(summary.filesSkipped.map((f) => f.reason), ["invalid-evidence"]);
  const { code, out } = await run(dir, "check", "--fix");
  assert.equal(code, 1);
  assert.match(out, /\[invalid-evidence\]/);
  assert.equal(readText(dir, EVIDENCE), "<<<<<<< ours\n");
  assert.equal((await loadEvidence(dir)).get("combat.weapons")!.ok, false);
});

test("unified diffs apply with Git, whatever the shape of the change", () => {
  const dir = folder();
  git(dir, "init", "-q");
  let seed = 7;
  const random = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let round = 0; round < 60; round += 1) {
    const lines = Array.from({ length: random(30) }, () => `line ${random(6)}${random(5) === 0 ? "\r" : ""}`);
    const changed = lines.flatMap((l) => (random(5) === 0 ? [] : random(5) === 0 ? [l, `new ${random(9)}`] : [l]));
    const end = (ls: string[]): string => ls.join("\n") + (ls.length > 0 && random(3) > 0 ? "\n" : "");
    const [a, b] = [end(lines), end(changed)];
    writeFileSync(join(dir, "a file.md"), a);
    const diff = unifiedDiff("a file.md", utf8(a), utf8(b));
    if (a === b) {
      assert.equal(diff, "");
      continue;
    }
    writeFileSync(join(dir, "p"), diff);
    if (b !== "") git(dir, "apply", "p");
    else continue;
    assert.equal(readText(dir, "a file.md"), b, diff);
  }
});

test("ONT-02: the code a domain model cites is written with its document, stays through other writes, and goes when the document is deleted", async () => {
  const path = "specs/domain.md";
  const file = ".speckeeper/evidence/app.domain.json";
  const text = "---\nschema: 1\nid: app.domain\nkind: domain\nstatus: draft\ntitle: Words\n---\n\n## Intent\nWords.\n\n## Model\n\n```yaml\nconcepts:\n  bomb:\n    kind: entity\n```\n\n## Requirements\n\n## Examples\n";
  const dir = repository({ [path]: text });
  const read = (): EvidenceFile => {
    const parsed = parseEvidence(readFileSync(join(dir, file)), "app.domain");
    assert.ok(parsed.ok);
    return parsed.file;
  };
  const domain = { concepts: { bomb: { commit: "unknown", time: null, sources: [{ path: "src/bomb.ts", lines: [1, 2] as [number, number], quote: "fuse" }] } }, transitions: {} };

  // With no change to the Markdown only the evidence file is written, and the summary and diff say so.
  const cited = await applyChanges(at(dir), { documents: [{ path, domain }] }, options());
  assert.deepEqual([cited.outcome, cited.filesWritten], ["written", [file]]);
  assert.match(cited.diff, /\+\s+"quote": "fuse"/);
  assert.deepEqual(read().domain, domain);
  assert.equal(readText(dir, path), text);
  // The same again changes nothing; a write to a rule of the document keeps the citations.
  assert.equal((await applyChanges(at(dir), { documents: [{ path, domain }] }, options())).outcome, "unchanged");
  await applyChanges(at(dir), { documents: [{ path, steps: [LASER] }] }, options({ allowDirty: true }));
  assert.deepEqual([Object.keys(read().rules), read().domain], [["LASER-01"], domain]);
  // An entry that cites nothing is a mistake in the request.
  await assert.rejects(applyChanges(at(dir), { documents: [{ path, domain: { concepts: { bomb: { commit: "unknown", time: null, sources: [] } }, transitions: {} } }] }, options()));

  // Null takes the citations out and leaves the rule's evidence.
  await applyChanges(at(dir), { documents: [{ path, domain: null }] }, options());
  assert.deepEqual([Object.keys(read().rules), read().domain], [["LASER-01"], undefined]);

  // A deleted domain document leaves no citation behind: with no rule either, no evidence file.
  const other = repository({ [path]: text });
  await applyChanges(at(other), { documents: [{ path, domain }] }, options());
  commitAll(other);
  const gone = await applyChanges(at(other), { documents: [{ path, delete: true }] }, options());
  assert.deepEqual([gone.outcome, [...gone.filesWritten].sort()], ["written", [file, path].sort()]);
  assert.deepEqual(Object.keys(tree(other)).filter((p) => p === path || p === file), []);
});
