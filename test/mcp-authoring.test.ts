/**
 * Documenting a project through `speckeeper mcp` alone: the playbook on every
 * surface, and a whole documentation pass on a small project in which no
 * spec or evidence file is touched except by tool calls. Over stdio, in
 * temporary directories; no model is called.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, test } from "node:test";
import { main } from "../src/cli/main.ts";
import { resolveProject } from "../src/cli/project.ts";
import { PLAYBOOK, PLAYBOOK_POINTER, PLAYBOOK_TOOL, WORKFLOWS, WORKFLOW_TOOL, playbookTask } from "../src/guide/index.ts";
import { describePrompt } from "../src/describe/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { commitAll, readText, repository } from "./temp.ts";

type Obj = Record<string, any>;

const started = new Set<ChildProcessWithoutNullStreams>();
afterEach(() => {
  for (const child of started) child.kill("SIGKILL");
  started.clear();
});

interface Client {
  request: (method: string, params?: Obj) => Promise<Obj>;
  call: (name: string, args?: Obj) => Promise<{ isError: boolean; data: Obj; text: string }>;
  init: Obj;
}

async function connect(dir: string, ...args: string[]): Promise<Client> {
  const child = spawn(process.execPath, [join(PROJECT_ROOT, "src/cli/main.ts"), "mcp", "--only", ...args], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] });
  started.add(child);
  const waiting = new Map<number, (m: Obj) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as Obj;
    waiting.get(message.id)?.(message);
  });
  let next = 1;
  const request = (method: string, params: Obj = {}): Promise<Obj> => {
    const id = next++;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`no answer to ${method} within 30 s`)), 30_000);
      waiting.set(id, (m) => (clearTimeout(timer), done(m)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  };
  const call = async (name: string, a: Obj = {}): Promise<{ isError: boolean; data: Obj; text: string }> => {
    const { result, error } = await request("tools/call", { name, arguments: a });
    assert.equal(error, undefined, JSON.stringify(error));
    return { isError: result.isError === true, data: result.structuredContent, text: result.content[0].text };
  };
  const init = (await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test-agent", version: "1" } })).result;
  return { request, call, init };
}

/** A tool call that must succeed. */
async function ok(client: Client, name: string, args: Obj = {}): Promise<Obj> {
  const result = await client.call(name, args);
  assert.equal(result.isError, false, `${name}: ${result.text}`);
  return result.data;
}

const APP = [
  "const MAX_TAG = 32;", // 1
  "const links = [];", // 2
  "", // 3
  "export function save(url, tags = []) {", // 4
  "  if (!/^https?:/.test(url)) throw new Error(`Not a web address: ${url}`);", // 5
  "  const entry = { url, tags: tags.map((t) => t.toLowerCase().slice(0, MAX_TAG)), savedAt: Date.now() };", // 6
  "  links.push(entry);", // 7
  "  return entry;", // 8
  "}", // 9
  "", // 10
  "export function byTag(tag) {", // 11
  "  return links.filter((l) => l.tags.includes(tag.toLowerCase()));", // 12
  "}", // 13
  "", // 14
  "export function newest() {", // 15
  "  return [...links].sort((a, b) => b.savedAt - a.savedAt);", // 16
  "}", // 17
  "",
].join("\n");

const README = "# Reading list\n\nSave links and find them again by tag. Nothing leaves your machine.\n\nRun it with `node app.js`.\n";

function project(): string {
  return repository({ "app.js": APP, "README.md": README, ".speckeeper/project.toml": 'schema = 1\nid = "reading"\n', ".gitignore": ".speckeeper/local/\n" });
}

const cite = (start: number, end: number, quote: string): Obj => ({ path: "app.js", start_line: start, end_line: end, quote });

