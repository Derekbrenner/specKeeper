import type { ReactNode } from "react";
import type { ProjectSummary } from "../../../server/shared/model.ts";
import { Icon } from "../components/Icons.tsx";
import type { IconName } from "../components/Icons.tsx";
import { CountTrio } from "../components/Label.tsx";
import { formatRoute, targetRoute } from "../router.ts";
import type { Route } from "../router.ts";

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

/** The reader's navigation: overview, needs attention, whole project, then documents by folder. */
export function Sidebar({ summary, route }: { summary: ProjectSummary; route: Route }): ReactNode {
  const combined = route.page === "reader" && route.view === "all";
  const view = route.page === "reader" ? route.view : null;
  const currentDoc = route.page === "reader" && (route.view === "doc" || route.view === "all") ? route.docKey : null;
  const { attention } = summary;
  const waiting = attention.disputes.length + attention.errors.length;
  return (
    <nav aria-label="Documents" className="space-y-5 p-3">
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
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
