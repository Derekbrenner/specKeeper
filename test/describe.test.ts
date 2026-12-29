/**
 * `speckeeper describe`: the documentation job. A scripted stand-in for
 * `claude` plays the agent, so no model is called and the real Claude Code is
 * never started: every call here passes the stand-in's environment, and
 * `describeProject` refuses to run under test without one. The stand-in talks
 * to the real MCP server the job configures for it and edits spec files as an
 * agent would.
 */
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli/main.ts";
import { resolveProject } from "../src/cli/project.ts";
import { DESCRIBE_MAX_TURNS, describeArguments, describeProject, describePrompt, reachOf } from "../src/describe/index.ts";
import { PLAYBOOK } from "../src/guide/index.ts";
import { getRun, listRuns, requestCancel } from "../src/runs/index.ts";
import { FakeAgent } from "./fake-agent.ts";
import type { AgentStep } from "./fake-agent.ts";
import { readText, repository, tree } from "./temp.ts";

const APP = ["const links = [];", "export function save(url) {", "  links.push({ url });", "}", "export const newest = () => [...links].reverse();", ""].join("\n");
const FILES = {
  "app.js": APP,
  "README.md": "# Reading list\n",
  ".env": "COLOR=blue\n",
  "private/notes.txt": "not for the model\n",
  "build/out.js": "ignored\n",
  ".gitignore": ".speckeeper/local/\nbuild/\n",
  ".speckeeper/project.toml": 'schema = 1\nid = "reading"\nexclude = ["private/**"]\n',
};
const cite = (start: number, end: number, quote: string) => ({ path: "app.js", start_line: start, end_line: end, quote });

const STEPS: AgentStep[] = [
  { call: "document_project" },
  { call: "write_document", args: { id: "app.product", kind: "product", title: "Purpose", paths: ["README.md"], intent: "Save links and find them again." } },
  { call: "write_document", args: { id: "app.links", kind: "behavior", title: "Links", paths: ["app.js"], intent: "Saving and listing." } },
  { call: "add_requirements", args: { document: "app.links", basis: "code", requirements: [{ prefix: "SAVE", text: "A link can be saved.", examples: ["Saving a link keeps it."], code: [cite(2, 4, "links.push({ url });")] }] } },
  // Prose and a rule typed straight into the file, and never adopted by the agent itself.
  { edit: "specs/app/product.md", find: "## Requirements\n", replace: "## Boundaries\n\nNo sync.\n\n## Requirements\n- [LOCAL] {observed} Links stay on the user's machine.\n" },
  { edit: "specs/app/product.md", find: "## Examples\n", replace: "## Examples\n- [LOCAL] No account is needed.\n" },
  { call: "record_decisions", args: { decisions: [{ title: "Storage", choice: "In memory.", why: "Not recorded.", depends_on: "Lost on restart.", change_in: "The top of app.js." }] } },
];

test("under test the real Claude Code is never started: a call without an environment of its own is refused", async () => {
  const dir = repository(FILES);
  await assert.rejects(describeProject(dir, { yes: true }), /the real Claude Code is never started under test/);
  let out = "";
  assert.equal(await main(["describe", "--yes"], { cwd: dir, stdout: (t) => (out += t), stderr: (t) => (out += t) }), 1);
  assert.match(out, /never started under test/);
});

