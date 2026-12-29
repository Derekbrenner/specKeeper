import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { main } from "../../src/cli/main.ts";
import type { ViewModel } from "../../src/viewer/model.ts";
import { LOOPBACK, startViewer } from "../../src/viewer/server.ts";
import type { Viewer } from "../../src/viewer/server.ts";
import { OWN_SPEC, PROJECT_ROOT, project } from "./helpers.ts";

const viewers: Viewer[] = [];
after(async () => {
  for (const v of viewers) await v.close();
});

async function viewer(location: { projectRoot: string; specRoot: string }): Promise<Viewer> {
  const v = await startViewer({ location, port: 0, pollMs: 40 });
  viewers.push(v);
  return v;
}

test("serves the page, its assets and the model on an ephemeral loopback port", async () => {
  const v = await viewer({ projectRoot: OWN_SPEC, specRoot: "specs" });
  assert.match(v.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal(new URL(v.url).hostname, LOOPBACK);

  const page = await fetch(v.url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type")!, /^text\/html/);
  const csp = page.headers.get("content-security-policy")!;
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  const html = await page.text();
  assert.match(html, /<script src="\/app\.js"><\/script>/);
  // Self-contained: nothing is loaded from another host, and no inline script or handlers.
  assert.equal(/(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(html), false);
  assert.equal(/<script(?![^>]*\ssrc=)[^>]*>/i.test(html), false);
  assert.equal(/\son[a-z]+\s*=/i.test(html), false);

  for (const [path, type] of [["app.js", "text/javascript"], ["app.css", "text/css"], ["favicon.svg", "image/svg+xml"]] as const) {
    const res = await fetch(new URL(path, v.url));
    assert.equal(res.status, 200, path);
    assert.ok(res.headers.get("content-type")!.startsWith(type), path);
    const body = await res.text();
    assert.equal(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(body.replace(/http:\/\/127\.0\.0\.1/g, "")), false, `${path} names no other host`);
  }

  const res = await fetch(new URL("api/model", v.url));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /^application\/json/);
  const model = (await res.json()) as ViewModel;
  assert.ok(model.totals.documents >= 8);
  assert.match(model.revision, /^[0-9a-f]{16}$/);
  assert.ok(model.documents.some((d) => d.key === "keeper.format"));
});

test("refuses writes, unknown paths, path traversal and foreign hosts", async () => {
  const v = await viewer({ projectRoot: OWN_SPEC, specRoot: "specs" });
  assert.equal((await fetch(new URL("api/model", v.url), { method: "POST", body: "{}" })).status, 405);
  assert.equal((await fetch(new URL("package.json", v.url))).status, 404);
  assert.equal((await fetch(`${v.url}..%2f..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(`${v.url}page/../../../package.json`)).status, 404);

  const status = await new Promise<number>((resolve, reject) => {
    const req = request({ host: LOOPBACK, port: v.port, path: "/api/model", headers: { Host: "evil.example" } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(status, 403);
});

test("reads files fresh and announces changes on the event stream", async () => {
  const location = project({ "specs/combat/weapons.md": { copy: "fixtures/document/expected.md" } });
  const v = await viewer(location);
  const get = async (): Promise<ViewModel> => (await (await fetch(new URL("api/model", v.url))).json()) as ViewModel;
  const before = await get();
  assert.equal(before.documents[0]!.counts.observed, 3);

  const abort = new AbortController();
  const stream = await fetch(new URL("api/events", v.url), { signal: abort.signal });
  assert.match(stream.headers.get("content-type")!, /^text\/event-stream/);
  const reader = stream.body!.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  const revisions = (): string[] => [...seen.matchAll(/event: revision\ndata: ([0-9a-f]+)\n\n/g)].map((m) => m[1]!);
  const until = async (count: number): Promise<void> => {
    const deadline = Date.now() + 5000;
    while (revisions().length < count) {
      assert.ok(Date.now() < deadline, `timed out waiting for revision ${count}; saw ${JSON.stringify(seen)}`);
      const { value, done } = await reader.read();
      if (done) break;
      seen += decoder.decode(value, { stream: true });
    }
  };
  await until(1);
  assert.equal(revisions()[0], before.revision);

  // An editor saves the file with LASER-01 confirmed.
  const path = join(location.projectRoot, "specs/combat/weapons.md");
  writeFileSync(path, readFileSync(join(PROJECT_ROOT, "fixtures/document/expected-confirmed.md")));
  await until(2);
  const after = await get();
  assert.notEqual(after.revision, before.revision);
  assert.equal(revisions().at(-1), after.revision);
  assert.equal(after.documents[0]!.counts.confirmed > 0, true);
  abort.abort();

  // The viewer wrote nothing.
  const { readdirSync } = await import("node:fs");
  assert.deepEqual(readdirSync(location.projectRoot), ["specs"]);
});

test("`speckeeper view` is registered and rejects a bad port", async () => {
  let out = "";
  let err = "";
  const io = { cwd: PROJECT_ROOT, stdout: (t: string) => (out += t), stderr: (t: string) => (err += t) };
  assert.equal(await main(["help"], io), 0);
  assert.match(out, /speckeeper view \[--port N\] \[--no-open\]/);
  assert.equal(await main(["view", "--port", "http"], io), 2);
  assert.match(err, /--port must be a number/);
  assert.equal(await main(["view", "--bogus"], io), 2);
});
