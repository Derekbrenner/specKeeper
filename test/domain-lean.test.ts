/**
 * Reading the domain model without flooding an agent's context
 * (keeper.agents#ONT-05): `list_domain` and the domain part of `get_context`
 * are lean by default and no larger than the domain document, detail comes
 * when asked for, a reference to another entry or to a rule is a slug or an
 * address and never the thing itself, and a rule's text is given once.
 * Temporary directories; no model is called.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, test } from "node:test";
import { inspectConcept, listDomain, recordDomain } from "../src/authoring/index.ts";
import type { RecordDomainInput } from "../src/authoring/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { loadContext } from "../src/context/index.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { commitAll, readText, repository, run } from "./temp.ts";

type Obj = Record<string, any>;

const doc = (id: string, kind: string, body: string, extra: string[] = []): string => ["---", "schema: 1", `id: ${id}`, `kind: ${kind}`, "status: draft", `title: ${id}`, ...extra, "---", "", body].join("\n");

const THINGS = ["order", "cart", "coupon", "parcel", "invoice", "refund"];
const RULES_EACH = 5;
/** One file every concept, every transition and every rule cites: the hub of the project. */
const HUB = "src/shop.ts";
const line = (thing: string, n: number): string => `export const ${thing}Limit${n} = checkThe${thing}AgainstItsLimit(${n}, "a long line of code cited for ${thing}");`;
const HUB_TS = THINGS.flatMap((t) => Array.from({ length: RULES_EACH }, (_, i) => line(t, i + 1))).join("\n") + "\n";
const lineOf = (thing: string, n: number): number => THINGS.indexOf(thing) * RULES_EACH + n;
const ruleId = (thing: string, n: number): string => `${thing.toUpperCase()}-0${n}`;
const ruleText = (thing: string, n: number): string => `The ${thing} keeps limit number ${n}, whatever else happens to the ${thing} while a customer shops, pays, waits and complains about it.`;

const SHOP = doc(
  "app.shop",
  "behavior",
  [
    "## Intent",
    "The shop.",
    "",
    "## Requirements",
    ...THINGS.flatMap((t) => Array.from({ length: RULES_EACH }, (_, i) => `- [${ruleId(t, i + 1)}] ${ruleText(t, i + 1)}`)),
    "",
    "## Examples",
    ...THINGS.flatMap((t) => Array.from({ length: RULES_EACH }, (_, i) => `- [${ruleId(t, i + 1)}] The ${t} with ${i + 1} too many is refused.`)),
    "",
  ].join("\n"),
  ["paths:", "  - src/**"],
);

const MODEL: RecordDomainInput = {
  concepts: THINGS.map((t, i) => ({
    slug: t,
    kind: "entity" as const,
    name: t,
    aliases: [`the ${t} record`],
    identity: `Each ${t} has a number of its own.`,
    state: { status: ["open", "closed"] },
    relations: { next: { to: THINGS[(i + 1) % THINGS.length]!, cardinality: "many" as const, summary: `The ${t} leads to the next thing.` } },
    invariants: Array.from({ length: RULES_EACH - 1 }, (_, n) => `app.shop#${ruleId(t, n + 1)}`),
    summary: `What a customer calls the ${t}.\nIt is kept until the shop closes.`,
    sources: Array.from({ length: 3 }, (_, n) => ({ path: HUB, lines: [lineOf(t, n + 1), lineOf(t, n + 1)] as [number, number], quote: line(t, n + 1) })),
  })),
  actors: [{ slug: "customer", summary: "Who shops." }],
  transitions: THINGS.map((t, i) => ({
    slug: `close-${t}`,
    concept: t,
    axis: "status",
    from: "open",
    to: "closed",
    // The cart closes orders itself: a concept that acts (keeper.document#ONT-07).
    actors: i === 0 ? ["customer", "cart"] : ["customer"],
    touches: [THINGS[(i + 1) % THINGS.length]!],
    rules: [`app.shop#${ruleId(t, RULES_EACH)}`, `app.shop#${ruleId(t, 1)}`],
    check: `canClose_${t}`,
    summary: `The ${t} is closed.`,
    sources: [{ path: HUB, lines: [lineOf(t, RULES_EACH), lineOf(t, RULES_EACH)] as [number, number], quote: line(t, RULES_EACH) }],
  })),
};

