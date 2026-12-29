import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { main } from "../../src/cli/main.ts";
import { buildApp, mutation } from "../../src/server/app.ts";
import { startServer } from "../../src/server/index.ts";
import { createSecurity, sessionCookieName } from "../../src/server/security.ts";
import { ProjectHost } from "../../src/server/projects.ts";
import { openRegistry } from "../../src/server/registry.ts";
import { LAUNCHER, SERVE_COMMAND, SERVE_META, shellWord, withServeCommand } from "../../src/server/static.ts";
import { API, CSRF_HEADER, projectApi } from "../../src/server/shared/api.ts";
import { ApiErrorSchema, DocumentResponseSchema, ProjectSummarySchema, ServerEventSchema } from "../../src/server/shared/model.ts";
import { PROJECT_ROOT, spec } from "../helpers.ts";
import { HOST, ORIGIN, onCleanup, project, registryDir, testApp, secretOf } from "./helpers.ts";

const SIMPLE = { "specs/a.md": spec({ body: "## Requirements\n- [A-01] One.\n" }) };

test("reading needs the session cookie", async () => {
  const { app, page, url: at } = testApp(project(SIMPLE));
  for (const url of [API.project, API.documents, `${API.document}?key=combat.weapons`, `${API.search}?q=one`, API.session, API.events, API.projects, API.plan].map(at)) {
    const none = await app.inject({ method: "GET", url, headers: { host: HOST } });
    assert.equal(none.statusCode, 401, url);
    assert.equal(ApiErrorSchema.parse(none.json()).error.kind, "unauthorized");
    const wrong = await app.inject({ method: "GET", url, headers: { host: HOST, cookie: `${sessionCookieName(4747)}=nope` } });
    assert.equal(wrong.statusCode, 401, url);
  }
  assert.equal((await app.inject({ method: "GET", url: at(API.project), headers: page })).statusCode, 200);
});

test("the launch secret is exchanged for an HttpOnly, SameSite=Strict cookie", async () => {
  const { app, security, url: at } = testApp(project(SIMPLE));
  const login = (token: string, origin = ORIGIN) =>
    app.inject({
      method: "POST",
      url: API.session,
      headers: { host: HOST, origin, "content-type": "application/json" },
      payload: JSON.stringify({ token }),
    });
  assert.equal((await login("wrong")).statusCode, 401);
  assert.equal((await login(security.secret, "http://evil.example")).statusCode, 403);
  const ok = await login(security.secret);
  assert.equal(ok.statusCode, 200);
  const cookie = String(ok.headers["set-cookie"]);
  assert.match(cookie, /^speckeeper_session_4747=[\w-]+; Path=\/; Max-Age=31536000; HttpOnly; SameSite=Strict$/);
  assert.ok(!ok.body.includes(security.secret), "the secret is not echoed in the body");
  const read = await app.inject({ method: "GET", url: at(API.project), headers: { host: HOST, cookie: cookie.split(";")[0]! } });
  assert.equal(read.statusCode, 200);
});

test("a mutation passes only from this origin, with the session and the CSRF token", async () => {
  const { app, change, security } = testApp(project(SIMPLE));
  const post = (headers: Record<string, string | undefined>, payload = "{}") => {
    const clean = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== undefined)) as Record<string, string>;
    return app.inject({ method: "POST", url: API.noop, headers: clean, payload });
  };
  const ok = await post(change);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json(), { ok: true });

  const refused = async (name: string, headers: Record<string, string | undefined>, status: number): Promise<void> => {
    const res = await post(headers);
    assert.equal(res.statusCode, status, name);
    assert.equal(ApiErrorSchema.parse(res.json()).ok, false, name);
    assert.equal(res.headers["access-control-allow-origin"], undefined, name);
  };
  await refused("cross-origin", { ...change, origin: "http://evil.example" }, 403);
  await refused("another port of this machine", { ...change, origin: "http://127.0.0.1:9999" }, 403);
  await refused("https look-alike", { ...change, origin: "https://127.0.0.1:4747" }, 403);
  await refused("null origin", { ...change, origin: "null" }, 403);
  await refused("no origin", { ...change, origin: undefined }, 403);
  await refused("cross-site fetch metadata", { ...change, "sec-fetch-site": "cross-site" }, 403);
  await refused("same-site is not same-origin", { ...change, "sec-fetch-site": "same-site" }, 403);
  await refused("no session", { ...change, cookie: undefined }, 401);
  await refused("wrong session", { ...change, cookie: `${sessionCookieName(4747)}=${security.csrfToken}` }, 401);
  await refused("no CSRF token", { ...change, [CSRF_HEADER]: undefined }, 403);
  await refused("wrong CSRF token", { ...change, [CSRF_HEADER]: security.secret }, 403);
  await refused("a form post", { ...change, "content-type": "application/x-www-form-urlencoded" }, 403);
  await refused("text/plain", { ...change, "content-type": "text/plain" }, 403);
  await refused("rebound DNS name", { ...change, host: "evil.example:4747", origin: "http://evil.example:4747" }, 403);

  // Other methods are mutations too, and there is no route that takes them.
  for (const method of ["PUT", "PATCH", "DELETE"] as const) {
    const res = await app.inject({ method, url: API.noop, headers: { ...change, origin: "http://evil.example" }, payload: "{}" });
    assert.equal(res.statusCode, 403, method);
    assert.equal((await app.inject({ method, url: API.noop, headers: change, payload: "{}" })).statusCode, 404, method);
  }
});

