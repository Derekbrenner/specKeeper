import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Capabilities, Session, TrackedProject } from "../../server/shared/model.ts";
import { API } from "../../server/shared/api.ts";
import { OpenTerminalResponseSchema } from "../../server/shared/model.ts";
import { currentSession, onLocked, postJson, scoped, signIn } from "./api.ts";
import { Icon } from "./components/Icons.tsx";
import type { IconName } from "./components/Icons.tsx";
import { PRIMARY, QUIET, failure } from "./components/ui.ts";
import { useAppRoute, useCopy, useRevision } from "./hooks.ts";
import { Activity } from "./pages/Activity.tsx";
import { AddProject } from "./pages/AddProject.tsx";
import { Inbox } from "./pages/Inbox.tsx";
import { Projects, useProjects } from "./pages/Projects.tsx";
import { Start } from "./pages/Start.tsx";
import { Plans } from "./plans/Plans.tsx";
import { Reader } from "./reader/Reader.tsx";
import { Requirements } from "./requirements/Requirements.tsx";
import { ACTIVITY, ADD, INBOX, OVERVIEW, PLANS, PROJECTS, REQUIREMENTS, formatAppRoute, formatRoute, launchLink, projectHref, runRoute } from "./router.ts";
import type { Route } from "./router.ts";
import { asked } from "./runs/format.ts";
import { useLiveRuns } from "./runs/live.ts";
import { stepText } from "./runs/parts.tsx";
import { AutomaticIndicator } from "./sync/SyncPanel.tsx";

type Connection = { state: "connecting" } | { state: "locked"; reason: string | null } | { state: "ready"; session: Session };

/**
 * Signs in. The link `serve` opens carries the installation's secret in its
 * fragment, and the project to open; the secret is exchanged for a session
 * cookie that lasts, and removed from the address bar. After that the plain
 * address works, also when the server has restarted.
 */
let connecting: Promise<Connection> | null = null;
function connect(): Promise<Connection> {
  // Once per page load: the link is used up by the first attempt.
  connecting ??= connectOnce();
  return connecting;
}

