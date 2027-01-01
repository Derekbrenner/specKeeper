/**
 * `speckeeper audit` (AUDIT-01 to AUDIT-13): the whole specification is read
 * at once and put in order. Answers are recorded; no model is ever called.
 */
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveProject } from "../src/cli/project.ts";
import { activeRules, examplesFor, loadSpecSet } from "../src/documents/index.ts";
import { digestText, evidencePath, loadEvidence, serializeEvidence } from "../src/evidence/index.ts";
import type { EvidenceFile, RuleEvidence } from "../src/evidence/index.ts";
import { REPLAY_VARIABLE, auditRequest } from "../src/model/index.ts";
import { auditSpec, completeAudit, documentCode, undoAudit, undoableAudit } from "../src/pipeline/index.ts";
import type { AuditReport } from "../src/pipeline/index.ts";
import { splitForAudit } from "../src/pipeline/audit.ts";
import { lostValues } from "../src/pipeline/audit-plan.ts";
import type { Project } from "../src/project/index.ts";
import { getRun, listRuns, purgeLocal, withRun } from "../src/runs/index.ts";
import { LockHeldError, acquireLock } from "../src/write/index.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const TIME = "2026-01-02T03:04:05.000Z";
const file = (id: string): string => `specs/${id.replaceAll(".", "/")}.md`;

interface Rule {
  readonly id: string;
  readonly text: string;
  readonly example?: string;
  readonly label?: "confirmed" | "observed" | "disputed";
  /** Path and line; the line is the quote. */
  readonly src?: readonly (readonly [string, number])[];
  readonly tests?: readonly (readonly [string, string])[];
  readonly refines?: string;
}
interface Doc {
  readonly id: string;
  readonly kind?: string;
  readonly title: string;
  readonly paths: readonly string[];
  readonly links?: readonly string[];
  readonly rules: readonly Rule[];
  readonly after?: string;
}

const CODE: Record<string, string> = {
  "src/server/origin.js": "export const ORIGIN = 'localhost';\nexport const allowed = (o) => o === ORIGIN;\n",
  "src/assets/serve.js": "if (origin !== 'localhost') deny();\nserver.listen(8787);\n",
  "src/live/socket.js": "if (request.origin !== 'localhost') close();\nretry(10);\n",
  "src/doors/open.js": "if (speed > 0.5) open(door);\n",
  "vendor/png/decode.js": "function inflate(b) {}\nfunction crc32(b) {}\n",
  "scripts/dev.sh": "node src/server/origin.js\n",
};
const DOCS: readonly Doc[] = [
  { id: "app.assets", title: "Asset server", paths: ["src/assets/**"], links: ["app.server"], rules: [
    { id: "ASSET-01", text: "The asset server refuses origins other than localhost.", src: [["src/assets/serve.js", 1]], tests: [["test/assets.test.js", "refuses"]] },
    { id: "ASSET-02", text: "The asset server listens on port 8787.", src: [["src/assets/serve.js", 2]] },
  ] },
  { id: "app.code", kind: "implementation", title: "Implementation", paths: ["scripts/dev.sh"], rules: [{ id: "DEV-01", text: "The script scripts/dev.sh starts the server.", src: [["scripts/dev.sh", 1]] }] },
  { id: "app.doors", title: "Doors", paths: ["src/doors/**"], rules: [
    { id: "DOOR-01", text: "A door opens at any speed.", src: [["src/doors/open.js", 1]] },
    { id: "DOOR-02", text: "A door opens only above a speed of 0.5.", src: [["src/doors/open.js", 1]] },
  ] },
  { id: "app.live", title: "Live updates", paths: ["src/live/**"], rules: [
    { id: "LIVE-01", text: "The live socket accepts connections from localhost only.", src: [["src/live/socket.js", 1]] },
    { id: "LIVE-02", text: "A lost connection is retried after 10 seconds.", src: [["src/live/socket.js", 2]], refines: "app.server#ORIGIN-01" },
  ] },
  { id: "app.png", title: "PNG decoding", paths: ["vendor/png/**"], rules: [
    { id: "PNG-01", text: "The decoder inflates blocks.", src: [["vendor/png/decode.js", 1]] },
    { id: "PNG-02", text: "The decoder checks a CRC.", src: [["vendor/png/decode.js", 2]] },
  ] },
  { id: "app.server", title: "Dev server", paths: ["src/server/**"], rules: [{ id: "ORIGIN-01", text: "Only localhost may connect to the server.", src: [["src/server/origin.js", 2]] }] },
];

const exampleOf = (r: Rule): string => r.example ?? `Case: ${r.text}`;
function specFiles(docs: readonly Doc[], commit: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of docs) {
    const tags = d.rules.filter((r) => r.refines).map((r) => `  ${r.id}: { refines: ${r.refines} }`);
    out[file(d.id)] = [
      "---", "schema: 1", `id: ${d.id}`, `kind: ${d.kind ?? "behavior"}`, "status: draft", `title: ${d.title}`, ...(d.paths.length > 0 ? ["paths:", ...d.paths.map((p) => `  - ${p}`)] : []),
      ...(d.links ? ["links:", ...d.links.map((l) => `  - {rel: related_to, target: ${l}}`)] : []), ...(tags.length > 0 ? ["rule_tags:", ...tags] : []), "---", "",
      "## Intent", `What ${d.title} is for.`, "", "## Requirements",
      ...d.rules.map((r) => `- [${r.id}]${(r.label ?? "observed") === "confirmed" ? "" : ` {${r.label ?? "observed"}}`} ${r.text}`), "", "## Examples",
      ...d.rules.map((r) => `- [${r.id}] ${exampleOf(r)}`), ...(d.after ? ["", d.after] : []), "",
    ].join("\n");
    const rules = Object.fromEntries(d.rules.map((r): [string, RuleEvidence] => [r.id, {
      origin: "document", commit, time: TIME, model: "test", digest: digestText(r.text),
      sources: (r.src ?? []).map(([path, line]) => ({ path, lines: [line, line], quote: CODE[path]!.split("\n")[line - 1]! })),
      tests: (r.tests ?? []).map(([path, name]) => ({ path, name })),
    } as RuleEvidence]));
    out[evidencePath(d.id)] = serializeEvidence({ schema: 1, document: d.id, rules, rejected: [] });
  }
  return out;
}

const BASE = { ...CODE, "test/assets.test.js": 'test("refuses", () => {});\n', ".speckeeper/project.toml": 'schema = 1\nid = "game"\n', ".gitignore": ".speckeeper/local/\n" };
/** An imported project, everything committed. */
async function imported(docs: readonly Doc[] = DOCS): Promise<{ dir: string; project: Project }> {
  const dir = repository(BASE);
  put(dir, specFiles(docs, git(dir, "rev-parse", "HEAD").trim()));
  commitAll(dir);
  return { dir, project: await resolveProject(dir) };
}
const change = (docs: readonly Doc[], id: string, by: Partial<Rule>): Doc[] => docs.map((d) => ({ ...d, rules: d.rules.map((r) => (r.id === id ? { ...r, ...by } : r)) }));

type Correction = Record<string, unknown>;
const answer = (corrections: readonly Correction[], documents: readonly object[] = []): object => ({ documents, corrections: corrections.map((c) => ({ reason: "It is right.", ...c })) });
const env = (response: object | readonly object[]): NodeJS.ProcessEnv => ({ ...process.env, [REPLAY_VARIABLE]: join(folder({ "answer.json": JSON.stringify(response) }), "answer.json") });
const audit = (project: Project, corrections: readonly Correction[], more: { documents?: object[]; [option: string]: unknown } = {}): Promise<AuditReport> => {
  const { documents, ...options } = more;
  return auditSpec(project, { yes: true, env: env(answer(corrections, documents)), ...options });
};
/** The spec and evidence files only. */
const specs = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([p]) => p.startsWith("specs/") || p.startsWith(".speckeeper/evidence/")));

