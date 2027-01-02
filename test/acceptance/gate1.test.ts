/**
 * README, "Acceptance tests", gate 1 (document), step by step, against the
 * real CLI and the real `speckeeper serve`. Answers come from the recordings
 * under fixtures/; the `claude` on the PATH is a stand-in that only records
 * that it was started, and every test requires that it never was.
 *
 * Step 7 needs a browser and a keyboard. What a test can hold of it is here:
 * the lines the page would show, and that the page's script handles the keys.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PROJECT_ROOT, withoutAdvice } from "../helpers.ts";
import { commitAll, folder, git, readText, tree } from "../temp.ts";
import {
  AUTOCANNON, DOCUMENT_RESPONSE, EVIDENCE, FABRICATED_RESPONSE, HIT, LASER, SPEC,
  documented, fixtureRepository, fixtureText, ok, sandbox, serve, until,
} from "./harness.ts";

const EXPECTED = fixtureText("document/expected.md");
const CONFIRMED = fixtureText("document/expected-confirmed.md");

/** The project's files that are committed or would be. */
const kept = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => !path.startsWith(".speckeeper/local/")));
const outside = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => !path.startsWith(".speckeeper/") && !path.startsWith("specs/")));

test("gate 1 step 1: init, then document src/combat --yes, gives expected.md byte for byte, three evidence entries, no commit and no change outside specs/ and .speckeeper/", async () => {
  const box = sandbox();
  const dir = fixtureRepository();
  const head = git(dir, "rev-parse", "HEAD").trim();
  const source = outside(dir);

  await ok(box, dir, ["init", "--no-connect"]);
  // init itself adds one line to .gitignore (NEW-01); that is its only change outside .speckeeper/.
  const afterInit = outside(dir);
  assert.deepEqual(afterInit, { ...source, ".gitignore": ".speckeeper/local/\n" });

  const run = await ok(box, dir, ["document", "src/combat", "--yes"], { replay: DOCUMENT_RESPONSE });
  assert.deepEqual(readFileSync(join(dir, SPEC)), readFileSync(join(PROJECT_ROOT, "fixtures/document/expected.md")));
  const evidence = JSON.parse(readText(dir, EVIDENCE)) as { rules: Record<string, unknown> };
  assert.deepEqual(Object.keys(evidence.rules).sort(), ["AUTOCANNON-01", "HIT-01", "LASER-01"]);

  assert.equal(git(dir, "rev-parse", "HEAD").trim(), head, "no commit");
  assert.equal(git(dir, "rev-list", "--count", "HEAD").trim(), "1");
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "", "nothing staged");
  assert.deepEqual(outside(dir), afterInit, "document changed nothing outside specs/ and .speckeeper/");
  assert.deepEqual(Object.keys(kept(dir)).filter((p) => p.startsWith("specs/") || p.startsWith(".speckeeper/")).sort(), [EVIDENCE, ".speckeeper/project.toml", SPEC].sort());

  assert.match(run.out, /Model: replay \(replay\), 0 requests, cost unknown/);
  assert.deepEqual(box.claudeCalls(), [], "zero provider requests");
});