function show(hash: string): void {
  window.history.replaceState(null, "", `${window.location.pathname}${hash}`);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

async function connectOnce(): Promise<Connection> {
  const link = launchLink(window.location.hash);
  // The bare address opens the project `serve` was started in, if any; a link to anywhere else is kept.
  const bare = window.location.hash === "" || window.location.hash === "#";
  let stale = false;
  if (link !== null) {
    show(link.project === null ? formatAppRoute(PROJECTS) : projectHref(link.project));
    try {
      return { state: "ready", session: await signIn(link.token) };
    } catch {
      // An old link, from before the secret was replaced. This browser may have been let in since.
      stale = true;
    }
  }
  try {
    const session = await currentSession();
    if (session === null) return { state: "locked", reason: stale ? "That link no longer works: the workspace's secret has been replaced since it was made." : null };
    if (bare && session.launchProject !== null) show(projectHref(session.launchProject));
    return { state: "ready", session };
  } catch (e) {
    return { state: "locked", reason: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The command that lets this browser in. The server writes the one that works on this computer into the page
 * (`node <its own launcher> serve`): `speckeeper` alone is only a command where the package has been linked.
 */
const SERVE = document.querySelector('meta[name="speckeeper-serve"]')?.getAttribute("content") || "speckeeper serve";

/** For a browser that has never been let in. One action gets in: running `serve`, which opens this page signed in. */
function Locked({ reason, onSession }: { reason: string | null; onSession: (session: Session) => void }): ReactNode {
  const { copied, copy } = useCopy();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  // `serve` lets the browser in from a tab of its own; this one follows when it is looked at again.
  useEffect(() => {
    const check = (): void => {
      if (document.visibilityState !== "visible") return;
      currentSession().then((session) => session !== null && onSession(session), () => undefined);
    };
    // The link opened in this very tab changes only the fragment, so the page is not loaded again.
    const linked = (): void => {
      const link = launchLink(window.location.hash);
      if (link === null) return;
      show(link.project === null ? formatAppRoute(PROJECTS) : projectHref(link.project));
      signIn(link.token).then(onSession, () => undefined);
    };
    const timer = window.setInterval(check, 3000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("hashchange", linked);
    return () => {
      window.removeEventListener("hashchange", linked);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [onSession]);
  const paste = (): void => {
    const token = /(?:#token=)?([A-Za-z0-9_-]{20,})(?:&project=[a-z0-9]+)?\s*$/.exec(value.trim())?.[1];
    if (!token) return setError("That does not look like the link.");
    signIn(token).then(onSession, () => setError("The server did not accept that link. Run the command above for a new one."));
  };
  return (
    <main className="mx-auto max-w-lg px-5 py-20">
      <p className="inline-flex items-center gap-2 text-sm font-semibold text-muted"><Icon name="lock" /> SpecKeeper</p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight">This browser has not been let in yet</h1>
      <p className="mt-3 leading-relaxed text-muted">Run this in a terminal. It opens this page signed in, and from then on this address just works in this browser, also after a restart.</p>
      <div className="mt-4 flex items-center gap-2 rounded-md border border-line-strong bg-surface px-3 py-2">
        <code data-serve-command="" className="min-w-0 flex-1 font-mono text-sm [overflow-wrap:anywhere]">{SERVE}</code>
        <button type="button" className={QUIET} onClick={() => copy(SERVE)}>{copied === SERVE ? "Copied" : "Copy"}</button>
      </div>
      {reason ? <p className="mt-3 text-sm text-muted">{reason}</p> : null}
      <p className="mt-4 text-xs leading-relaxed text-faint">
        The workspace shows your code's specification and can start runs that send code to a model, so it only answers a browser that holds the secret kept on this computer. Nothing needs to be copied or pasted: the command passes it on.
      </p>
      <details className="mt-4 text-xs text-muted">
        <summary className="cursor-pointer select-none hover:text-ink">Opening it in another browser?</summary>
        <p className="mt-2 leading-relaxed">Run <code className="code [overflow-wrap:anywhere]">{SERVE} --no-open</code>, which prints the link, and paste it here.</p>
        <div className="mt-2 flex gap-2">
          <input aria-label="Link" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" spellCheck={false} className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs focus:border-accent focus:outline-none" />
          <button type="button" className={QUIET} onClick={paste}>Open</button>
        </div>
        {error ? <p className="mt-2 text-error" role="alert">{error}</p> : null}
      </details>
    </main>
  );
}

const AREAS: readonly { page: Route["page"]; label: string; icon: IconName; route: Route }[] = [
  { page: "reader", label: "Reader", icon: "book", route: OVERVIEW },
  { page: "requirements", label: "Requirements", icon: "list", route: REQUIREMENTS },
  { page: "plans", label: "Plans", icon: "plan", route: PLANS },
  { page: "inbox", label: "Inbox", icon: "inbox", route: INBOX },
  { page: "activity", label: "Activity", icon: "activity", route: ACTIVITY },
];

/**
 * Says, wherever the person is, that a run is at work: it holds the project's
 * lock, so decisions in the inbox are refused until it ends. Links to the run.
 */
function RunningIndicator(): ReactNode {
  const { running } = useLiveRuns();
  const run = running[0];
  if (!run) return null;
  const { progress } = run;
  const count = progress !== null && progress.done !== null && progress.total !== null ? `${progress.done}/${progress.total}` : null;
  return (
    <a
      href={formatRoute(runRoute(run.id))}
      data-running-indicator={run.id}
      title={`${asked(run)} is running: ${stepText(run)}. It holds the project's lock until it ends. Open the run.`}
      className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-accent bg-accent-soft px-2.5 py-0.5 text-xs font-medium text-accent no-underline hover:underline"
    >
      <Icon name="activity" className="size-3.5 motion-safe:animate-pulse" />
      <span className="truncate"><span className="font-mono">{run.command}</span> running</span>
      {count !== null ? <span className="tabular-nums">{count}</span> : null}
    </a>
  );
}

/** `inProject`: on a phone the project's bar has no room for it; the switcher's menu leads to all projects. */
function Brand({ inProject = false }: { inProject?: boolean }): ReactNode {
  return (
    <a href={formatAppRoute(PROJECTS)} className={`mr-1 shrink-0 items-center gap-2 no-underline ${inProject ? "hidden min-[480px]:flex" : "flex"}`} title="All projects">
      <span className="grid size-6 place-items-center rounded-md bg-confirmed text-on-confirmed"><Icon name="menu" className="size-3.5" /></span>
      <span className="hidden text-sm font-semibold tracking-tight md:block">SpecKeeper</span>
    </a>
  );
}

/** The project being shown, and the way to another: every tracked project, the list, and adding one. */
function Switcher({ current, projects }: { current: TrackedProject | null; projects: readonly TrackedProject[] }): ReactNode {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const item = "flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm no-underline hover:bg-sunken";
  return (
    <div ref={box} className="relative min-w-0">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={current?.path}
        data-switcher=""
        className="flex max-w-[6.5rem] items-center gap-1 rounded-md border border-line-strong px-2 py-1 text-sm font-semibold hover:bg-sunken min-[480px]:max-w-[11rem] sm:max-w-[16rem]"
      >
        <span className="truncate">{current?.name ?? "Project"}</span>
        <Icon name="chevron" className={`size-3.5 shrink-0 text-muted ${open ? "-rotate-90" : "rotate-90"}`} />
      </button>
      {open ? (
        <div role="group" aria-label="Projects" className="absolute left-0 top-full z-40 mt-1 w-72 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-lg border border-line-strong bg-surface py-1 shadow-lg">
          <ul className="max-h-72 overflow-y-auto">
            {projects.map((p) => (
              <li key={p.id}>
                <a href={projectHref(p.id)} onClick={() => setOpen(false)} aria-current={p.id === current?.id ? "true" : undefined} className={item}>
                  <Icon name="check" className={`size-3.5 shrink-0 ${p.id === current?.id ? "" : "invisible"}`} />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${p.id === current?.id ? "font-semibold" : ""}`}>{p.name}</span>
                    <span className="block truncate font-mono text-[11px] text-muted" dir="rtl">&lrm;{p.path}</span>
                  </span>
                  {p.state === "missing" ? <span className="text-xs text-error">missing</span> : p.running !== null ? <span className="text-xs text-accent">running</span> : p.inbox !== null && p.inbox > 0 ? <span className="rounded-full border border-line-strong px-1.5 text-xs tabular-nums text-muted" title={`${p.inbox} in the inbox`}>{p.inbox}</span> : null}
                </a>
              </li>
            ))}
          </ul>
          <div className="mt-1 border-t border-line pt-1">
            <a href={formatAppRoute(PROJECTS)} onClick={() => setOpen(false)} className={item}><Icon name="layers" className="size-3.5 text-muted" />All projects</a>
            <a href={formatAppRoute(ADD)} onClick={() => setOpen(false)} className={item}><Icon name="pencil" className="size-3.5 text-muted" />Add a project…</a>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Opens the system's terminal in this project's folder (UI-13). The server knows the folder; the page only names the project. */
function OpenTerminal({ path }: { path: string | undefined }): ReactNode {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = (): void => {
    setOpening(true);
    setError(null);
    postJson(scoped(API.openTerminal), {}, OpenTerminalResponseSchema)
      .catch((e: unknown) => setError(failure(e)))
      .finally(() => setOpening(false));
  };
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={open}
        disabled={opening}
        aria-label="Open terminal"
        title={path === undefined ? "Open a terminal in this project's folder" : `Open a terminal in ${path}`}
        data-open-terminal=""
        className="grid size-7 place-items-center rounded-md border border-line-strong text-muted hover:bg-sunken hover:text-ink disabled:opacity-50"
      >
        <Icon name="terminal" />
      </button>
      {error !== null ? (
        <div role="alert" className="absolute right-0 top-full z-40 mt-2 flex w-72 max-w-[calc(100vw-1.5rem)] items-start gap-2 rounded-lg border border-error bg-surface p-3 text-sm text-error shadow-lg">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{error}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setError(null)}><Icon name="close" className="size-3.5" /></button>
        </div>
      ) : null}
    </div>
  );
}

/** A project that cannot be shown: not tracked here, or its folder is gone. Says which, and the way on. */
function NoProject({ id, entry }: { id: string; entry: TrackedProject | null }): ReactNode {
  return (
    <main className="mx-auto max-w-lg px-5 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">{entry ? "This project's folder is not there" : "No such project here"}</h1>
      {entry ? (
        <p className="mt-3 leading-relaxed text-muted">
          <span className="font-medium text-ink">{entry.name}</span> was tracked at <span className="font-mono text-[13px] [overflow-wrap:anywhere]">{entry.path}</span>, and that folder has been moved, renamed or deleted. If it moved, add it again
          from where it is now, then remove the old entry from the list.
        </p>
      ) : (
        <p className="mt-3 leading-relaxed text-muted">This workspace tracks no project with the ID <span className="font-mono text-[13px]">{id}</span>. It may have been removed from the list; its files were left as they were.</p>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        <a className={`${PRIMARY} no-underline`} href={formatAppRoute(PROJECTS)}>All projects</a>
        <a className={`${QUIET} no-underline`} href={formatAppRoute(ADD)}>Add a project</a>
      </div>
    </main>
  );
}

function ProjectShell({ id, route, capabilities }: { id: string; route: Route; capabilities: Capabilities }): ReactNode {
  const { revision, live } = useRevision(id);
  const { data, error } = useProjects(10_000);
  const entry = data?.projects.find((p) => p.id === id) ?? null;

  useEffect(() => {
    const area = route.page === "start" ? "Document code" : (AREAS.find((a) => a.page === route.page)?.label ?? "Reader");
    document.title = `${area} · ${entry?.name ?? "SpecKeeper"}`;
  }, [route.page, entry?.name]);

  const unknown = data !== null && (entry === null || entry.state === "missing");
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 flex h-12 items-center gap-1.5 border-b border-line bg-surface px-3 sm:gap-2.5">
        <Brand inProject={!unknown} />
        {!unknown ? <Switcher current={entry} projects={data?.projects ?? []} /> : null}
        {!unknown ? (
          <nav aria-label="Workspace" className="flex h-full min-w-0 items-stretch">
            {AREAS.map((area) => {
              const active = route.page === area.page;
              return (
                <a
                  key={area.page}
                  href={formatRoute(area.route)}
                  aria-current={active ? "page" : undefined}
                  title={area.label}
                  className={`flex shrink-0 items-center gap-1.5 border-b-2 px-2 text-sm no-underline sm:px-3 ${active ? "border-ink font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}
                >
                  <Icon name={area.icon} />
                  {/* Five areas and a name do not fit a small phone: there the icon and its underline say which one is open. */}
                  <span className={active ? "sr-only min-[400px]:not-sr-only" : "hidden sm:inline"}>{area.label}</span>
                </a>
              );
            })}
          </nav>
        ) : null}
        <div className="ml-auto flex min-w-0 items-center gap-2.5 sm:gap-3">
          {!unknown ? <RunningIndicator /> : null}
          {!unknown && data?.terminal ? <OpenTerminal path={entry?.path} /> : null}
          {!unknown ? <AutomaticIndicator /> : null}
          {!unknown ? (
            <span
              className="inline-flex items-center gap-1.5 text-xs text-muted"
              title={live ? "This page updates when spec files, evidence, plans or settings change on disk, and as runs progress" : "Not connected to the server; the page may be out of date"}
            >
              <span className={`size-2 rounded-full ${live ? "bg-confirmed" : "border border-faint"}`} />
              <span className="hidden lg:inline">{live ? "Live" : "Reconnecting…"}</span>
            </span>
          ) : null}
        </div>
      </header>
      {unknown ? (
        <NoProject id={id} entry={entry} />
      ) : data === null && error === null ? (
        <p className="py-24 text-center text-sm text-muted">Opening the project…</p>
      ) : route.page === "start" ? (
        <Start revision={revision} project={entry?.name ?? "this project"} />
      ) : route.page === "reader" ? (
        <Reader route={route} revision={revision} capabilities={capabilities} />
      ) : route.page === "requirements" ? (
        <Requirements route={route} revision={revision} id={id} project={entry?.name ?? "this project"} folderDialog={data?.folderDialog ?? false} />
      ) : route.page === "plans" ? (
        <Plans route={route} revision={revision} />
      ) : route.page === "inbox" ? (
        <Inbox revision={revision} route={route} />
      ) : (
        <Activity route={route} revision={revision} capabilities={capabilities} project={entry?.name ?? "this project"} />
      )}
    </div>
  );
}

export function App(): ReactNode {
  const [connection, setConnection] = useState<Connection>({ state: "connecting" });
  const route = useAppRoute();

  useEffect(() => {
    let cancelled = false;
    void connect().then((c) => {
      if (!cancelled) setConnection(c);
    });
    const off = onLocked(() => setConnection({ state: "locked", reason: "This browser's sign-in is no longer good: the workspace's secret was replaced." }));
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  if (connection.state === "connecting") return <p className="py-24 text-center text-sm text-muted">Opening the workspace…</p>;
  if (connection.state === "locked") {
    return <Locked reason={connection.reason} onSession={(session) => setConnection({ state: "ready", session })} />;
  }
  const { capabilities } = connection.session;

  // A project's pages are made anew for each project: nothing read of one is ever drawn for another.
  if (route.at === "project") return <ProjectShell key={route.project} id={route.project} route={route.route} capabilities={capabilities} />;
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 flex h-12 items-center gap-3 border-b border-line bg-surface px-3">
        <Brand />
        <span className="text-sm text-muted">{route.at === "add" ? "Add a project" : "Projects"}</span>
      </header>
      {route.at === "add" ? <AddProject key={route.path ?? ""} path={route.path} /> : <Projects />}
    </div>
  );
}