interface Seen { readonly text: string; readonly label: string; readonly examples: string[]; readonly sources: string[]; readonly tests: string[]; readonly entry: RuleEvidence | null }
async function rulesOf(project: Project): Promise<Map<string, Seen>> {
  const [set, evidence] = [await loadSpecSet(project), await loadEvidence(project.projectRoot)];
  assert.deepEqual(set.diagnostics.filter((d) => d.severity === "error"), []);
  return new Map(set.documents.flatMap((d) => activeRules(d).map((r): [string, Seen] => {
    const parsed = evidence.get(d.id!);
    const entry = parsed?.ok ? (parsed.file.rules[r.id!] ?? null) : null;
    return [`${d.id}#${r.id}`, { text: r.text, label: r.label!, examples: examplesFor(d, r).map((e) => e.text), sources: (entry?.sources ?? []).map((s) => `${s.path}:${s.lines[0]}`), tests: (entry?.tests ?? []).map((t) => t.name), entry }];
  })));
}
const metaOf = async (project: Project, id: string) => (await loadSpecSet(project)).byId.get(id)?.[0]?.meta;

const ORIGINS = ["app.assets#ASSET-01", "app.live#LIVE-01", "app.server#ORIGIN-01"];
const MERGE: Correction = { kind: "merge", rules: ORIGINS, survivor: "app.server#ORIGIN-01", to: null, text: "The dev server, the asset server and the live socket accept localhost only.", examples: ["A request from another origin than localhost is refused."], lost: [] };
const NO_PNG: Correction[] = ["app.png#PNG-01", "app.png#PNG-02"].map((rule) => ({ kind: "remove", rule, category: "vendored", reason: "It is a third party's code." }));

test("AUDIT-01: the whole specification goes out in one request with the cited lines, and the run is recorded", async () => {
  const { project } = await imported();
  let shown: string[] = [];
  const report = await auditSpec(project, { env: env(answer([MERGE])) }, { approve: async ({ preview, plan }) => {
    assert.deepEqual([plan.requests, plan.documents.length, plan.rules], [1, 6, 10]);
    shown = preview.items.map((i) => i.path);
    return true;
  } });
  for (const path of [...DOCS.map((d) => file(d.id)), "src/server/origin.js", "vendor/png/decode.js"]) assert.ok(shown.includes(path), path);
  assert.deepEqual([report.outcome, report.ok, report.errors.length], ["corrected", true, 0]);
  const saved = (await getRun(project, report.runId!))!;
  assert.deepEqual([saved.command, saved.outcome, saved.audit?.corrections.length, saved.audit?.undo], ["audit", "succeeded", 1, true]);
  assert.deepEqual(saved.audit, report.audit);
});

test("AUDIT-01: excluded code, secrets and absolute paths do not go out", async () => {
  const { dir, project } = await imported();
  put(dir, { ".speckeeper/project.toml": 'schema = 1\nid = "game"\nexclude = ["src/server/**"]\n[redact]\npatterns = ["retry\\\\(\\\\d+\\\\)"]\n' });
  const { auditRequest } = await import("../src/model/audit.ts");
  const render = auditRequest.render;
  let prompt = "";
  let report: AuditReport;
  (auditRequest as { render: typeof render }).render = (input, nonce) => {
    const out = render(input, nonce);
    prompt = out.prompt;
    return out;
  };
  try {
    report = await auditSpec(await resolveProject(dir), { offline: true });
  } finally {
    (auditRequest as { render: typeof render }).render = render;
  }
  assert.match(prompt, /Only localhost may connect/);
  assert.match(prompt, /server\.listen\(8787\)/);
  assert.doesNotMatch(prompt, /o === ORIGIN/);
  // The whole prompt is redacted once more when it is prepared (test/model.test.ts); the preview counts what was found.
  assert.equal(report.preview!.items.find((i) => i.path === "src/live/socket.js")!.redactions, 1);
  assert.ok(!prompt.includes(dir) && !prompt.includes(project.projectRoot));
});

test("AUDIT-02: nothing is sent without approval, and a dry run shows the corrections and writes nothing", async () => {
  const { dir, project } = await imported();
  const before = specs(dir);
  const missing = { ...process.env, [REPLAY_VARIABLE]: join(dir, "none.json") };
  const declined = await auditSpec(project, { env: missing }, { approve: async () => false });
  assert.deepEqual([declined.outcome, declined.usage, declined.preview?.approval], ["declined", null, "declined"]);
  assert.ok(declined.preview!.estimatedCostUsd !== undefined && declined.preview!.estimatedTokens! > 0);
  assert.equal((await auditSpec(project, { env: missing, offline: true })).outcome, "offline");

  const dry = await audit(project, [MERGE, ...NO_PNG], { dryRun: true });
  assert.deepEqual([dry.outcome, dry.audit?.corrections.length, dry.filesWritten, dry.audit?.undo], ["dry-run", 3, [], false]);
  assert.match(dry.diff, /^-- \[ORIGIN-01\] \{observed\} Only localhost may connect to the server\.$/m);
  assert.deepEqual(specs(dir), before);
  assert.equal(undoableAudit(project), null);
  const real = await audit(project, [MERGE, ...NO_PNG]);
  assert.deepEqual([dry.audit!.after, dry.audit!.corrections], [real.audit!.after, real.audit!.corrections]);
});

test("AUDIT-02: an audit stopped while it waits for approval writes nothing", async () => {
  const { dir, project } = await imported();
  const before = specs(dir);
  const stop = new AbortController();
  const report = await auditSpec(project, { env: env(answer([MERGE])), signal: stop.signal }, { approve: () => new Promise(() => stop.abort()) });
  assert.deepEqual([report.outcome, report.ok, report.usage], ["cancelled", false, null]);
  assert.deepEqual(specs(dir), before);
  assert.equal((await getRun(project, report.runId!))!.outcome, "cancelled");
});

test("AUDIT-03: rules that state the same become one that keeps every source and test", async () => {
  const { project } = await imported();
  const report = await audit(project, [MERGE]);
  const rules = await rulesOf(project);
  const one = rules.get("app.server#ORIGIN-01")!;
  assert.equal(one.text, MERGE.text);
  assert.deepEqual([...one.sources].sort(), ["src/assets/serve.js:1", "src/live/socket.js:1", "src/server/origin.js:2"]);
  assert.deepEqual([one.tests, one.label, one.entry!.digest], [["refuses"], "observed", digestText(one.text)]);
  assert.ok(!rules.has(ORIGINS[0]!) && !rules.has(ORIGINS[1]!));
  assert.deepEqual(report.audit!.corrections[0]!.before.map((b) => b.address).sort(), ORIGINS);
  // A change to any cited file reaches the document the rule is in now.
  assert.deepEqual((await metaOf(project, "app.server"))!.paths, ["src/server/**", "src/assets/serve.js", "src/live/socket.js"]);
});

test("AUDIT-03: sources read at different commits are found again in the present files, or the merge is dropped", async () => {
  const { dir, project } = await imported();
  const evidence = evidencePath("app.live");
  const at = JSON.parse(readText(dir, evidence)) as EvidenceFile;
  writeFileSync(join(dir, evidence), readText(dir, evidence).replaceAll((at.rules["LIVE-01"] as RuleEvidence).commit, "a".repeat(40)));
  put(dir, { "src/live/socket.js": `// Live.\n${CODE["src/live/socket.js"]}` });
  commitAll(dir);
  await audit(project, [MERGE]);
  const one = (await rulesOf(project)).get("app.server#ORIGIN-01")!;
  assert.ok(one.sources.includes("src/live/socket.js:2"));
  assert.equal(one.entry!.commit, git(dir, "rev-parse", "HEAD").trim());

  const other = await imported();
  writeFileSync(join(other.dir, evidence), readText(other.dir, evidence).replaceAll(git(other.dir, "rev-parse", "HEAD~1").trim(), "a".repeat(40)));
  put(other.dir, { "src/live/socket.js": "retry(10);\n" });
  commitAll(other.dir);
  const report = await audit(other.project, [MERGE]);
  assert.match(report.audit!.dropped[0]!.why, /no longer reads as it was cited/);
  assert.equal((await rulesOf(other.project)).size, 10);
});