test("reads refuse another origin, a cross-site fetch and a foreign Host; no CORS is offered", async () => {
  const { app, page, url: at } = testApp(project(SIMPLE));
  const get = (headers: Record<string, string>) => app.inject({ method: "GET", url: at(API.project), headers });
  assert.equal((await get({ ...page, origin: "http://evil.example" })).statusCode, 403);
  assert.equal((await get({ ...page, "sec-fetch-site": "cross-site" })).statusCode, 403);
  assert.equal((await get({ ...page, host: "evil.example" })).statusCode, 403);
  assert.equal((await get({ ...page, host: "evil.example:4747" })).statusCode, 403);
  assert.equal((await get({ ...page, origin: ORIGIN, "sec-fetch-site": "same-origin" })).statusCode, 200);
  assert.equal((await get({ ...page, host: "localhost:4747", origin: "http://localhost:4747" })).statusCode, 200, "localhost names the same server");
  assert.equal((await get({ ...page, host: "localhost:4747", origin: ORIGIN })).statusCode, 403, "the origin must match the host it was sent to");

  const preflight = await app.inject({
    method: "OPTIONS",
    url: API.noop,
    headers: { host: HOST, origin: "http://evil.example", "access-control-request-method": "POST", "access-control-request-headers": CSRF_HEADER },
  });
  assert.ok(preflight.statusCode >= 400);
  assert.equal(preflight.headers["access-control-allow-origin"], undefined);

  const ok = await get(page);
  assert.equal(ok.headers["access-control-allow-origin"], undefined);
  assert.match(String(ok.headers["content-security-policy"]), /default-src 'none'.*script-src 'self'/);
  assert.equal(ok.headers["x-content-type-options"], "nosniff");
  assert.equal(ok.headers["cache-control"], "no-store");
});

test("an extra origin is allowed only when the server was started with it", async () => {
  const dir = project(SIMPLE);
  const dev = testApp(dir, { extraOrigins: ["http://localhost:5173"] });
  const res = await dev.app.inject({ method: "POST", url: API.noop, headers: { ...dev.change, origin: "http://localhost:5173" }, payload: "{}" });
  assert.equal(res.statusCode, 200);
  const plain = testApp(dir);
  const no = await plain.app.inject({ method: "POST", url: API.noop, headers: { ...plain.change, origin: "http://localhost:5173" }, payload: "{}" });
  assert.equal(no.statusCode, 403);
});

test("a changing route cannot be registered around mutation()", async () => {
  const app = buildApp({ host: new ProjectHost({ registry: openRegistry(registryDir()) }), security: createSecurity(), webRoot: null, chooseFolder: null });
  onCleanup(() => app.close());
  assert.throws(() => app.post("/api/confirm", async () => ({ ok: true })), /must be registered with mutation\(\)/);
  assert.throws(() => app.delete("/api/rule", async () => ({ ok: true })), /must be registered with mutation\(\)/);
  // The helper validates the body before the handler runs.
  let called = 0;
  mutation(app, "/api/test-only", { body: z.object({ address: z.string() }), response: z.object({ ok: z.literal(true) }) }, async () => {
    called += 1;
    return { ok: true as const };
  });
  assert.equal(called, 0);
});

