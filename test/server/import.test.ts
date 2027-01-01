/**
 * The workspace's import and audit (UI-14, UI-15, UI-16, NEW-16): an import
 * started from the page runs the flow `speckeeper document --pick` runs, an
 * audit is started and undone from the page, and the run says how much of the
 * chosen source was read. Every answer comes from a stand-in executable: no
 * model is called.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { coverageLines } from "../../src/cli/document.ts";
import { coverageOf } from "../../src/pipeline/document.ts";
import { API } from "../../src/server/shared/api.ts";
import { ApiErrorSchema, ApproveRunResponseSchema, PickFoldersResponseSchema, PlanResponseSchema, ProjectSummarySchema, RunResponseSchema, StartRunResponseSchema, UndoAuditResponseSchema } from "../../src/server/shared/model.ts";
import type { PickFoldersResponse, PlanResponse, RunResponse, StartRunResponse } from "../../src/server/shared/model.ts";
import { mappedImport } from "../../src/web/src/runs/import.ts";
import { FakeClaude } from "../fake-claude.ts";
import { commitAll, folder, git, readText, run as cli, tree } from "../temp.ts";
import { testApp } from "./helpers.ts";
import type { TestApp } from "./helpers.ts";

const SHOP = {
  "README.md": "# Shop\n\nA shop.\n\n## Paying\n",
  "src/cart/cart.ts": "export function total(prices: number[]): number {\n  return Math.round(prices.reduce((a, b) => a + b, 0));\n}\n",
  "src/cart/logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1, 0, 2]),
  "src/checkout/pay.ts": "export function pay(amount: number): string {\n  return amount > 0 ? \"paid\" : \"nothing to pay\";\n}\n",
  "src/payment/server.ts": "export const port = Number(process.env.PAY_PORT ?? 7001);\n",
  "test/checkout/pay.test.ts": "test(\"an empty cart has nothing to pay\", () => {});\n",
  "tools/build.ts": "export const build = 1;\n",
  "vendor/lib/decoder.js": "module.exports = 1;\n",
};

const finding = (statement: string, path: string, quote: string, level: "behavior" | "implementation", lines: [number, number]): object => ({ statement, evidence: [{ path, lines, quote }], tests: [], confirm_hint: null, level });
const TOTAL = "A cart's total is rounded to a whole number.";
const EMPTY = "An empty cart cannot be paid for.";
const PORT = "Payment listens on port 7001 unless PAY_PORT is set.";
const PREFIXES = { [TOTAL]: "TOTAL", [EMPTY]: "EMPTY", [PORT]: "PORT" };
const OVERVIEW = {
  product: { title: "Shop", purpose: "Lets a visitor buy things.", not_done: ["It does not ship anything."], questions: [], rebuild_complete: "When every example holds." },
  decisions: [{ title: "Payment provider", choice: "Payment provider as it is.", why: null, depends_on: "How it works.", change_in: [], rules: [] }],
};
const MOVE = { documents: [], corrections: [{ kind: "move", rule: "app.checkout#EMPTY-01", to: "app.cart", reason: "It is about the cart." }] };

/**
 * A stand-in that goes by what it is asked: the map of features, the reading
 * of a feature's files, the writing of a document (one rule per finding), the
 * product document and decisions, and the audit. `order.log` names each.
 */
