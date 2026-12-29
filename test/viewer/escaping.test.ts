import assert from "node:assert/strict";
import { test } from "node:test";
import { ALLOWED_ATTRIBUTES, ALLOWED_TAGS, renderInline, renderMarkdown } from "../../src/viewer/markdown.ts";
import { doc, htmlFields, model, project } from "./helpers.ts";

const HOSTILE = `---
schema: 1
id: evil
kind: behavior
status: draft
title: "<script>alert('title')</script><img src=x onerror=alert(1)>"
paths:
  - "<svg onload=alert(1)>"
---

<script>alert("preamble")</script>

<div onclick="alert(1)">block html</div>

## Intent
Plain <b>bold</b> <img src="http://evil.example/x.png" onerror="alert(1)"> and <script>alert("intent")</script>.
[click](javascript:alert(1)) [data](data:text/html,<script>alert(1)</script>) [vb](vbscript:x) [ok](https://example.com/?a=1&b="2")
![tracker](http://evil.example/pixel.png "t") <a href="javascript:alert(1)">raw anchor</a>
<iframe src="http://evil.example"></iframe>

## Requirements
- [XSS-01] {observed} Text with <script>alert("rule")</script> and \`<img src=x onerror=alert(1)>\` and "quotes" & ampersands.
- [XSS-02] A [link](JaVaScRiPt:alert(1)) and <style>body{display:none}</style> and evil#XSS-01" onmouseover="alert(1).
- [<img src=x onerror=alert(1)>] Bad ID.

## Examples
- [XSS-01] Given <svg/onload=alert(1)>, nothing runs.

## Rationale <script>alert("heading")</script>

| a | b |
|---|---|
| <script>alert("cell")</script> | \`<b>\` |

\`\`\`html" onload="alert(1)
<script>alert("fence")</script>
\`\`\`
`;

function assertSafe(html: string, where: string): void {
  for (const m of html.matchAll(/<\/?([A-Za-z][A-Za-z0-9-]*)((?:\s+[^<>]*)?)>/g)) {
    assert.ok(ALLOWED_TAGS.includes(m[1]!), `${where}: tag <${m[1]}> in ${html}`);
    const attributes = m[2] ?? "";
    for (const a of attributes.matchAll(/([^\s"=]+)\s*=\s*"([^"]*)"/g)) {
      assert.ok(ALLOWED_ATTRIBUTES.includes(a[1]!), `${where}: attribute ${a[1]} in ${m[0]}`);
      if (a[1] === "href") assert.match(a[2]!, /^(#|https?:\/\/|mailto:)/, `${where}: href ${a[2]}`);
    }
    // Nothing is left over once the quoted attributes are removed.
    assert.equal(attributes.replace(/\s+[^\s"=]+\s*=\s*"[^"]*"/g, "").trim(), "", `${where}: stray attribute text in ${m[0]}`);
  }
  // Every "<" that remains opens one of the tags checked above.
  assert.equal(html.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*)?>/g, "").includes("<"), false, `${where}: stray "<"`);
}

test("a hostile spec file cannot put markup or script into the model", async () => {
  const m = await model(project({ "specs/evil.md": HOSTILE, "specs/<img src=x onerror=alert(1)>.md": "## Requirements\n- [A-01] x\n" }));
  const fields = htmlFields(m);
  assert.ok(fields.length >= 8, "the hostile text reached the rendered fields");
  for (const { path, html } of fields) assertSafe(html, path);

  const all = fields.map((f) => f.html).join("\n");
  assert.equal(/<script|<img|<iframe|<svg|<style|<div|<b>/i.test(all), false);
  assert.equal(/href="(?!#|https?:\/\/|mailto:)/i.test(all), false);
  assert.equal(/\son[a-z]+\s*=\s*"/i.test(all.replace(/&#\d+;/g, "")), false, "no event handler attributes");
  // The text is still there to read, escaped.
  assert.match(all, /&#60;script&#62;<\/code>alert\(&#34;rule&#34;\)<code class="raw-html">&#60;\/script&#62;/);
  assert.match(all, /href="https:\/\/example\.com\/\?a=1&#38;b=&#34;2&#34;"/);
  assert.match(all, /\[image: tracker\]/);

  // Front matter and IDs stay data: they are plain strings for the page to set as text.
  const evil = doc(m, "evil");
  assert.equal(evil.title, "<script>alert('title')</script><img src=x onerror=alert(1)>");
  assert.equal(evil.rules[2]!.id, "<img src=x onerror=alert(1)>");
  assert.equal(evil.rules[2]!.address, null);
  // Every href the page will use is a fragment of the viewer itself.
  for (const d of m.documents) {
    assert.match(d.href, /^#[^"'<>\s]*$/);
    for (const r of [...d.rules, ...d.history]) assert.match(r.href, /^#[^"'<>\s]*$/);
  }
});

test("the renderer links only what resolves and only safe schemes", () => {
  const options = {
    linkAddress: (docId: string, localId: string | null) =>
      docId === "a.b" ? { href: localId ? `#a.b#${localId}` : "#a.b", kind: localId ? ("rule" as const) : ("document" as const) } : null,
    linkLocalId: (id: string) => (id === "X-02" ? { href: "#a.b#X-02", kind: "rule" as const } : null),
  };
  assert.equal(
    renderInline("See a.b#X-01, `a.b#X-01`, X-02, UTF-8, other.doc#Y-01 and a.b.", options),
    'See <a class="ref ref-rule" href="#a.b#X-01">a.b#X-01</a>, <code><a class="ref ref-rule" href="#a.b#X-01">a.b#X-01</a></code>, ' +
      '<a class="ref ref-rule" href="#a.b#X-02">X-02</a>, UTF-8, other.doc#Y-01 and <a class="ref ref-document" href="#a.b">a.b</a>.',
  );
  assert.equal(renderInline("[x](ftp://h/f) [y](//evil.example/a)"), '<span class="dead-link" title="ftp://h/f">x</span> <span class="dead-link" title="//evil.example/a">y</span>');
  assert.equal(renderMarkdown("<!-- a comment -->\n\ntext"), "<p>text</p>\n");
  assert.equal(renderMarkdown("# Title", { headingShift: 1 }), "<h2>Title</h2>\n");
});
