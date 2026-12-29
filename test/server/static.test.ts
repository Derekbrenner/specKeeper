import assert from "node:assert/strict";
import { test } from "node:test";
import { main } from "../../src/cli/main.ts";
import { BUILD_COMMAND, webIsBuilt } from "../../src/server/static.ts";
import { spec } from "../helpers.ts";
import { HOST, project, testApp } from "./helpers.ts";

const SPECS = { "specs/a.md": spec({ body: "## Requirements\n- [A-01] One.\n" }) };

test("the built web app is served from a fixed list of files, and nothing else on disk", async () => {
  const web = project({
    "index.html": "<!doctype html><title>SpecKeeper</title>",
    "assets/app-abc123.js": "console.log(1)",
    "assets/app-abc123.css": "body{}",
    "favicon.svg": "<svg/>",
    "secret.env": "TOKEN=1",
  });
  const { app } = testApp(project({ ...SPECS, "outside.txt": "private" }), { webRoot: web });
  const get = (url: string) => app.inject({ method: "GET", url, headers: { host: HOST } });

  const index = await get("/");
  assert.equal(index.statusCode, 200);
  assert.match(String(index.headers["content-type"]), /^text\/html/);
  assert.equal(index.headers["cache-control"], "no-store");
  assert.match(String(index.headers["content-security-policy"]), /script-src 'self'/);
  assert.equal(index.headers["x-frame-options"], "DENY");

  const js = await get("/assets/app-abc123.js");
  assert.equal(js.statusCode, 200);
  assert.match(String(js.headers["content-type"]), /^text\/javascript/);
  assert.match(String(js.headers["cache-control"]), /immutable/);
  assert.equal((await get("/favicon.svg")).statusCode, 200);

  for (const url of ["/secret.env", "/../outside.txt", "/assets/../../outside.txt", "/%2e%2e/outside.txt", "/assets/%2e%2e%2f%2e%2e%2foutside.txt", "/nope.js", "//etc/passwd"]) {
    const res = await get(url);
    assert.equal(res.statusCode, 404, url);
    assert.ok(!res.body.includes("private") && !res.body.includes("TOKEN"), url);
  }
  // The page itself is served to another Host no more than the API is.
  assert.equal((await app.inject({ method: "GET", url: "/", headers: { host: "evil.example" } })).statusCode, 403);
});

test("without a build, the page says which command builds it", async () => {
  const empty = project({ "placeholder.txt": "" });
  assert.equal(webIsBuilt(empty), false);
  const { app } = testApp(project(SPECS), { webRoot: empty });
  const res = await app.inject({ method: "GET", url: "/", headers: { host: HOST } });
  assert.equal(res.statusCode, 503);
  assert.ok(res.body.includes(BUILD_COMMAND));
  assert.equal(BUILD_COMMAND, "npm run build:web");
});

test("serve --json without a build fails and names the build command", { skip: webIsBuilt() ? "the web app is built here" : false }, async () => {
  let out = "";
  const code = await main(["serve", "--no-open", "--json"], { cwd: project(SPECS), stdout: (t) => (out += t), stderr: () => {} });
  assert.equal(code, 1);
  assert.ok(out.includes(BUILD_COMMAND));
});