async function shop() {
  const dir = repository({ ".speckeeper/project.toml": 'schema = 1\nid = "app"\n', [HUB]: HUB_TS, "specs/app/shop.md": SHOP });
  const project = await resolveProject(dir);
  const made = await recordDomain(project, MODEL);
  assert.deepEqual([made.ok, made.problems], [true, []]);
  commitAll(dir);
  return { dir, project, document: readText(dir, "specs/app/domain.md") };
}

const texts = THINGS.flatMap((t) => Array.from({ length: RULES_EACH }, (_, i) => ruleText(t, i + 1)));
const count = (json: string, part: string): number => json.split(JSON.stringify(part).slice(1, -1)).length - 1;
/** How often the rule text that is given most often is given. */
const mostOften = (value: unknown): number => Math.max(...texts.map((t) => count(JSON.stringify(value), t)));

/** What only an entry or a rule itself has: found below an entry, something was embedded where a slug or an address belongs. */
const OWN = ["kind", "derived", "relations", "invariants", "concept", "actors", "touches", "rules", "text", "examples", "label"];
/** The paths, below the entries given, of objects that are an entry or a rule and not a reference to one. */
function nested(entries: readonly unknown[]): string[] {
  const found: string[] = [];
  const walk = (value: unknown, path: string, depth: number): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach((v, i) => walk(v, `${path}[${i}]`, depth));
    if (depth > 0 && OWN.some((key) => key in value)) found.push(path);
    for (const [key, v] of Object.entries(value)) walk(v, `${path}.${key}`, depth + 1);
  };
  entries.forEach((e, i) => walk(e, `[${i}]`, 0));
  return found;
}

test("ONT-05: list_domain is lean by default and no larger than the domain document, and detail brings cited code, rule text and mentioning rules back", async () => {
  const { project, document } = await shop();
  const lean = await listDomain(project);
  const json = JSON.stringify(lean);
  assert.ok(json.length <= document.length, `${json.length} characters of JSON against ${document.length} of ${lean.path}`);
  // Names, kinds, states, relations and the addresses of the rules: everything else is left for the call that asks.
  assert.deepEqual(lean.concepts[1], {
    slug: "cart",
    name: "cart",
    kind: "entity",
    aliases: ["the cart record"],
    state: { status: ["open", "closed"] },
    relations: { next: { to: "coupon", cardinality: "many" } },
    invariants: ["app.shop#CART-01", "app.shop#CART-02", "app.shop#CART-03", "app.shop#CART-04"],
    summary: "What a customer calls the cart. It is kept until the shop closes.",
  });
  assert.deepEqual(lean.transitions[0], { slug: "close-order", concept: "order", axis: "status", from: ["open"], to: "closed", actors: ["customer", "cart"], touches: ["cart"], rules: ["app.shop#ORDER-05", "app.shop#ORDER-01"], summary: "The order is closed." });
  assert.deepEqual(lean.actors, [{ slug: "customer", name: "customer", summary: "Who shops." }]);
  assert.deepEqual([lean.invariants, mostOften(lean), json.includes("checkThe"), json.includes("canClose_")], [undefined, 0, false, false]);

  // Each detail by itself, and only what it names.
  const code = await listDomain(project, { detail: ["code"] });
  assert.deepEqual(code.concepts[1]!.sources!.map((s) => [s.path, s.lines, s.quote, s.state]), [1, 2, 3].map((n) => [HUB, [lineOf("cart", n), lineOf("cart", n)], line("cart", n), "found"]));
  assert.deepEqual([code.transitions[0]!.check, code.transitions[0]!.sources!.length, code.invariants, mostOften(code)], ["canClose_order", 1, undefined, 0]);
  const rules = await listDomain(project, { detail: ["rules"] });
  assert.deepEqual([rules.invariants!.length, rules.invariants![0]!.text, rules.invariants![0]!.referencedBy, rules.concepts[1]!.sources], [THINGS.length * RULES_EACH, ruleText("order", 1), ["concept order", "transition close-order"], undefined]);
  assert.equal(mostOften(rules), 1, "a rule two entries point to is given once");
  const mentions = await listDomain(project, { detail: ["mentions"] });
  assert.deepEqual(mentions.concepts[1]!.mentions, Array.from({ length: RULES_EACH }, (_, i) => `app.shop#${ruleId("cart", i + 1)}`));
  assert.deepEqual([mentions.invariants, mostOften(mentions)], [undefined, 0]);
  // A detail nobody defined is said, and the lean model is still returned.
  assert.match((await listDomain(project, { detail: ["everything"] } as never)).notes.join("\n"), /code, rules, mentions/);
});