test("gate 1 step 2: check and status report no errors, three observed rules and LASER-01 first in the confirmation list", async () => {
  const box = sandbox();
  const dir = await documented(box);

  const check = await ok(box, dir, ["check"]);
  assert.match(withoutAdvice(check.out), /^OK: 1 document under specs\/, 0 errors, 0 notes\n$/);
  const checked = JSON.parse((await ok(box, dir, ["check", "--json"])).out);
  assert.deepEqual([checked.ok, checked.counts.errors, checked.documents[0].rules], [true, 0, { confirmed: 0, observed: 3, disputed: 0, archived: 0 }]);

  const status = await ok(box, dir, ["status"]);
  assert.match(status.out, /Worth confirming \(\d+\):\n  combat\.weapons#LASER-01 /);
  assert.match(status.out, /combat\.weapons: 0 confirmed, 3 observed, 0 disputed/);
  assert.match(status.out, /Provider requests: 0/);
  const model = JSON.parse((await ok(box, dir, ["status", "--json"])).out);
  assert.deepEqual(model.totals.rules, { confirmed: 0, observed: 3, disputed: 0, awaitingReview: 0 });
  assert.equal(model.worthConfirming[0].address, LASER);
  assert.ok(model.worthConfirming.length <= 10);
  assert.deepEqual(model.problems, []);
  assert.deepEqual(box.claudeCalls(), []);
});

test("gate 1 step 3: document again changes no bytes; response-fabricated.json from a clean copy gives the same file and one dropped rule", async () => {
  const box = sandbox();
  const dir = await documented(box);
  const before = kept(dir);
  const again = JSON.parse((await ok(box, dir, ["document", "src/combat", "--yes", "--json"], { replay: DOCUMENT_RESPONSE })).out);
  assert.deepEqual(kept(dir), before, "no changed bytes");
  assert.deepEqual(again.write.filesWritten, []);

  const clean = fixtureRepository();
  await ok(box, clean, ["init", "--no-connect"]);
  const fabricated = await ok(box, clean, ["document", "src/combat", "--yes"], { replay: FABRICATED_RESPONSE });
  assert.equal(readText(clean, SPEC), EXPECTED);
  assert.match(fabricated.out, /Evidence rejected:\n  combat\.weapons \[BEAM\] [^\n]+\n(?!  )/, "exactly one rule is reported as dropped");
  assert.deepEqual(Object.keys((JSON.parse(readText(clean, EVIDENCE)) as { rules: object }).rules).sort(), ["AUTOCANNON-01", "HIT-01", "LASER-01"]);
  const { runs } = JSON.parse((await ok(box, clean, ["runs", "--json"])).out);
  assert.equal(runs[0].write.evidenceRejected.length, 1);
  assert.deepEqual(box.claudeCalls(), []);
});

test("gate 1 step 4: confirm combat.weapons#LASER-01 gives expected-confirmed.md; context src/combat/weapons.ts prints three rules with labels", async () => {
  const box = sandbox();
  const dir = await documented(box);
  await ok(box, dir, ["confirm", LASER]);
  assert.equal(readText(dir, SPEC), CONFIRMED);

  const context = await ok(box, dir, ["context", "src/combat/weapons.ts"]);
  const lines = context.out.split("\n").filter((l) => l.startsWith("- combat.weapons#"));
  assert.equal(lines.length, 3, context.out);
  assert.match(lines.find((l) => l.includes(LASER))!, /\[confirmed/);
  assert.match(lines.find((l) => l.includes(HIT))!, /\[observed/);
  assert.match(lines.find((l) => l.includes(AUTOCANNON))!, /\[observed/);
  assert.deepEqual(box.claudeCalls(), []);
});

test("gate 1 step 5: a hand-written [SHIELD] rule and example get SHIELD-01 from check --fix, and the result validates in a clone with no .speckeeper/local/", async () => {
  const box = sandbox();
  const dir = await documented(box);
  const rule = "- [SHIELD] Shields absorb damage before health.\n";
  const example = "- [SHIELD] Given a shield of 5 and a laser hit, health drops by 5.\n";
  const edited = readText(dir, SPEC).replace("\n\n## Examples", `\n${rule.trimEnd()}\n\n## Examples`) + example;
  writeFileSync(join(dir, SPEC), edited);

  const fix = await ok(box, dir, ["check", "--fix"]);
  const spec = readText(dir, SPEC);
  assert.equal(spec, edited.replaceAll("[SHIELD]", "[SHIELD-01]"), "only the two tags changed");
  assert.match(fix.out, /SHIELD-01/);
  assert.match(fix.out, /OK: 1 document under specs\/, 0 errors/);
  // No marker: the hand-written rule is confirmed.
  const checked = JSON.parse((await ok(box, dir, ["check", "--json"])).out);
  assert.deepEqual(checked.documents[0].rules, { confirmed: 1, observed: 3, disputed: 0, archived: 0 });

  commitAll(dir);
  const clone = join(folder(), "clone");
  git(dir, "clone", "-q", dir, clone);
  assert.deepEqual(Object.keys(tree(clone)).filter((p) => p.startsWith(".speckeeper/local/")), [], "the clone has no .speckeeper/local/");
  const there = JSON.parse((await ok(box, clone, ["check", "--json"])).out);
  assert.deepEqual([there.ok, there.counts.errors, there.documents[0].rules], [true, 0, { confirmed: 1, observed: 3, disputed: 0, archived: 0 }]);
  assert.equal(readText(clone, SPEC), spec);
  // Checking wrote nothing into the clone.
  assert.equal(git(clone, "status", "--porcelain"), "");
  assert.deepEqual(box.claudeCalls(), []);
});

test("gate 1 step 6: serve on a fresh copy: inbox matches status --json, activity lists the document run with its diff, confirm, bulk confirm and reject work, and a cross-origin request fails", async () => {
  const box = sandbox();

  // --- The inbox and activity, then a confirm request for LASER-01.
  const dir = await documented(box);
  const web = await serve(box, dir, { replay: DOCUMENT_RESPONSE });
  try {
    const status = JSON.parse((await ok(box, dir, ["status", "--json"])).out);
    const inbox = await web.get("/api/inbox");
    assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
    assert.deepEqual(inbox.body.review, status, "the inbox response matches status --json");
    assert.equal(inbox.body.items[0].address, LASER);

    const activity = await web.get("/api/runs");
    assert.equal(activity.status, 200);
    const documentRuns = activity.body.runs.filter((r: { command: string }) => r.command === "document");
    assert.equal(documentRuns.length, 1);
    assert.deepEqual([documentRuns[0].trigger, documentRuns[0].outcome, documentRuns[0].counts.rulesAdded], ["manual", "succeeded", 3]);
    const opened = await web.get(`/api/run?id=${documentRuns[0].id}`);
    assert.equal(opened.status, 200);
    const diff = opened.body.run.diff as string;
    // One section per file written; the spec's is the whole of expected.md, added.
    const section = diff.split(/^(?=--- )/m).find((part) => part.includes(`+++ b/${SPEC}`) || part.includes(`+++ ${SPEC}`));
    assert.ok(section, diff);
    const added = section.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1)).join("\n");
    assert.equal(added, EXPECTED.replace(/\n$/, ""), "the diff of the run is the whole of expected.md, added");
    assert.equal(section.split("\n").some((l) => l.startsWith("-") && !l.startsWith("---")), false);

    // A cross-origin request fails, and changes nothing.
    for (const headers of [{ origin: "http://evil.example" }, { origin: undefined }, { "x-speckeeper-csrf": undefined }, { cookie: undefined }, { "sec-fetch-site": "cross-site" }]) {
      const refused = await web.post("/api/inbox/confirm", { targets: [{ address: LASER }] }, headers);
      assert.ok(refused.status === 403 || refused.status === 401, `${JSON.stringify(headers)} gave ${refused.status}`);
    }
    const preflight = await web.raw(`/api/p/${web.projectId}/inbox/confirm`, { method: "OPTIONS", headers: { origin: "http://evil.example", "access-control-request-method": "POST" } });
    assert.equal(preflight.headers.get("access-control-allow-origin"), null, "no CORS header is ever sent");
    assert.equal(readText(dir, SPEC), EXPECTED);

    const confirm = await web.post("/api/inbox/confirm", { targets: [{ address: LASER }] });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
    assert.equal(readText(dir, SPEC), CONFIRMED, "a confirm request for LASER-01 gives expected-confirmed.md");
  } finally {
    await web.stop();
  }

  // --- Bulk confirm removes all three markers, in one write.
  const bulkDir = await documented(box);
  const bulk = await serve(box, bulkDir);
  try {
    const all = await bulk.post("/api/inbox/confirm", { targets: [HIT, LASER, AUTOCANNON].map((address) => ({ address })) });
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.equal(readText(bulkDir, SPEC), EXPECTED.replaceAll(" {observed}", ""));
    assert.equal(readText(bulkDir, SPEC).includes("{"), false);
    const confirmRuns = (await bulk.get("/api/runs?command=confirm")).body.runs;
    assert.equal(confirmRuns.length, 1, "one write, one run");
  } finally {
    await bulk.stop();
  }

  // --- Rejecting AUTOCANNON-01 survives a rerun of document, started from the workspace and from the CLI.
  const rejectDir = await documented(box);
  const rejecting = await serve(box, rejectDir, { replay: DOCUMENT_RESPONSE });
  try {
    const rejected = await rejecting.post("/api/inbox/reject", { address: AUTOCANNON });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    const without = EXPECTED.split("\n").filter((l) => !l.includes("AUTOCANNON-01")).join("\n");
    assert.equal(readText(rejectDir, SPEC), without, "the rule and its example are gone: two lines");

    const started = await rejecting.post("/api/runs/start", { command: "document", paths: ["src/combat"], allowDirty: true });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const id = started.body.run.id as string;
    assert.equal(started.body.run.outcome, "running", "it waits for approval of what it would send");
    const approved = await rejecting.post("/api/runs/approve", { id, approve: true });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const ended = await until("the document run to end", async () => {
      const now = (await rejecting.get(`/api/run?id=${id}`)).body.run;
      return now.outcome === "running" ? null : now;
    });
    assert.notEqual(ended.outcome, "failed", JSON.stringify(ended.errors));
    assert.equal(readText(rejectDir, SPEC), without, "a rerun from the workspace does not bring it back");

    await ok(box, rejectDir, ["document", "src/combat", "--yes", "--allow-dirty"], { replay: DOCUMENT_RESPONSE });
    assert.equal(readText(rejectDir, SPEC), without, "nor does a rerun from the CLI");
  } finally {
    await rejecting.stop();
  }
  assert.deepEqual(box.claudeCalls(), []);
});

test("gate 1 step 7, as far as a test can go: the workspace serves LASER-01 with cited lines 14 to 17 and the quoted line marked, and the page's script answers to the review keys", async () => {
  const box = sandbox();
  const dir = await documented(box);
  const web = await serve(box, dir);
  try {
    const inbox = await web.get("/api/inbox");
    const laser = inbox.body.items.find((i: { address: string }) => i.address === LASER);
    const [citation] = laser.rule.evidence.sources;
    assert.deepEqual([citation.path, citation.startLine, citation.endLine], ["src/combat/weapons.ts", 14, 17]);
    assert.deepEqual([citation.excerpt.startLine, citation.excerpt.lines.length, citation.excerpt.readFrom], [14, 4, "commit"]);
    assert.deepEqual(citation.excerpt.lines, fixtureText("repo/src/combat/weapons.ts").split("\n").slice(13, 17));
    assert.deepEqual(citation.excerpt.quoteLines, [16]);
    assert.deepEqual(laser.rule.evidence.tests.map((t: { name: string }) => t.name), ["laser damages on the firing tick"]);
    assert.equal(laser.actions.confirm, true);

    // The page itself is served, signed out, with a policy that forbids inline script.
    const page = await web.raw("/");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy") ?? "", /script-src 'self'/);
    const html = await page.text();
    const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
    assert.ok(script, "the page loads its script");
    assert.equal((await web.raw(script)).status, 200);
  } finally {
    await web.stop();
  }
  // The built page is the one the sources describe: a rebuild is due when this fails.
  const assets = join(PROJECT_ROOT, "dist/web/assets");
  const built = readdirSync(assets).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(assets, f), "utf8")).join("\n");
  assert.match(built, /keydown/);
  assert.deepEqual(box.claudeCalls(), []);
});

test("every acceptance command ran against the temporary registry and never against a person's own", async () => {
  const box = sandbox();
  const dir = await documented(box);
  const web = await serve(box, dir);
  await web.stop();
  const registry = JSON.parse(readFileSync(join(box.registry, "projects.json"), "utf8")) as { projects: { path: string }[] };
  assert.deepEqual(registry.projects.map((p) => p.path), [dir]);
});
