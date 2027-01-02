import assert from "node:assert/strict";
import { test } from "node:test";
import { WORLD, conceptRoute, formatRoute, launchToken, parseRoute, projectHref, targetRoute } from "../../src/web/src/router.ts";
import type { Route } from "../../src/web/src/router.ts";

test("routes round-trip through the fragment", () => {
  const routes: Route[] = [
    { page: "reader", view: "overview" },
    { page: "reader", view: "doc", docKey: "keeper.format", ruleKey: null },
    { page: "reader", view: "doc", docKey: "keeper.format", ruleKey: "DOC-03" },
    { page: "reader", view: "doc", docKey: "file:specs/a b/broken.md", ruleKey: "@12" },
    { page: "reader", view: "all", docKey: null, ruleKey: null },
    { page: "reader", view: "all", docKey: "combat.weapons", ruleKey: "LASER-01@24" },
    { page: "reader", view: "attention" },
    { page: "reader", view: "search", q: "combat.weapons#LASER-01 tick & more" },
    { page: "inbox", run: null },
    { page: "inbox", run: "20260102T030405000Z-0a1b2c" },
    { page: "activity", runId: null, command: null, outcome: null, trigger: null, before: null },
    { page: "activity", runId: null, command: "sync", outcome: "failed", trigger: "automatic", before: "20260102T030405000Z-0a1b2c" },
    { page: "activity", runId: "20260102T030405000Z-0a1b2c", command: null, outcome: null, trigger: null, before: null },
  ];
  for (const route of routes) assert.deepEqual(parseRoute(formatRoute(route)), route, formatRoute(route));
  assert.equal(formatRoute(routes[2]!), "#/doc/keeper.format/DOC-03");
  assert.equal(formatRoute(routes.at(-1)!), "#/activity/20260102T030405000Z-0a1b2c");
  assert.equal(formatRoute(routes.at(-2)!), "#/activity?command=sync&outcome=failed&trigger=automatic&before=20260102T030405000Z-0a1b2c");
});

test("anything unknown opens the overview", () => {
  for (const hash of ["", "#", "#/", "#/nope", "#/doc", "#/doc/%E0%A4%A", "#token=abc"]) {
    assert.deepEqual(parseRoute(hash), { page: "reader", view: "overview" }, hash);
  }
});

test("references stay in the combined view when followed there", () => {
  assert.equal(formatRoute(targetRoute(true, "a.b", "X-01")), "#/all/a.b/X-01");
  assert.equal(formatRoute(targetRoute(false, "a.b", "X-01")), "#/doc/a.b/X-01");
});

test("the launch token is read only from a fragment that is nothing else", () => {
  assert.equal(launchToken("#token=abc_DEF-123"), "abc_DEF-123");
  assert.equal(launchToken("#/doc/token=abc"), null);
  assert.equal(launchToken("#token=<script>"), null);
});

test("requirements routes: the work list opens on what is not implemented, and every filter survives the address bar", () => {
  const list = parseRoute("#/requirements") as Extract<Route, { page: "requirements" }>;
  assert.deepEqual(list, { page: "requirements", view: "list", status: ["unimplemented"], label: [], origin: [], document: [], tags: [], untagged: [], text: "", rule: null, implement: false, by: null });
  assert.equal(formatRoute(list), "#/requirements");
  assert.equal(formatRoute({ ...list, status: [] }), "#/requirements?status=all");
  assert.deepEqual((parseRoute("#/requirements?status=all") as typeof list).status, []);
  // The board counts every status unless told otherwise.
  assert.deepEqual((parseRoute("#/requirements/board") as typeof list).status, []);
  assert.equal(formatRoute(parseRoute("#/requirements/board?by=layer")), "#/requirements/board?by=layer");
  const full: Route = { ...list, status: ["stale", "test-named"], label: ["confirmed"], origin: ["agent"], document: ["combat.weapons"], tags: ["feature=lasers & more", "layer=sim"], untagged: ["owner"], text: "five shots", rule: "combat.weapons#LASER-01", implement: true };
  assert.deepEqual(parseRoute(formatRoute(full)), full);
  for (const view of ["add", "copy", "session", "agent"]) assert.equal(formatRoute(parseRoute(`#/requirements/${view}`)), `#/requirements/${view}`);
  // A link from before the status was renamed (REQ-11).
  assert.deepEqual((parseRoute("#/requirements?status=verified,stale") as typeof list).status, ["test-named", "stale"]);
  // Nothing in a fragment becomes anything but a filter value.
  assert.deepEqual((parseRoute("#/requirements/nonsense?tag=novalue&do=implement") as typeof list), { ...list });
});

test("plans routes: the list, and one plan by its file's name, whatever is in it", () => {
  assert.deepEqual(parseRoute("#/plans"), { page: "plans", name: null });
  assert.equal(formatRoute({ page: "plans", name: "2026-12-29-overheat" }), "#/plans/2026-12-29-overheat");
  for (const name of [null, "2026-12-29-overheat", "a b/c?d#e & ü"]) assert.deepEqual(parseRoute(formatRoute({ page: "plans", name })), { page: "plans", name });
});

test("ONT-01, ONT-02: World and the page of a concept or actor each have a link that survives the address bar, inside the project", () => {
  assert.deepEqual(parseRoute("#/world"), { page: "reader", view: "world" });
  assert.equal(formatRoute(WORLD), "#/world");
  assert.deepEqual(conceptRoute("local-id"), { page: "reader", view: "concept", slug: "local-id" });
  assert.equal(formatRoute(conceptRoute("local-id")), "#/concept/local-id");
  // A slug is a plain identifier; whatever else is in the fragment is only ever a slug to look up.
  for (const slug of ["requirement", "local-id", "trust_label", "a b/c?d#e & ü"]) assert.deepEqual(parseRoute(formatRoute(conceptRoute(slug))), conceptRoute(slug), slug);
  // Without a slug there is no concept to open: World.
  for (const hash of ["#/concept", "#/concept/", "#/concept/%E0%A4%A"]) assert.deepEqual(parseRoute(hash), WORLD, hash);
  assert.equal(projectHref("ab12cd34ef56", conceptRoute("requirement")), "#/p/ab12cd34ef56/concept/requirement");
  assert.equal(projectHref("ab12cd34ef56", WORLD), "#/p/ab12cd34ef56/world");
});
