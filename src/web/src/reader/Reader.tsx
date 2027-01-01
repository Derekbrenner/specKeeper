import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { DocumentListSchema, DocumentResponseSchema, DomainResponseSchema, ProjectSummarySchema, SearchResponseSchema } from "../../../server/shared/model.ts";
import type { Capabilities, Document, ProjectSummary, Rule, RuleLabel } from "../../../server/shared/model.ts";
import { Icon } from "../components/Icons.tsx";
import { RichProvider } from "../components/RichText.tsx";
import { RefCard } from "../components/RuleCard.tsx";
import { RuleDetail } from "../components/RuleDetail.tsx";
import { scoped } from "../api.ts";
import { navigate, useCopy, useDebounced, useMediaQuery, useResource } from "../hooks.ts";
import { FILTER_LABELS, LABELS } from "../labels.ts";
import { INBOX, formatRoute, targetRoute } from "../router.ts";
import type { Route } from "../router.ts";
import { ConceptView } from "./ConceptView.tsx";
import { DocumentView } from "./DocumentView.tsx";
import { AttentionLists, DomainButton, Overview } from "./Overview.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { WorldBody, WorldView } from "./WorldView.tsx";

type ReaderRoute = Extract<Route, { page: "reader" }>;

const SHORTCUTS: readonly [string, string][] = [
  ["/", "Search rules, IDs and addresses"],
  ["j  k", "Next and previous rule"],
  ["Enter", "Open the focused rule's details"],
  ["c", "Copy the selected rule's address"],
  ["[  ]", "Previous and next document"],
  ["Esc", "Close details, leave search"],
  ["?", "Show or hide this list"],
];

function Message({ children }: { children: ReactNode }): ReactNode {
  return <p className="py-10 text-center text-sm text-muted">{children}</p>;
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
}

function ruleCards(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-rule-card]")];
}

function findCard(docKey: string, ruleKey: string): HTMLElement | null {
  return ruleCards().find((el) => el.dataset["doc"] === docKey && el.dataset["rule"] === ruleKey) ?? null;
}