test("a dry run says what the agent could read and how it would be started, and starts nothing", async () => {
  const dir = repository(FILES);
  const fake = new FakeAgent({ steps: STEPS });
  const before = tree(dir);
  const report = await describeProject(dir, { dryRun: true, env: fake.env });
  assert.deepEqual([report.ok, report.outcome, fake.calls.length], [true, "dry-run", 0]);
  assert.deepEqual(tree(dir), before);

  const reach = await reachOf(await resolveProject(dir));
  assert.deepEqual([reach.readable, reach.excluded, reach.ignored, reach.secretLooking], [[".gitignore", ".speckeeper/project.toml", "README.md", "app.js"], ["private/notes.txt"], ["build/"], [".env"]]);
  for (const rule of ["Read(./.git/**)", "Read(./**/.env)", "Read(./private/**)", "Read(./private/notes.txt)", "Read(./build/**)", "Edit(./.speckeeper/**)"]) assert.ok(reach.deny.includes(rule), rule);
  assert.match(report.statement, /What it reads is sent to the model as it is, without redaction/);
  assert.match(report.statement, /excluded in project\.toml \(1\): private\/notes\.txt/);
  assert.match(report.statement, /ignored by Git \(1\): build\//);
  assert.match(report.statement, /secret by name \(1\): \.env/);
  assert.match(report.statement, /Not enforced:\n {2}- Secrets inside files the agent may read are not replaced/);

  // The command line: its tools, its one server, no prompts, nothing of the person's configuration, no transcript.
  const args = [...report.invocation];
  const after = (flag: string): string => args[args.indexOf(flag) + 1]!;
  assert.equal(args[0], "claude");
  for (const flag of ["-p", "--strict-mcp-config", "--restricted", "--disable-slash-commands", "--no-session-persistence", "--verbose"]) assert.ok(args.includes(flag), flag);
  assert.deepEqual([after("--model"), after("--tools"), after("--permission-mode"), after("--permission-prompts"), after("--output-format"), after("--max-turns")], ["opus", "Read,Glob,Grep,Edit,Write", "dontAsk", "none", "stream-json", String(DESCRIBE_MAX_TURNS)]);
  assert.deepEqual(args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--settings")), ["Read", "Glob", "Grep", "Edit(./specs/**/*.md)", "Write(./specs/**/*.md)", "mcp__speckeeper"]);
  assert.deepEqual(JSON.parse(after("--settings")).permissions.deny, reach.deny);
  const server = JSON.parse(after("--mcp-config")).mcpServers;
  assert.deepEqual(Object.keys(server), ["speckeeper"]);
  assert.deepEqual(server.speckeeper.args.slice(1), ["mcp", "--project", (await resolveProject(dir)).projectRoot, "--only"]);
  assert.ok(!args.some((a) => /Bash|WebFetch|WebSearch|bypassPermissions/.test(a)));

  // The command, as a dry run: it starts nothing, so it needs no stand-in.
  let out = "";
  assert.equal(await main(["describe", "--dry-run"], { cwd: dir, stdout: (t) => (out += t), stderr: () => {} }), 0);
  assert.match(out, /It would be started as:\n {2}claude -p --output-format stream-json/);
  assert.ok(describePrompt("specs").startsWith(PLAYBOOK));
  assert.equal(describeArguments({ model: "opus", projectRoot: dir, specRoot: "docs/spec", deny: [], serverEnv: {} }).args.includes("Edit(./docs/spec/**/*.md)"), true);
});

test("nothing starts without approval, without a subscription login, or without Claude Code", async () => {
  const dir = repository(FILES);
  const before = tree(dir);
  const fake = new FakeAgent({ steps: STEPS });
  const unasked = await describeProject(dir, { env: fake.env });
  assert.deepEqual([unasked.outcome, unasked.ok], ["declined", false]);
  assert.match(unasked.message!, /--yes/);
  let shown = "";
  const declined = await describeProject(dir, { env: fake.env, approve: async (statement) => ((shown = statement), false) });
  assert.equal(declined.outcome, "declined");
  assert.match(shown, /What the agent can do:/);
  const other = new FakeAgent({ auth: { loggedIn: true, authMethod: "apiKey", apiProvider: "firstParty" }, steps: STEPS });
  const billed = await describeProject(dir, { env: other.env, yes: true });
  assert.equal(billed.outcome, "unavailable");
  assert.match(billed.message!, /bills an API account and not your Claude plan/);
  const none = await describeProject(dir, { env: { HOME: fake.dir, PATH: "/nonexistent" }, yes: true });
  assert.match(none.message!, /Claude Code is not installed/);
  assert.deepEqual([fake.calls.length, other.calls.length], [0, 0]);
  assert.deepEqual(tree(dir), before);
  assert.equal((await listRuns(await resolveProject(dir))).runs.length, 0);
});

test("the job runs the agent on the playbook, its writes go through the project's MCP server, its direct edits are adopted, and all of it is one recorded run", async () => {
  const dir = repository(FILES);
  const fake = new FakeAgent({ steps: STEPS }, { ANTHROPIC_API_KEY: "a-placeholder-that-is-never-passed-on" });
  const lines: string[] = [];
  const report = await describeProject(dir, { env: fake.env, yes: true, focus: "the tags", progress: (l) => lines.push(l) });
  assert.deepEqual(fake.results.map((r) => [r.call, r.isError]), [["document_project", false], ["write_document", false], ["write_document", false], ["add_requirements", false], ["record_decisions", false]], JSON.stringify(fake.results));
  assert.deepEqual([report.ok, report.outcome, report.message], [true, "done", null]);

  // How it was started.
  const [call] = fake.calls;
  assert.equal(fake.calls.length, 1);
  assert.equal(call!.cwd, realpathSync(dir));
  assert.ok(call!.stdin.startsWith(PLAYBOOK));
  assert.match(call!.stdin, /Document this project now.*You are working by yourself.*Edit and Write for Markdown under specs\/ only.*Pay particular attention to: the tags/s);
  assert.equal(call!.env["ANTHROPIC_API_KEY"], undefined);
  assert.equal(call!.env["CLAUDE_CODE_DISABLE_CLAUDE_MDS"], "1");
  assert.ok(!call!.argv.includes(call!.stdin), "the task is not on the command line");

  // What it left: the documents, the rule typed into the file with an ID and as the agent's, the decision.
  assert.deepEqual(report.documents.map((d) => [d.id, d.kind, d.rules]), [["app.decisions", "decision", 0], ["app.links", "behavior", 1], ["app.product", "product", 1]]);
  assert.deepEqual([report.decisions, report.openQuestions, report.checkErrors], [1, 0, 0]);
  assert.ok(readText(dir, "specs/app/product.md").includes("## Boundaries\n\nNo sync.\n\n## Requirements\n- [LOCAL-01] {observed} Links stay on the user's machine.\n"));
  assert.deepEqual(report.adopted!.rules.new, ["app.product#LOCAL-01"]);
  assert.deepEqual(report.adopted!.uncited, ["app.product#LOCAL-01"]);
  const typed = JSON.parse(readText(dir, ".speckeeper/evidence/app.product.json")).rules["LOCAL-01"];
  assert.deepEqual([typed.entered.via, typed.entered.tool, typed.entered.client], ["agent", "describe.adopt", "claude-code opus"]);
  assert.ok(report.advice.length > 0, "what the playbook still expects is passed on");

  // The run: model, usage as reported, turns, tool calls, the runs of its tool calls, and what was written.
  assert.deepEqual([report.turns, report.toolCalls, report.usage?.costUsd, report.account], [7, { document_project: 1, write_document: 2, add_requirements: 1, Edit: 2, record_decisions: 1 }, 1.25, "I wrote the documents."]);
  assert.deepEqual(lines.slice(0, 3), ["document_project", "write_document app.product", "write_document app.links"]);
  const project = await resolveProject(dir);
  const run = (await getRun(project, report.runId!))!;
  assert.deepEqual([run.command, run.outcome, run.provider, run.model, run.args], ["describe", "succeeded", "claude-code", "opus", ["--model=opus", "--focus=the tags"]]);
  assert.deepEqual([run.usage!.costUsd, run.usage!.costBasis, run.usage!.inputTokens, run.usage!.outputTokens], [1.25, "estimated", 100, 200]);
  assert.deepEqual([run.agent!.turns, run.agent!.toolCalls["write_document"], run.agent!.refused], [7, 2, []]);
  assert.deepEqual(run.documents.map((d) => [d.id, d.state]), [["app.decisions", "written"], ["app.links", "written"], ["app.product", "written"]]);
  const all = (await listRuns(project, { limit: 50 })).runs;
  const byTool = all.filter((r) => run.agent!.runs.includes(r.id)).map((r) => r.command).sort();
  assert.deepEqual(byTool, ["describe.adopt", "mcp.add_requirements", "mcp.record_decisions", "mcp.write_document", "mcp.write_document"]);
  assert.ok(all.every((r) => r.outcome === "succeeded" && r.process.lock === run.process.lock), "every write was made under the job's own lock");

  // The lock was released: a second job, with the same stand-in, may start.
  const again = await describeProject(dir, { env: fake.env, yes: true });
  assert.equal(again.outcome, "done");
  assert.equal(fake.calls.length, 2);
});

test("a folder that is not set up is set up first; an agent that cannot reach the server is stopped; a failure and a cancel keep what was written", async () => {
  // Not set up.
  const bare = repository({ "app.js": APP });
  const fake = new FakeAgent({ steps: STEPS.slice(0, 2) });
  const first = await describeProject(bare, { env: fake.env, yes: true });
  assert.deepEqual([first.outcome, existsSync(join(bare, ".speckeeper/project.toml")), first.documents.map((d) => d.id)], ["done", true, ["app.product"]]);
  assert.match(first.statement, /not set up for SpecKeeper yet/);

  // The server did not connect.
  const dir = repository(FILES);
  const lost = await describeProject(dir, { env: new FakeAgent({ noServer: true }).env, yes: true });
  assert.deepEqual([lost.ok, lost.outcome], [false, "failed"]);
  assert.match(lost.message!, /could not reach SpecKeeper's MCP server/);

  // Claude Code reports a failure after some work.
  const failing = await describeProject(dir, { env: new FakeAgent({ steps: STEPS.slice(0, 3), result: { subtype: "error_max_turns", is_error: true } }).env, yes: true });
  assert.deepEqual([failing.ok, failing.outcome, failing.documents.map((d) => d.id)], [false, "failed", ["app.links", "app.product"]]);
  assert.match(failing.message!, /used all 400 turns without finishing; what it had written by then is kept/);
  const project = await resolveProject(dir);
  assert.equal((await getRun(project, failing.runId!))!.outcome, "failed");

  // Cancelled from elsewhere, as the workspace does, while the agent waits.
  const waiting = new FakeAgent({ steps: [{ call: "write_document", args: { id: "app.architecture", kind: "architecture", title: "Parts" } }], hang: true });
  const pending = describeProject(dir, { env: waiting.env, yes: true });
  for (let i = 0; i < 100 && waiting.results.length === 0; i++) await new Promise((r) => setTimeout(r, 100));
  const running = (await listRuns(project, { limit: 50 })).runs.find((r) => r.command === "describe" && r.outcome === "running")!;
  assert.ok(running, "the job shows as running while the agent works");
  assert.equal(await requestCancel(project, running.id), "requested");
  const cancelled = await pending;
  assert.deepEqual([cancelled.ok, cancelled.outcome], [false, "cancelled"]);
  assert.ok(cancelled.documents.some((d) => d.id === "app.architecture"), "what was written before the cancel is kept");
  assert.equal((await getRun(project, cancelled.runId!))!.outcome, "cancelled");
});

test("--yes skips the question, not the statement: what the agent can read is printed before it starts, and --json keeps standard output as JSON", async () => {
  const dir = repository(FILES);
  const fake = new FakeAgent({ steps: STEPS.slice(0, 2) });
  let out = "";
  let err = "";
  const io = { cwd: dir, env: fake.env, stdout: (t: string) => (out += t), stderr: (t: string) => (err += t) };
  assert.equal(await main(["describe", "--yes"], io), 0, out + err);
  assert.equal(fake.calls.length, 1);
  assert.match(err, /What the agent can do:\n {2}Read {5}any file in this folder that is not withheld below: 4 files now/);
  assert.match(err, /secret by name \(1\): \.env/);
  assert.ok(err.indexOf("What the agent can do:") < err.indexOf("document_project"), "said before the agent's first step");
  assert.equal((err.match(/What the agent can do:/g) ?? []).length, 1);

  out = err = "";
  assert.equal(await main(["describe", "--yes", "--json"], io), 0, out + err);
  const parsed = JSON.parse(out);
  assert.equal(parsed.outcome, "done");
  assert.match(parsed.statement, /What the agent can do:/);
  assert.match(err, /What the agent can do:/);

  // Nothing is started, so nothing is announced: no Claude Code.
  out = err = "";
  assert.equal(await main(["describe", "--yes"], { ...io, env: { HOME: fake.dir, PATH: "/nonexistent" } }), 1);
  assert.doesNotMatch(err, /What the agent can do:/);
});

test("the model is --model, then [model] in project.toml, then opus", async () => {
  const plain = repository(FILES);
  assert.equal((await describeProject(plain, { dryRun: true })).model, "opus");
  const dir = repository({ ...FILES, ".speckeeper/project.toml": 'schema = 1\nid = "reading"\n\n[model]\nname = "sonnet"\n' });
  const set = await describeProject(dir, { dryRun: true });
  assert.equal(set.model, "sonnet");
  assert.equal(set.invocation[set.invocation.indexOf("--model") + 1], "sonnet");
  assert.match(set.statement, /with the model sonnet/);
  assert.equal((await describeProject(dir, { dryRun: true, model: "haiku" })).model, "haiku");

  let out = "";
  const io = { cwd: dir, stdout: (t: string) => (out += t), stderr: () => {} };
  assert.equal(await main(["describe", "--dry-run", "--json"], io), 0);
  assert.equal(JSON.parse(out).model, "sonnet");
  out = "";
  assert.equal(await main(["describe", "--dry-run", "--json", "--model", "opus"], io), 0);
  assert.equal(JSON.parse(out).model, "opus");

  // The job itself: started with, and recorded under, the project's model.
  const fake = new FakeAgent({ steps: STEPS.slice(0, 2) });
  const report = await describeProject(dir, { env: fake.env, yes: true });
  assert.equal(report.outcome, "done");
  assert.equal(fake.calls[0]!.argv[fake.calls[0]!.argv.indexOf("--model") + 1], "sonnet");
  const run = (await getRun(await resolveProject(dir), report.runId!))!;
  assert.deepEqual([run.model, run.args], ["sonnet", ["--model=sonnet"]]);
});

test("an agent that deletes {observed} in a file has confirmed nothing: its edits are not adopted, the job fails and names the rule", async () => {
  const dir = repository(FILES);
  const steps: AgentStep[] = [
    ...STEPS.slice(0, 4),
    { edit: "specs/app/links.md", find: "- [SAVE-01] {observed} A link can be saved.", replace: "- [SAVE-01] A link can be saved." },
    { call: "adopt_edits" },
  ];
  const fake = new FakeAgent({ steps });
  const report = await describeProject(dir, { env: fake.env, yes: true });
  // The agent was told so itself, by the tool.
  const told = JSON.parse(fake.results.at(-1)!.text);
  assert.deepEqual([told.ok, told.refused], [false, [{ address: "app.links#SAVE-01", from: "observed", to: "confirmed" }]]);
  // And so is the person.
  assert.deepEqual([report.ok, report.outcome, report.adopted!.refused.map((r) => r.address)], [false, "done", ["app.links#SAVE-01"]]);
  assert.match(report.message!, /direct edits were not adopted.*app\.links#SAVE-01.*speckeeper confirm app\.links#SAVE-01/s);
  const project = await resolveProject(dir);
  assert.equal((await getRun(project, report.runId!))!.outcome, "failed");
  assert.ok(readText(dir, "specs/app/links.md").includes("- [SAVE-01] A link can be saved."), "the file is left as the agent wrote it");
  // The person decides: their own adopt confirms it.
  let out = "";
  assert.equal(await main(["adopt"], { cwd: dir, stdout: (t) => (out += t), stderr: (t) => (out += t) }), 0, out);
  assert.match(out, /Rules confirmed by you, by deleting the marker in the file:\n {2}app\.links#SAVE-01\n/);
});