test("AUDIT-04: values and conditions the merged rule no longer states are named with the rules that held them", async () => {
  const docs = change(change(DOCS, "LIVE-02", { text: "A lost connection is retried after 10 seconds unless `NO_RETRY` is set." }), "DEV-01", { text: "The script retries for 60 seconds." });
  const { project } = await imported(docs);
  const report = await audit(project, [{ kind: "merge", rules: ["app.live#LIVE-02", "app.code#DEV-01"], survivor: "app.live#LIVE-02", to: null, text: "Retries slow down.", examples: ["A connection is retried."], lost: [] }]);
  const lost = new Map(report.audit!.corrections[0]!.lost.map((l) => [l.value, l.rules]));
  assert.deepEqual([lost.get("10 seconds"), lost.get("60 seconds"), lost.get("`NO_RETRY`")], [["app.live#LIVE-02"], ["app.code#DEV-01"], ["app.live#LIVE-02"]]);
  assert.ok([...lost.keys()].some((v) => v.includes("unless")));

  assert.deepEqual(lostValues("Waits 5 s, then --force.", "With --force it waits 5 seconds."), []);
  assert.deepEqual(lostValues("Port 8080 and port 8,081.", "Ports 8080 and 8081."), []);
  assert.deepEqual(lostValues("Shows “Not found”.", "Shows a message."), ["“Not found”"]);
});

test("AUDIT-04: an example that a merged rule loses because it moves is named as well", async () => {
  const docs = change(DOCS, "LIVE-02", { example: "The socket drops.\n- [LIVE-02] After 45 minutes it gives up." });
  for (const to of [null, "app.server"]) {
    const { project } = await imported(docs);
    const report = await audit(project, [{ kind: "merge", rules: ["app.live#LIVE-02", "app.live#LIVE-01"], survivor: "app.live#LIVE-02", to, text: "The live socket accepts connections from localhost only and retries a lost one after 10 seconds.", examples: ["The socket drops."], lost: [] }]);
    const [merged] = report.audit!.corrections;
    const now = (await rulesOf(project)).get(merged!.after[0]!.address)!;
    // Whatever the rule no longer says is in the report, and nothing else is.
    assert.equal(merged!.lost.some((l) => l.value === "45 minutes"), !now.examples.join(" ").includes("45 minutes"), String(to));
  }
});

test("AUDIT-14: details of one capability become one rule that states it, and the report names what it no longer says", async () => {
  const details: Rule[] = [
    { id: "SAVE-01", text: "A copy that could not be saved glows red.", example: "The service is down: the copy glows red.", src: [["src/live/socket.js", 1]] },
    { id: "SAVE-02", text: "A copy that could not be saved is tried again every 10 seconds.", example: "After 10 seconds it is sent again.", src: [["src/live/socket.js", 2]] },
    { id: "SAVE-03", text: "A copy that could not be saved can be removed.", example: "It is removed and gone.", src: [["src/doors/open.js", 1]] },
  ];
  const { project } = await imported([...DOCS, { id: "app.copies", title: "Copies", paths: ["src/copies/**"], rules: details }]);
  const report = await audit(project, [{ kind: "merge", rules: details.map((d) => `app.copies#${d.id}`), survivor: "app.copies#SAVE-01", to: null, text: "A copy that could not be saved is marked, tried again and can be removed.", examples: ["The service is down: the copy is marked and stays until it is saved or removed."], lost: ["glows red"] }]);
  const rules = await rulesOf(project);
  assert.deepEqual([...rules.keys()].filter((a) => a.startsWith("app.copies")), ["app.copies#SAVE-01"]);
  assert.deepEqual(rules.get("app.copies#SAVE-01")!.sources.sort(), ["src/doors/open.js:1", "src/live/socket.js:1", "src/live/socket.js:2"]);
  const lost = new Map(report.audit!.corrections[0]!.lost.map((l) => [l.value, l.rules]));
  assert.deepEqual([lost.get("glows red"), lost.get("10 seconds")], [["app.copies#SAVE-01"], ["app.copies#SAVE-02"]]);
  // The model is told what one rule is, and to say what it leaves out.
  const { system } = auditRequest.render({ documents: [], outline: [], questions: [], part: [1, 1], items: [] }, "mark");
  assert.match(system, /details? of one capability/);
  assert.match(system, /List under lost whatever is left out/);
  // AUDIT-06: what a builder was free to decide is no requirement, and no number of rules is named.
  assert.match(system, /whoever built it was free to decide/);
  assert.doesNotMatch(system, /\d+ rules/);
});

test("AUDIT-04: a wording with a value nothing supports is dropped", async () => {
  const { dir, project } = await imported();
  const before = specs(dir);
  const report = await audit(project, [{ ...MERGE, text: "Only localhost may connect, on port 9999." }]);
  assert.match(report.audit!.dropped[0]!.why, /9999/);
  assert.deepEqual(specs(dir), before);
});