test("the playbook is one text, served by the tool, the prompt, the command line and the headless job, and the tool list leads to it", async () => {
  const dir = project();
  const client = await connect(dir);

  // What an agent sees before it has called anything.
  assert.deepEqual(client.init.capabilities, { tools: {}, prompts: {} });
  assert.ok(client.init.instructions.startsWith(PLAYBOOK_POINTER));
  assert.match(client.init.instructions, /call document_project first/);
  const tools = (await client.request("tools/list")).result.tools as Obj[];
  assert.equal(tools[0]!.name, PLAYBOOK_TOOL);
  assert.match(tools[0]!.description, /^Start here when asked to document, describe or specify a project or application with SpecKeeper/);
  for (const name of ["list_documents", "get_document", "write_document", "add_requirements", "move_requirements", "remove_document", "list_decisions", "record_decisions", "load_world", "list_domain", "record_domain", "inspect_concept", "check_impact", "adopt_edits", "check_spec"]) {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, `${name} is offered`);
    assert.match(tool.description, /^Use it /, `${name} starts with when to use it`);
    assert.deepEqual([tool.inputSchema.type, tool.inputSchema.additionalProperties], ["object", false]);
    for (const [key, property] of Object.entries(tool.inputSchema.properties as Obj)) assert.ok(typeof property.description === "string" && property.description.length > 10, `${name}.${key} is described`);
  }
  assert.deepEqual(tools.find((t) => t.name === "add_requirements")!.inputSchema.required, ["document", "basis", "requirements"]);
  assert.equal(tools.find((t) => t.name === "remove_document")!.annotations.destructiveHint, true);

  // The tool.
  const guide = await ok(client, PLAYBOOK_TOOL);
  assert.equal(guide.playbook, PLAYBOOK);
  assert.deepEqual([guide.project.set_up, guide.project.documents, guide.project.decisions], [true, [], 0]);
  assert.match(guide.next, /no specification yet/);

  // The prompt.
  const prompts = (await client.request("prompts/list")).result.prompts as Obj[];
  assert.deepEqual(prompts.map((p) => p.name), [PLAYBOOK_TOOL]);
  const prompt = (await client.request("prompts/get", { name: PLAYBOOK_TOOL, arguments: { focus: "the tags" } })).result;
  assert.equal(prompt.messages[0].content.text, playbookTask("Pay particular attention to: the tags"));
  assert.ok(prompt.messages[0].content.text.startsWith(PLAYBOOK));
  assert.equal((await client.request("prompts/get", { name: "other" })).error.code, -32602);

  // The command line.
  let out = "";
  assert.equal(await main(["guide"], { cwd: dir, stdout: (t) => (out += t), stderr: () => {} }), 0);
  assert.equal(out, PLAYBOOK);

  // The headless job.
  assert.ok(describePrompt().startsWith(PLAYBOOK));

  // And the text says what it must.
  for (const needed of [/Never edit anything under `\.speckeeper\/`/, /adopt_edits/, /`product`/, /`behavior`/, /`architecture`/, /`implementation`/, /`decision`/, /rewritten in another language/, /refines/, /Open questions/, /Only a person confirms/, /README is a claim/, /check_spec/]) assert.match(PLAYBOOK, needed);
  // ONT-03: the domain model comes right after reading the code and before the feature documents, and rules are pointed to, not moved.
  for (const needed of [/`domain`/, /3\. Record the domain model with `record_domain`/, /Record it right after reading the code, then write every rule in its canonical names/, /stored state apart from derived properties, the actors, and the transitions/, /Rules stay in the feature documents that own them/, /point to them by address from a concept's `invariants` and a transition's `rules`, and never move a rule into `app\.domain`/, /Update the model whenever a change touches it/]) assert.match(PLAYBOOK, needed);
  assert.ok(PLAYBOOK.indexOf("3. Record the domain model") < PLAYBOOK.indexOf("4. Create each document"), "the model comes before the feature documents");
  // The same direction in the server's opening instructions and in the headless job, and none of them waits for a person.
  for (const told of [client.init.instructions, describePrompt()]) {
    assert.match(told, /Record the domain model .*record_domain.* right after reading the code/);
    assert.match(told, /point to (it|them) by address from (its )?invariants and transitions/);
  }
  assert.match(PLAYBOOK_POINTER, /keep each rule in the feature document that owns it/);
  assert.match(describePrompt(), /never move a rule into the domain document/);
  assert.doesNotMatch(tools.find((t) => t.name === "record_domain")!.description + tools.find((t) => t.name === "list_domain")!.description, /ask the user|confirm/i);
  assert.match(tools.find((t) => t.name === "record_domain")!.description, /wait for nobody's approval/);
  assert.match(tools.find((t) => t.name === "check_spec")!.description, /no-domain-document.*alias-in-rule.*unreachable-state.*superseded-model-rule.*domain-source-stale/);
  assert.match(tools.find((t) => t.name === "write_document")!.description, /domain \(the one document whose Model/);
  assert.ok(PLAYBOOK.split(/\s+/).length < 1700, "the playbook stays short enough to act on");

  // A folder that is not set up is told what to do, by the same tool.
  const bare = repository({ "a.js": "export const a = 1;\n" });
  const other = await connect(bare);
  const unset = await ok(other, PLAYBOOK_TOOL);
  assert.deepEqual([unset.playbook, unset.project.set_up], [PLAYBOOK, false]);
  assert.match(unset.next, /speckeeper init/);
  const refused = await other.call("write_document", { id: "app.product", kind: "product", title: "Purpose" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /^not-a-project: .*speckeeper init/);
});

test("a whole documentation pass through MCP calls alone ends with the expected documents and a clean check", async () => {
  const dir = project();
  const client = await connect(dir);
  await ok(client, PLAYBOOK_TOOL);

  // The domain model first, right after reading the code: what the rules will be about, with the code that shows it.
  const model = await ok(client, "record_domain", {
    document: "app.domain",
    concepts: [{ slug: "link", kind: "entity", identity: "Its web address and the moment it was saved.", sources: [cite(6, 6, "savedAt: Date.now()")] }],
    actors: [{ slug: "user" }],
    transitions: [{ slug: "save", concept: "link", actors: ["user"], sources: [cite(4, 9, "links.push(entry);")] }],
  });
  assert.deepEqual([model.document, model.path, model.document_created, model.results], ["app.domain", "specs/app/domain.md", true, [{ type: "concept", slug: "link", outcome: "added" }, { type: "actor", slug: "user", outcome: "added" }, { type: "transition", slug: "save", outcome: "added" }]]);

  // Documents, with their prose.
  const organized = "| Document | Question it answers | Needed for a rebuild |\n|---|---|---|\n| app.product | What is it for? | Yes |\n| app.links | How are links saved and found? | Yes |\n| app.architecture | What parts are there? | Yes |\n| app.implementation | What does today's version do exactly? | Only to match it |\n\nA rebuild is complete when every example in the first three documents holds.";
  const product = await ok(client, "write_document", {
    id: "app.product",
    kind: "product",
    title: "Purpose and scope",
    paths: ["README.md"],
    intent: "Reading list lets one person save web links and find them again by tag, on their own machine.",
    sections: [
      { heading: "Boundaries", body: "No accounts, no sharing, no sync." },
      { heading: "How this specification is organized", body: organized },
    ],
  });
  assert.deepEqual([product.created, product.path, product.changed], [true, "specs/app/product.md", ["Intent", "Boundaries", "How this specification is organized"]]);
  await ok(client, "write_document", { id: "app.links", kind: "behavior", title: "Saving and finding links", paths: ["app.js"], links: [{ rel: "depends_on", target: "app.product" }], intent: "A user saves links with tags and finds them by tag or by age." });
  await ok(client, "write_document", {
    id: "app.architecture",
    kind: "architecture",
    title: "Architecture",
    paths: ["app.js"],
    links: [{ rel: "depends_on", target: "app.product" }],
    intent: "One store of links with operations to add and to query.",
    sections: [{ heading: "Parts", body: "| Part | Responsible for |\n|---|---|\n| Store | Keeping links in the order saved |\n| Queries | Filtering and ordering without changing the store |" }],
  });
  await ok(client, "write_document", { id: "app.implementation", kind: "implementation", title: "Current implementation", paths: ["app.js"], links: [{ rel: "related_to", target: "app.links" }], intent: "Today's exact values. A rebuild may change them." });

  // The files are uncommitted and written by this server: the next write to one needs no flag.
  const again = await ok(client, "write_document", { id: "app.product", sections: [{ heading: "Boundaries", body: "No accounts, no sharing and no sync.\n\nIt is for one person on one machine." }] });
  assert.deepEqual([again.created, again.changed], [false, ["Boundaries"]]);
  const text = readText(dir, "specs/app/product.md");
  assert.ok(text.includes("## Intent\nReading list lets one person save web links"));
  assert.ok(text.includes("## Boundaries\n\nNo accounts, no sharing and no sync.\n\nIt is for one person on one machine.\n\n## How this specification is organized\n\n| Document |"));

  // Rules read from the code: observed, cited, and so implemented.
  const first = await ok(client, "add_requirements", {
    document: "app.product",
    basis: "code",
    requirements: [{ prefix: "LOCAL", text: "Saved links are kept on the user's own machine.", examples: ["A user with no account saves a link and finds it in the list."], code: [cite(2, 7, "links.push(entry);")] }],
  });
  assert.deepEqual([first.ok, first.written, first.label, first.status, first.results], [true, 1, "observed", "implemented", [{ index: 0, ok: true, address: "app.product#LOCAL-01" }]]);

  // One of three has a quote that is not in the file: the other two are written, and that one says what is wrong.
  const links = await client.call("add_requirements", {
    document: "app.links",
    basis: "code",
    requirements: [
      { prefix: "SAVE", text: "A link is saved with any number of tags.", examples: ["Saving a link with the tags rust and web keeps both."], code: [cite(4, 9, "links.push(entry);")] },
      { prefix: "SAVE", text: "Only web addresses can be saved.", examples: ["Saving ftp://example.org is refused with a reason."], code: [cite(5, 5, "if (!isWebAddress(url)) throw")] },
      { prefix: "TAG", text: "Choosing a tag lists only the links that carry it, whatever the case it is typed in.", examples: ["With rust on two of five links, choosing Rust lists those two."], code: [cite(11, 13, "l.tags.includes(tag.toLowerCase())")] },
    ],
  });
  assert.equal(links.isError, false);
  assert.deepEqual([links.data.ok, links.data.written, links.data.not_written], [false, 2, 1]);
  assert.match(links.data.summary, /^2 of 3 were written\. 1 was not/);
  assert.deepEqual(links.data.results.map((r: Obj) => [r.index, r.ok, r.address ?? null]), [[0, true, "app.links#SAVE-01"], [1, false, null], [2, true, "app.links#TAG-01"]]);
  assert.match(links.data.results[1].problems[0], /app\.js:5-5: the quote is not in app\.js/);
  const resent = await ok(client, "add_requirements", {
    document: "app.links",
    basis: "code",
    requirements: [
      { prefix: "SAVE", text: "Only web addresses can be saved.", examples: ["Saving ftp://example.org is refused with a reason."], code: [cite(5, 5, "throw new Error(`Not a web address: ${url}`)")] },
      { prefix: "ORDER", text: "Links can be listed newest first.", examples: ["After saving a and then b, the list shows b before a."], code: [cite(15, 17, "b.savedAt - a.savedAt")] },
      { prefix: "TAG", text: "A tag is stored in lower case and cut to 32 characters.", examples: ['"Rust Lang" is stored as "rust lang".'], code: [cite(6, 6, "t.toLowerCase().slice(0, MAX_TAG)"), cite(1, 1, "const MAX_TAG = 32;")] },
    ],
  });
  assert.deepEqual(resent.results.map((r: Obj) => r.address), ["app.links#SAVE-02", "app.links#ORDER-01", "app.links#TAG-02"]);

  // When nothing can be written, the call is an error and says so.
  const none = await client.call("add_requirements", { document: "app.links", basis: "code", requirements: [{ text: "A link is saved with any number of tags.", examples: ["x"], code: [cite(4, 9, "links.push(entry);")] }, { text: "Links are sorted.", examples: ["y"] }] });
  assert.equal(none.isError, true);
  assert.deepEqual([none.data.error.written, none.data.error.results.map((r: Obj) => r.ok)], [false, [false, false]]);
  assert.match(none.data.error.results[0].problems[0], /already has this rule, in the same words, as app\.links#SAVE-01/);
  assert.match(none.data.error.results[1].problems[0], /basis is code, so cite the code/);

  await ok(client, "add_requirements", {
    document: "app.architecture",
    basis: "code",
    requirements: [{ prefix: "QUERY", text: "Listing and filtering never change what is stored.", examples: ["Listing newest first leaves the stored order as it was."], code: [cite(16, 16, "[...links].sort")] }],
  });

  // TAG-02 is an exact value: it belongs in the implementation document, with everything that is its own.
  const before = (await ok(client, "get_requirement", { address: "app.links#TAG-02" })).requirement;
  const moved = await ok(client, "move_requirements", { addresses: ["app.links#TAG-02"], to: "app.implementation" });
  assert.deepEqual(moved.moved, [{ from: "app.links#TAG-02", to: "app.implementation#TAG-02" }]);
  const after = (await ok(client, "get_requirement", { address: "app.implementation#TAG-02" })).requirement;
  assert.deepEqual([after.label, after.status, after.origin, after.text, after.examples, after.code, after.entered], ["observed", "implemented", "agent", before.text, before.examples, before.code, before.entered]);
  // The old address leads to the only rule in force with that ID, and the answer says so (ADDR-02).
  const old = await ok(client, "get_requirement", { address: "app.links#TAG-02" });
  assert.deepEqual([old.requirement.address, /app\.implementation#TAG-02, .* was taken$/.test(old.taken)], ["app.implementation#TAG-02", true]);
  assert.ok(!readText(dir, "specs/app/links.md").includes("TAG-02"));
  const refusedMove = await client.call("move_requirements", { addresses: ["app.links#TAG-01", "app.links#NOPE-01"], to: "app.implementation" });
  assert.equal(refusedMove.isError, true);
  assert.match(refusedMove.text, /nothing was moved: app\.links#NOPE-01: the document has no such rule/);
  assert.ok(readText(dir, "specs/app/links.md").includes("[TAG-01]"), "all or nothing");

  // An exact rule that restates a general one names it.
  const exact = await ok(client, "add_requirements", {
    document: "app.implementation",
    basis: "code",
    requirements: [{ prefix: "SAVE", refines: "app.links#SAVE-02", text: "An address that does not start with http: or https: is refused with the message \"Not a web address\" and the address.", examples: ["Saving ftp://example.org fails with \"Not a web address: ftp://example.org\"."], code: [cite(5, 5, "/^https?:/.test(url)")] }],
  });
  assert.equal(exact.results[0].address, "app.implementation#SAVE-03"); // above every SAVE of the project (ADDR-04)
  const implementation = (await ok(client, "get_document", { id: "app.implementation" })).document;
  assert.deepEqual(implementation.requirements.map((r: Obj) => [r.address, r.refines ?? null]), [["app.implementation#TAG-02", null], ["app.implementation#SAVE-03", ["app.links#SAVE-02"]]]);
  const general = (await ok(client, "get_document", { id: "app.links" })).document.requirements.find((r: Obj) => r.address === "app.links#SAVE-02");
  assert.deepEqual(general.refined_by, ["app.implementation#SAVE-03"]);

  // Something the user asked for that is not built: a decision, and unimplemented.
  const wanted = await ok(client, "add_requirements", { document: "app.links", basis: "request", note: "asked for in chat", requirements: [{ prefix: "DELETE", text: "A saved link can be deleted.", examples: ["After deleting a link it is no longer listed."] }] });
  assert.deepEqual([wanted.label, wanted.status], ["confirmed", "unimplemented"]);

  // The rules have addresses now: the model points to them where they live, and none moves into app.domain.
  const wired = await ok(client, "record_domain", { concepts: [{ slug: "link", invariants: ["app.product#LOCAL-01"] }], transitions: [{ slug: "save", rules: ["app.links#SAVE-01", "app.links#SAVE-02"] }] });
  assert.deepEqual(wired.results.map((r: Obj) => r.outcome), ["updated", "updated"]);
  const pointed = await ok(client, "list_domain", { detail: ["rules"] });
  assert.deepEqual(pointed.invariants.map((r: Obj) => [r.address, r.state, r.path, r.referenced_by]), [
    ["app.product#LOCAL-01", "in-force", "specs/app/product.md", ["concept link"]],
    ["app.links#SAVE-01", "in-force", "specs/app/links.md", ["transition save"]],
    ["app.links#SAVE-02", "in-force", "specs/app/links.md", ["transition save"]],
  ]);
  assert.deepEqual((await ok(client, "get_document", { id: "app.domain" })).document.requirements, [], "the domain document holds no rule");

  // The check says what the playbook still expects.
  const early = await ok(client, "check_spec");
  assert.equal(early.ok, true);
  assert.deepEqual(early.advice.map((a: Obj) => a.code), ["no-decisions"]);

  // Decisions and open questions: one entry each, in one place.
  const recorded = await ok(client, "record_decisions", {
    decisions: [
      { title: "Storage", choice: "Links are held in memory only.", why: "Not recorded.", depends_on: "Everything saved is lost on restart.", change_in: "The store at the top of app.js.", rules: ["app.product#LOCAL-01"] },
      { title: "Setup and run", choice: "Node.js, started with `node app.js`; nothing to install.", why: "Stated in the README.", depends_on: "No build step.", change_in: "README.md.", detail: "```sh\n# start\n## no build\nnode app.js\n```" },
    ],
    questions: [{ title: "Duplicate links", question: "Should saving an address that is already saved be refused?", today: "A second entry is created.", rules: ["app.links#SAVE-01"] }],
  });
  assert.deepEqual([recorded.document, recorded.path, recorded.document_created, recorded.results.map((r: Obj) => r.outcome)], ["app.decisions", "specs/app/decisions.md", true, ["added", "added", "added"]]);
  const updated = await ok(client, "record_decisions", { decisions: [{ title: "storage", why: "Not recorded; the README promises nothing about restarts." }] });
  assert.deepEqual(updated.results, [{ kind: "decision", title: "storage", outcome: "updated" }]);
  const refusedEntry = await client.call("record_decisions", { decisions: [{ title: "Engine", choice: "x" }], questions: [{ title: "Late", question: "q", today: "t", rules: ["app.links#GONE-09"] }] });
  assert.equal(refusedEntry.isError, true);
  assert.match(refusedEntry.text, /Engine: a decision needs why, depends_on, change_in/);
  assert.match(refusedEntry.text, /Late: no rule in force has the address app\.links#GONE-09/);
  const record = await ok(client, "list_decisions");
  assert.deepEqual(record.decisions.map((d: Obj) => [d.title, d.why, d.detail ?? null, d.rules ?? null]), [
    ["Storage", "Not recorded; the README promises nothing about restarts.", null, ["app.product#LOCAL-01"]],
    ["Setup and run", "Stated in the README.", "```sh\n# start\n## no build\nnode app.js\n```", null],
  ]);
  assert.deepEqual(record.open_questions, [{ title: "Duplicate links", question: "Should saving an address that is already saved be refused?", today: "A second entry is created.", rules: ["app.links#SAVE-01"] }]);
  assert.ok(readText(dir, "specs/app/decisions.md").includes("## Decisions\n\n### Storage\n\n- **Choice today:** Links are held in memory only.\n- **Why:** Not recorded; the README promises nothing about restarts.\n"));
  // The shape of those sections is the tool's; prose is written elsewhere.
  const shaped = await client.call("write_document", { id: "app.decisions", sections: [{ heading: "Decisions", body: "free text" }] });
  assert.match(shaped.text, /^refused: .*record_decisions/);

  // A document that is no longer wanted: emptied, then removed.
  await ok(client, "add_requirements", { document: "app.scratch", title: "Scratch", basis: "code", requirements: [{ id: "ORDER-01", text: "The newest link is first.", examples: ["b before a."], code: [cite(16, 16, "b.savedAt - a.savedAt")] }] });
  const full = await client.call("remove_document", { id: "app.scratch" });
  assert.match(full.text, /^refused: .*still has 1 rule in force; move or retire it first/);
  const taken = await ok(client, "move_requirements", { addresses: ["app.scratch#ORDER-01"], to: "app.links" });
  assert.deepEqual(taken.moved, [{ from: "app.scratch#ORDER-01", to: "app.links#ORDER-02" }], "the target has used ORDER-01, so the next free ID is given");
  assert.deepEqual(await ok(client, "remove_document", { id: "app.scratch" }), { ok: true, removed: "app.scratch", path: "specs/app/scratch.md", in_project: (await ok(client, "check_spec")).in_project });
  // The document and the evidence of its rules are gone; the ID it used stays spent, should it be written again (DOC-03).
  assert.equal(existsSync(join(dir, "specs/app/scratch.md")), false);
  assert.deepEqual(JSON.parse(readText(dir, ".speckeeper/evidence/app.scratch.json")), { schema: 1, document: "app.scratch", rules: {}, spent: ["ORDER-01"] });
  const linked = await client.call("remove_document", { id: "app.product" });
  assert.match(linked.text, /^refused: .*link to app\.product/);

  // What is refused about prose: rule sections, and headings that would start another section.
  for (const [section, pattern] of [
    [{ heading: "Requirements", body: "- [X-01] smuggled" }, /Requirements, Examples and History hold rules/],
    [{ heading: "Flow", body: "one\n\n## Examples\n\n- [X-01] smuggled" }, /must not hold a level 1 or 2 heading/],
  ] as const) {
    const snapshot = readText(dir, "specs/app/architecture.md");
    const refused = await client.call("write_document", { id: "app.architecture", sections: [{ heading: "Kept out too", body: "all or nothing" }, section] });
    assert.equal(refused.isError, true);
    assert.match(refused.text, pattern);
    assert.equal(readText(dir, "specs/app/architecture.md"), snapshot, "all or nothing");
  }

  // A person's uncommitted edit is still left alone, unless the call says otherwise.
  appendFileSync(join(dir, "specs/app/links.md"), "\nA note typed by hand.\n");
  const dirty = await client.call("write_document", { id: "app.links", sections: [{ heading: "Notes", body: "From the agent." }] });
  assert.equal(dirty.isError, true);
  assert.match(dirty.text, /^uncommitted-changes: .*allow_dirty: true/);
  const allowed = await ok(client, "write_document", { id: "app.links", title: "Links", sections: [{ heading: "Notes", body: "From the agent." }], allow_dirty: true });
  assert.deepEqual(allowed.changed, ["front matter", "Notes"]);
  const linksText = readText(dir, "specs/app/links.md");
  assert.ok(linksText.includes('title: "Links"\n') && linksText.includes("\nA note typed by hand.\n\n## Notes\n\nFrom the agent.\n"), linksText);
  await ok(client, "write_document", { id: "app.links", sections: [{ heading: "Notes", body: null }] });
  assert.ok(readText(dir, "specs/app/links.md").endsWith("\nA note typed by hand.\n\n"));

  // The result: the expected documents, a clean check, every rule read from code observed and implemented.
  const documents = (await ok(client, "list_documents")).documents as Obj[];
  assert.deepEqual(documents.map((d) => [d.id, d.kind, d.rules.observed, d.rules.confirmed]), [
    ["app.architecture", "architecture", 1, 0],
    ["app.decisions", "decision", 0, 0],
    ["app.domain", "domain", 0, 0],
    ["app.implementation", "implementation", 2, 0],
    ["app.links", "behavior", 5, 1],
    ["app.product", "product", 1, 0],
  ]);
  const final = await ok(client, "check_spec");
  assert.deepEqual([final.ok, final.counts.errors, final.advice, final.counts.decisions, final.counts.open_questions], [true, 0, [], 2, 1]);
  let out = "";
  assert.equal(await main(["check"], { cwd: dir, stdout: (t) => (out += t), stderr: () => {} }), 0, out);
  assert.match(out, /OK: 6 documents under specs\/, 0 errors/);
  const all = (await ok(client, "list_requirements", { status: ["any"] })).requirements as Obj[];
  assert.deepEqual(all.filter((r) => r.label === "observed").map((r) => [r.status, r.origin]).filter(([s, o]) => s !== "implemented" || o !== "agent"), []);
  assert.deepEqual(all.filter((r) => r.label === "confirmed").map((r) => [r.address, r.status, r.origin]), [["app.links#DELETE-01", "unimplemented", "agent"]]);

  // Every write was a run of its tool, by the client that made it; the move recorded both addresses.
  const { runs } = await listRuns(await resolveProject(dir), { limit: 100 });
  assert.ok(runs.length >= 15);
  assert.deepEqual([...new Set(runs.map((r) => r.command))].sort(), ["mcp.add_requirements", "mcp.move_requirements", "mcp.record_decisions", "mcp.record_domain", "mcp.remove_document", "mcp.write_document"]);
  // The two refusals that got as far as a write are on record too: the file a person had edited, and the document others link to.
  assert.deepEqual(runs.filter((r) => r.outcome !== "succeeded").map((r) => [r.command, r.outcome]).sort(), [["mcp.remove_document", "failed"], ["mcp.write_document", "failed"]]);
  const move = runs.find((r) => r.command === "mcp.move_requirements" && r.touched.some((t) => t.other === "app.links#TAG-02"))!;
  assert.deepEqual(move.touched.filter((t) => t.change === "moved"), [{ address: "app.implementation#TAG-02", change: "moved", other: "app.links#TAG-02" }]);
  const evidence = JSON.parse(readText(dir, ".speckeeper/evidence/app.links.json"));
  assert.deepEqual([evidence.rules["SAVE-01"].origin, evidence.rules["SAVE-01"].entered.via, evidence.rules["SAVE-01"].entered.tool, evidence.rules["SAVE-01"].entered.client], ["document", "agent", "mcp.add_requirements", "test-agent 1"]);

  // Committed, a later write is to a clean file again.
  commitAll(dir);
  await ok(client, "write_document", { id: "app.links", sections: [{ heading: "Notes", body: "Committed since." }] });
});

test("speckeeper move does what move_requirements does, and says where the rules went", async () => {
  const dir = project();
  const client = await connect(dir);
  await ok(client, "add_requirements", { document: "app.links", title: "Links", basis: "code", requirements: [{ prefix: "TAG", text: "A tag is stored in lower case.", examples: ["Rust is stored as rust."], code: [cite(6, 6, "t.toLowerCase()")] }] });
  await ok(client, "write_document", { id: "app.implementation", kind: "implementation", title: "Implementation" });
  let out = "";
  const io = { cwd: dir, stdout: (t: string) => (out += t), stderr: (t: string) => (out += t) };
  assert.equal(await main(["move", "app.links#TAG-01", "--to", "app.implementation", "--dry-run"], io), 0, out);
  assert.match(out, /app\.links#TAG-01 -> app\.implementation#TAG-01/);
  assert.ok(readText(dir, "specs/app/links.md").includes("[TAG-01]"), "a dry run writes nothing");
  out = "";
  assert.equal(await main(["move", "app.links#TAG-01", "--to", "app.implementation", "--json"], io), 0, out);
  const report = JSON.parse(out);
  assert.deepEqual([report.ok, report.moved], [true, [{ from: "app.links#TAG-01", to: "app.implementation#TAG-01" }]]);
  assert.ok(readText(dir, "specs/app/implementation.md").includes("- [TAG-01] {observed} A tag is stored in lower case."));
  out = "";
  assert.equal(await main(["move", "app.links#TAG-01", "--to", "app.implementation"], io), 1);
  assert.match(out, /nothing was moved/);
});

test("an agent edits spec files with its own file tools, then adopt_edits reconciles them and later tool calls go on", async () => {
  const dir = project();
  const client = await connect(dir);
  await ok(client, "write_document", { id: "app.links", kind: "behavior", title: "Links", paths: ["app.js"], intent: "Saving and finding." });
  await ok(client, "write_document", { id: "app.implementation", kind: "implementation", title: "Implementation", paths: ["app.js"] });
  await ok(client, "add_requirements", { document: "app.links", basis: "code", requirements: [{ prefix: "TAG", text: "A tag is stored in lower case and cut to 32 characters.", examples: ['"Rust Lang" is stored as "rust lang".'], code: [cite(6, 6, "t.toLowerCase().slice(0, MAX_TAG)")] }] });
  assert.deepEqual((await ok(client, "adopt_edits")).clean, true);

  // With Edit and Write: prose, a rule with a bare tag, and the exact rule cut and pasted to where it belongs.
  const rule = "- [TAG-01] {observed} A tag is stored in lower case and cut to 32 characters.\n";
  const example = '- [TAG-01] "Rust Lang" is stored as "rust lang".\n';
  const links = readText(dir, "specs/app/links.md");
  writeFileSync(join(dir, "specs/app/links.md"), links.replace(rule, "- [SAVE] {observed} A link is saved with any number of tags.\n").replace(example, "- [SAVE] Two tags are both kept.\n") + "\n## Flow\n\nSave, then find.\n");
  writeFileSync(join(dir, "specs/app/implementation.md"), readText(dir, "specs/app/implementation.md").replace("## Requirements\n", `## Requirements\n${rule}`).replace("## Examples\n", `## Examples\n${example}`));

  const adopted = await ok(client, "adopt_edits");
  assert.deepEqual([adopted.ok, adopted.clean, adopted.documents.edited, adopted.rules.new, adopted.rules.moved, adopted.unreconciled, adopted.uncited], [
    true,
    false,
    ["app.implementation", "app.links"],
    ["app.links#SAVE-01"],
    [{ from: "app.links#TAG-01", to: "app.implementation#TAG-01" }],
    [],
    ["app.links#SAVE-01"],
  ]);
  const moved = (await ok(client, "get_requirement", { address: "app.implementation#TAG-01" })).requirement;
  assert.deepEqual([moved.status, moved.origin, moved.code.length], ["implemented", "agent", 1]);
  // The typed rule is cited with the tool for that, and the files need no allow_dirty afterwards.
  const cited = await ok(client, "mark_implemented", { address: "app.links#SAVE-01", code: [cite(4, 9, "links.push(entry);")] });
  assert.equal(cited.status, "implemented");
  await ok(client, "write_document", { id: "app.links", sections: [{ heading: "Flow", body: "Save, then find by tag." }] });
  assert.deepEqual([(await ok(client, "adopt_edits")).clean, (await ok(client, "check_spec")).counts.errors], [true, 0]);
  const { runs } = await listRuns(await resolveProject(dir), { limit: 50 });
  assert.equal(runs.filter((r) => r.command === "mcp.adopt_edits").length, 1, "one run for the whole reconciliation, none when there was nothing to do");
});

test("SKILL-02: an agent and the command line get the planning and building skills word for word, in a project that has no skill files", async () => {
  // Not even set up: nothing about the text depends on the project.
  const dir = repository({ "a.js": "export const a = 1;\n" });
  const client = await connect(dir);
  assert.match(client.init.instructions, /spec-plan or spec-build; when your session does not have it, call get_workflow/);
  const print = async (...args: string[]): Promise<{ code: number; out: string }> => {
    let out = "";
    const code = await main(["guide", ...args], { cwd: dir, stdout: (t) => (out += t), stderr: () => {} });
    return { code, out };
  };
  for (const workflow of WORKFLOWS) {
    const skill = readFileSync(new URL(`../.claude/skills/spec-${workflow}/SKILL.md`, import.meta.url), "utf8");
    assert.match(skill, new RegExp(`^---\\nname: spec-${workflow}\\n`));
    const told = await ok(client, WORKFLOW_TOOL, { workflow });
    assert.deepEqual([told.text, told.skill], [skill, `spec-${workflow}`]);
    assert.deepEqual(await print(workflow), { code: 0, out: skill });
    assert.equal(JSON.parse((await print(workflow, "--json")).out).text, skill);
  }
  assert.equal((await client.call(WORKFLOW_TOOL, { workflow: "deploy" })).isError, true);
  assert.notEqual((await print("deploy")).code, 0);
  assert.deepEqual(readdirSync(dir).sort(), [".git", "a.js"]);
});

test("BATCH-05, PROSE-04: add_requirements and speckeeper add put a rule into a named sub-section or create it with its description, write_document changes a description and leaves the rules, and get_document lists the sub-sections", async () => {
  const fixture = (name: string): string => readFileSync(join(PROJECT_ROOT, "test/data/subsections", name), "utf8");
  const dir = repository({ ".speckeeper/project.toml": 'schema = 1\nid = "game"\n', ".gitignore": ".speckeeper/local/\n", "specs/combat/bombs.md": fixture("bombs.md") });
  const path = "specs/combat/bombs.md";
  const client = await connect(dir);
  const SHAPES = "Every shape starts at the bomb's tile and stops at the first wall. No shape reaches\nfurther than the bomb's range.";

  // Reading: each rule names its sub-section, and each sub-section comes with its description and the IDs of its rules.
  const before = (await ok(client, "get_document", { id: "combat.bombs" })).document;
  assert.deepEqual(before.subsections, [
    { name: "Blast shapes", description: SHAPES, rules: ["SHAPE-01", "SHAPE-02", "SHAPE-03", "SHAPE-04", "SHAPE-05"] },
    { name: "Fuses", description: "A fuse decides when a bomb goes off. <!-- kept: no blank line around this prose -->", rules: ["FUSE-01"] },
  ]);
  assert.deepEqual(before.requirements.map((r: Obj) => [r.address, r.subsection]), [
    ["combat.bombs#BOMB-01", undefined],
    ...["SHAPE-01", "SHAPE-02", "SHAPE-03", "SHAPE-04", "SHAPE-05"].map((id) => [`combat.bombs#${id}`, "Blast shapes"]),
    ["combat.bombs#FUSE-01", "Fuses"],
  ]);

  // A sub-section the document does not have: the heading, the given sentence and the rule at the end of Requirements.
  const created = await ok(client, "add_requirements", {
    document: "combat.bombs",
    basis: "request",
    requirements: [{ prefix: "CHAIN", subsection: "Chain reactions", description: "A blast that reaches another bomb sets it off.", text: "A bomb hit by a blast explodes on the next tick.", examples: ["Two bombs side by side explode one tick apart."] }],
  });
  assert.deepEqual(created.results, [{ index: 0, ok: true, address: "combat.bombs#CHAIN-01" }]);
  assert.equal(readText(dir, path), fixture("added-created.md"));

  // One that exists, whatever the case: the rule goes to its end, and the description given is not used.
  const named = await ok(client, "add_requirements", {
    document: "combat.bombs",
    basis: "request",
    requirements: [
      { id: "SHAPE-06", subsection: "blast shapes", description: "Not used: the sub-section exists.", text: "A plus blast skips the bomb's own tile.", examples: ["A crate under a plus bomb survives."] },
      { prefix: "FUSE", description: "A description without a sub-section.", text: "A long fuse doubles the delay.", examples: ["A long-fuse bomb placed at 0:10 explodes at 0:16."] },
    ],
  });
  assert.deepEqual([named.written, named.results[0].address, named.results[1].ok], [1, "combat.bombs#SHAPE-06", false]);
  assert.match(named.results[1].problems[0], /description: a description belongs to a sub-section/);
  const withShape = fixture("added-created.md")
    .replace("along the four diagonals.\n", "along the four diagonals.\n- [SHAPE-06] A plus blast skips the bomb's own tile.\n")
    .replace("explode one tick apart.\n", "explode one tick apart.\n- [SHAPE-06] A crate under a plus bomb survives.\n");
  assert.equal(readText(dir, path), withShape);

  // The command line does the same: into a sub-section that exists, and into a new one with its description.
  let out = "";
  const io = { cwd: dir, stdout: (t: string) => (out += t), stderr: (t: string) => (out += t) };
  assert.equal(await main(["add", "combat.bombs", "--prefix", "FUSE", "--text", "A short fuse cannot be relit.", "--example", "Lighting a short fuse twice changes nothing.", "--subsection", "Fuses", "--description", "Not used either.", "--json"], io), 0, out);
  const added = JSON.parse(out);
  assert.deepEqual([added.command, added.ok, added.address, added.label, added.status, added.message], ["add", true, "combat.bombs#FUSE-02", "confirmed", "unimplemented", null]);
  out = "";
  assert.equal(await main(["add", "combat.bombs", "--prefix", "TIMER", "--text", "A remote bomb waits for its trigger.", "--example", "A remote bomb placed at 0:10 is still there at 0:30.", "--subsection", "Timers", "--description", "Bombs without a fuse."], io), 0, out);
  assert.match(out, /Added combat\.bombs#TIMER-01 as a confirmed rule, not implemented yet\./);
  const byHand = withShape
    .replace("halves the delay.\n", "halves the delay.\n- [FUSE-02] A short fuse cannot be relit.\n")
    .replace("explodes on the next tick.\n", "explodes on the next tick.\n\n### Timers\n\nBombs without a fuse.\n\n- [TIMER-01] A remote bomb waits for its trigger.\n")
    .replace("- [SHAPE-06] A crate under a plus bomb survives.\n", "- [SHAPE-06] A crate under a plus bomb survives.\n- [FUSE-02] Lighting a short fuse twice changes nothing.\n- [TIMER-01] A remote bomb placed at 0:10 is still there at 0:30.\n");
  assert.equal(readText(dir, path), byHand);
  out = "";
  assert.notEqual(await main(["add", "combat.bombs", "--text", "Another rule.", "--example", "An example.", "--description", "For nothing."], io), 0);
  assert.match(out, /--description describes a sub-section that is created; name it with --subsection/);
  out = "";
  assert.equal(await main(["add", "combat.bombs", "--text", "A short fuse cannot be relit.", "--example", "Again.", "--subsection", "Fuses"], io), 1);
  assert.match(out, /Not added: combat\.bombs already has this rule, in the same words, as combat\.bombs#FUSE-02/);
  assert.equal(readText(dir, path), byHand);

  // write_document rewrites the two sentences under the heading and leaves every rule, and every other byte, as it was.
  const described = await ok(client, "write_document", { id: "combat.bombs", subsections: [{ name: "Blast shapes", description: "A shape starts at the bomb's tile. It stops at the first wall." }] });
  assert.deepEqual([described.created, described.changed], [false, ["Blast shapes"]]);
  const rewritten = byHand.replace(SHAPES, "A shape starts at the bomb's tile. It stops at the first wall.");
  assert.equal(readText(dir, path), rewritten);
  // An empty description takes the prose out; the heading and the rule stay.
  await ok(client, "write_document", { id: "combat.bombs", subsections: [{ name: "timers", description: "" }] });
  const emptied = rewritten.replace("### Timers\n\nBombs without a fuse.\n\n", "### Timers\n\n");
  assert.equal(readText(dir, path), emptied);

  // Refused, with nothing written: a sub-section the document does not have, one named twice, and prose that would read as a rule.
  const unknown = await client.call("write_document", { id: "combat.bombs", intent: "Other words.", subsections: [{ name: "Walls", description: "What stops a blast." }] });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /no sub-section "Walls" under Requirements/);
  const twice = await client.call("write_document", { id: "combat.bombs", subsections: [{ name: "Fuses", description: "One." }, { name: "fuses", description: "Two." }] });
  assert.match(twice.text, /the sub-section "fuses" is given twice/);
  const asRule = await client.call("write_document", { id: "combat.bombs", subsections: [{ name: "Fuses", description: "- [FUSE-09] A rule in disguise." }] });
  assert.equal(asRule.isError, true);
  const fresh = await client.call("write_document", { id: "combat.walls", title: "Walls", subsections: [{ name: "Kinds", description: "What walls there are." }] });
  assert.match(fresh.text, /no document has the ID combat\.walls, so it has no sub-section to describe/);
  assert.equal(readText(dir, path), emptied);
  assert.equal(existsSync(join(dir, "specs/combat/walls.md")), false);

  // And reading it again shows what was written.
  const after = (await ok(client, "get_document", { id: "combat.bombs" })).document;
  assert.deepEqual(after.subsections, [
    { name: "Blast shapes", description: "A shape starts at the bomb's tile. It stops at the first wall.", rules: ["SHAPE-01", "SHAPE-02", "SHAPE-03", "SHAPE-04", "SHAPE-05", "SHAPE-06"] },
    { name: "Fuses", description: "A fuse decides when a bomb goes off. <!-- kept: no blank line around this prose -->", rules: ["FUSE-01", "FUSE-02"] },
    { name: "Chain reactions", description: "A blast that reaches another bomb sets it off.", rules: ["CHAIN-01"] },
    { name: "Timers", description: "", rules: ["TIMER-01"] },
  ]);
  assert.equal(after.requirements.find((r: Obj) => r.address === "combat.bombs#TIMER-01").subsection, "Timers");
});

test("SKILL-03: the reading skill starts at the domain model, opens rules and documents last, is the same text from the tool and the command line, and the other two point to it", async () => {
  const dir = repository({ "a.js": "export const a = 1;\n" });
  const client = await connect(dir);
  const skill = readFileSync(new URL("../.claude/skills/spec-read/SKILL.md", import.meta.url), "utf8");
  let out = "";
  assert.equal(await main(["guide", "read"], { cwd: dir, stdout: (t) => (out += t), stderr: () => {} }), 0);
  assert.deepEqual([(await ok(client, WORKFLOW_TOOL, { workflow: "read" })).text, out], [skill, skill]);
  assert.match(skill, /^---\nname: spec-read\n/);
  const at = (name: string): number => skill.indexOf(`\`${name}\``);
  assert.ok(at("load_world") > 0 && at("load_world") < at("get_context") && at("get_context") < at("get_requirement") && at("get_requirement") < at("get_document"), "the world, then the part, then the rule, then the document");
  assert.match(skill, /nobody's approval/);
  assert.match(client.init.instructions, /use the skill spec-read/);
  for (const other of ["plan", "build"]) assert.match(readFileSync(new URL(`../.claude/skills/spec-${other}/SKILL.md`, import.meta.url), "utf8"), /The `spec-read` skill says how to read the rest/);
});

test("ONT-01: the planning and building skills start with list_domain and check_impact, keep the model with record_domain without waiting for anyone, check the invariants at each slice review, and are the same text from the tool and the command line", async () => {
  const dir = repository({ "a.js": "export const a = 1;\n" });
  const client = await connect(dir);
  const served: Record<string, string> = {};
  for (const workflow of ["plan", "build"] as const) {
    const skill = readFileSync(new URL(`../.claude/skills/spec-${workflow}/SKILL.md`, import.meta.url), "utf8");
    let out = "";
    assert.equal(await main(["guide", workflow], { cwd: dir, stdout: (t) => (out += t), stderr: () => {} }), 0);
    assert.deepEqual([(await ok(client, WORKFLOW_TOOL, { workflow })).text, out], [skill, skill]);
    served[workflow] = skill;
    // Both read the model and what the change puts at stake before anything else of the specification.
    const steps = skill.slice(skill.indexOf(workflow === "plan" ? "## 1. Read what is there" : "## Before you start"));
    const first = (name: string): number => steps.indexOf(`\`${name}\``);
    assert.ok(first("list_domain") > 0 && first("list_domain") < first("check_impact"), `${workflow}: list_domain, then check_impact`);
    for (const later of ["list_documents", "list_requirements", "get_context", "add_requirements", "mark_implemented"]) if (first(later) > 0) assert.ok(first("check_impact") < first(later), `${workflow}: check_impact comes before ${later}`);
    assert.match(skill, /`load_world` is how to read the model into your context/);
    assert.match(skill, /`record_domain`/);
    assert.match(skill, /nobody's approval/);
    assert.match(skill, /by address/);
    assert.match(skill, /documents that own them/);
  }
  const plan = served["plan"]!;
  assert.match(plan, /\| A new or changed concept, state value, actor or transition \| `record_domain`, after the rules it points to are saved: name them by address in `invariants` or in the transition's `rules` \|/);
  assert.match(plan, /Feature rules stay in the feature documents that own them; the domain document only points to them\./);
  const build = served["build"]!;
  const review = build.slice(build.indexOf("## Review each slice"), build.indexOf("## When a rule turns out wrong"));
  assert.match(review, /Check the invariants: read the changed code against every rule under `invariants` that `get_context` returns for the slice's files, and for its concepts with `check_impact`\./);
  assert.match(review, /Update the domain model yourself, with `record_domain`/);
});

test("BUILD-04, BUILD-10 to BUILD-12: the building skill lets whoever builds a rule change it, keeps the domain model with the main agent, asks for an answer per slice and commits each accepted slice", () => {
  const build = readFileSync(new URL("../.claude/skills/spec-build/SKILL.md", import.meta.url), "utf8");
  const part = (from: string, to: string): string => build.slice(build.indexOf(from), build.indexOf(to));
  // BUILD-04: the spec changes before the code, the choice is recorded, and nobody is waited for.
  const wrong = part("## When a rule turns out wrong", "## Close the plan");
  assert.match(wrong, /Nobody is waited for\. Whoever is building the rule, you or a subagent in its own slice, changes the spec before the code/);
  assert.match(wrong, /Record what was chosen and why with `record_decisions`, every time\./);
  assert.match(wrong, /Tell the user at the end which rules changed/);
  assert.doesNotMatch(build, /wait for the answer/);
  // BUILD-10: a subagent may change the rules of its own slice, and the main agent reads each change.
  const brief = part("## Subagents", "## Review each slice");
  assert.match(brief, /where a rule of your slice is wrong or missing, reword it in the spec file and call `adopt_edits`, or add it with `add_requirements`, before you write the code/);
  assert.match(brief, /Never change a rule outside your slice, never remove one, and leave the domain model to me\./);
  assert.doesNotMatch(build, /Do not change the spec/);
  const review = part("## Review each slice", "## When a rule turns out wrong");
  assert.match(review, /Read every rule the slice reworded or added and every decision it recorded\. Keep it, reword it or put the old wording back/);
  // BUILD-11: the domain model is the main agent's, in every slice, through one subagent at most.
  assert.match(review, /it is the main agent's job in every slice[^]*to one subagent, never two at once/);
  assert.match(review, /Call `answer_slice` with the plan, the slice's number, and for decisions and for the domain model `recorded` or `none`/);
  // BUILD-12: each accepted slice is committed unless the user said not to.
  assert.match(build, /Commit each slice once you have accepted it, unless the user said not to\./);
  assert.match(review, /Commit the slice's code together with its spec and evidence files, and nothing that is not the slice's, unless the user said not to commit\./);
});
