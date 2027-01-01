import type { ReactNode } from "react";
import type { ProjectSummary } from "../../../server/shared/model.ts";
import { Icon } from "../components/Icons.tsx";
import type { IconName } from "../components/Icons.tsx";
import { CountTrio } from "../components/Label.tsx";
import { OVERVIEW, WORLD, conceptRoute, formatRoute, targetRoute } from "../router.ts";
import type { Route } from "../router.ts";
import { subSectionAnchor } from "./subsections.ts";

function Item({ href, active, icon, children, badge }: { href: string; active: boolean; icon: IconName; children: ReactNode; badge?: ReactNode }): ReactNode {
  return (
    <a
      href={href}
      aria-current={active ? "page" : undefined}
      className={`flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm no-underline ${active ? "bg-accent-soft font-semibold text-ink" : "text-ink hover:bg-sunken"}`}
    >
      <Icon name={icon} className="size-4 text-muted" />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {badge}
    </a>
  );
}

/** The two ways into the specification: by document, or by the concepts of its domain model (ONT-01). */
function Switch({ world }: { world: boolean }): ReactNode {
  const tab = (href: string, on: boolean, icon: IconName, label: string): ReactNode => (
    <a
      href={href}
      aria-current={on ? "true" : undefined}
      className={`flex flex-1 items-center justify-center gap-1.5 rounded-[5px] px-2 py-1 text-sm no-underline outline-none focus-visible:ring-2 focus-visible:ring-accent ${on ? "bg-surface font-semibold text-ink shadow-sm" : "text-muted hover:text-ink"}`}
    >
      <Icon name={icon} className="size-4" />
      {label}
    </a>
  );
  return (
    <div className="flex gap-0.5 rounded-md border border-line bg-sunken p-0.5" role="group" aria-label="Browse by" data-reader-switch="">
      {tab(formatRoute(OVERVIEW), !world, "book", "Documents")}
      {tab(formatRoute(WORLD), world, "layers", "World")}
    </div>
  );
}

/** The navigation of the World view: the model as a whole, then its concepts and actors. */
function WorldNav({ summary, route }: { summary: ProjectSummary; route: Route }): ReactNode {
  const { domain } = summary;
  const current = route.page === "reader" && route.view === "concept" ? route.slug : null;
  const list = (title: string, type: "concept" | "actor"): ReactNode => {
    const entries = domain.entries.filter((e) => e.type === type);
    if (entries.length === 0) return null;
    return (
      <div>
        <p className="mb-1 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-faint">{title}</p>
        <ul className="space-y-0.5">
          {entries.map((e) => (
            <li key={e.slug}>
              <a
                href={formatRoute(conceptRoute(e.slug))}
                aria-current={current === e.slug ? "page" : undefined}
                className={`block truncate rounded-md px-2.5 py-1.5 text-sm no-underline ${current === e.slug ? "bg-accent-soft font-semibold" : "hover:bg-sunken"}`}
              >
                {e.name}
              </a>
            </li>
          ))}
        </ul>
      </div>
    );
  };
  return (
    <>
      <div className="space-y-0.5">
        <Item href={formatRoute(WORLD)} active={route.page === "reader" && route.view === "world"} icon="layers" badge={<span className="text-xs text-muted">{domain.transitions} transitions</span>}>The model</Item>
      </div>
      {list("Concepts", "concept")}
      {list("Actors", "actor")}
      {domain.entries.length === 0 ? (
        <p className="px-2.5 text-[13px] leading-relaxed text-muted">{domain.docKey === null ? "This project has no domain model yet." : domain.readable ? "The model names no concepts or actors." : "The model cannot be read."}</p>
      ) : null}
    </>
  );
}