test("AUDIT-05: a rule moves with its citations, under a new ID when its own is taken, and refinements follow", async () => {
  const docs = [...DOCS.map((d) => (d.id === "app.code" ? { ...d, rules: [...d.rules, { id: "ASSET-02", text: "The assets are plain files.", src: [["src/assets/serve.js", 2]] as const }] } : d)), { id: "app.more", title: "More", paths: ["x/**"], rules: [{ id: "MORE-01", text: "The port is 8787.", src: [["src/assets/serve.js", 2]] as const, refines: "app.assets#ASSET-02" }] }];
  const { project } = await imported(docs);
  const report = await audit(project, [{ kind: "move", rule: "app.assets#ASSET-02", to: "app.code" }]);
  const rules = await rulesOf(project);
  assert.ok(!rules.has("app.assets#ASSET-02"));
  const moved = rules.get("app.code#ASSET-03")!;
  assert.deepEqual([moved.text, moved.sources, moved.examples.length], ["The asset server listens on port 8787.", ["src/assets/serve.js:2"], 1]);
  assert.deepEqual(report.audit!.corrections[0]!.moved, [{ from: "app.assets#ASSET-02", to: "app.code#ASSET-03" }]);
  assert.match(readText(project.projectRoot, file("app.more")), /refines: \[?"?app\.code#ASSET-03/);
  assert.deepEqual((await metaOf(project, "app.code"))!.paths, ["scripts/dev.sh", "src/assets/serve.js"]);
});

test("AUDIT-05: documents about one feature become one that covers the code of all, and links follow", async () => {
  const docs: Doc[] = [...DOCS.map((d) => (d.id === "app.assets" ? { ...d, after: "## Boundaries\n\nNo uploads." } : d)), { id: "app.zone", title: "Zones", paths: ["zones/**"], links: ["app.server"], rules: [{ id: "ZONE-01", text: "A zone loads.", src: [["src/doors/open.js", 1]] }] }];
  const { dir, project } = await imported(docs);
  const report = await audit(project, [{ kind: "combine", documents: ["app.assets", "app.server"], into: "app.running" }], { documents: [{ id: "app.running", kind: "behavior", title: "Running the game", intent: "One command runs the game." }] });
  assert.equal(report.outcome, "corrected");
  const set = await loadSpecSet(project);
  assert.ok(!set.byId.has("app.assets") && !set.byId.has("app.server"));
  const one = set.byId.get("app.running")![0]!;
  assert.deepEqual([one.meta!.title, [...one.meta!.paths!].sort()], ["Running the game", ["src/assets/**", "src/server/**"]]);
  const rules = await rulesOf(project);
  for (const id of ["ASSET-01", "ASSET-02", "ORIGIN-01"]) assert.equal(rules.get(`app.running#${id}`)!.sources.length, 1);
  assert.deepEqual(set.byId.get("app.zone")![0]!.links.map((l) => l.target), ["app.running"]);
  assert.match(readText(dir, file("app.running")), /No uploads\./);
  assert.match(readText(dir, file("app.live")), /refines: \[?"?app\.running#ORIGIN-01/);
});

test("AUDIT-05: the product document's list of documents follows when documents are combined, and undo takes that back", async () => {
  const table = "## How this specification is organized\n\n| Document | Question it answers | Needed for a rebuild |\n|---|---|---|\n| app.assets | How are assets served? | Yes |\n| app.doors | When does a door open? | Yes |\n| app.live | How do pages stay current? | Yes |\n| app.server | Who may connect? | Yes |";
  const docs: Doc[] = [...DOCS, { id: "app.product", kind: "product", title: "Game", paths: [], rules: [], after: table }];
  const { dir, project } = await imported(docs);
  const before = specs(dir);
  const combine: Correction = { kind: "combine", documents: ["app.assets", "app.server"], into: "app.running" };
  const running = { documents: [{ id: "app.running", kind: "behavior", title: "Running the game", intent: "One command runs the game." }] };
  const report = await audit(project, [combine, { kind: "combine", documents: ["app.live"], into: "app.doors" }], running);
  assert.deepEqual([report.outcome, report.audit!.dropped], ["corrected", []]);
  const rows = readText(dir, file("app.product")).split("\n").filter((l) => l.startsWith("| app."));
  assert.deepEqual(rows, ["| app.running | How are assets served? Who may connect? | Yes |", "| app.doors | When does a door open? How do pages stay current? | Yes |"]);
  assert.ok(!report.audit!.notes.some((n) => n.startsWith("app.product still names")));
  assert.equal((await undoAudit(project)).outcome, "undone");
  assert.deepEqual(specs(dir), before);

  // One that is deleted because nothing is left in it leaves the list, and its question joins no other.
  await audit(project, ["app.doors#DOOR-01", "app.doors#DOOR-02"].map((rule) => ({ kind: "remove", rule, category: "not-behavior" })));
  const left = readText(dir, file("app.product")).split("\n").filter((l) => l.startsWith("| app."));
  assert.deepEqual(left, ["| app.assets | How are assets served? | Yes |", "| app.live | How do pages stay current? | Yes |", "| app.server | Who may connect? | Yes |"]);
  assert.equal((await undoAudit(project)).outcome, "undone");

  // The question joins; the other columns say what the document that stays says, wherever its row was. A second table and a code block are not part of it.
  const other = "\n\n| Document | Kept by |\n|---|---|\n| app.assets | Anna |\n| app.server | Ben |\n\n```\n| app.assets | An example | x |\n```";
  const odd = await imported([...DOCS, { id: "app.product", kind: "product", title: "Game", paths: [], rules: [], after: table.replace("assets served? | Yes", "assets served? | Only to match it exactly") + other }]);
  const joined = await audit(odd.project, [{ kind: "combine", documents: ["app.assets"], into: "app.server" }]);
  assert.deepEqual(joined.audit!.dropped, []);
  const all = readText(odd.dir, file("app.product")).split("\n").filter((l) => l.startsWith("| app."));
  assert.deepEqual(all, ["| app.server | How are assets served? Who may connect? | Yes |", "| app.doors | When does a door open? | Yes |", "| app.live | How do pages stay current? | Yes |", "| app.server | Anna Ben |", "| app.assets | An example | x |"]);

  // A product document somebody is editing does not hold the correction back: it is left as it is and named.
  put(dir, { [file("app.product")]: `${readText(dir, file("app.product"))}\nMine.\n` });
  const mine = readText(dir, file("app.product"));
  const held = await audit(project, [combine], running);
  assert.deepEqual([held.outcome, held.audit!.dropped], ["corrected", []]);
  assert.equal(readText(dir, file("app.product")), mine);
  assert.ok(held.audit!.notes.some((n) => n.startsWith("app.product still names the document app.assets")));
});

test("NEW-27, DOC-15: the audit is told of sub-sections, and its corrections leave every heading and description as it was", async () => {
  const docs: Doc[] = [
    ...DOCS.map((d) => (d.id === "app.doors" ? { ...d, rules: [
      { id: "HINGE-01", text: "A door hangs on hinges.", src: [["src/doors/open.js", 1]] as const },
      // Alone with its prefix, so that only the name of its sub-section can bring it back there.
      ...d.rules.map((r) => (r.id === "DOOR-01" ? { ...r, id: "LATCH-01" } : r)),
      { id: "DOOR-03", text: "A door opens only above a speed of 0.5 too.", src: [["src/doors/open.js", 1]] as const },
      { id: "SHUT-01", text: "A door shuts again.", src: [["src/doors/open.js", 1]] as const },
    ] } : d)),
    { id: "app.more", title: "More", paths: ["x/**"], rules: [{ id: "DOOR-07", text: "A door is opened with a speed.", src: [["src/doors/open.js", 1]] as const }, { id: "MORE-01", text: "There is more.", src: [["src/doors/open.js", 1]] as const }] },
  ];
  const { dir, project } = await imported(docs);
  // The doors document divided by hand: one rule above the first heading, three under Opening, one under Closing.
  const [OPENING, CLOSING] = ["### Opening\n\nDoors open by themselves. What sets one off is *said* here.\n\n", "### Closing\n\nHow a door shuts again.\n\n"];
  put(dir, { [file("app.doors")]: readText(dir, file("app.doors")).replace("- [LATCH-01]", `\n${OPENING}- [LATCH-01]`).replace("- [SHUT-01] {", `\n${CLOSING}- [SHUT-01] {`).replace("- [LATCH-01] Case", "- [LATCH-01] A second case.\n- [LATCH-01] Case") });
  commitAll(dir);
  const requirements = (): string => /## Requirements\n([^]*?)\n## Examples/.exec(readText(dir, file("app.doors")))![1]!;
  assert.equal(requirements(), `- [HINGE-01] {observed} A door hangs on hinges.\n\n${OPENING}- [LATCH-01] {observed} A door opens at any speed.\n- [DOOR-02] {observed} A door opens only above a speed of 0.5.\n- [DOOR-03] {observed} A door opens only above a speed of 0.5 too.\n\n${CLOSING}- [SHUT-01] {observed} A door shuts again.\n`);

  const report = await audit(project, [
    // Fewer examples than before: the rule is cut and written anew, and goes back into its own sub-section.
    { kind: "correct", rule: "app.doors#LATCH-01", contradicts: "app.doors#DOOR-02", text: "A door opens when the speed is above 0.5.", examples: ["At a speed of 0.5 the door stays shut."], shown_by: { path: "src/doors/open.js", lines: [1, 1] } },
    // Reworded where it stands.
    { kind: "merge", rules: ["app.doors#DOOR-02", "app.doors#DOOR-03"], survivor: "app.doors#DOOR-02", to: null, text: "A door opens only above a speed of 0.5, whoever pushes.", examples: ["At 0.5 it stays shut."], lost: [] },
    // The only rule of its sub-section goes.
    { kind: "remove", rule: "app.doors#SHUT-01", category: "not-behavior" },
    // One comes in with a prefix that is there, and one with a prefix that is not.
    { kind: "move", rule: "app.more#DOOR-07", to: "app.doors" },
    { kind: "move", rule: "app.more#MORE-01", to: "app.doors" },
  ]);
  assert.deepEqual([report.ok, report.audit!.dropped], [true, []]);
  // Headings and descriptions byte for byte. DOOR-07 lands after the last DOOR rule, LATCH-01 at the end of its own sub-section, and MORE-01 at the end of Requirements, which is the last sub-section.
  assert.equal(requirements(), `- [HINGE-01] {observed} A door hangs on hinges.\n\n${OPENING}- [DOOR-02] {observed} A door opens only above a speed of 0.5, whoever pushes.\n- [DOOR-07] {observed} A door is opened with a speed.\n- [LATCH-01] {observed} A door opens when the speed is above 0.5.\n\n${CLOSING}- [MORE-01] {observed} There is more.\n`);
  const set = await loadSpecSet(project);
  assert.deepEqual(set.diagnostics.filter((d) => d.severity === "error"), []);
  assert.deepEqual(activeRules(set.byId.get("app.doors")![0]!).map((r) => [r.id, r.subsection]), [["HINGE-01", null], ["DOOR-02", "Opening"], ["DOOR-07", "Opening"], ["LATCH-01", "Opening"], ["MORE-01", "Closing"]]);

  // The model is told that there are sub-sections, that they are not its to change and where a rule that comes in lands.
  const { system } = auditRequest.render({ documents: [], outline: [], questions: [], part: [1, 1], items: [] }, "m");
  assert.match(system, /The rules of a document may stand under sub-section headings, each with a sentence or two above its rules/);
  assert.match(system, /no correction touches one: a rule that stays in its document stays in its sub-section, a rule that comes into a document goes after the last rule there with the same prefix and otherwise to the end of its rules, and a sub-section that loses its rules keeps its heading and description/);
});

test("AUDIT-06: removed rules are listed with their reason, and a later import does not bring them back", async () => {
  const { dir, project } = await imported();
  const report = await audit(project, NO_PNG);
  assert.deepEqual(report.audit!.corrections.map((c) => [c.kind, c.category, c.before[0]!.address]), [["remove", "vendored", "app.png#PNG-01"], ["remove", "vendored", "app.png#PNG-02"]]);
  // Its document had no other rule: the implementation document covers the code and remembers the rules.
  assert.equal((await loadSpecSet(project)).byId.has("app.png"), false);
  assert.ok((await metaOf(project, "app.code"))!.paths!.includes("vendor/png/**"));
  assert.ok(report.audit!.suggestions.some((s) => s.suggestion.includes("vendor/png/**")));
  commitAll(dir);

  const proposal = (prefix: string, text: string, line: number) => ({ prefix, text, example: `Case: ${text}`, evidence: [{ path: "vendor/png/decode.js", lines: [line, line], quote: CODE["vendor/png/decode.js"]!.split("\n")[line - 1]! }], tests: [], confirm_hint: null });
  // One in the same words, one reworded, and one that was never there.
  const rules = [proposal("PNG", "The decoder inflates blocks.", 1), proposal("PNG", "A CRC is computed by the decoder.", 2), proposal("SIZE", "The decoder has two functions.", 1)];
  const again = { documents: [{ id: "app.code", path: file("app.code"), kind: "implementation", title: "Implementation", paths: ["vendor/png/**"], intent: "How it is built.", rules }] };
  const imports = await documentCode(project, { paths: ["vendor"], yes: true, env: env(again) });
  assert.deepEqual([imports.outcome, imports.errors], ["written", []]);
  const found = [...(await rulesOf(project))].filter(([, r]) => /decoder/.test(r.text)).map(([, r]) => r.text);
  assert.deepEqual(found, ["The decoder has two functions."]);
});

test("AUDIT-06: a rule a decision names is not removed, and one a person worded is a suggestion", async () => {
  const docs: Doc[] = [...DOCS, { id: "app.decisions", kind: "decision", title: "Decisions", paths: [], rules: [], after: "## Decisions\n\n### PNG\n\n- **Decision:** Keep it.\n- **Rules:** app.png#PNG-01" }];
  const { dir, project } = await imported(docs);
  put(dir, { [file("app.png")]: readText(dir, file("app.png")).replace("The decoder checks a CRC.", "The decoder checks every CRC.") });
  commitAll(dir);
  const report = await audit(project, NO_PNG);
  assert.match(report.audit!.dropped[0]!.why, /decision or open question names it/);
  assert.deepEqual(report.audit!.suggestions[0]!.addresses, ["app.png#PNG-02"]);
  assert.ok((await rulesOf(project)).has("app.png#PNG-02"));
});

test("AUDIT-07: the cited line settles a contradiction, and only a line that is cited can", async () => {
  const { project } = await imported();
  const correct = { kind: "correct", rule: "app.doors#DOOR-01", contradicts: "app.doors#DOOR-02", text: "A door opens when the speed is above 0.5.", examples: ["At a speed of 0.5 the door stays shut."], shown_by: { path: "src/doors/open.js", lines: [1, 1] } };
  const wrong = await audit(project, [{ ...correct, shown_by: { path: "src/doors/open.js", lines: [2, 2] } }]);
  assert.match(wrong.audit!.dropped[0]!.why, /neither rule cites/);
  await audit(project, [correct]);
  const rules = await rulesOf(project);
  assert.deepEqual([rules.get("app.doors#DOOR-01")!.text, rules.get("app.doors#DOOR-01")!.examples], [correct.text, correct.examples]);
  assert.equal(rules.get("app.doors#DOOR-02")!.text, "A door opens only above a speed of 0.5.");
});

test("AUDIT-07: what the lines do not settle becomes an open question, once, and changes neither rule", async () => {
  const { dir, project } = await imported();
  const before = await rulesOf(project);
  const ask = { kind: "question", rules: ["app.doors#DOOR-01", "app.doors#DOOR-02"], title: "When does a door open?", question: "Which one is meant?", today: "One says always, one above 0.5." };
  const report = await audit(project, [ask]);
  const [question] = report.audit!.questions;
  assert.deepEqual([question!.rules, question!.recorded], [ask.rules, true]);
  assert.match(readText(dir, file(question!.document)), /### When does a door open\?[\s\S]*app\.doors#DOOR-01, app\.doors#DOOR-02/);
  assert.deepEqual(await rulesOf(project), before);
  const files = specs(dir);
  const second = await audit(project, [ask]);
  assert.deepEqual([second.outcome, second.audit!.questions[0]!.recorded], ["unchanged", false]);
  assert.deepEqual(specs(dir), files);
});

test("AUDIT-08: confirmed and disputed rules are never touched; what would be done is a suggestion", async () => {
  const docs = change(change(change(DOCS, "ORIGIN-01", { label: "confirmed" }), "PNG-01", { label: "confirmed" }), "DOOR-01", { label: "disputed" });
  const { dir, project } = await imported(docs);
  const before = specs(dir);
  const report = await audit(project, [
    { kind: "merge", rules: ["app.server#ORIGIN-01", "app.png#PNG-01"], survivor: "app.server#ORIGIN-01", to: null, text: "x", examples: ["y"], lost: [] },
    NO_PNG[0]!,
    { kind: "move", rule: "app.server#ORIGIN-01", to: "app.code" },
    { kind: "correct", rule: "app.doors#DOOR-01", contradicts: "app.doors#DOOR-02", text: "x", examples: ["y"], shown_by: { path: "src/doors/open.js", lines: [1, 1] } },
    { kind: "combine", documents: ["app.server"], into: "app.live" },
    { kind: "suggestion", rules: ["app.png#PNG-01"], suggestion: "Remove it." },
  ]);
  assert.deepEqual([report.outcome, report.audit!.suggestions.length, report.audit!.corrections.length], ["unchanged", 6, 0]);
  assert.deepEqual(specs(dir), before);
});

test("AUDIT-08: an observed rule is merged into the confirmed one, whose wording and evidence stay", async () => {
  const { project } = await imported(change(DOCS, "ORIGIN-01", { label: "confirmed" }));
  const kept = (await rulesOf(project)).get("app.server#ORIGIN-01");
  const report = await audit(project, [{ ...MERGE, rules: ORIGINS, survivor: "app.live#LIVE-01" }]);
  const rules = await rulesOf(project);
  assert.deepEqual(rules.get("app.server#ORIGIN-01"), kept);
  assert.ok(!rules.has("app.live#LIVE-01") && !rules.has("app.assets#ASSET-01"));
  assert.deepEqual([...report.audit!.corrections[0]!.citationsLeftOut].sort(), ["src/assets/serve.js:1-1", "src/live/socket.js:1-1"]);
});

test("AUDIT-09: an unknown rule or one used twice drops that correction only", async () => {
  const { project } = await imported();
  const report = await audit(project, [
    { ...MERGE, rules: [...ORIGINS, "app.none#NONE-01"] },
    { kind: "move", rule: "app.assets#ASSET-02", to: "app.code" },
    { kind: "move", rule: "app.assets#ASSET-02", to: "app.live" },
    { kind: "move", rule: "app.live#LIVE-02", to: "app.nowhere" },
  ]);
  assert.deepEqual(report.audit!.dropped.map((d) => d.kind), ["merge", "move", "move"]);
  assert.match(report.audit!.dropped[0]!.why, /no rule in force at app\.none#NONE-01/);
  assert.match(report.audit!.dropped[1]!.why, /already part of another correction/);
  assert.match(report.audit!.dropped[2]!.why, /no document has the ID/);
  assert.ok((await rulesOf(project)).has("app.code#ASSET-02"));
});

test("AUDIT-09: a merge that would leave a rule without a source is dropped", async () => {
  const { project } = await imported(change(change(DOCS, "ORIGIN-01", { src: [] }), "LIVE-01", { src: [] }));
  const report = await audit(project, [{ ...MERGE, rules: ORIGINS.slice(1), text: "Only localhost may connect." }]);
  assert.match(report.audit!.dropped[0]!.why, /no source/);
});

test("AUDIT-09: a document with a person's uncommitted edits holds back what needs it and nothing else", async () => {
  const { dir, project } = await imported();
  put(dir, { [file("app.code")]: readText(dir, file("app.code")).replace("What Implementation is for.", "Being edited.") });
  const report = await audit(project, [{ kind: "move", rule: "app.assets#ASSET-02", to: "app.code" }, { kind: "move", rule: "app.live#LIVE-02", to: "app.server" }]);
  assert.match(report.audit!.dropped[0]!.why, /uncommitted changes/);
  const rules = await rulesOf(project);
  assert.ok(rules.has("app.assets#ASSET-02") && rules.has("app.server#LIVE-02") && !rules.has("app.code#ASSET-02"));
  assert.match(readText(dir, file("app.code")), /Being edited\./);
  // What SpecKeeper wrote last is no one's edit: the next audit may write it again, uncommitted.
  assert.equal((await audit(project, [{ kind: "move", rule: "app.server#LIVE-02", to: "app.live" }])).outcome, "corrected");
});

test("AUDIT-09: when a write fails in the middle, the files written before are put back", async () => {
  const { dir, project } = await imported();
  const before = specs(dir);
  let fail = true;
  const report = await audit(project, [{ kind: "move", rule: "app.assets#ASSET-02", to: "app.code" }, { kind: "move", rule: "app.live#LIVE-02", to: "app.server" }], {
    observe: (step: string, path: string) => {
      if (fail && step === "before-rename" && path === file("app.code")) {
        fail = false;
        throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
      }
    },
  });
  assert.equal(report.outcome, "failed");
  const now = specs(dir);
  for (const id of ["app.assets", "app.code"]) for (const path of [file(id), evidencePath(id)]) assert.equal(now[path], before[path], path);
  assert.match(report.audit!.dropped[0]!.why, /no space left/);
  const saved = (await getRun(project, report.runId!))!;
  assert.ok(!saved.write.filesWritten.includes(file("app.assets")) && !saved.diff.includes("ASSET-02"));
  assert.ok(saved.write.filesWritten.includes(file("app.server")));
  assert.deepEqual(saved.audit!.corrections.map((c) => c.before[0]!.address), ["app.live#LIVE-02"]);
  assert.equal((await undoAudit(project)).outcome, "undone");
  assert.deepEqual(specs(dir), before);
});

test("AUDIT-10: undo restores files that were never committed byte for byte, with and without Git, once", async () => {
  for (const git of [true, false]) {
    const dir = git ? repository(BASE) : folder(BASE);
    put(dir, specFiles(DOCS, "unknown"));
    const project = await resolveProject(dir);
    const before = specs(dir);
    const report = await audit(project, [MERGE, ...NO_PNG, { kind: "combine", documents: ["app.assets"], into: "app.running" }], { allowDirty: true, documents: [{ id: "app.running", kind: "behavior", title: "Running", intent: "It runs." }] });
    assert.deepEqual([report.outcome, report.audit!.dropped], ["corrected", []]);
    assert.notDeepEqual(specs(dir), before);
    assert.equal(undoableAudit(project)!.runId, report.runId);
    assert.equal((await undoAudit(project, { dryRun: true })).outcome, "dry-run");
    if (!git) assert.equal((await undoAudit(project)).outcome, "declined");
    const undone = await undoAudit(project, { yes: true });
    assert.deepEqual([undone.outcome, undone.undoneRunId, undone.filesDeleted.includes(file("app.running"))], ["undone", report.runId, true]);
    assert.deepEqual(specs(dir), before);
    assert.equal((await getRun(project, undone.runId!))!.outcome, "succeeded");
    assert.equal((await undoAudit(project, { yes: true })).outcome, "nothing-to-undo");
  }
});

test("AUDIT-10: undo refuses and names the document that has changed since", async () => {
  const { dir, project } = await imported();
  await audit(project, [MERGE]);
  assert.equal((await run(dir, "confirm", "app.server#ORIGIN-01", "--allow-dirty")).code, 0);
  const now = specs(dir);
  const refused = await undoAudit(project);
  assert.equal(refused.outcome, "refused");
  assert.ok(refused.changed.includes(file("app.server")) && !refused.changed.includes(file("app.live")));
  assert.deepEqual(specs(dir), now);
  await purgeLocal(project);
  assert.equal((await undoAudit(project)).outcome, "nothing-to-undo");
});

test("AUDIT-10: an audit killed between two files can be undone, and has to be before the next", async () => {
  const { dir, project } = await imported();
  const before = specs(dir);
  await audit(project, [MERGE]);
  // As a killed audit leaves it: the copy says it was writing, and one document was not reached.
  const path = join(dir, ".speckeeper/local/audit-undo.json");
  writeFileSync(path, readText(dir, ".speckeeper/local/audit-undo.json").replace('"state":"done"', '"state":"writing"'));
  put(dir, { [file("app.server")]: before[file("app.server")]!, [evidencePath("app.server")]: before[evidencePath("app.server")]! });
  await assert.rejects(audit(project, []), /interrupted/);
  assert.equal((await undoAudit(project)).outcome, "undone");
  assert.deepEqual(specs(dir), before);
});

test("AUDIT-10: a killed audit's copy is not overwritten by the next one when a file was edited in between", async () => {
  const { dir, project } = await imported();
  await audit(project, [MERGE]);
  const path = join(dir, ".speckeeper/local/audit-undo.json");
  writeFileSync(path, readText(dir, ".speckeeper/local/audit-undo.json").replace('"state":"done"', '"state":"writing"'));
  put(dir, { [file("app.live")]: `${readText(dir, file("app.live"))}\n## Notes\n\nMine.\n` });
  const [copy, now] = [readText(dir, ".speckeeper/local/audit-undo.json"), specs(dir)];
  await assert.rejects(audit(project, NO_PNG, { allowDirty: true }), /interrupted.*specs\/app\/live\.md/);
  assert.equal(readText(dir, ".speckeeper/local/audit-undo.json"), copy);
  assert.deepEqual(specs(dir), now);
});

test("AUDIT-10: an audit that is still writing is reported as busy, not as interrupted", async () => {
  const { dir, project } = await imported();
  await audit(project, [MERGE]);
  const path = join(dir, ".speckeeper/local/audit-undo.json");
  writeFileSync(path, readText(dir, ".speckeeper/local/audit-undo.json").replace('"state":"done"', '"state":"writing"'));
  const lock = acquireLock(project, "audit");
  try {
    await assert.rejects(audit(project, []), LockHeldError);
  } finally {
    lock.release();
  }
});

test("AUDIT-11: the report gives the numbers before and after and every correction with its reason", async () => {
  const { dir } = await imported();
  const answers = env(answer([MERGE, ...NO_PNG, { kind: "suggestion", rules: ["app.code#DEV-01"], suggestion: "Say what it starts." }]));
  process.env[REPLAY_VARIABLE] = answers[REPLAY_VARIABLE];
  try {
    const { code, out } = await run(dir, "audit", "--yes");
    assert.equal(code, 0);
    assert.match(out, /Before: 6 documents and 10 rules\nAfter: 5 documents and 6 rules/);
    for (const address of ORIGINS) assert.ok(out.includes(address));
    assert.match(out, /app\.png#PNG-01 \(vendored\): It is a third party's code\./);
    assert.match(out, /Suggestions, left to you[\s\S]*Say what it starts\./);
    const json = JSON.parse((await run(dir, "audit", "--undo", "--json")).out);
    assert.equal(json.outcome, "undone");
  } finally {
    delete process.env[REPLAY_VARIABLE];
  }
});

test("AUDIT-12: a large specification is read in parts, related documents together, and the report says so", async () => {
  const { project } = await imported();
  const report = await auditSpec(project, { yes: true, budgetBytes: 2500, env: env(Array.from({ length: 12 }, (_, i) => answer(i === 0 ? [MERGE] : []))) });
  assert.ok(report.plan!.requests > 1);
  assert.equal(report.audit!.parts, report.plan!.requests);
  const { formatAuditReport } = await import("../src/cli/audit.ts");
  assert.match(formatAuditReport(report), /read in \d+ parts, so overlap between two parts can have been missed/);

  const doc = (id: string, path: string, text: string) => ({ id, kind: "behavior", title: id, intent: "", paths: [path], rules: [{ address: `${id}#A-01`, label: "observed", text: `${text} ${"filler ".repeat(40)}`, examples: [], cites: [] }] });
  const docs = [doc("a.one", "src/net/**", "socket origin"), doc("b.two", "src/art/**", "paint canvas"), doc("a.three", "src/net/**", "socket retry"), doc("b.four", "src/art/**", "paint brush")];
  assert.deepEqual(splitForAudit(docs, 1400).map((p) => p.map((d) => d.id)), [["a.one", "a.three"], ["b.two", "b.four"]]);
  const all = splitForAudit(docs, 100).flat().flatMap((d) => d.rules.map((r) => r.address));
  assert.deepEqual(all.sort(), docs.flatMap((d) => d.rules.map((r) => r.address)).sort());
});

test("AUDIT-13: a second audit with nothing proposed writes nothing and says so", async () => {
  const { dir, project } = await imported();
  const first = await audit(project, [MERGE]);
  const before = specs(dir);
  const second = await audit(project, []);
  assert.deepEqual([second.outcome, second.ok, second.filesWritten], ["unchanged", true, []]);
  assert.deepEqual(specs(dir), before);
  const saved = (await getRun(project, second.runId!))!;
  assert.match(saved.outcomeReason!, /unchanged: nothing needed correcting/);
  assert.ok(saved.documents.length > 0 && saved.documents.every((d) => d.state === "unchanged"));
  // The first audit can still be undone.
  assert.equal(undoableAudit(project)!.runId, first.runId);
});

test("an audit runs inside a run and lock that are held already", async () => {
  const { project } = await imported();
  const lock = acquireLock(project, "document");
  try {
    let held: Parameters<Parameters<typeof withRun>[2]>[0] | undefined;
    const report = await withRun(project, { command: "document", lock }, async (outer) => {
      held = outer;
      return audit(project, [MERGE], { run: outer });
    });
    assert.deepEqual([report.outcome, report.runId], ["corrected", held!.id]);
    completeAudit(project, held!);
    assert.ok(lock.isHeld());
    assert.equal((await listRuns(project)).runs.length, 1);
    assert.equal((await getRun(project, held!.id))!.audit!.corrections.length, 1);
  } finally {
    lock.release();
  }
});

test("AUDIT-08, AUDIT-09: whatever is proposed, no rule, source or test is lost but by a listed removal", async () => {
  let seed = 7;
  const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  const labels = ["observed", "observed", "observed", "observed", "confirmed", "disputed"] as const;
  for (let round = 0; round < 25; round += 1) {
    const docs = DOCS.map((d) => ({ ...d, rules: d.rules.map((r) => ({ ...r, label: labels[random(labels.length)]! })) }));
    const { dir, project } = await imported(docs);
    const before = await rulesOf(project);
    const files = specs(dir);
    const addresses = [...before.keys()];
    const any = (): string => addresses[random(addresses.length)]!;
    const ids = [...DOCS.map((d) => d.id), "app.new"];
    const doc = (): string => ids[random(ids.length)]!;
    const proposals = Array.from({ length: 8 }, (): Correction => {
      const rules = [...new Set([any(), any(), any()])];
      switch (random(5)) {
        case 0: return { kind: "move", rule: any(), to: doc() };
        case 1: return { kind: "remove", rule: any(), category: "not-behavior" };
        case 2: return { kind: "combine", documents: [doc(), doc()], into: doc() };
        case 3: return { kind: "question", rules: rules.length > 1 ? rules : addresses.slice(0, 2), title: "Which?", question: "Which one?", today: "Both." };
        default: return { kind: "merge", rules: rules.length > 1 ? rules : addresses.slice(0, 2), survivor: rules[0]!, to: random(2) ? doc() : null, text: "They do the same.", examples: ["It is the same."], lost: [] };
      }
    });
    const report = await audit(project, proposals, { documents: [{ id: "app.new", kind: "behavior", title: "New", intent: "It is new." }] });
    const hint = `round ${round}: ${JSON.stringify(proposals)}\n${JSON.stringify(report.audit?.dropped)}`;
    assert.ok(report.ok, hint);
    const after = await rulesOf(project);
    const corrections = report.audit!.corrections;
    const removed = new Set(corrections.filter((c) => c.kind === "remove").map((c) => c.before[0]!.address));
    const to = new Map(corrections.flatMap((c) => c.moved.map((m) => [m.from, m.to] as const)));
    for (const [address, rule] of before) {
      const now = after.get(to.get(address) ?? address);
      if (removed.has(address)) {
        assert.equal(rule.label, "observed", hint);
        continue;
      }
      assert.ok(now, `${address} is lost, ${hint}`);
      if (rule.label !== "observed") assert.deepEqual(now, rule, hint);
      if (now.label !== "observed") continue;
      for (const s of rule.sources) assert.ok(now.sources.includes(s), `${address} lost ${s}, ${hint}`);
      for (const t of rule.tests) assert.ok(now.tests.includes(t), hint);
    }
    assert.equal(report.audit!.after.rules, after.size, hint);
    if (report.outcome === "corrected") {
      assert.equal((await undoAudit(project)).outcome, "undone", hint);
      assert.deepEqual(specs(dir), files, hint);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The domain model (ONT-01)

const MODEL_OF = (lines: readonly string[]): string => ["## Model", "```yaml", ...lines, "```"].join("\n");
const KEEPER: readonly Doc[] = [
  { id: "keeper.domain", kind: "domain", title: "Domain", paths: [], rules: [], after: MODEL_OF([
    "concepts:", "  trust-label:", "    kind: value", "    name: TrustLabel", "    aliases: [marker]",
    "  local-id:", "    kind: value", "    name: LocalId", "    invariants:", "      - keeper.format#DOC-01",
  ]) },
  { id: "keeper.format", title: "Format", paths: ["src/server/**", "src/assets/**"], rules: [
    { id: "DOC-03", label: "confirmed", text: "A LocalId that was used is never given again.", src: [["src/server/origin.js", 1]] },
    { id: "DOC-16", text: "A document has exactly one title.", src: [["src/server/origin.js", 2]] },
    { id: "MARK-01", text: "A marker says who decided on a rule.", src: [["src/assets/serve.js", 1]] },
    { id: "MARK-02", label: "confirmed", text: "A marker is never set by a tool.", src: [["src/assets/serve.js", 2]] },
  ], after: "## History\n- [DOC-01] {superseded DOC-16} A document has a title." },
  { id: "keeper.review", title: "Review", paths: ["src/live/**"], rules: [
    { id: "SHOW-01", text: "The review lists each rule with its marker.", src: [["src/live/socket.js", 1]] },
    { id: "SHOW-02", text: "A rule without a marker counts as confirmed.", src: [["src/live/socket.js", 2]] },
  ] },
];
const modelOf = async (project: Project, id: string) => (await loadSpecSet(project)).byId.get(id)![0]!.model!;

test("ONT-01: an audit gives observed rules the canonical name, links a rule under a concept without moving it, and moves a superseded pointer to the rule in force", async () => {
  const { dir, project } = await imported(KEEPER);
  const before = specs(dir);
  const was = await rulesOf(project);
  let sent: string[] = [];
  const model = { concepts: [{ slug: "local-id", kind: "value", invariants: ["keeper.format#DOC-03", "keeper.format#NOPE-01"] }, { slug: "ghost", kind: "entity", name: "Ghost", evidence: [{ path: "src/doors/open.js", lines: [1, 1], quote: "class Ghost" }] }], actors: [], transitions: [] };
  const report = await auditSpec(project, { env: env({ documents: [], corrections: [], model }) }, { approve: async ({ preview }) => {
    sent = preview.items.map((i) => i.path);
    return true;
  } });
  assert.equal(report.outcome, "corrected", JSON.stringify([report.reason, report.errors, report.audit]));
  // The Model went out with the specification, listed before anything was sent, in the one request an audit makes.
  assert.ok(sent.includes("specs/keeper/domain.md (the domain model)"));
  assert.equal(report.plan!.requests, 1);

  // Three observed rules said "marker". The confirmed one is a person's and stays as it is (AUDIT-08).
  const now = await rulesOf(project);
  assert.deepEqual(["keeper.format#MARK-01", "keeper.review#SHOW-01", "keeper.review#SHOW-02", "keeper.format#MARK-02"].map((a) => now.get(a)!.text), [
    "A TrustLabel says who decided on a rule.", "The review lists each rule with its TrustLabel.", "A rule without a TrustLabel counts as confirmed.", "A marker is never set by a tool.",
  ]);
  for (const address of ["keeper.format#MARK-01", "keeper.review#SHOW-01", "keeper.review#SHOW-02"]) {
    assert.deepEqual([now.get(address)!.label, now.get(address)!.entry!.digest, now.get(address)!.sources], ["observed", digestText(now.get(address)!.text), was.get(address)!.sources], address);
  }
  assert.deepEqual(now.get("keeper.format#MARK-02"), was.get("keeper.format#MARK-02"));
  assert.deepEqual(report.audit!.suggestions, [{ addresses: ["keeper.format#MARK-02"], suggestion: 'Say TrustLabel instead of "marker"', reason: "keeper.domain names the concept TrustLabel; the rule was left as it is, because it is confirmed" }]);

  // DOC-03 is linked under LocalId and is still keeper.format's, word for word; the pointer to DOC-01 names DOC-16 now.
  const localId = (await modelOf(project, "keeper.domain")).concepts.find((c) => c.slug === "local-id")!;
  assert.deepEqual(localId.invariants.map((v) => v.value), ["keeper.format#DOC-16", "keeper.format#DOC-03"]);
  assert.deepEqual(now.get("keeper.format#DOC-03"), was.get("keeper.format#DOC-03"));
  assert.deepEqual([...now.keys()].sort(), [...was.keys()].sort());
  assert.deepEqual((await modelOf(project, "keeper.domain")).concepts.map((c) => c.slug), ["trust-label", "local-id"]);
  assert.deepEqual(report.audit!.notes, [
    "keeper.domain: the invariants of LocalId pointed to keeper.format#DOC-01, which was superseded, and names keeper.format#DOC-16, the rule in force, now",
    "keeper.domain: keeper.format#DOC-03 is linked as an invariant of LocalId; the rule stays in keeper.format",
    "keeper.domain: concept local-id, pointer to keeper.format#NOPE-01 was not written: no rule in force has that address",
    "keeper.domain: concept ghost, citation of src/doors/open.js:1-1 was not written: src/doors/open.js is not among the code the material cites",
    "keeper.domain: concept ghost was not written: none of its citations and pointers holds",
    '3 observed rules say TrustLabel now where they said "marker", the name keeper.domain gives the concept: keeper.format#MARK-01, keeper.review#SHOW-01, keeper.review#SHOW-02',
  ]);
  assert.deepEqual(report.filesWritten.filter((f) => f.endsWith(".md")).sort(), ["specs/keeper/domain.md", "specs/keeper/format.md", "specs/keeper/review.md"]);
  assert.equal((await run(dir, "check")).code, 0);
  const record = (await getRun(project, report.runId!))!;
  assert.deepEqual([record.outcome, record.audit!.notes.length, record.audit!.undo], ["succeeded", 6, true]);

  // A second audit finds nothing left to do, and the first can be undone whole (AUDIT-10).
  const after = specs(dir);
  const undone = await undoAudit(project);
  assert.equal(undone.ok, true, JSON.stringify(undone));
  assert.deepEqual(specs(dir), before);
  const again = await auditSpec(project, { yes: true, dryRun: true, env: env({ documents: [], corrections: [], model }) });
  assert.equal(again.outcome, "dry-run");
  assert.deepEqual(specs(dir), before);
  assert.ok(again.diff.includes("+    invariants: [keeper.format#DOC-16, keeper.format#DOC-03]") && again.diff.includes("+- [SHOW-01] {observed} The review lists each rule with its TrustLabel."));
  assert.notDeepEqual(after, before);
});

test("ONT-01: the Model's pointers follow a rule an audit merges or removes, in the same group, and no rule goes into the domain document", async () => {
  const domain: Doc = { id: "app.domain", kind: "domain", title: "Domain", paths: [], rules: [], after: MODEL_OF([
    "concepts:", "  dev-server:", "    kind: entity", "    name: DevServer", "    invariants:", "      - app.live#LIVE-01", "      - app.png#PNG-01", "      - app.doors#DOOR-02",
    "  decoder:", "    kind: value", "    invariants:", "      - app.png#PNG-02",
  ]) };
  const { dir, project } = await imported([...DOCS, domain]);
  const before = specs(dir);
  const report = await audit(project, [MERGE, ...NO_PNG, { kind: "move", rule: "app.doors#DOOR-01", to: "app.domain" }]);
  assert.equal(report.outcome, "corrected", JSON.stringify([report.reason, report.errors, report.audit?.dropped]));
  const model = await modelOf(project, "app.domain");
  assert.deepEqual(model.concepts.map((c) => [c.slug, c.invariants.map((v) => v.value)]), [["dev-server", ["app.server#ORIGIN-01", "app.doors#DOOR-02"]], ["decoder", []]]);
  assert.deepEqual(report.audit!.dropped.map((d) => [d.kind, d.addresses, d.why]), [["move", ["app.doors#DOOR-01"], "app.domain holds the domain model and no rules: a rule stays in the document that owns it, and the model points to it"]]);
  assert.ok((await rulesOf(project)).has("app.doors#DOOR-01"));
  assert.equal((await run(dir, "check")).code, 0);
  assert.equal((await undoAudit(project)).ok, true);
  assert.deepEqual(specs(dir), before);
});