test("the mutation helper refuses a body that does not match its schema", async () => {
  const security = createSecurity();
  const app = buildApp({ host: new ProjectHost({ registry: openRegistry(registryDir()) }), security, webRoot: null, chooseFolder: null });
  onCleanup(() => app.close());
  let seen: string | null = null;
  mutation(app, "/api/test-only", { body: z.object({ address: z.string() }), response: z.object({ ok: z.literal(true) }) }, async (body) => {
    seen = body.address;
    return { ok: true as const };
  });
  const headers = {
    host: HOST,
    origin: ORIGIN,
    cookie: `${sessionCookieName(4747)}=${security.secret}`,
    "content-type": "application/json",
    [CSRF_HEADER]: security.csrfToken,
  };
  const bad = await app.inject({ method: "POST", url: "/api/test-only", headers, payload: JSON.stringify({ address: 7 }) });
  assert.equal(bad.statusCode, 400);
  assert.equal(seen, null);
  const good = await app.inject({ method: "POST", url: "/api/test-only", headers, payload: JSON.stringify({ address: "a#B-01" }) });
  assert.equal(good.statusCode, 200);
  assert.equal(seen, "a#B-01");
  const crossOrigin = await app.inject({ method: "POST", url: "/api/test-only", headers: { ...headers, origin: "http://evil.example" }, payload: "{}" });
  assert.equal(crossOrigin.statusCode, 403);
});

const HOSTILE = spec({
  id: "evil.doc",
  body: [
    "<script>window.__pwned = 1</script>",
    "",
    "## Intent",
    "Intent with <img src=x onerror=alert(1)> inside.",
    "",
    "## Requirements",
    '- [X-01] {observed} A rule <script>alert("rule")</script> with [a link](javascript:alert(1)) and ![img](http://evil.example/track.png).',
    "- [X-02] Plain `<b>code</b>` and [safe](https://example.com/).",
    "",
    "## Examples",
    "- [X-01] An example <iframe src=\"http://evil.example\"></iframe>.",
    "",
    "## Rationale",
    "<div onclick=\"alert(1)\">Because</div>",
    "",
    "<script>alert('section')</script>",
    "",
    "[click](data:text/html,<script>alert(1)</script>)",
    "",
  ].join("\n"),
});

test("hostile spec content travels as text nodes, never as markup or a followable link", async () => {
  const { get } = testApp(project({ "specs/evil.md": HOSTILE }));
  const { document: doc } = DocumentResponseSchema.parse((await get(`${API.document}?key=evil.doc`)).body);

  // The model has no HTML field at all: every node is one of a closed set of types.
  const types = new Set<string>();
  const links: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    assert.equal(n["html"], undefined);
    if (typeof n["t"] === "string") types.add(n["t"]);
    if (n["t"] === "link") links.push(String(n["url"]));
    Object.values(n).forEach(walk);
  };
  walk(doc);
  for (const t of types) assert.ok(["p", "text", "raw", "code", "link", "dead", "ref", "em", "strong"].includes(t), t);
  assert.deepEqual(links, ["https://example.com/"], "only http, https and mailto survive as links");

  const rule = doc.rules[0]!;
  const text = JSON.stringify(rule.rich);
  assert.ok(text.includes('"t":"raw","v":"<script>"'), "script markup is a raw text node");
  assert.ok(text.includes('"t":"dead","url":"javascript:alert(1)"'), "a javascript: link is dead");
  assert.ok(text.includes('"t":"raw","v":"[image: img]"'), "an image is its alt text and is never fetched");
  assert.ok(!text.includes("track.png"));
  assert.ok(JSON.stringify(doc.sections).includes('"t":"dead","url":"data:text/html,'));
  assert.ok(JSON.stringify(doc.preamble).includes('"t":"raw"'));

  // The JSON response cannot be mistaken for a page.
  const { app, page, url: at } = testApp(project({ "specs/evil.md": HOSTILE }));
  const res = await app.inject({ method: "GET", url: at(`${API.document}?key=evil.doc`), headers: page });
  assert.match(String(res.headers["content-type"]), /^application\/json/);
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  ProjectSummarySchema.parse((await get(API.project)).body);
});

test("the web app never injects HTML", () => {
  const dir = join(PROJECT_ROOT, "src", "web");
  const offenders: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(tsx?|html)$/.test(entry.name)) {
        const source = readFileSync(path, "utf8");
        if (/dangerouslySetInnerHTML|\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/.test(source)) offenders.push(path);
        if (/\b(?:src|href)=["']https?:\/\//.test(source)) offenders.push(`${path} (loads from another host)`);
      }
    }
  };
  walk(dir);
  assert.deepEqual(offenders, []);
});

