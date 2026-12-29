// SpecKeeper viewer. Renders the JSON model from /api/model. Read-only.
//
// Everything that comes from a spec file reaches the page as a text node,
// through h(). The one exception is the `html` fields of the model, which the
// server renders with a whitelist and which are inserted through rich().
(() => {
  "use strict";

  // ---- Theme: follow the system unless the reader chose otherwise ----------

  const THEMES = ["auto", "light", "dark"];
  let theme = "auto";
  try {
    const saved = localStorage.getItem("speckeeper.theme");
    if (THEMES.includes(saved)) theme = saved;
  } catch {
    // Storage may be unavailable; the system setting still applies.
  }
  function applyTheme() {
    if (theme === "auto") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    const btn = document.getElementById("theme-btn");
    if (btn) {
      const name = theme === "auto" ? "follow system" : theme;
      btn.setAttribute("aria-label", `Theme: ${name}. Change theme`);
      btn.title = `Theme: ${name}`;
    }
  }
  applyTheme();

  // ---- Labels ---------------------------------------------------------------

  const LABELS = {
    confirmed: { name: "Confirmed", meaning: "A human decision", long: "A person decided this. Only a person changes it." },
    observed: { name: "Observed", meaning: "What the code does", long: "Written from the code by the model. It describes behavior and never counts as intent." },
    disputed: { name: "Disputed", meaning: "Needs a decision", long: "The code contradicts this confirmed rule. A person decides whether the change is intended or a regression." },
    superseded: { name: "Superseded", meaning: "Replaced by a newer rule", long: "Kept in History. Its ID is never reused." },
    retired: { name: "Retired", meaning: "Removed, kept for the record", long: "Kept in History. Its ID is never reused." },
    unknown: { name: "Unknown marker", meaning: "A marker this version does not know", long: "The file is read-only until the marker is fixed." },
  };
  const FILTERS = [
    { key: "confirmed", name: "Confirmed", labels: ["confirmed"] },
    { key: "observed", name: "Observed", labels: ["observed"] },
    { key: "disputed", name: "Disputed", labels: ["disputed"] },
    { key: "archived", name: "Archived", labels: ["superseded", "retired"], icon: "superseded" },
    { key: "unknown", name: "Unknown", labels: ["unknown"] },
  ];
  const filterOf = (label) => FILTERS.find((f) => f.labels.includes(label)).key;

  // ---- DOM helpers ----------------------------------------------------------

  function append(el, kids) {
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false || kid === "") continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  /** Creates an element. Children that are strings become text nodes. */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (name === "class") el.className = value;
      else if (name === "dataset") Object.assign(el.dataset, value);
      else if (name.startsWith("on")) el.addEventListener(name.slice(2), value);
      else el.setAttribute(name, value === true ? "" : String(value));
    }
    return append(el, kids);
  }

  /** Server-rendered, whitelisted HTML from a model `html` field. */
  function rich(tag, className, html) {
    const el = document.createElement(tag);
    el.className = className;
    el.innerHTML = html;
    return el;
  }

  const SVG = "http://www.w3.org/2000/svg";
  function icon(name, className) {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("class", `icon${className ? ` ${className}` : ""}`);
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(SVG, "use");
    use.setAttribute("href", `#i-${name}`);
    svg.append(use);
    return svg;
  }

  const plural = (n, word, many) => `${n} ${n === 1 ? word : many || `${word}s`}`;
  const norm = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const targetOf = (href) => norm(href.slice(1));

  // ---- State ----------------------------------------------------------------

  const state = {
    model: null,
    index: null,
    route: { view: "overview" },
    query: "",
    filters: new Set(),
    /** Target of the selected rule, e.g. `combat.weapons#LASER-01`. */
    selected: null,
    activeResult: 0,
    error: null,
  };
  let main;
  let sidebar;
  let searchInput;

  function buildIndex(model) {
    const docs = new Map();
    const targets = new Map();
    const rules = [];
    for (const doc of model.documents) {
      docs.set(doc.key, doc);
      targets.set(targetOf(doc.href), { doc, rule: null });
    }
    for (const key of model.order) {
      const doc = docs.get(key);
      for (const rule of [...doc.rules, ...doc.history]) {
        const target = targetOf(rule.href);
        if (!targets.has(target)) targets.set(target, { doc, rule });
        const hay = [rule.address || "", rule.id || "", rule.text, ...rule.examples.map((e) => e.text), doc.title, LABELS[rule.label].name]
          .join("\n")
          .toLowerCase();
        rules.push({ doc, rule, hay, target });
      }
    }
    return { docs, targets, rules, ordered: model.order.map((k) => docs.get(k)) };
  }

  function findRule(pointer) {
    const doc = state.index.docs.get(pointer.docKey);
    const rule = doc && [...doc.rules, ...doc.history].find((r) => r.key === pointer.ruleKey);
    return rule ? { doc, rule } : null;
  }

  // ---- Routes ---------------------------------------------------------------
  //
  //   #/                          overview
  //   #/attention                 what needs attention
  //   #/all                       the whole project on one page
  //   #/all/<target>              the same, scrolled to a document or rule
  //   #<doc id>                   one document
  //   #<doc id>#<RULE-ID>         one rule: the address is the link
  //   #/file/<path>[#<RULE-ID>]   a file with no usable document ID

  function parseRoute() {
    const target = norm(location.hash.replace(/^#/, ""));
    const { targets } = state.index;
    if (target === "" || target === "/") return { view: "overview" };
    if (target === "/attention") return { view: "attention" };
    if (target === "/all") return { view: "all" };
    const lookup = (t) => {
      const hit = targets.get(t);
      if (hit) return hit;
      const cut = t.lastIndexOf("#");
      const doc = cut > 0 ? targets.get(t.slice(0, cut)) : null;
      return doc && !doc.rule ? { doc: doc.doc, rule: null, missingRule: t.slice(cut + 1) } : null;
    };
    if (target.startsWith("/all/")) return { view: "all", ...(lookup(target.slice(5)) || { missing: target.slice(5) }) };
    const hit = lookup(target);
    return hit ? { view: "doc", ...hit } : { view: "notfound", target };
  }

  const hrefIn = (view, href) => (view === "all" ? `#/all/${href.slice(1)}` : href);

  // ---- Small components -----------------------------------------------------

  function badge(rule) {
    const info = LABELS[rule.label];
    return h(
      "span",
      { class: `badge badge-${rule.label}`, title: `${info.meaning}. ${info.long}` },
      icon(rule.label),
      h("span", { class: "badge-name" }, info.name),
    );
  }

  function countChips(counts, options = {}) {
    const chips = [];
    for (const label of ["disputed", "confirmed", "observed", "superseded", "retired", "unknown"]) {
      const n = counts[label];
      if (!n) continue;
      const word = LABELS[label].name.toLowerCase();
      chips.push(
        h(
          "span",
          { class: `count count-${label}`, title: `${n} ${word}` },
          icon(label),
          h("span", { class: "count-n" }, n),
          options.words ? h("span", { class: "count-word" }, ` ${word}`) : h("span", { class: "sr" }, ` ${word}`),
        ),
      );
    }
    return chips;
  }

  function problemChips(doc) {
    return [
      doc.errors ? h("span", { class: "count count-error", title: plural(doc.errors, "error") }, icon("error"), h("span", { class: "count-n" }, doc.errors), h("span", { class: "sr" }, " errors")) : null,
      doc.notes ? h("span", { class: "count count-note", title: plural(doc.notes, "note") }, icon("note"), h("span", { class: "count-n" }, doc.notes), h("span", { class: "sr" }, " notes")) : null,
    ];
  }

  function trustBar(counts) {
    const parts = [
      ["confirmed", counts.confirmed],
      ["observed", counts.observed],
      ["disputed", counts.disputed],
      ["archived", counts.superseded + counts.retired + counts.unknown],
    ].filter(([, n]) => n > 0);
    if (parts.length === 0) return null;
    const bar = h("div", { class: "trustbar", "aria-hidden": "true" });
    for (const [name, n] of parts) {
      const seg = h("span", { class: `seg seg-${name}` });
      seg.style.flexGrow = String(n);
      bar.append(seg);
    }
    return bar;
  }

  let toastTimer = 0;
  function toast(message) {
    const el = document.getElementById("toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 1800);
  }

  async function copyText(text, what) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = h("textarea", { class: "sr" });
      area.value = text;
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    toast(`Copied ${what}`);
  }

  function copyButton(text, what, content, className) {
    return h(
      "button",
      {
        type: "button",
        class: className || "copy-btn",
        title: `Copy ${what}`,
        "aria-label": `Copy ${what}: ${text}`,
        onclick: (e) => {
          e.stopPropagation();
          copyText(text, what);
        },
      },
      content,
    );
  }

  function diagItem(d, options = {}) {
    const where = `${d.path}:${d.line}:${d.column}`;
    return h(
      "li",
      { class: `diag diag-${d.severity}` },
      icon(d.severity),
      h(
        "div",
        { class: "diag-body" },
        h("span", { class: "diag-kind" }, d.severity === "error" ? "Error" : "Note"),
        " ",
        h("span", { class: "diag-msg" }, d.message),
        " ",
        h("code", { class: "diag-code" }, d.code),
        options.compact
          ? null
          : h("div", { class: "diag-where" }, d.href ? h("a", { href: d.href, class: "mono" }, where) : h("span", { class: "mono" }, where)),
      ),
    );
  }

  function mentionList(mentions) {
    return h(
      "ul",
      { class: "mentions" },
      mentions.map((m) => h("li", null, h("a", { href: hrefIn(state.route.view, m.href), class: "mono", title: m.title }, m.text))),
    );
  }

  // ---- A rule ---------------------------------------------------------------

  /**
   * Evidence, dispute details and known regressions belong here. Later phases
   * fill `rule.evidence`, `rule.dispute` and `rule.regression` in the model and
   * replace the bodies below with a designed layout.
   */
  function provenanceRows(rule) {
    const raw = (value) => h("pre", { class: "raw-json" }, JSON.stringify(value, null, 2));
    const rows = [];
    if (rule.label === "disputed" || rule.dispute) {
      rows.push([
        "Dispute",
        rule.dispute
          ? raw(rule.dispute)
          : h("span", { class: "slot" }, "Before and after behavior, the hunk and the proposed replacement are not shown yet."),
      ]);
    }
    if (rule.regression) rows.push(["Known regression", raw(rule.regression)]);
    rows.push([
      "Evidence",
      rule.evidence
        ? raw(rule.evidence)
        : h("span", { class: "slot" }, "Source paths, line ranges, tests and the commit are not shown yet."),
    ]);
    return rows;
  }

  function ruleCard(doc, rule, options = {}) {
    const view = options.view || state.route.view;
    const target = targetOf(rule.href);
    const source = `${rule.path}:${rule.line}`;
    const info = LABELS[rule.label];

    const sub = [];
    if (rule.label === "superseded" && rule.supersededBy) {
      sub.push(
        h(
          "span",
          { class: "rule-sub" },
          "by ",
          rule.supersededBy.href
            ? h("a", { href: hrefIn(view, rule.supersededBy.href), class: "mono" }, rule.supersededBy.id)
            : h("span", { class: "mono" }, rule.supersededBy.id),
        ),
      );
    }
    if (rule.label === "unknown" && rule.marker) sub.push(h("code", { class: "rule-sub" }, `{${rule.marker.raw}}`));
    if (rule.supersedes.length > 0) {
      sub.push(
        h(
          "span",
          { class: "rule-sub" },
          "replaces ",
          rule.supersedes.map((s, i) => [i ? ", " : "", h("a", { href: hrefIn(view, s.href), class: "mono" }, s.id)]),
        ),
      );
    }

    const details = [
      ["Trust", h("span", null, h("strong", null, info.name), ` — ${info.meaning.toLowerCase()}. ${info.long}`)],
      ["Address", rule.address ? copyButton(rule.address, "address", [h("span", { class: "mono" }, rule.address), icon("copy")], "copy-inline") : h("span", { class: "slot" }, "This rule has no address: the document or the rule lacks a valid ID.")],
      ["Source", copyButton(source, "path and line", [h("span", { class: "mono" }, rule.endLine > rule.line ? `${source}–${rule.endLine}` : source), icon("copy")], "copy-inline")],
      rule.mentions.length ? ["Mentions", mentionList(rule.mentions)] : null,
      rule.mentionedBy.length ? ["Mentioned by", mentionList(rule.mentionedBy)] : null,
      ...provenanceRows(rule),
    ].filter(Boolean);
    const backlinks = rule.mentionedBy.length ? ` · ${plural(rule.mentionedBy.length, "backlink")}` : "";

    return h(
      "article",
      {
        class: `rule rule-${rule.label}`,
        dataset: { target, label: rule.label },
        tabindex: "-1",
        "aria-label": `${info.name} rule ${rule.id || "without an ID"}`,
      },
      h(
        "header",
        { class: "rule-head" },
        badge(rule),
        h("a", { class: "rule-id mono", href: hrefIn(view === "all" ? "all" : "doc", rule.href), title: rule.address || undefined }, rule.id || "(no ID)"),
        sub,
        h("span", { class: "spacer" }),
        copyButton(source, "path and line", source, "rule-src mono"),
        rule.address ? copyButton(rule.address, "address", [icon("copy"), h("span", { class: "sr" }, "Copy address")], "icon-btn rule-copy") : null,
      ),
      options.showDoc ? h("div", { class: "rule-doc" }, h("a", { href: doc.href }, doc.title), doc.id ? h("span", { class: "mono" }, ` ${doc.id}`) : null) : null,
      rule.label === "disputed" ? h("p", { class: "rule-callout" }, "Needs a decision: the code no longer matches this rule.") : null,
      rich("div", "rule-text prose", rule.html),
      rule.examples.length
        ? h(
            "ul",
            { class: "examples", "aria-label": "Examples" },
            rule.examples.map((ex) => h("li", null, h("span", { class: "ex-tag" }, "Example"), rich("div", "prose", ex.html))),
          )
        : null,
      rule.diagnostics.length ? h("ul", { class: "diags" }, rule.diagnostics.map((d) => diagItem(d, { compact: true }))) : null,
      h(
        "details",
        { class: "rule-more", dataset: { dkey: `rule:${target}` } },
        h("summary", null, "Details", h("span", { class: "summary-sub" }, backlinks)),
        h("dl", { class: "facts" }, details.map(([name, value]) => [h("dt", null, name), h("dd", null, value)])),
      ),
    );
  }

  // ---- Filters --------------------------------------------------------------

  const labelShown = (label) => state.filters.size === 0 || state.filters.has(filterOf(label));

  function filterBar(counts) {
    const total = (f) => f.labels.reduce((n, l) => n + (counts[l] || 0), 0);
    return h(
      "div",
      { class: "filterbar", role: "group", "aria-label": "Show rules labeled" },
      h("span", { class: "filter-title" }, "Show"),
      FILTERS.filter((f) => total(f) > 0 || state.filters.has(f.key)).map((f) =>
        h(
          "button",
          {
            type: "button",
            class: `chip chip-${f.key}`,
            "aria-pressed": state.filters.has(f.key) ? "true" : "false",
            onclick: () => {
              if (state.filters.has(f.key)) state.filters.delete(f.key);
              else state.filters.add(f.key);
              render("filter");
            },
          },
          icon(f.icon || f.key),
          f.name,
          h("span", { class: "chip-n" }, total(f)),
        ),
      ),
      state.filters.size
        ? h("button", { type: "button", class: "chip-clear", onclick: () => (state.filters.clear(), render("filter")) }, "Show all")
        : null,
    );
  }

  // ---- A document -----------------------------------------------------------

  const REL = { depends_on: "Depends on", refines: "Refines", related_to: "Related to" };
  const REL_BACK = { depends_on: "Needed by", refines: "Refined by", related_to: "Related from" };

  function linkRows(doc) {
    const rows = [];
    const group = (links, names) => {
      for (const rel of Object.keys(names)) {
        const some = links.filter((l) => l.rel === rel);
        if (!some.length) continue;
        rows.push([
          names[rel],
          h(
            "span",
            { class: "linkset" },
            some.map((l) =>
              l.href
                ? h("a", { href: l.href, class: "doclink", title: l.target }, l.title || l.target)
                : h("span", { class: "doclink missing", title: "Not a document in this project" }, l.target, " (missing)"),
            ),
          ),
        ]);
      }
    };
    group(doc.links, REL);
    group(doc.linkedFrom, REL_BACK);
    if (doc.mentionedBy.length) rows.push(["Mentioned by", mentionList(doc.mentionedBy)]);
    if (doc.paths.length) rows.push(["Covers", h("span", { class: "linkset" }, doc.paths.map((p) => h("code", null, p)))]);
    return rows;
  }

  function attentionBox(doc) {
    const disputed = [...doc.rules, ...doc.history].filter((r) => r.label === "disputed");
    const errors = doc.diagnostics.filter((d) => d.severity === "error");
    const notes = doc.diagnostics.filter((d) => d.severity === "note");
    if (!disputed.length && !errors.length && !notes.length) return null;
    const urgent = disputed.length + errors.length > 0;
    const summary = [
      disputed.length ? plural(disputed.length, "disputed rule") : null,
      errors.length ? plural(errors.length, "error") : null,
      notes.length ? plural(notes.length, "note") : null,
    ]
      .filter(Boolean)
      .join(", ");
    return h(
      "details",
      { class: `attn ${urgent ? "attn-urgent" : "attn-quiet"}`, open: urgent, dataset: { dkey: `attn:${doc.key}` } },
      h("summary", null, h("span", { class: "attn-title" }, urgent ? "Needs attention" : "Notes"), h("span", { class: "summary-sub" }, ` ${summary}`)),
      disputed.length
        ? h(
            "ul",
            { class: "attn-disputes" },
            disputed.map((r) =>
              h("li", null, icon("disputed"), h("a", { href: hrefIn(state.route.view, r.href), class: "mono" }, r.id || "(no ID)"), h("span", { class: "attn-text" }, ` ${r.text}`)),
            ),
          )
        : null,
      errors.length + notes.length ? h("ul", { class: "diags" }, [...errors, ...notes].map((d) => diagItem(d))) : null,
    );
  }

  function docArticle(doc, options = {}) {
    const combined = Boolean(options.combined);
    const H = combined ? "h2" : "h1";
    const S = combined ? "h3" : "h2";
    const rules = doc.rules.filter((r) => labelShown(r.label));
    const history = doc.history.filter((r) => labelShown(r.label));
    const hidden = doc.rules.length + doc.history.length - rules.length - history.length;
    const facts = linkRows(doc);
    const active = doc.counts.confirmed + doc.counts.observed + doc.counts.disputed;

    return h(
      "article",
      { class: "doc", dataset: { target: targetOf(doc.href) } },
      h(
        "header",
        { class: "doc-head" },
        h("div", { class: "doc-path" }, copyButton(doc.path, "path", doc.path, "path-btn mono")),
        h(H, { class: "doc-title" }, combined ? h("a", { href: doc.href }, doc.title) : doc.title),
        h(
          "div",
          { class: "doc-meta" },
          doc.id ? copyButton(doc.id, "document ID", doc.id, "id-btn mono") : h("span", { class: "tag tag-warn" }, "no document ID"),
          doc.kind ? h("span", { class: "tag" }, doc.kind) : null,
          doc.status ? h("span", { class: `tag tag-status tag-${doc.status}` }, doc.status) : null,
          doc.writable ? null : h("span", { class: "tag tag-warn", title: "A diagnostic makes the tool treat this file as read-only" }, "read-only"),
          h("span", { class: "doc-counts" }, countChips(doc.counts, { words: true })),
        ),
        trustBar(doc.counts),
        facts.length ? h("dl", { class: "facts doc-facts" }, facts.map(([name, value]) => [h("dt", null, name), h("dd", null, value)])) : null,
      ),
      doc.state === "unreadable" ? h("p", { class: "banner banner-error" }, "This file could not be read. Its diagnostics are below.") : null,
      doc.state === "invalid" ? h("p", { class: "banner banner-error" }, "This file's front matter could not be read. It is shown as far as it parsed.") : null,
      attentionBox(doc),
      doc.preamble ? rich("div", "preamble prose", doc.preamble.html) : null,
      doc.intent ? h("section", { class: "intent" }, h(S, { class: "sec-title" }, "Intent"), rich("div", "prose lead", doc.intent.html)) : null,
      doc.rules.length
        ? h(
            "section",
            { class: "requirements" },
            h(S, { class: "sec-title" }, "Requirements", h("span", { class: "sec-count" }, plural(active, "rule"))),
            rules.map((r) => ruleCard(doc, r)),
          )
        : null,
      doc.sections.map((s) => h("section", { class: "custom" }, h(S, { class: "sec-title" }, s.name), rich("div", "prose", s.html))),
      doc.history.length
        ? h(
            "section",
            { class: "history" },
            h(S, { class: "sec-title" }, "History", h("span", { class: "sec-count" }, `${plural(doc.history.length, "archived rule")}, kept for the record`)),
            history.map((r) => ruleCard(doc, r)),
          )
        : null,
      doc.loose.length
        ? h(
            "section",
            { class: "loose" },
            h(S, { class: "sec-title" }, "Unattached items", h("span", { class: "sec-count" }, "no rule to sit under")),
            h(
              "ul",
              { class: "loose-list" },
              doc.loose.map((item) =>
                h(
                  "li",
                  null,
                  h("span", { class: "mono loose-id" }, item.id || "(no ID)"),
                  h("span", { class: "mono loose-where" }, `${doc.path}:${item.line}`),
                  rich("div", "prose", item.html),
                  item.diagnostics.length ? h("ul", { class: "diags" }, item.diagnostics.map((d) => diagItem(d, { compact: true }))) : null,
                ),
              ),
            ),
          )
        : null,
      hidden
        ? h(
            "p",
            { class: "hidden-note" },
            `${plural(hidden, "rule")} hidden by the label filter. `,
            h("button", { type: "button", class: "linklike", onclick: () => (state.filters.clear(), render("filter")) }, "Show all"),
          )
        : null,
    );
  }

  function rail(doc) {
    const all = [...doc.rules, ...doc.history];
    if (all.length < 2) return null;
    return h(
      "aside",
      { class: "rail", "aria-label": "Rules in this document" },
      h("div", { class: "rail-title" }, "Rules"),
      h(
        "ul",
        null,
        all.map((r) =>
          h(
            "li",
            null,
            h(
              "a",
              { href: r.href, class: `rail-link rail-${r.label}`, dataset: { railTarget: targetOf(r.href) }, title: `${LABELS[r.label].name}: ${r.text}` },
              icon(r.label),
              h("span", { class: "mono" }, r.id || "(no ID)"),
              h("span", { class: "sr" }, ` ${LABELS[r.label].name}`),
            ),
          ),
        ),
      ),
    );
  }

  // ---- Views ----------------------------------------------------------------

  function docRow(doc) {
    return h(
      "li",
      { class: "docrow" },
      h(
        "a",
        { href: doc.href, class: "docrow-main" },
        h("span", { class: "docrow-title" }, doc.title),
        h("span", { class: "docrow-id mono" }, doc.id || doc.path),
      ),
      h("span", { class: "docrow-tags" }, doc.kind ? h("span", { class: "tag" }, doc.kind) : null, doc.status ? h("span", { class: `tag tag-status tag-${doc.status}` }, doc.status) : null, doc.state !== "ok" ? h("span", { class: "tag tag-warn" }, "unreadable") : null),
      h("span", { class: "docrow-counts" }, countChips(doc.counts), problemChips(doc)),
    );
  }

  function attentionSummary() {
    const { attention } = state.model;
    const n = attention.disputes.length;
    const e = attention.errors.length;
    const parts = [];
    if (n) parts.push(h("li", { class: "sum-disputed" }, icon("disputed"), h("strong", null, plural(n, "disputed rule")), n === 1 ? " needs a decision" : " need a decision"));
    if (e) parts.push(h("li", { class: "sum-error" }, icon("error"), h("strong", null, plural(e, "validation error"))));
    if (attention.notes.length) parts.push(h("li", { class: "sum-note" }, icon("note"), plural(attention.notes.length, "note")));
    const urgent = n + e > 0;
    return h(
      "a",
      { class: `attn-card ${urgent ? "attn-urgent" : "attn-quiet"}`, href: "#/attention" },
      h("span", { class: "attn-title" }, urgent ? "Needs attention" : "Nothing needs a decision"),
      parts.length ? h("ul", null, parts) : h("span", { class: "summary-sub" }, "No disputes, errors or notes."),
    );
  }

  function overviewView() {
    const { model, index } = state;
    const t = model.totals.rules;
    const tile = (label, n) =>
      h("div", { class: `tile tile-${label}` }, h("div", { class: "tile-n" }, n), h("div", { class: "tile-name" }, icon(label), LABELS[label].name), h("div", { class: "tile-meaning" }, LABELS[label].meaning));
    const archived = t.superseded + t.retired;
    return h(
      "div",
      { class: "page page-wide" },
      h(
        "header",
        { class: "project-head" },
        h("h1", null, model.project.name),
        h(
          "p",
          { class: "project-sub" },
          h("span", { class: "mono" }, `${model.project.specRoot}/`),
          ` · ${plural(model.totals.documents, "document")} · ${plural(t.confirmed + t.observed + t.disputed, "rule")}`,
          archived ? ` · ${archived} archived` : "",
          model.project.lastSyncedCommit ? [" · last synced ", h("span", { class: "mono" }, model.project.lastSyncedCommit)] : null,
        ),
        h("p", { class: "project-root mono" }, model.project.root),
      ),
      h("div", { class: "tiles" }, tile("confirmed", t.confirmed), tile("observed", t.observed), tile("disputed", t.disputed)),
      trustBar(t),
      attentionSummary(),
      model.documents.length === 0 ? h("p", { class: "empty" }, `No Markdown files under ${model.project.specRoot}/ yet. Add one and this page updates.`) : null,
      model.groups.map((g) =>
        h(
          "section",
          { class: "group" },
          h("h2", { class: "group-title mono" }, `${g.folder}/`),
          h("ul", { class: "docrows" }, g.documents.map((key) => docRow(index.docs.get(key)))),
        ),
      ),
      model.documents.length ? h("p", { class: "read-all" }, h("a", { href: "#/all" }, "Read the whole project on one page")) : null,
    );
  }

  function docView(doc) {
    const { ordered } = state.index;
    const at = ordered.indexOf(doc);
    const prev = ordered[at - 1];
    const next = ordered[at + 1];
    return h(
      "div",
      { class: "page page-doc" },
      h(
        "div",
        { class: "doc-col" },
        state.route.missingRule ? h("p", { class: "banner banner-error" }, "No rule ", h("span", { class: "mono" }, state.route.missingRule), " in this document.") : null,
        filterBar(doc.counts),
        docArticle(doc),
        h(
          "nav",
          { class: "pager", "aria-label": "Documents" },
          prev ? h("a", { href: prev.href, class: "pager-prev" }, h("span", { class: "pager-dir" }, "Previous"), prev.title) : h("span"),
          next ? h("a", { href: next.href, class: "pager-next" }, h("span", { class: "pager-dir" }, "Next"), next.title) : h("span"),
        ),
      ),
      rail(doc),
    );
  }

  function allView() {
    const { model, index } = state;
    return h(
      "div",
      { class: "page" },
      h(
        "header",
        { class: "project-head" },
        h("h1", null, model.project.name),
        h("p", { class: "project-sub" }, "The whole project on one page: product intent first, then by path."),
      ),
      state.route.missing ? h("p", { class: "banner banner-error" }, "Nothing here is called ", h("span", { class: "mono" }, state.route.missing), ".") : null,
      filterBar(model.totals.rules),
      h(
        "nav",
        { class: "contents", "aria-label": "Contents" },
        h("h2", { class: "sec-title" }, "Contents"),
        h(
          "ol",
          null,
          index.ordered.map((doc) =>
            h("li", null, h("a", { href: hrefIn("all", doc.href) }, doc.title), h("span", { class: "mono contents-id" }, doc.id || doc.path), h("span", { class: "contents-counts" }, countChips(doc.counts), problemChips(doc))),
          ),
        ),
      ),
      index.ordered.map((doc) => docArticle(doc, { combined: true })),
    );
  }

  function attentionView() {
    const { attention } = state.model;
    const pointers = (title, sub, list) => {
      if (!list) return null; // Not built yet. Null is not the same as empty.
      const found = list.map(findRule).filter(Boolean);
      return h(
        "section",
        { class: "attn-section" },
        h("h2", { class: "sec-title" }, title, h("span", { class: "sec-count" }, `${found.length}`)),
        found.length ? found.map(({ doc, rule }) => ruleCard(doc, rule, { showDoc: true })) : h("p", { class: "empty" }, sub),
      );
    };
    const diags = (title, list, empty) => {
      const byPath = new Map();
      for (const d of list) byPath.set(d.path, [...(byPath.get(d.path) || []), d]);
      return h(
        "section",
        { class: "attn-section" },
        h("h2", { class: "sec-title" }, title, h("span", { class: "sec-count" }, `${list.length}`)),
        list.length
          ? [...byPath].map(([path, items]) => h("div", { class: "diag-file" }, h("h3", { class: "mono" }, path), h("ul", { class: "diags" }, items.map((d) => diagItem(d)))))
          : h("p", { class: "empty" }, empty),
      );
    };
    return h(
      "div",
      { class: "page" },
      h("header", { class: "project-head" }, h("h1", null, "Needs attention"), h("p", { class: "project-sub" }, "Disputed rules first, then validation errors and notes. Everything else is an ordinary diff.")),
      pointers("Disputed", "No rule is disputed.", attention.disputes),
      pointers("Known regressions", "No known regressions.", attention.regressions),
      pointers("Worth confirming", "Nothing waiting to be confirmed.", attention.worthConfirming),
      pointers("Edited by hand", "No observed rule was edited by hand.", attention.handEdited),
      diags("Errors", attention.errors, "No validation errors."),
      diags("Notes", attention.notes, "No notes."),
    );
  }

  // ---- Search ---------------------------------------------------------------

  function marked(text, terms) {
    const lower = text.toLowerCase();
    const ranges = [];
    for (const term of terms) {
      for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + term.length)) ranges.push([at, at + term.length]);
    }
    if (!ranges.length) return [text];
    ranges.sort((a, b) => a[0] - b[0]);
    const out = [];
    let at = 0;
    for (const [start, end] of ranges) {
      if (end <= at) continue;
      const from = Math.max(start, at);
      if (from > at) out.push(text.slice(at, from));
      out.push(h("mark", null, text.slice(from, end)));
      at = end;
    }
    if (at < text.length) out.push(text.slice(at));
    return out;
  }

  function runSearch() {
    const q = state.query.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const { index } = state;
    const docs = index.ordered.filter((d) => {
      const hay = `${d.title}\n${d.id || ""}\n${d.path}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
    const hits = [];
    let hiddenByFilter = 0;
    for (const entry of index.rules) {
      if (!terms.every((t) => entry.hay.includes(t))) continue;
      if (!labelShown(entry.rule.label)) {
        hiddenByFilter += 1;
        continue;
      }
      const id = (entry.rule.id || "").toLowerCase();
      const address = (entry.rule.address || "").toLowerCase();
      const score = address === q ? 100 : id === q ? 90 : id.startsWith(q) ? 70 : address.includes(q) ? 50 : entry.rule.text.toLowerCase().includes(q) ? 20 : 10;
      hits.push({ ...entry, score });
    }
    hits.sort((a, b) => b.score - a.score);
    return { terms, docs, hits, hiddenByFilter };
  }

  function searchView() {
    const { terms, docs, hits, hiddenByFilter } = runSearch();
    const shown = hits.slice(0, 200);
    const total = docs.length + shown.length;
    if (state.activeResult >= total) state.activeResult = Math.max(0, total - 1);
    let n = -1;
    const item = (href, kids) => {
      n += 1;
      return h("li", null, h("a", { href, class: `result${n === state.activeResult ? " active" : ""}`, dataset: { result: String(n) }, onclick: clearSearch }, kids));
    };
    const counts = { confirmed: 0, observed: 0, disputed: 0, superseded: 0, retired: 0, unknown: 0 };
    for (const entry of state.index.rules) if (terms.every((t) => entry.hay.includes(t))) counts[entry.rule.label] += 1;
    return h(
      "div",
      { class: "page" },
      h(
        "header",
        { class: "project-head" },
        h("h1", { class: "search-title" }, "Search"),
        h("p", { class: "project-sub", role: "status" }, `${plural(hits.length, "rule")}${docs.length ? ` and ${plural(docs.length, "document")}` : ""} for “${state.query.trim()}”`, hits.length > shown.length ? `, first ${shown.length} shown` : ""),
      ),
      filterBar(counts),
      docs.length
        ? h("ul", { class: "results results-docs" }, docs.map((d) => item(d.href, [h("span", { class: "result-kind" }, "Document"), h("span", { class: "result-title" }, marked(d.title, terms)), h("span", { class: "mono result-addr" }, marked(d.id || d.path, terms))])))
        : null,
      shown.length
        ? h(
            "ul",
            { class: "results" },
            shown.map(({ doc, rule }) => {
              const example = rule.examples.find((e) => terms.some((t) => e.text.toLowerCase().includes(t)) && !terms.every((t) => rule.text.toLowerCase().includes(t)));
              return item(rule.href, [
                h("span", { class: "result-top" }, badge(rule), h("span", { class: "mono result-addr" }, marked(rule.address || `${doc.path} ${rule.id || ""}`, terms)), h("span", { class: "result-doc" }, doc.title)),
                h("span", { class: "result-text" }, marked(rule.text, terms)),
                example ? h("span", { class: "result-example" }, h("span", { class: "ex-tag" }, "Example"), " ", marked(example.text, terms)) : null,
              ]);
            }),
          )
        : null,
      total === 0 ? h("p", { class: "empty" }, "Nothing matches. Search looks in rule text, examples, IDs, addresses and document titles.") : null,
      hiddenByFilter ? h("p", { class: "hidden-note" }, `${plural(hiddenByFilter, "match", "matches")} hidden by the label filter. `, h("button", { type: "button", class: "linklike", onclick: () => (state.filters.clear(), render("filter")) }, "Show all")) : null,
    );
  }

  function clearSearch() {
    state.query = "";
    state.activeResult = 0;
    searchInput.value = "";
  }

  // ---- Sidebar --------------------------------------------------------------

  function renderSidebar() {
    const { model, index, route } = state;
    const searching = state.query.trim() !== "";
    const current = (on) => (on && !searching ? "page" : null);
    const urgent = model.attention.disputes.length + model.attention.errors.length;
    const top = (href, label, on, extra) => h("li", null, h("a", { href, class: "nav-top", "aria-current": current(on), onclick: clearSearch }, h("span", null, label), extra));
    sidebar.replaceChildren();
    append(sidebar, [
      h(
        "ul",
        { class: "nav-tops" },
        top("#/", "Overview", route.view === "overview"),
        top(
          "#/attention",
          "Needs attention",
          route.view === "attention",
          urgent
            ? h("span", { class: "nav-badge nav-badge-urgent", title: `${plural(model.attention.disputes.length, "disputed rule")}, ${plural(model.attention.errors.length, "error")}` }, icon("disputed"), urgent)
            : model.attention.notes.length
              ? h("span", { class: "nav-badge", title: plural(model.attention.notes.length, "note") }, model.attention.notes.length)
              : null,
        ),
        top("#/all", "Whole project", route.view === "all"),
      ),
      model.groups.map((g) =>
        h(
          "section",
          { class: "nav-group" },
          h("h2", { class: "nav-folder mono" }, `${g.folder}/`),
          h(
            "ul",
            null,
            g.documents.map((key) => {
              const doc = index.docs.get(key);
              return h(
                "li",
                null,
                h(
                  "a",
                  { href: doc.href, class: "nav-doc", "aria-current": current(route.view === "doc" && route.doc === doc), onclick: clearSearch },
                  h("span", { class: "nav-title" }, doc.title),
                  h("span", { class: "nav-counts" }, countChips(doc.counts), problemChips(doc)),
                ),
              );
            }),
          ),
        ),
      ),
      h("p", { class: "nav-foot" }, "Read-only. Updates when spec files change."),
    ]);
  }

  // ---- Rendering ------------------------------------------------------------

  function currentView() {
    if (state.error && !state.model) return h("div", { class: "page" }, h("p", { class: "banner banner-error" }, state.error));
    if (state.query.trim() !== "") return searchView();
    const { route } = state;
    if (route.view === "overview") return overviewView();
    if (route.view === "attention") return attentionView();
    if (route.view === "all") return allView();
    if (route.view === "doc") return docView(route.doc);
    return h(
      "div",
      { class: "page" },
      h("header", { class: "project-head" }, h("h1", null, "Not found"), h("p", { class: "project-sub" }, "Nothing in this project is called ", h("span", { class: "mono" }, route.target), ".")),
      h("p", null, h("a", { href: "#/" }, "Go to the overview"), " or press ", h("kbd", null, "/"), " to search."),
    );
  }

  function byTarget(root, attr, target) {
    return [...root.querySelectorAll(`[data-${attr}]`)].find((el) => el.getAttribute(`data-${attr}`) === target) || null;
  }

  function applySelection(options = {}) {
    for (const el of main.querySelectorAll(".rule.selected")) el.classList.remove("selected");
    for (const el of main.querySelectorAll(".rail-link.current")) el.classList.remove("current");
    if (!state.selected) return null;
    const card = [...main.querySelectorAll(".rule")].find((el) => el.dataset.target === state.selected);
    if (!card) return null;
    card.classList.add("selected");
    if (options.open) card.querySelector("details.rule-more").open = true;
    const link = byTarget(main, "rail-target", state.selected);
    if (link) link.classList.add("current");
    return card;
  }

  /**
   * Draws the page. `why` decides what happens to the scroll position:
   * `route` goes to the routed rule or the top, `refresh` keeps the reader's
   * place across a model reload, anything else stays put.
   */
  function render(why) {
    const openDetails = new Set([...main.querySelectorAll("details[open][data-dkey]")].map((d) => d.dataset.dkey));
    const closedDetails = new Set([...main.querySelectorAll("details:not([open])[data-dkey]")].map((d) => d.dataset.dkey));
    let anchor = null;
    if (why === "refresh") {
      // Hold still the rule the reader is on: the selected one when it is on
      // screen, else the first rule on screen, else the document.
      const onScreen = (e) => {
        const r = e.getBoundingClientRect();
        return r.bottom > 60 && r.top < window.innerHeight;
      };
      const cards = [...main.querySelectorAll(".rule")];
      const el = cards.find((e) => e.classList.contains("selected") && onScreen(e)) || cards.find(onScreen) ||
        [...main.querySelectorAll("[data-target]")].reverse().find((e) => e.getBoundingClientRect().top <= 80);
      if (el) anchor = { target: el.dataset.target, isRule: el.classList.contains("rule"), top: el.getBoundingClientRect().top };
    }
    const scrollY = window.scrollY;

    document.title = state.model ? `${state.route.view === "doc" ? `${state.route.doc.title} · ` : ""}${state.model.project.name} specs` : "SpecKeeper";
    if (state.model) {
      document.getElementById("project-name").textContent = state.model.project.name;
      renderSidebar();
    }
    main.replaceChildren(currentView());

    if (why !== "route" && why !== "search") {
      for (const d of main.querySelectorAll("details[data-dkey]")) {
        if (openDetails.has(d.dataset.dkey)) d.open = true;
        else if (closedDetails.has(d.dataset.dkey)) d.open = false;
      }
    }
    const searching = state.query.trim() !== "";
    const card = searching ? null : applySelection({ open: why === "route" });

    if (why === "route") {
      const { route } = state;
      if (card && route.rule) {
        card.scrollIntoView({ block: "start" });
        card.classList.add("flash");
      } else if (route.view === "all" && route.doc) {
        const el = byTarget(main, "target", targetOf(route.doc.href));
        if (el) el.scrollIntoView({ block: "start" });
      } else {
        window.scrollTo(0, 0);
      }
    } else if (why === "search") {
      window.scrollTo(0, 0);
    } else if (anchor) {
      const el = [...main.querySelectorAll("[data-target]")].find((e) => e.dataset.target === anchor.target && e.classList.contains("rule") === anchor.isRule);
      if (el) window.scrollBy(0, el.getBoundingClientRect().top - anchor.top);
      else window.scrollTo(0, scrollY);
    } else {
      window.scrollTo(0, scrollY);
    }
  }

  function onRoute() {
    if (!state.index) return;
    clearSearch();
    state.route = parseRoute();
    state.selected = state.route.rule ? targetOf(state.route.rule.href) : null;
    closeNav();
    render("route");
  }

  /** Selects a rule in place: highlight it and put its address in the URL. */
  function selectCard(card, options = {}) {
    state.selected = card.dataset.target;
    applySelection({ open: options.open });
    const { view } = state.route;
    if (state.query.trim() === "" && (view === "doc" || view === "all")) {
      history.replaceState(null, "", `#${view === "all" ? "/all/" : ""}${state.selected}`);
    }
    if (options.scroll) card.scrollIntoView({ block: "nearest" });
  }

  function moveSelection(step) {
    const cards = [...main.querySelectorAll(".rule")];
    if (!cards.length) return;
    let at = cards.findIndex((c) => c.classList.contains("selected"));
    if (at < 0) {
      // Start from the first rule on screen.
      at = cards.findIndex((c) => c.getBoundingClientRect().bottom > 70);
      if (at < 0) at = 0;
    } else {
      at = Math.min(cards.length - 1, Math.max(0, at + step));
    }
    selectCard(cards[at], { scroll: true });
  }

  // ---- Data -----------------------------------------------------------------

  let loading = null;
  async function load(why) {
    if (loading) return loading;
    loading = (async () => {
      try {
        const res = await fetch("/api/model", { cache: "no-store" });
        if (!res.ok) throw new Error(`The viewer could not read the specs (${res.status}).`);
        state.model = await res.json();
        state.index = buildIndex(state.model);
        state.error = null;
        state.route = parseRoute();
        if (why === "route") state.selected = state.route.rule ? targetOf(state.route.rule.href) : null;
        render(why);
      } catch (e) {
        state.error = e instanceof Error ? e.message : String(e);
        if (!state.model) render("route");
        setLive("Cannot reach the viewer", true);
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  let liveTimer = 0;
  function setLive(text, sticky) {
    const el = document.getElementById("live");
    el.textContent = text;
    el.classList.toggle("warn", Boolean(sticky));
    clearTimeout(liveTimer);
    if (!sticky && text) liveTimer = setTimeout(() => (el.textContent = ""), 2500);
  }

  function watch() {
    const events = new EventSource("/api/events");
    events.addEventListener("revision", (e) => {
      if (document.getElementById("live").classList.contains("warn")) setLive("");
      if (state.model && e.data !== state.model.revision) load("refresh").then(() => setLive("Updated"));
    });
    events.onerror = () => setLive("Viewer stopped. Showing the last version read.", true);
  }

  // ---- Events ---------------------------------------------------------------

  function closeNav() {
    document.body.classList.remove("nav-open");
    document.getElementById("menu-btn").setAttribute("aria-expanded", "false");
  }

  function helpLegend() {
    return h(
      "dl",
      { class: "legend" },
      Object.entries(LABELS).map(([label, info]) => [h("dt", null, badge({ label })), h("dd", null, h("strong", null, info.meaning), `. ${info.long}`)]),
    );
  }

  function start() {
    main = document.getElementById("main");
    sidebar = document.getElementById("sidebar");
    searchInput = document.getElementById("search");
    applyTheme();
    document.getElementById("help-legend").append(helpLegend());

    window.addEventListener("hashchange", onRoute);

    document.getElementById("theme-btn").addEventListener("click", () => {
      theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
      try {
        localStorage.setItem("speckeeper.theme", theme);
      } catch {
        // Not saved; it still applies to this page.
      }
      applyTheme();
      toast(`Theme: ${theme === "auto" ? "follow system" : theme}`);
    });
    document.getElementById("help-btn").addEventListener("click", () => document.getElementById("help").showModal());
    document.getElementById("menu-btn").addEventListener("click", (e) => {
      const open = document.body.classList.toggle("nav-open");
      e.currentTarget.setAttribute("aria-expanded", String(open));
    });
    document.getElementById("scrim").addEventListener("click", closeNav);

    searchInput.addEventListener("input", () => {
      state.query = searchInput.value;
      state.activeResult = 0;
      render("search");
    });
    searchInput.addEventListener("keydown", (e) => {
      const results = [...main.querySelectorAll(".result")];
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!results.length) return;
        e.preventDefault();
        state.activeResult = Math.min(results.length - 1, Math.max(0, state.activeResult + (e.key === "ArrowDown" ? 1 : -1)));
        results.forEach((r, i) => r.classList.toggle("active", i === state.activeResult));
        results[state.activeResult].scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter") {
        const typed = norm(searchInput.value.trim().replace(/^#/, ""));
        const exact = state.index && typed && state.index.targets.get(typed);
        const href = exact ? (exact.rule || exact.doc).href : results[state.activeResult] && results[state.activeResult].getAttribute("href");
        if (!href) return;
        e.preventDefault();
        clearSearch();
        searchInput.blur();
        if (location.hash === href) onRoute();
        else location.hash = href;
      } else if (e.key === "Escape") {
        e.preventDefault();
        clearSearch();
        searchInput.blur();
        render("search");
      }
    });

    // A link that points at the current URL fires no hashchange.
    document.addEventListener("click", (e) => {
      const a = e.target.closest && e.target.closest("a[href^='#']");
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      let href = a.getAttribute("href");
      // Inside the combined view, links between rules stay inside it.
      if (state.route.view === "all" && state.query.trim() === "" && main.contains(a) && !href.startsWith("#/") && a.closest(".prose")) {
        href = hrefIn("all", href);
        e.preventDefault();
        if (location.hash !== href) {
          location.hash = href;
          return;
        }
      }
      if (location.hash === href || (href === "#/" && location.hash === "")) {
        e.preventDefault();
        onRoute();
      }
    });

    main.addEventListener("click", (e) => {
      const card = e.target.closest(".rule");
      if (!card || e.target.closest("a, button, summary")) return;
      if (String(window.getSelection()) !== "") return;
      selectCard(card);
    });

    document.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = e.target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target.isContentEditable) return;
      if (document.getElementById("help").open || !state.index) return;
      const go = (hash) => {
        clearSearch();
        if (location.hash === hash) onRoute();
        else location.hash = hash;
      };
      if (e.key === "/") {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      } else if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        moveSelection(e.key === "j" ? 1 : -1);
      } else if (e.key === "c") {
        const hit = state.selected && state.index.targets.get(state.selected);
        if (hit && hit.rule && hit.rule.address) copyText(hit.rule.address, "address");
      } else if (e.key === "[" || e.key === "]") {
        const { ordered } = state.index;
        const at = state.route.doc ? ordered.indexOf(state.route.doc) : -1;
        const next = ordered[at < 0 ? (e.key === "]" ? 0 : ordered.length - 1) : at + (e.key === "]" ? 1 : -1)];
        if (next) go(hrefIn(state.route.view, next.href));
      } else if (e.key === "o") go("#/");
      else if (e.key === "a") go("#/attention");
      else if (e.key === "w") go("#/all");
      else if (e.key === "?") document.getElementById("help").showModal();
      else if (e.key === "Escape") {
        if (document.body.classList.contains("nav-open")) closeNav();
        else if (state.query) {
          clearSearch();
          render("search");
        }
      }
    });

    load("route").then(watch);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