class Scripted extends FakeClaude {
  constructor(answers: Record<string, unknown>) {
    super({});
    const executable = join(this.dir, "bin/claude");
    writeFileSync(executable, readFileSync(executable, "utf8").replace('const stdin = fs.readFileSync(0, "utf8");', `const stdin = fs.readFileSync(0, "utf8");
  const plan = JSON.parse(fs.readFileSync(path.join(home, "plan.json"), "utf8"));
  const feature = /<feature-\\w+>\\n- ([^:\\n]+)/.exec(stdin)?.[1];
  const key = stdin.includes("<folders-") ? "pick" : /^Task: list what/m.test(stdin) ? "read:" + feature
    : /^Task: write the rules of the/m.test(stdin) ? "write" : /^Task: (?:say what|name the few)/m.test(stdin) ? "overview"
    : /^Task: describe the domain/m.test(stdin) ? "domain" : "audit";
  fs.appendFileSync(path.join(home, "order.log"), key + "\\n");
  const findings = [...stdin.matchAll(/<finding-\\w+ number="(\\d+)"[^>]*>\\n(.*)\\n/g)];
  const echo = { intent: "What it does.", asked_for: [], rules: findings.map(([, n, text]) => ({ prefix: plan.prefixes[text] ?? "X", example: "Example: " + text, confirm_hint: null, text, findings: [Number(n)] })) };
  if (key === "write") answer.output = echo;
  else if (key === "domain" && !(key in plan.answers)) answer.output = { concepts: [], actors: [], transitions: [] };
  else if (key in plan.answers) answer.output = plan.answers[key];
  else Object.assign(answer, { stdout: "", stderr: "no answer for " + key, code: 1 });`));
    chmodSync(executable, 0o755);
    this.script(answers);
  }
  script(answers: Record<string, unknown>): void {
    writeFileSync(join(this.dir, "bin/plan.json"), JSON.stringify({ answers, prefixes: PREFIXES }));
  }
  /** What was asked for, in order. */
  get asked(): string[] {
    const file = join(this.dir, "bin/order.log");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  }
}

const READS = {
  "read:Cart": { findings: [finding(TOTAL, "src/cart/cart.ts", "Math.round(", "behavior", [1, 3])], left_out: [] },
  "read:Checkout": { findings: [finding(EMPTY, "src/checkout/pay.ts", "nothing to pay", "behavior", [1, 3]), finding(PORT, "src/payment/server.ts", "PAY_PORT ?? 7001", "implementation", [1, 1])], left_out: [] },
};