function httpGet(port: number, path: string, headers: Record<string, string> = {}, host = "127.0.0.1"): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host, port, path, headers, timeout: 1500 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

test("the server listens on 127.0.0.1 only and checks Host against its port", async () => {
  const server = await startServer({ projectRoot: project(SIMPLE), registryDir: registryDir(), port: 0, webRoot: null });
  onCleanup(server.close);
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.match(server.launchUrl, /^http:\/\/127\.0\.0\.1:\d+\/#token=[\w-]{40,}&project=[a-z0-9]{12}$/);
  const secret = secretOf(server);
  const cookie = `${sessionCookieName(server.port)}=${secret}`;
  const projectUrl = projectApi(server.projectId!, API.project);
  const ok = await httpGet(server.port, projectUrl, { cookie });
  assert.equal(ok.status, 200);
  assert.equal((await httpGet(server.port, projectUrl, { cookie, host: `127.0.0.1:${server.port + 1}` })).status, 403);
  assert.equal((await httpGet(server.port, projectUrl, { cookie, host: "evil.example" })).status, 403);
  assert.equal((await httpGet(server.port, projectUrl)).status, 401);

  // Not reachable on any other address of this machine.
  const others = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal)
    .map((a) => a.address);
  for (const address of others) {
    await assert.rejects(httpGet(server.port, projectUrl, { cookie }, address), `reachable on ${address}`);
  }
});

test("an open page is told when a spec file changes on disk", async () => {
  const dir = project(SIMPLE);
  const server = await startServer({ projectRoot: dir, registryDir: registryDir(), port: 0, webRoot: null, pollMs: 40 });
  onCleanup(server.close);
  const secret = secretOf(server);
  const cookie = `${sessionCookieName(server.port)}=${secret}`;

  const events: string[] = [];
  let finish: (() => void) | null = null;
  const done = new Promise<void>((resolve) => (finish = resolve));
  const req = request({ host: "127.0.0.1", port: server.port, path: projectApi(server.projectId!, API.events), headers: { cookie } }, (res) => {
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers["content-type"]), /^text\/event-stream/);
    res.setEncoding("utf8");
    let buffer = "";
    res.on("data", (chunk: string) => {
      buffer += chunk;
      for (let i = buffer.indexOf("\n\n"); i >= 0; i = buffer.indexOf("\n\n")) {
        const block = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (!data) continue;
        const event = ServerEventSchema.parse(JSON.parse(data));
        if (event.type !== "hello" && event.type !== "specs-changed") continue;
        events.push(`${event.type}:${event.revision}`);
        if (event.type === "hello") {
          setTimeout(() => writeFileSync(join(dir, "specs/a.md"), spec({ body: "## Requirements\n- [A-01] One, edited.\n- [A-02] Two.\n" })), 120);
        } else finish?.();
      }
    });
  });
  req.end();
  await done;
  req.destroy();
  assert.equal(events.length, 2);
  assert.match(events[0]!, /^hello:/);
  assert.match(events[1]!, /^specs-changed:/);
  assert.notEqual(events[0]!.split(":")[1], events[1]!.split(":")[1]);
  const after = await httpGet(server.port, projectApi(server.projectId!, `${API.document}?key=combat.weapons`), { cookie });
  const { document: doc, revision } = DocumentResponseSchema.parse(JSON.parse(after.body));
  assert.equal(doc.rules.length, 2);
  assert.equal(revision, events[1]!.split(":")[1]);
});

test("serving never writes into the project", async () => {
  const dir = project(SIMPLE);
  const { get } = testApp(dir);
  await get(API.project);
  await get(API.documents);
  await get(`${API.search}?q=one`);
  assert.deepEqual(readdirSync(dir), ["specs"]);
  assert.deepEqual(readdirSync(join(dir, "specs")), ["a.md"]);
  assert.equal(existsSync(join(dir, ".speckeeper")), false);
});

test("serve is a registered command and rejects a bad port", async () => {
  let out = "";
  let err = "";
  const io = { cwd: project(SIMPLE), stdout: (t: string) => (out += t), stderr: (t: string) => (err += t) };
  assert.equal(await main(["help"], io), 0);
  assert.match(out, /speckeeper serve \[--port N\] \[--no-open\]/);
  assert.equal(await main(["serve", "--port", "abc"], io), 2);
  assert.match(err, /--port must be a number/);
});