test("ONT-05: get_context for a file that many rules cite keeps its domain part lean and under the size of the domain document, and detail brings the rules and the code back, each rule once", async () => {
  const { dir, project, document } = await shop();
  const request = { paths: [{ path: HUB, tree: false }], text: null };
  const lean = await loadContext(project, request);
  assert.deepEqual([lean.documents[0]!.rules.length, lean.domain!.concepts.length, lean.domain!.transitions.length], [THINGS.length * RULES_EACH, THINGS.length, THINGS.length]);
  const json = JSON.stringify(lean.domain);
  assert.ok(json.length <= document.length, `${json.length} characters of JSON against ${document.length} of the domain document`);
  assert.deepEqual([lean.domain!.invariants, mostOften(lean.domain), json.includes("checkThe")], [undefined, 0, false]);
  assert.deepEqual(lean.domain!.concepts[1], {
    slug: "cart",
    name: "cart",
    kind: "entity",
    aliases: ["the cart record"],
    state: { status: ["open", "closed"] },
    relations: { next: { to: "coupon", cardinality: "many" } },
    invariants: ["app.shop#CART-01", "app.shop#CART-02", "app.shop#CART-03", "app.shop#CART-04"],
    touchedBy: ["path", "rule", "transition"],
  });
  // The whole answer gives each rule's text once: in its document, and never again under the model.
  assert.equal(mostOften(lean), 1);

  const full = await loadContext(project, { ...request, detail: ["code", "rules", "mentions"] });
  assert.deepEqual(full.domain!.concepts[1]!.sources!.map((s) => s.quote), [1, 2, 3].map((n) => line("cart", n)));
  assert.deepEqual([full.domain!.transitions[0]!.check, full.domain!.concepts[1]!.mentions!.length], ["canClose_order", RULES_EACH]);
  // Every rule pointed to is among the documents' rules here, so the model names it and does not repeat it.
  assert.deepEqual([full.domain!.invariants!.length, full.domain!.invariants!.every((i) => i.rule === null), mostOften(full)], [THINGS.length * RULES_EACH, true, 1]);
  // Asked by a word only, a rule pointed to is no document's rule in the answer and comes in full under the model, once.
  const byWord = await loadContext(project, { paths: [], text: "invoice 3", detail: ["rules"] });
  assert.deepEqual(byWord.documents.map((d) => d.rules.map((r) => r.address)), [["app.shop#INVOICE-03"]]);
  const other = byWord.domain!.invariants!.filter((i) => i.rule !== null);
  assert.ok(other.length > 0 && other.every((i) => typeof i.rule!.text === "string" && !byWord.documents.some((d) => d.rules.some((r) => r.address === i.address))));
  assert.equal(mostOften(byWord), 1);

  // The same on the command line: lean unless --detail asks.
  const plain = await run(dir, "context", HUB, "--json");
  assert.deepEqual([plain.code, JSON.parse(plain.out).domain], [0, JSON.parse(JSON.stringify(lean.domain))]);
  const detailed = await run(dir, "context", HUB, "--detail", "code,rules", "--json");
  assert.deepEqual([detailed.code, JSON.parse(detailed.out).domain.concepts[1].sources.length, JSON.parse(detailed.out).domain.invariants.length], [0, 3, THINGS.length * RULES_EACH]);
  const text = await run(dir, "context", HUB);
  assert.ok(text.out.includes("    Invariants: app.shop#CART-01, app.shop#CART-02") && !text.out.includes("Rules the model points to") && !text.out.includes("    Source: src/shop.ts:6-6"));
  assert.ok((await run(dir, "context", HUB, "--detail", "code")).out.includes("    Source: src/shop.ts:6-6"));
  const wrong = await run(dir, "context", HUB, "--detail", "all");
  assert.ok(wrong.code !== 0 && /--detail takes code, rules, mentions/.test(wrong.err));
});

const started = new Set<ChildProcessWithoutNullStreams>();
afterEach(() => {
  for (const child of started) child.kill("SIGKILL");
  started.clear();
});

