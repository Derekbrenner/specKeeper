import assert from "node:assert/strict";
import { test } from "node:test";
import { planDocuments } from "../../src/pipeline/index.ts";
import { formatAppRoute, formatRoute, launchLink, parseAppRoute, projectHref, setRouteProject } from "../../src/web/src/router.ts";
import type { AppRoute } from "../../src/web/src/router.ts";
import { isSmall, pathsFor } from "../../src/web/src/start/paths.ts";

const FILES = ["README.md", "src/main.ts", "src/util.ts", "src/combat/weapons.test.ts", "src/combat/weapons.ts", "src/ui/hud/bar.ts", "src/ui/menu.ts", "tools/build.ts"];
const EMPTY = { documents: [], byId: new Map(), readOnlyPaths: new Set() } as unknown as Parameters<typeof planDocuments>[0];
const plan = (files: readonly string[], roots: readonly string[]) => planDocuments(EMPTY, [...files].sort(), roots);

test("the paths sent for the ticked documents plan back to exactly those documents", () => {
  const whole = plan(FILES, ["."]);
  assert.deepEqual(whole.map((d) => d.key), ["*", "src/combat/**", "src/*", "src/ui/hud/**", "src/ui/*", "tools/**"]);
  const paths = (...keys: string[]): string[] => pathsFor(whole, new Set(keys));

  assert.deepEqual(paths(...whole.map((d) => d.key)), [], "everything is the whole project");
  assert.deepEqual(paths(), []);
  assert.deepEqual(paths("src/combat/**"), ["src/combat"]);
  assert.deepEqual(paths("src/combat/**", "tools/**"), ["src/combat", "tools"]);
  // A folder with folders below it is named by its own files, or the folders below would come along.
  assert.deepEqual(paths("src/*"), ["src/main.ts", "src/util.ts"]);
  assert.deepEqual(paths("*"), ["README.md"]);
  // Unless they were all ticked: then the folder stands for them.
  assert.deepEqual(paths("src/*", "src/combat/**", "src/ui/*", "src/ui/hud/**"), ["src"]);
  assert.deepEqual(paths("src/ui/*", "src/ui/hud/**", "src/combat/**"), ["src/combat", "src/ui"]);

  // Planned again from those paths, the same files go to the same number of documents.
  for (const keys of [["src/combat/**"], ["src/*"], ["src/ui/*", "src/ui/hud/**"], ["src/combat/**", "tools/**", "*"], ["src/*", "src/combat/**", "src/ui/*", "src/ui/hud/**"]]) {
    const chosen = whole.filter((d) => keys.includes(d.key));
    const roots = pathsFor(whole, new Set(keys));
    const below = FILES.filter((f) => roots.some((r) => f === r || f.startsWith(`${r}/`)));
    assert.deepEqual([...below].sort(), chosen.flatMap((d) => d.files).sort(), keys.join());
    assert.deepEqual(plan(below, roots).map((d) => [...d.files]).sort(), chosen.map((d) => [...d.files]).sort(), keys.join());
  }
  assert.equal(isSmall(plan(["src/combat/weapons.ts", "src/combat/weapons.test.ts"], ["."])), true);
  assert.equal(isSmall(whole), false);
});

test("a project's pages keep the project in their links, and anything else opens the list", () => {
  const routes: AppRoute[] = [
    { at: "projects" },
    { at: "add", path: null },
    { at: "add", path: "/Users/me/My Game & more" },
    { at: "project", project: "0a1b2c3d4e5f", route: { page: "reader", view: "overview" } },
    { at: "project", project: "0a1b2c3d4e5f", route: { page: "start" } },
    { at: "project", project: "0a1b2c3d4e5f", route: { page: "inbox", run: "20260102T030405000Z-0a1b2c" } },
    { at: "project", project: "0a1b2c3d4e5f", route: { page: "reader", view: "doc", docKey: "file:specs/a b/x.md", ruleKey: "A-01" } },
    { at: "project", project: "0a1b2c3d4e5f", route: { page: "activity", runId: null, command: "document", outcome: null, trigger: null, before: null } },
  ];
  for (const route of routes) assert.deepEqual(parseAppRoute(formatAppRoute(route)), route, formatAppRoute(route));
  assert.equal(formatAppRoute(routes[3]!), "#/p/0a1b2c3d4e5f/");
  assert.equal(formatAppRoute(routes[5]!), "#/p/0a1b2c3d4e5f/inbox?run=20260102T030405000Z-0a1b2c");
  assert.equal(projectHref("0a1b2c3d4e5f"), "#/p/0a1b2c3d4e5f/");
  for (const hash of ["", "#", "#/", "#/inbox", "#/doc/a.b", "#/p", "#/p/", "#/p/../etc/inbox", "#/p/<script>/inbox", "#/p/UPPER0000000/", "#token=abc"]) assert.deepEqual(parseAppRoute(hash), { at: "projects" }, hash);
  assert.deepEqual(parseAppRoute("#/p/0a1b2c3d4e5f"), routes[3]);
  assert.deepEqual(parseAppRoute("#/p/0a1b2c3d4e5f/nope"), routes[3]);

  // Inside a project every link made is that project's.
  try {
    setRouteProject("0a1b2c3d4e5f");
    assert.equal(formatRoute({ page: "inbox", run: null }), "#/p/0a1b2c3d4e5f/inbox");
    assert.equal(formatRoute({ page: "reader", view: "search", q: "a b" }), "#/p/0a1b2c3d4e5f/search?q=a%20b");
  } finally {
    setRouteProject(null);
  }
  assert.equal(formatRoute({ page: "inbox", run: null }), "#/inbox");

  assert.deepEqual(launchLink("#token=abc_DEF-123"), { token: "abc_DEF-123", project: null });
  assert.deepEqual(launchLink("#token=abc_DEF-123&project=0a1b2c3d4e5f"), { token: "abc_DEF-123", project: "0a1b2c3d4e5f" });
  assert.equal(launchLink("#token=abc&project=../x"), null);
  assert.equal(launchLink("#/p/0a1b2c3d4e5f/token=abc"), null);
});