test("the page asked for at localhost is sent on to 127.0.0.1, where the browser's session is; the API is never redirected", async () => {
  const web = mkdtempSync(join(tmpdir(), "speckeeper-web-"));
  onCleanup(() => rmSync(web, { recursive: true, force: true }));
  writeFileSync(join(web, "index.html"), "<!doctype html><html><head><title>t</title></head><body></body></html>");
  const { app, page, url: at } = testApp(project(SIMPLE), { webRoot: web });
  const get = (url: string, headers: Record<string, string>, method: "GET" | "HEAD" = "GET") => app.inject({ method, url, headers });

  // Before any admission check: a browser with no cookie for `localhost` is sent on all the same, path and query kept.
  for (const [url, host] of [["/", "localhost:4747"], ["/?x=1", "localhost:4747"], ["/assets/app.js", "LOCALHOST:4747"]] as const) {
    const res = await get(url, { host });
    assert.equal(res.statusCode, 307, `${host}${url}`);
    assert.equal(res.headers["location"], `http://127.0.0.1:4747${url}`);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.body, "");
  }
  assert.equal((await get("/", { host: "localhost:4747" }, "HEAD")).statusCode, 307);
  // At 127.0.0.1 the page is served, with no redirect.
  const home = await get("/", { host: HOST });
  assert.deepEqual([home.statusCode, home.headers["location"]], [200, undefined]);
  // The redirect leads nowhere but to this server: a path cannot name another host.
  for (const url of ["//evil.example/", "/\\evil.example"]) {
    const res = await get(url, { host: "localhost:4747" });
    assert.ok(res.statusCode !== 307 || String(res.headers["location"]).startsWith("http://127.0.0.1:4747/"), url);
    assert.ok(!String(res.headers["location"] ?? "").startsWith("http://127.0.0.1:4747//"), url);
  }
  // A foreign name is refused as before, not redirected.
  assert.equal((await get("/", { host: "evil.example:4747" })).statusCode, 403);
  assert.equal((await get("/", { host: "localhost.evil.example:4747" })).statusCode, 403);

  // API requests keep their Host and Origin checks: answered or refused where they were sent, never redirected.
  assert.equal((await get(at(API.project), { ...page, host: "localhost:4747", origin: "http://localhost:4747" })).statusCode, 200);
  assert.equal((await get(at(API.project), { ...page, host: "localhost:4747", origin: ORIGIN })).statusCode, 403);
  assert.equal((await get(API.session, { host: "localhost:4747" })).statusCode, 401);
  const post = await app.inject({ method: "POST", url: "/", headers: { host: "localhost:4747", "content-type": "application/json" }, payload: "{}" });
  assert.notEqual(post.statusCode, 307, "only reads of the page are sent on");
});

test("the page carries a command that starts the workspace from this installation, whether or not `speckeeper` is on the PATH", async () => {
  const web = mkdtempSync(join(tmpdir(), "speckeeper-web-"));
  onCleanup(() => rmSync(web, { recursive: true, force: true }));
  writeFileSync(join(web, "index.html"), "<!doctype html><html><head><title>t</title></head><body></body></html>");
  writeFileSync(join(web, "other.html"), "<html><head></head></html>");
  const { app } = testApp(project(SIMPLE), { webRoot: web });
  const launcher = join(PROJECT_ROOT, "bin/speckeeper.js");
  assert.equal(existsSync(launcher), true);
  assert.equal(LAUNCHER, launcher);
  assert.equal(SERVE_COMMAND, `node ${launcher} serve`);
  // No session is needed to read it: the lock screen is what shows it.
  const home = await app.inject({ method: "GET", url: "/", headers: { host: HOST } });
  assert.equal(home.statusCode, 200);
  assert.ok(home.body.includes(`<meta name="${SERVE_META}" content="node ${launcher} serve"></head>`), home.body);
  assert.ok(!(await app.inject({ method: "GET", url: "/other.html", headers: { host: HOST } })).body.includes(SERVE_META), "only the page itself");
  // A path with a space or markup in it stays one shell word and one attribute.
  assert.equal(shellWord("/Users/a b/it's/bin.js"), `'/Users/a b/it'\\''s/bin.js'`);
  assert.equal(withServeCommand("<head></head>", `node '/a b/"><script>x</script>' serve`), `<head><meta name="${SERVE_META}" content="node '/a b/&quot;&gt;&lt;script&gt;x&lt;/script&gt;' serve"></head>`);
});