async function shop(repository = true): Promise<string> {
  const dir = folder(SHOP);
  if (repository) git(dir, "init", "-q");
  assert.equal((await cli(dir, "init", "--no-connect")).code, 0);
  if (repository) commitAll(dir);
  return dir;
}
const specs = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([p]) => p.startsWith("specs/") || p.startsWith(".speckeeper/evidence/")));
const message = (body: unknown): string => ApiErrorSchema.parse(body).error.message;
const runOf = async (t: TestApp, id: string): Promise<RunResponse> => RunResponseSchema.parse((await t.get(`${API.run}?id=${id}`)).body);
async function ended(t: TestApp, id: string): Promise<RunResponse> {
  for (let i = 0; i < 600; i += 1) {
    const data = await runOf(t, id);
    if (data.run.outcome !== "running") return data;
    await new Promise((next) => setTimeout(next, 25));
  }
  throw new Error("the run did not end");
}
/** The map as the page asks for it, answered with Cart and Checkout by the plan's own numbers. */
async function mapOf(t: TestApp, fake: Scripted, more: Record<string, unknown> = {}): Promise<{ plan: PlanResponse; map: PickFoldersResponse }> {
  const plan = PlanResponseSchema.parse((await t.get(API.plan)).body);
  const number = (key: string): number => plan.documents.findIndex((d) => d.key === key) + 1;
  fake.script({
    pick: {
      about: "A web shop.",
      features: [
        { name: "Cart", scope: "What is in the cart and its total.", folders: [number("src/cart/**")], reason: "cart totals" },
        { name: "Checkout", scope: "Paying for a cart.", folders: ["src/checkout/**", "src/payment/**", "test/checkout/**"].map(number), reason: "payment" },
      ],
      leftOut: "Build tools and vendored code.",
    },
    ...READS,
    overview: OVERVIEW,
    ...more,
  });
  const picked = await t.post(API.pickFolders, {});
  assert.equal(picked.status, 200, JSON.stringify(picked.body));
  return { plan, map: PickFoldersResponseSchema.parse(picked.body) };
}
async function start(t: TestApp, body: unknown): Promise<StartRunResponse> {
  const res = await t.post(API.startRun, body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return StartRunResponseSchema.parse(res.body);
}
const approve = async (t: TestApp, id: string): Promise<void> => void ApproveRunResponseSchema.parse((await t.post(API.approveRun, { id, approve: true })).body);

test("UI-14: an import started from the page with the feature map runs the flow of document --pick: a document per feature, the last steps in the estimate, and the audit", async () => {
  const dir = await shop();
  const fake = new Scripted({});
  const t = testApp(dir, { env: fake.env });

  // Opening the page asks no model. The button does, with names and README headings, and starts no documenting.
  assert.equal((await t.get(API.plan)).status, 200);
  assert.deepEqual([fake.calls.length, fake.authChecks], [0, 0]);
  const { plan, map } = await mapOf(t, fake, { audit: MOVE });
  assert.deepEqual(fake.asked, ["pick"]);
  assert.match(fake.calls[0]!.stdin, /# Shop/);
  assert.match(fake.calls[0]!.stdin, /## Paying/);
  assert.doesNotMatch(fake.calls[0]!.stdin, /Math\.round|A shop\./, "nothing that is in a file");

  // Each feature with its folders and its reason, and what was left out.
  assert.deepEqual(map.features.map((f) => [f.name, f.scope, f.reason, f.keys]), [
    ["Cart", "What is in the cart and its total.", "cart totals", ["src/cart/**"]],
    ["Checkout", "Paying for a cart.", "payment", ["src/checkout/**", "src/payment/**", "test/checkout/**"]],
  ]);
  assert.equal(map.leftOut, "Build tools and vendored code.");
  assert.deepEqual(map.omitted.map((o) => o.key).sort(), ["*", "tools/**", "vendor/lib/**"]);
  assert.match(map.omitted.find((o) => o.key === "vendor/lib/**")!.reason!, /did not write/);

  // The page goes on with every feature ticked.
  const all = new Set(map.features.flatMap((f) => f.keys));
  const request = mappedImport(plan.documents, map.features, all)!;
  assert.deepEqual(request.features.map((f) => [f.name, f.paths]), [["Cart", ["src/cart/**"]], ["Checkout", ["src/checkout/**", "src/payment/**", "test/checkout/**"]]]);
  const started = await start(t, { command: "document", ...request, about: map.about });
  assert.deepEqual([started.run!.command, started.run!.args[0], started.run!.outcome, started.preview!.approval], ["document", "--pick", "running", "pending"]);
  // One document per feature, not one per folder; and the estimate the developer approves holds the writing, the overview and the audit.
  assert.deepEqual(started.run!.documents.map((d) => [d.path, d.state]), [["src/cart/**", "pending"], ["src/checkout/**", "pending"]]);
  assert.deepEqual(started.preview!.steps!.map((s) => s.name), ["writing", "overview", "audit"]);
  const shares = started.preview!.steps!.reduce((n, s) => n + s.estimatedTokens, 0);
  assert.ok(shares > 0 && started.preview!.estimatedTokens! > shares, "the steps are part of the total");
  assert.ok(!started.preview!.items.some((i) => i.path.startsWith("tools/") || i.path.startsWith("vendor/")), "what is in no feature is not sent");
  assert.deepEqual(fake.asked, ["pick"], "nothing is sent before the approval");

  await approve(t, started.run!.id);
  const done = await ended(t, started.run!.id);
  assert.deepEqual([done.run.outcome, done.run.errors], ["succeeded", []], JSON.stringify(done.run.outcomeReason));
  assert.deepEqual(fake.asked.slice(1).sort(), ["audit", "domain", "overview", "read:Cart", "read:Checkout", "write", "write", "write"]);
  // The audit moved the only rule of Checkout to Cart, which left that document without a rule: it is gone.
  assert.deepEqual(Object.keys(specs(dir)).filter((p) => p.startsWith("specs/")).sort(), ["specs/app/cart.md", "specs/app/decisions.md", "specs/app/product.md", "specs/implementation.md"]);
  assert.deepEqual([done.run.closing!.product!.state, done.run.closing!.decisions.map((d) => d.state), done.run.closing!.audit.outcome], ["written", ["written"], "corrected"]);
  // The closing audit is on the import's page as an audit's is on its own, with its undo.
  assert.deepEqual([done.run.audit!.before, done.run.audit!.after, done.run.audit!.corrections.map((c) => c.kind), done.auditUndo], [{ documents: 5, rules: 3 }, { documents: 4, rules: 3 }, ["move"], { possible: true, changed: [] }]);

  // A map that does not hold, and options that go with a map only, start nothing.
  const twice = await t.post(API.startRun, { command: "document", paths: [], features: [{ name: "A", scope: "", paths: ["src/**"] }, { name: "a", scope: "", paths: ["test/**"] }] });
  assert.equal(twice.status, 400);
  assert.match(message(twice.body), /two features are named/);
  assert.equal((await t.post(API.startRun, { command: "document", paths: [], audit: false })).status, 400);
});

test("UI-14: an unticked feature or folder is not documented, and the audit can be left out", async () => {
  const dir = await shop();
  const fake = new Scripted({});
  const t = testApp(dir, { env: fake.env });
  const { plan, map } = await mapOf(t, fake);

  // Unticking Checkout leaves Cart to document.
  const cartOnly = mappedImport(plan.documents, map.features, new Set(["src/cart/**"]))!;
  assert.deepEqual([cartOnly.features.map((f) => f.name), cartOnly.paths], [["Cart"], ["src/cart"]]);
  const without = await start(t, { command: "document", ...cartOnly, audit: false });
  assert.deepEqual(without.run!.args, ["--pick", "src/cart", "--no-audit"]);
  assert.deepEqual(without.preview!.steps!.map((s) => s.name), ["writing", "overview"]);
  assert.deepEqual(without.run!.documents.map((d) => d.path), ["src/cart/**"]);
  await t.post(API.approveRun, { id: without.run!.id, approve: false });
  assert.equal((await ended(t, without.run!.id)).run.outcome, "declined");

  // Unticking one folder of Checkout leaves its other folders in the feature, and that folder unread.
  const partly = mappedImport(plan.documents, map.features, new Set(["src/cart/**", "src/checkout/**", "test/checkout/**"]))!;
  assert.deepEqual(partly.features.map((f) => [f.name, f.paths]), [["Cart", ["src/cart/**"]], ["Checkout", ["src/checkout/**", "test/checkout/**"]]]);
  const started = await start(t, { command: "document", ...partly });
  assert.ok(!started.preview!.items.some((i) => i.path.startsWith("src/payment/")));
  assert.ok(started.preview!.items.some((i) => i.path === "test/checkout/pay.test.ts"));
  await t.post(API.approveRun, { id: started.run!.id, approve: false });
  await ended(t, started.run!.id);
  assert.equal(mappedImport(plan.documents, map.features, new Set()), null, "nothing ticked is nothing to start");
  assert.deepEqual(fake.asked, ["pick"]);
});

test("UI-14: choosing folders by hand stays possible, and plans one document per folder with no last steps", async () => {
  const dir = await shop();
  const fake = new Scripted({});
  const t = testApp(dir, { env: fake.env });
  const started = await start(t, { command: "document", paths: ["src/cart", "src/checkout"] });
  assert.deepEqual([started.run!.args, started.run!.documents.map((d) => d.path), started.preview!.steps], [["src/cart", "src/checkout"], ["src/cart/**", "src/checkout/**"], undefined]);
  await t.post(API.approveRun, { id: started.run!.id, approve: false });
  await ended(t, started.run!.id);
  assert.deepEqual(fake.asked, []);
});

test("NEW-16: the run of an import says how much of the chosen source was read and names each file that was not, with the reason", async () => {
  const dir = await shop();
  const fake = new Scripted({});
  const t = testApp(dir, { env: fake.env });
  const { plan, map } = await mapOf(t, fake);
  const started = await start(t, { command: "document", ...mappedImport(plan.documents, map.features, new Set(map.features.flatMap((f) => f.keys)))!, audit: false });
  assert.equal((await runOf(t, started.run!.id)).coverage, null, "nothing was read yet");
  await approve(t, started.run!.id);
  const done = await ended(t, started.run!.id);
  assert.equal(done.run.outcome, "succeeded", JSON.stringify([done.run.outcomeReason, done.run.errors]));
  assert.deepEqual([done.coverage!.files, done.coverage!.read, done.coverage!.unread.map((u) => u.path)], [5, 4, ["src/cart/logo.png"]]);
  assert.match(done.coverage!.unread[0]!.reason, /binary/);
  // What the command line prints at the end of the same import.
  assert.deepEqual(coverageLines(done.coverage), ["Read: 4 of 5 files chosen. Not read (1):", `  src/cart/logo.png: ${done.coverage!.unread[0]!.reason}`]);
  assert.deepEqual(coverageLines({ files: 216, read: 216, unread: [] }), ["Read: all 216 files chosen"]);
  assert.deepEqual(coverageLines(null), []);
  // The record keeps it, so a server started later, and a run started in a terminal, show the same.
  const later = testApp(dir, { env: fake.env });
  assert.deepEqual((await runOf(later, started.run!.id)).coverage, done.coverage);

  // A request that got no answer leaves its files unread; one the model read and left out is read.
  const chosen = new Map([["a/one.ts", "a/**"], ["a/two.ts", "a/**"], ["b/three.ts", "b/**"], ["b/data.bin", "b/**"]]);
  const coverage = coverageOf(chosen, new Set(["a/one.ts", "a/two.ts"]), [{ what: "a/two.ts", reason: "read and left out: generated" }, { what: "b/data.bin", reason: "too large" }, { what: "b/**", reason: "the model timed out" }], [
    { key: "a/**", state: "written", message: null },
    { key: "b/**", state: "not-analyzed", message: "the model timed out" },
  ]);
  assert.deepEqual(coverage, { files: 4, read: 2, unread: [{ path: "b/data.bin", reason: "too large" }, { path: "b/three.ts", reason: "the model timed out" }] });
});

test("UI-15, UI-16: an audit is started from the page, waits with what it would send and its cost, then runs without another answer; its run shows the corrections and can be undone once", async () => {
  const dir = await shop();
  const fake = new Scripted({});
  const t = testApp(dir, { env: fake.env });

  // Without rules there is nothing to audit, and no run.
  const nothing = await start(t, { command: "audit" });
  assert.deepEqual([nothing.run, fake.asked.length], [null, 0]);
  assert.match(nothing.nothing!, /no rules to audit/);

  const { plan, map } = await mapOf(t, fake);
  const imported = await start(t, { command: "document", ...mappedImport(plan.documents, map.features, new Set(map.features.flatMap((f) => f.keys)))!, audit: false });
  await approve(t, imported.run!.id);
  assert.equal((await ended(t, imported.run!.id)).run.outcome, "succeeded");
  assert.equal((await runOf(t, imported.run!.id)).auditUndo, null, "an import without an audit has nothing to undo");
  const before = specs(dir);
  assert.match(before["specs/app/checkout.md"]!, /\[EMPTY-01\]/);

  fake.script({ audit: MOVE });
  const asked = fake.asked.length;
  const started = await start(t, { command: "audit" });
  assert.deepEqual([started.run!.command, started.run!.outcome, started.preview!.approval], ["audit", "running", "pending"]);
  assert.ok(started.preview!.items.some((i) => i.path === "specs/app/checkout.md"));
  assert.ok(started.preview!.estimatedTokens! > 0);
  const waiting = await runOf(t, started.run!.id);
  assert.deepEqual([waiting.awaitsApprovalHere, fake.asked.length, specs(dir)], [true, asked, before], "nothing is sent or written before the approval");

  // Approved once, it runs to its end in the server: nobody is asked again.
  await approve(t, started.run!.id);
  const done = await ended(t, started.run!.id);
  assert.equal(done.run.outcome, "succeeded", JSON.stringify([done.run.outcomeReason, done.run.errors]));
  assert.deepEqual(fake.asked.slice(asked), ["audit"]);
  const audit = done.run.audit!;
  assert.deepEqual([audit.before, audit.after, audit.dryRun, audit.undo], [{ documents: 5, rules: 3 }, { documents: 4, rules: 3 }, false, true]);
  assert.deepEqual(audit.corrections.map((c) => [c.kind, c.reason, c.before.map((b) => [b.address, b.text]), c.after.map((a) => [a.address, a.text])]), [
    ["move", "It is about the cart.", [["app.checkout#EMPTY-01", EMPTY]], [["app.cart#EMPTY-01", EMPTY]]],
  ]);
  assert.deepEqual([audit.questions, audit.suggestions], [[], []]);
  assert.match(readText(dir, "specs/app/cart.md"), /\[EMPTY-01\]/);
  assert.deepEqual(done.auditUndo, { possible: true, changed: [] });

  // Only the audit a copy is kept of is undone, and only by a page of this project that says which.
  const other = await t.post(API.undoAudit, { id: imported.run!.id });
  assert.equal(other.status, 409);
  assert.match(message(other.body), /later audit/);
  assert.equal((await t.post(API.undoAudit, { id: started.run!.id }, { origin: "http://evil.example" })).status, 403);
  assert.notDeepEqual(specs(dir), before);

  // While a file has changed since, the button is not offered and the route refuses.
  const cart = readText(dir, "specs/app/cart.md");
  writeFileSync(join(dir, "specs/app/cart.md"), `${cart}\nMine.\n`);
  assert.deepEqual((await runOf(t, started.run!.id)).auditUndo, { possible: false, changed: ["specs/app/cart.md"] });
  const refused = await t.post(API.undoAudit, { id: started.run!.id });
  assert.equal(refused.status, 409);
  assert.match(message(refused.body), /changed since the audit/);
  writeFileSync(join(dir, "specs/app/cart.md"), cart);

  const undone = await t.post(API.undoAudit, { id: started.run!.id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.ok(UndoAuditResponseSchema.parse(undone.body).filesRestored.includes("specs/app/cart.md"));
  assert.deepEqual(specs(dir), before, "the files are back");
  // The button is gone, and a second undo has nothing to put back.
  assert.equal((await runOf(t, started.run!.id)).auditUndo, null);
  const second = await t.post(API.undoAudit, { id: started.run!.id });
  assert.equal(second.status, 409);
  assert.match(message(second.body), /nothing to undo/);
  assert.equal((await runOf(t, UndoAuditResponseSchema.parse(undone.body).runId)).run.outcome, "succeeded");
});

test("ONT-04: the domain model is built from the page from a `domain` start request, which waits once with what it would send and its cost, then runs without another answer; no import runs and no rule changes", async () => {
  const dir = await shop();
  const fake = new Scripted({});
  const t = testApp(dir, { env: fake.env });
  const domainOf = async (): Promise<{ docKey: string | null }> => ProjectSummarySchema.parse((await t.get(API.project)).body).domain;

  // Without rules there is nothing to make it from, and no run.
  const nothing = await start(t, { command: "domain" });
  assert.deepEqual([nothing.run, fake.asked.length], [null, 0]);
  assert.match(nothing.nothing!, /no rules to make a domain model from/);

  const { plan, map } = await mapOf(t, fake);
  const imported = await start(t, { command: "document", ...mappedImport(plan.documents, map.features, new Set(map.features.flatMap((f) => f.keys)))!, audit: false });
  await approve(t, imported.run!.id);
  assert.equal((await ended(t, imported.run!.id)).run.outcome, "succeeded");
  commitAll(dir);
  const before = specs(dir);
  assert.equal((await domainOf()).docKey, null, "the import's own domain request proposed nothing, so the project has no model: the button builds one");

  fake.script({ domain: {
    concepts: [
      { slug: "cart", kind: "entity", name: "Cart", invariants: ["app.cart#TOTAL-01", "app.cart#TOTAL-09"], evidence: [{ path: "src/cart/cart.ts", lines: [1, 3], quote: "Math.round(" }] },
      { slug: "ghost", kind: "entity", invariants: ["app.ghosts#BOO-01"] },
    ],
    actors: [{ slug: "visitor", name: "Visitor" }],
    transitions: [],
  } });
  const asked = fake.asked.length;
  const started = await start(t, { command: "domain" });
  assert.deepEqual([started.run!.command, started.run!.outcome, started.run!.args, started.preview!.approval], ["domain", "running", [], "pending"]);
  assert.ok(started.preview!.items.some((i) => i.path.includes("app.cart")), JSON.stringify(started.preview!.items.map((i) => i.path)));
  assert.ok(started.preview!.estimatedTokens! > 0);
  const waiting = await runOf(t, started.run!.id);
  assert.deepEqual([waiting.awaitsApprovalHere, fake.asked.length, specs(dir)], [true, asked, before], "nothing is sent or written before what would be sent is approved");

  // Approved once, it runs to its end in the server: one request, and nobody is asked about any entry.
  await approve(t, started.run!.id);
  const done = await ended(t, started.run!.id);
  assert.equal(done.run.outcome, "succeeded", JSON.stringify([done.run.outcomeReason, done.run.errors]));
  assert.deepEqual(fake.asked.slice(asked), ["domain"], "no import ran: no file was read again and no document was written again");
  const result = done.run.domain!;
  assert.deepEqual([result.created, result.refresh, result.dryRun, result.parts], [true, false, false, 1]);
  assert.deepEqual(result.entries.map((e) => `${e.type} ${e.slug}: ${e.outcome}`), ["concept cart: added", "actor visitor: added"]);
  assert.deepEqual(result.dropped.map((d) => d.what), ["concept cart, pointer to app.cart#TOTAL-09", "concept ghost, pointer to app.ghosts#BOO-01", "concept ghost"]);

  // Every rule is where and as it was; the only new files are the domain document and its evidence.
  const after = specs(dir);
  const added = Object.keys(after).filter((p) => !(p in before));
  assert.deepEqual(added.sort(), [".speckeeper/evidence/app.domain.json", "specs/app/domain.md"]);
  assert.deepEqual(Object.fromEntries(Object.entries(after).filter(([p]) => !added.includes(p))), before);
  assert.match(after["specs/app/domain.md"]!, /cart:\n\s+kind: entity\n\s+name: Cart/);
  assert.notEqual((await domainOf()).docKey, null, "from now on the button refreshes");

  // A refresh from the same button: the Model goes along and the slugs stay.
  fake.script({ domain: { concepts: [{ slug: "cart", kind: "entity", aliases: ["basket"] }], actors: [], transitions: [] } });
  const again = await start(t, { command: "domain" });
  await approve(t, again.run!.id);
  const refreshed = await ended(t, again.run!.id);
  assert.deepEqual([refreshed.run.outcome, refreshed.run.domain!.refresh, refreshed.run.domain!.entries.map((e) => `${e.slug}: ${e.outcome}`)], ["succeeded", true, ["cart: updated"]]);
  assert.match(readText(dir, "specs/app/domain.md"), /name: Cart\n[\s\S]*aliases: \[basket\]/);

  // A dry run from a request writes nothing.
  const dry = await start(t, { command: "domain", dryRun: true });
  assert.deepEqual(dry.run!.args, ["--dry-run"]);
  const snapshot = specs(dir);
  await approve(t, dry.run!.id);
  assert.deepEqual([(await ended(t, dry.run!.id)).run.domain!.dryRun, specs(dir)], [true, snapshot]);
});

test("UI-15: without Git an audit starts only once that is accepted, and a dry run corrects nothing", async () => {
  const dir = await shop(false);
  const fake = new Scripted({});
  const t = testApp(dir, { env: fake.env });
  const { plan, map } = await mapOf(t, fake);
  const imported = await start(t, { command: "document", ...mappedImport(plan.documents, map.features, new Set(map.features.flatMap((f) => f.keys)))!, audit: false, acceptNoUndo: true });
  await approve(t, imported.run!.id);
  assert.equal((await ended(t, imported.run!.id)).run.outcome, "succeeded");
  const before = specs(dir);

  const refused = await t.post(API.startRun, { command: "audit" });
  assert.equal(refused.status, 409);
  assert.match(message(refused.body), /not in a Git repository/);

  fake.script({ audit: MOVE });
  const dry = await start(t, { command: "audit", dryRun: true });
  assert.deepEqual(dry.run!.args, ["--dry-run"]);
  await approve(t, dry.run!.id);
  const would = await ended(t, dry.run!.id);
  assert.deepEqual([would.run.audit!.dryRun, would.run.audit!.corrections.length, would.auditUndo, specs(dir)], [true, 1, null, before]);

  const real = await start(t, { command: "audit", acceptNoUndo: true });
  await approve(t, real.run!.id);
  const done = await ended(t, real.run!.id);
  assert.deepEqual([done.run.outcome, done.run.audit!.corrections.length, done.auditUndo], ["succeeded", 1, { possible: true, changed: [] }], JSON.stringify(done.run.outcomeReason));
  assert.equal((await t.post(API.undoAudit, { id: real.run!.id })).status, 409, "without Git the undo is confirmed too");
  assert.equal((await t.post(API.undoAudit, { id: real.run!.id, acceptNoUndo: true })).status, 200);
  assert.deepEqual(specs(dir), before);
});