/** One tool call over stdio, as an agent makes it. */
async function connect(dir: string): Promise<(name: string, args?: Obj) => Promise<Obj>> {
  const child = spawn(process.execPath, [join(PROJECT_ROOT, "src/cli/main.ts"), "mcp", "--only"], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] });
  started.add(child);
  const waiting = new Map<number, (m: Obj) => void>();
  createInterface({ input: child.stdout }).on("line", (text) => {
    const message = JSON.parse(text) as Obj;
    waiting.get(message.id)?.(message);
  });
  let next = 1;
  const request = (method: string, params: Obj): Promise<Obj> => {
    const id = next++;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`no answer to ${method} within 30 s`)), 30_000);
      waiting.set(id, (m) => (clearTimeout(timer), done(m)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  };
  await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test-agent", version: "1" } });
  return async (name, args = {}) => {
    const { result, error } = await request("tools/call", { name, arguments: args });
    assert.equal(error, undefined, JSON.stringify(error));
    assert.notEqual(result.isError, true, result.content[0].text);
    return result.structuredContent as Obj;
  };
}

test("ONT-05: no result nests an entry inside another entry's reference: an entry is named by its slug, a rule by its address, and a rule's text is given at most once", async () => {
  const { dir, project, document } = await shop();
  const all = ["code", "rules", "mentions"] as const;

  // The functions behind the tools.
  for (const detail of [[], all] as const) {
    const listed = await listDomain(project, { detail: [...detail] });
    assert.deepEqual(nested([...listed.concepts, ...listed.actors, ...listed.transitions]), [], `list_domain with ${detail.join(", ") || "no detail"}`);
    const context = await loadContext(project, { paths: [{ path: HUB, tree: false }], text: null, detail: [...detail] });
    assert.deepEqual(nested([...context.domain!.concepts, ...context.domain!.actors, ...context.domain!.transitions]), []);
    assert.ok(mostOften(listed) <= 1 && mostOften(context) <= 1);
  }
  // A relation leads to a concept that has relations of its own: the reference stops at the slug.
  assert.deepEqual((await listDomain(project, { detail: [...all] })).concepts[0]!.relations, { next: { to: "cart", cardinality: "many" } });
  // The walker does find an entry where one is embedded.
  assert.deepEqual(nested([{ slug: "order", relations: { next: { to: { slug: "cart", kind: "entity" } } } }]), ["[0].relations.next.to"]);

  // The tools, as an agent gets them.
  const call = await connect(dir);
  const lean = await call("list_domain");
  assert.ok(JSON.stringify(lean).length <= document.length, `${JSON.stringify(lean).length} characters against ${document.length}`);
  const detailed = await call("list_domain", { detail: [...all] });
  const context = await call("get_context", { paths: [HUB], detail: [...all] });
  const inspected = await call("inspect_concept", { name: "cart" });
  const impact = await call("check_impact", { concepts: ["cart", "order"], actors: ["customer"] });
  for (const [name, entries] of [
    ["list_domain", [...lean.concepts, ...lean.actors, ...lean.transitions]],
    ["list_domain with detail", [...detailed.concepts, ...detailed.actors, ...detailed.transitions]],
    ["get_context", [...context.domain.concepts, ...context.domain.actors, ...context.domain.transitions]],
    ["inspect_concept", [inspected.entry, ...inspected.transitions, ...inspected.related, ...inspected.mentions]],
    ["check_impact", [...impact.entries, ...impact.transitions]],
  ] as const) {
    assert.deepEqual(nested(entries), [], name);
  }
  for (const [name, result] of [["list_domain", lean], ["list_domain with detail", detailed], ["get_context", context], ["inspect_concept", inspected], ["check_impact", impact]] as const) {
    assert.ok(mostOften(result) <= 1, `${name} gives a rule's text ${mostOften(result)} times`);
  }
  // One level of detail, then references: what cart is tied to is named, and each rule stands once under rules.
  assert.deepEqual([inspected.invariants, inspected.related], [["app.shop#CART-01", "app.shop#CART-02", "app.shop#CART-03", "app.shop#CART-04"], [{ slug: "coupon", name: "coupon", relation: "next", direction: "to" }, { slug: "order", name: "order", relation: "next", direction: "from" }]]);
  assert.deepEqual(inspected.rules.map((r: Obj) => r.address).sort(), [...new Set([...inspected.invariants, ...inspected.transitions.flatMap((t: Obj) => t.rules), ...inspected.mentions.map((m: Obj) => m.address)])].sort());
  // The same in the library: a rule three lists name is one object's text there too only through the tool, so the tool is what is measured above.
  assert.equal((await inspectConcept(project, { name: "cart" })).ok, true);
});