export function Reader({ route, revision, capabilities }: { route: ReaderRoute; revision: string; capabilities: Capabilities }): ReactNode {
  const wide = useMediaQuery("(min-width: 1180px)");
  const desktop = useMediaQuery("(min-width: 1024px)");
  const { copied, copy } = useCopy();
  const [labels, setLabels] = useState<ReadonlySet<RuleLabel>>(new Set());
  const [tag, setTag] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const beforeSearch = useRef<ReaderRoute>({ page: "reader", view: "overview" });

  const combined = route.view === "all";
  const docKey = route.view === "doc" || route.view === "all" ? route.docKey : null;
  const ruleKey = route.view === "doc" || route.view === "all" ? route.ruleKey : null;
  const q = route.view === "search" ? route.q : "";
  /** The World view and the page of a concept or actor are drawn from the domain model, not from a document. */
  const world = route.view === "world" || route.view === "concept";
  const conceptSlug = route.view === "concept" ? route.slug : null;
  const labelParam = [...labels].join(",");

  // --- Data: kept while newer data loads, so a file change never blanks the page.
  const project = useResource(scoped(API.project), ProjectSummarySchema, revision);
  const single = useResource(route.view === "doc" ? scoped(`${API.document}?key=${encodeURIComponent(route.docKey)}`) : null, DocumentResponseSchema, revision);
  const everything = useResource(combined ? scoped(API.documents) : null, DocumentListSchema, revision);
  // The domain document draws its model too, so the model is also read for that document and for the combined view.
  const drawsModel = world || combined || (route.view === "doc" && project.data?.domain.docKey === route.docKey);
  const model = useResource(drawsModel ? scoped(API.domain) : null, DomainResponseSchema, revision);
  const query = useDebounced(q, 60);
  const results = useResource(
    route.view === "search" ? scoped(`${API.search}?q=${encodeURIComponent(query)}${labelParam ? `&labels=${labelParam}` : ""}`) : null,
    SearchResponseSchema,
    revision,
  );

  const summary: ProjectSummary | null = project.data;
  const documents: readonly Document[] = useMemo(() => {
    if (route.view === "doc") return single.data && single.data.document.key === route.docKey ? [single.data.document] : [];
    if (route.view === "all") return everything.data?.documents ?? [];
    return [];
  }, [route, single.data, everything.data]);

  // The tags of the rules on the page, to filter by. A tag that is no longer there stops filtering.
  const tagsShown: readonly string[] = useMemo(() => {
    const all = new Set<string>();
    for (const d of documents) for (const r of d.rules) for (const [key, values] of Object.entries(r.implementation?.tags ?? {})) for (const v of values) all.add(`${key}=${v}`);
    return [...all].sort();
  }, [documents]);
  const tagOn = tag !== null && tagsShown.includes(tag) ? tag : null;

  const selected: { document: Document; rule: Rule } | null = useMemo(() => {
    if (docKey === null || ruleKey === null) return null;
    const document = documents.find((d) => d.key === docKey);
    const rule = document ? [...document.rules, ...document.history].find((r) => r.key === ruleKey) : undefined;
    return document && rule ? { document, rule } : null;
  }, [documents, docKey, ruleKey]);

  // --- Navigation
  useEffect(() => {
    if (route.view !== "search") beforeSearch.current = route;
    setMenuOpen(false);
  }, [route]);

  const select = useCallback(
    (toDoc: string, toRule: string, open: boolean) => {
      navigate(targetRoute(combined, toDoc, toRule), { replace: true });
      if (open) setDetailOpen(true);
    },
    [combined],
  );

  const onSearch = (value: string): void => {
    if (value === "" && labels.size === 0) navigate(beforeSearch.current, { replace: true });
    else navigate({ page: "reader", view: "search", q: value }, { replace: route.view === "search" });
  };

  const toggleLabel = (label: RuleLabel): void => {
    const next = new Set(labels);
    if (!next.delete(label)) next.add(label);
    setLabels(next);
    if (route.view === "search" && next.size === 0 && q === "") navigate(beforeSearch.current, { replace: true });
  };

  // The sticky bar's height varies with width; things below stick under it.
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const set = (): void => document.documentElement.style.setProperty("--reader-bar", `${el.offsetHeight}px`);
    set();
    const observer = new ResizeObserver(set);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Open a deep link: bring the rule (or the document) into view once it is on the page.
  const arrived = useRef<string | null>(null);
  const ready = documents.length > 0;
  useEffect(() => {
    const key = `${route.view}/${docKey ?? conceptSlug ?? ""}/${ruleKey ?? ""}`;
    if (arrived.current === key) return;
    if (route.view !== "doc" && route.view !== "all") {
      arrived.current = key;
      if (route.view !== "search") window.scrollTo({ top: 0 });
      return;
    }
    if (!ready) return;
    arrived.current = key;
    if (docKey !== null && ruleKey !== null) {
      const el = findCard(docKey, ruleKey);
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const visible = rect.top >= 110 && rect.bottom <= window.innerHeight - 20;
      if (document.activeElement !== el) {
        if (!visible) el.scrollIntoView({ block: "center" });
        el.focus({ preventScroll: true });
        el.classList.remove("flash");
        void el.offsetWidth;
        el.classList.add("flash");
      }
    } else if (combined && docKey !== null) {
      [...document.querySelectorAll<HTMLElement>("[data-doc-section]")].find((el) => el.dataset["docSection"] === docKey)?.scrollIntoView({ block: "start" });
    } else {
      window.scrollTo({ top: 0 });
    }
  }, [route.view, docKey, ruleKey, conceptSlug, ready, combined]);

  // --- Keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") {
        if (helpOpen) setHelpOpen(false);
        else if (menuOpen) setMenuOpen(false);
        else if (detailOpen && !wide) setDetailOpen(false);
        else if (document.activeElement === searchInput.current) {
          searchInput.current?.blur();
          if (route.view === "search") navigate(beforeSearch.current, { replace: true });
        }
        return;
      }
      if (isTyping(e.target)) return;
      const cards = ruleCards();
      const move = (delta: number): void => {
        if (cards.length === 0) return;
        const at = cards.indexOf(document.activeElement as HTMLElement);
        let next = at + delta;
        if (at < 0) {
          // Start from the first rule on screen.
          const first = cards.findIndex((el) => el.getBoundingClientRect().bottom > 120);
          next = Math.max(0, first);
        }
        const el = cards[Math.min(cards.length - 1, Math.max(0, next))];
        if (!el) return;
        el.focus({ preventScroll: true });
        el.scrollIntoView({ block: "nearest" });
        // Select it here as well: a window that is not focused sends no focus event.
        const { doc, rule } = el.dataset;
        if (doc !== undefined && rule !== undefined) select(doc, rule, false);
      };
      const step = (delta: number): void => {
        if (!summary || route.view !== "doc") return;
        const at = summary.order.indexOf(route.docKey);
        const next = summary.order[at + delta];
        if (next !== undefined) navigate({ page: "reader", view: "doc", docKey: next, ruleKey: null });
      };
      switch (e.key) {
        case "/":
          e.preventDefault();
          searchInput.current?.focus();
          searchInput.current?.select();
          break;
        case "j":
          e.preventDefault();
          move(1);
          break;
        case "k":
          e.preventDefault();
          move(-1);
          break;
        case "c":
          if (selected?.rule.address) copy(selected.rule.address);
          break;
        case "[":
          step(-1);
          break;
        case "]":
          step(1);
          break;
        case "?":
          setHelpOpen((open) => !open);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [helpOpen, menuOpen, detailOpen, wide, route, summary, selected, copy, select]);

  // --- Views
  let main: ReactNode;
  if (!summary) {
    main = <Message>{project.error ?? "Reading the specs…"}</Message>;
  } else if (route.view === "overview") {
    main = (
      <Overview
        summary={summary}
        onFilter={(label) => {
          setLabels(new Set([label]));
          navigate({ page: "reader", view: "search", q: "" });
        }}
      />
    );
  } else if (route.view === "attention") {
    main = (
      <div>
        <h2 className="text-[26px] font-semibold leading-tight tracking-tight">Needs attention</h2>
        <p className="mb-6 mt-1 text-sm text-muted">
          Disputed rules first, then what waits for a decision, then validation errors and notes, each with its file and line. Decisions are made in the{" "}
          <a className="ref" href={formatRoute(INBOX)}>Inbox</a>.
        </p>
        <AttentionLists summary={summary} />
        {summary.attention.regressions === null ? (
          <p className="mt-6 rounded-md border border-dashed border-line-strong px-3 py-2.5 text-[13px] text-muted">
            Known regressions, rules worth confirming and rules edited by hand could not be read. The Inbox says why.
          </p>
        ) : null}
      </div>
    );
  } else if (route.view === "search") {
    const data = results.data;
    main = (
      <div>
        <h2 className="text-[26px] font-semibold leading-tight tracking-tight">{q !== "" ? "Search" : "Rules by label"}</h2>
        {q === "" && labels.size === 0 ? (
          <Message>Type to search rule text, examples, IDs such as <code className="code">LASER-01</code> and addresses such as <code className="code">combat.weapons#LASER-01</code>, or pick a label above.</Message>
        ) : !data ? (
          <Message>{results.error ?? "Searching…"}</Message>
        ) : (
          <RichProvider value={{ combined: false, terms: data.terms }}>
            <p className="mb-4 mt-1 text-sm text-muted" aria-live="polite">
              {data.total} {data.total === 1 ? "rule" : "rules"}
              {data.query !== "" ? <> matching <span className="font-semibold text-ink">{data.query}</span></> : null}
              {data.labels.length > 0 ? <> labeled {data.labels.join(" or ")}</> : null}
              {data.total > data.hits.length ? `, first ${data.hits.length} shown` : ""}
            </p>
            {data.documents.length > 0 ? (
              <p className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                <span className="text-muted">Documents</span>
                {data.documents.map((d) => <a key={d.key} className="ref" href={formatRoute(targetRoute(false, d.key, null))}>{d.title}</a>)}
              </p>
            ) : null}
            <div className="space-y-2">
              {data.hits.map((hit) => <RefCard key={`${hit.docKey}#${hit.ruleKey}`} rule={hit} combined={false} example={hit.example} />)}
            </div>
            {data.total === 0 ? <Message>No rule matches. Search looks at rule text, examples, IDs and addresses.</Message> : null}
          </RichProvider>
        )}
      </div>
    );
  } else if (world) {
    // The World view (ONT-01) and a concept's page (ONT-02). A project without a model gets World's empty state.
    const domain = model.data?.domain;
    main = !domain ? (
      <Message>{model.error ?? "Reading the domain model…"}</Message>
    ) : (
      <RichProvider value={{ combined: false, terms: [] }}>
        {conceptSlug === null ? (
          // A project that has rules can have its model built or refreshed from them (ONT-04).
          <WorldView domain={domain} action={summary.totals.rules.confirmed + summary.totals.rules.observed + summary.totals.rules.disputed > 0 ? <DomainButton has={summary.domain.docKey !== null} bare /> : null} />
        ) : (
          <ConceptView domain={domain} slug={conceptSlug} />
        )}
      </RichProvider>
    );
  } else if (documents.length === 0) {
    const failure = route.view === "doc" ? single.error : everything.error;
    main = <Message>{failure ? (route.view === "doc" ? `Cannot show ${route.docKey}: ${failure}` : failure) : "Reading…"}</Message>;
  } else {
    main = (
      <RichProvider value={{ combined, terms: [] }}>
        {combined ? (
          <header className="mb-8">
            <h2 className="text-[26px] font-semibold leading-tight tracking-tight">{summary.project.name}: the whole spec</h2>
            <p className="mt-1 text-sm text-muted">Every document on one page, product intent first, then by path.</p>
            <ol className="mt-4 columns-1 gap-x-8 text-sm sm:columns-2">
              {documents.map((d) => (
                <li key={d.key} className="py-0.5">
                  <a className="ref" href={formatRoute(targetRoute(true, d.key, null))}>{d.title}</a>
                </li>
              ))}
            </ol>
          </header>
        ) : null}
        <div className={combined ? "space-y-16" : ""}>
          {documents.map((d) => (
            <DocumentView
              key={d.key}
              document={d}
              combined={combined}
              labels={labels}
              tag={tagOn}
              selectedRule={docKey === d.key ? ruleKey : null}
              copied={copied}
              onCopy={copy}
              onSelect={select}
              model={d.kind === "domain" && model.data?.domain.readable && model.data.domain.document?.docKey === d.key ? <WorldBody domain={model.data.domain} notes={false} /> : null}
            />
          ))}
        </div>
      </RichProvider>
    );
  }

  const detail = selected ? (
    <RuleDetail
      docKey={selected.document.key}
      docTitle={selected.document.title}
      rule={selected.rule}
      combined={combined}
      capabilities={capabilities}
      copied={copied}
      onCopy={copy}
      onClose={wide ? null : () => setDetailOpen(false)}
    />
  ) : null;

  return (
    <div>
      <div ref={bar} className="sticky top-12 z-20 border-b border-line bg-bg/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1560px] flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
          <button type="button" className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm lg:hidden" onClick={() => setMenuOpen(true)} aria-expanded={menuOpen}>
            <Icon name="menu" />
            Documents
          </button>
          <label className="relative min-w-40 flex-1 basis-56 lg:max-w-md">
            <span className="sr-only">Search rules</span>
            <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <input
              ref={searchInput}
              type="search"
              value={q}
              onChange={(e) => onSearch(e.target.value)}
              placeholder="Search text, IDs, addresses"
              autoComplete="off"
              spellCheck={false}
              className="w-full rounded-md border border-line bg-surface py-1.5 pl-8 pr-8 text-sm text-ink placeholder:text-faint focus:border-accent focus:outline-none"
            />
            <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded border border-line px-1 font-mono text-[11px] text-faint sm:block">/</kbd>
          </label>
          <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto py-0.5" role="group" aria-label="Filter by label">
            <span className="text-xs text-muted">Show</span>
            {FILTER_LABELS.map((label) => {
              const style = LABELS[label];
              const on = labels.has(label);
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleLabel(label)}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${
                    on ? "border-ink bg-ink text-bg [--icon-cut:var(--ink)]" : "border-line bg-surface text-muted hover:text-ink [--icon-cut:var(--surface)]"
                  }`}
                >
                  <Icon name={style.icon} className="size-3.5" />
                  {style.word}
                </button>
              );
            })}
            {labels.size > 0 ? (
              <button type="button" className="shrink-0 rounded px-1.5 py-0.5 text-xs text-accent underline" onClick={() => { setLabels(new Set()); if (route.view === "search" && q === "") navigate(beforeSearch.current, { replace: true }); }}>
                Show all
              </button>
            ) : null}
          </div>
          {tagsShown.length > 0 && (route.view === "doc" || route.view === "all") ? (
            <label className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted">
              Tag
              <select value={tagOn ?? ""} onChange={(e) => setTag(e.target.value || null)} className="max-w-[11rem] rounded-md border border-line bg-surface py-0.5 pl-1.5 pr-6 text-xs text-ink focus:border-accent focus:outline-none" data-tag-filter="">
                <option value="">any</option>
                {tagsShown.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
          ) : null}
          <button type="button" className="ml-auto hidden rounded-md px-2 py-1 text-xs text-muted hover:bg-sunken hover:text-ink sm:block" onClick={() => setHelpOpen(true)}>
            Keys <kbd className="ml-1 rounded border border-line px-1 font-mono text-[11px]">?</kbd>
          </button>
        </div>
      </div>

      <div className="mx-auto flex max-w-[1560px]">
        {desktop && summary ? (
          <div className="sticky top-[calc(3rem+var(--reader-bar,3rem))] h-[calc(100dvh-3rem-var(--reader-bar,3rem))] w-[17rem] shrink-0 overflow-y-auto border-r border-line">
            <Sidebar summary={summary} route={route} />
          </div>
        ) : null}
        <main className="min-w-0 flex-1 px-4 pb-24 pt-7 sm:px-8">
          <div className="mx-auto max-w-[46rem]">{main}</div>
        </main>
        {wide ? (
          <aside aria-label="Rule details" className="sticky top-[calc(3rem+var(--reader-bar,3rem))] h-[calc(100dvh-3rem-var(--reader-bar,3rem))] w-[21.5rem] shrink-0 overflow-y-auto border-l border-line bg-surface">
            {detail ?? (
              <div className="px-5 py-8 text-sm leading-relaxed text-muted">
                <p className="font-semibold text-ink">Rule details</p>
                <p className="mt-2">
                  {ruleKey !== null && docKey !== null && documents.length > 0
                    ? `${docKey}#${ruleKey} is not in the file any more.`
                    : "Select a rule to see what its label means, where it is written, what mentions it, and its evidence and run history."}
                </p>
                <p className="mt-3">Press <kbd className="rounded border border-line px-1 font-mono text-[11px]">j</kbd> and <kbd className="rounded border border-line px-1 font-mono text-[11px]">k</kbd> to move between rules.</p>
              </div>
            )}
          </aside>
        ) : null}
      </div>

      {!desktop && menuOpen && summary ? (
        <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label="Documents">
          <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close documents" onClick={() => setMenuOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-[min(20rem,88vw)] overflow-y-auto border-r border-line bg-bg shadow-pop">
            <div className="flex items-center justify-between px-4 pt-3">
              <span className="text-sm font-semibold">Documents</span>
              <button type="button" className="rounded p-1 text-muted hover:bg-sunken" onClick={() => setMenuOpen(false)} aria-label="Close documents"><Icon name="close" /></button>
            </div>
            <Sidebar summary={summary} route={route} />
          </div>
        </div>
      ) : null}

      {!wide && detailOpen && detail ? (
        <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label="Rule details">
          <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close rule details" onClick={() => setDetailOpen(false)} />
          <div className="absolute inset-x-0 bottom-0 max-h-[82dvh] overflow-y-auto rounded-t-xl border-t border-line bg-surface shadow-pop sm:inset-x-auto sm:inset-y-0 sm:right-0 sm:max-h-none sm:w-[24rem] sm:rounded-none sm:border-l sm:border-t-0">
            {detail}
          </div>
        </div>
      ) : null}

      {helpOpen ? (
        <div className="fixed inset-0 z-50 grid place-items-center p-4" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
          <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close shortcuts" onClick={() => setHelpOpen(false)} />
          <div className="relative w-full max-w-sm rounded-xl border border-line bg-surface p-5 shadow-pop">
            <h2 className="text-sm font-semibold">Keyboard</h2>
            <dl className="mt-3 space-y-2 text-sm">
              {SHORTCUTS.map(([keys, what]) => (
                <div key={keys} className="flex items-baseline gap-3">
                  <dt className="w-16 shrink-0 font-mono text-xs text-muted">{keys}</dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      ) : null}
    </div>
  );
}