/** The reader's navigation: the switch between Documents and World, then overview, needs attention, whole project and documents by folder, or the model's concepts and actors. */
export function Sidebar({ summary, route }: { summary: ProjectSummary; route: Route }): ReactNode {
  const combined = route.page === "reader" && route.view === "all";
  const view = route.page === "reader" ? route.view : null;
  const world = view === "world" || view === "concept";
  const currentDoc = route.page === "reader" && (route.view === "doc" || route.view === "all") ? route.docKey : null;
  const { attention } = summary;
  const waiting = attention.disputes.length + attention.errors.length;
  if (world) {
    return (
      <nav aria-label="World" className="space-y-5 p-3">
        <Switch world />
        <WorldNav summary={summary} route={route} />
      </nav>
    );
  }
  return (
    <nav aria-label="Documents" className="space-y-5 p-3">
      <Switch world={false} />
      <div className="space-y-0.5">
        <Item href={formatRoute({ page: "reader", view: "overview" })} active={view === "overview"} icon="home">Overview</Item>
        <Item
          href={formatRoute({ page: "reader", view: "attention" })}
          active={view === "attention"}
          icon="alert"
          badge={
            waiting > 0 ? (
              <span className="rounded-full bg-disputed px-1.5 text-xs font-bold text-on-disputed" title={`${attention.disputes.length} disputed, ${attention.errors.length} errors`}>{waiting}</span>
            ) : attention.notes.length > 0 ? (
              <span className="text-xs text-muted">{attention.notes.length} notes</span>
            ) : null
          }
        >
          Needs attention
        </Item>
        <Item href={formatRoute({ page: "reader", view: "all", docKey: null, ruleKey: null })} active={combined && currentDoc === null} icon="layers">Whole project</Item>
      </div>
      {summary.groups.map((group) => (
        <div key={group.folder}>
          <p className="mb-1 px-2.5 font-mono text-[11px] text-faint">{group.folder}/</p>
          <ul className="space-y-0.5">
            {group.documents.map((doc) => {
              const active = currentDoc === doc.key;
              return (
                <li key={doc.key}>
                  <a
                    href={formatRoute(targetRoute(combined, doc.key, null))}
                    aria-current={active ? "page" : undefined}
                    className={`block rounded-md px-2.5 py-1.5 no-underline ${active ? "bg-accent-soft" : "hover:bg-sunken"}`}
                  >
                    <span className={`flex items-center gap-1.5 text-sm ${active ? "font-semibold" : ""}`}>
                      <span className="min-w-0 flex-1 truncate">{doc.title}</span>
                      {doc.errors > 0 ? (
                        <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-error" title={`${doc.errors} validation ${doc.errors === 1 ? "error" : "errors"}`}>
                          <Icon name="error" className="size-3.5" />
                          {doc.errors}
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-0.5 flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate font-mono text-[11px] text-muted">{doc.id ?? doc.path.slice(doc.folder.length + 1)}</span>
                      <CountTrio counts={doc.counts} compact />
                    </span>
                  </a>
                  {/* The contents of the document that is open: its sub-sections of Requirements, in file order (UI-18). */}
                  {active && doc.subsections.length > 0 ? (
                    <ul aria-label={`Sub-sections of ${doc.title}`} className="mb-1 ml-2.5 mt-0.5 space-y-px border-l border-line pl-2">
                      {doc.subsections.map((sub) => (
                        <li key={sub.line}>
                          <a
                            href={formatRoute(targetRoute(combined, doc.key, null))}
                            className="flex items-baseline gap-2 rounded px-2 py-1 text-[13px] text-muted no-underline hover:bg-sunken hover:text-ink"
                            onClick={(event) => {
                              // The document is on the page already: go to the heading there instead of to its top.
                              const heading = document.getElementById(subSectionAnchor(doc.key, sub.line));
                              if (!heading) return;
                              event.preventDefault();
                              heading.scrollIntoView({ block: "start" });
                            }}
                          >
                            <span className="min-w-0 flex-1 truncate">{sub.name}</span>
                            <span className="text-[11px] text-faint">{sub.rules}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
