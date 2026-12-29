/**
 * The project list: every folder this workspace tracks, what is in it and
 * what waits in it. It is the first screen when `serve` was started outside a
 * project, and the way from one project to another.
 *
 * Folder names and paths are whatever is on disk: they reach the page only as
 * React text children (PRV-05).
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { ChooseFolderResponseSchema, ProjectListResponseSchema, RemoveProjectResponseSchema } from "../../../server/shared/model.ts";
import type { ProjectListResponse, TrackedProject } from "../../../server/shared/model.ts";
import { getJson, postJson } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { CountTrio } from "../components/Label.tsx";
import { StatusCounts } from "../components/Status.tsx";
import { DANGER_SOLID, PRIMARY, QUIET, failure, plural } from "../components/ui.ts";
import { navigateApp } from "../hooks.ts";
import { ADD, INBOX, START, formatAppRoute, projectHref, runRoute } from "../router.ts";
import { asked } from "../runs/format.ts";
import { Moment, OutcomeChip, stepText } from "../runs/parts.tsx";

/** The tracked projects, read again every few seconds while the page is visible: a run in another project moves on meanwhile. */
export function useProjects(refreshMs: number | null = 4000): { data: ProjectListResponse | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<ProjectListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    getJson(API.projects, ProjectListResponseSchema, abort.signal).then(
      (list) => {
        setData(list);
        setError(null);
      },
      (e: unknown) => {
        if (!abort.signal.aborted) setError(failure(e));
      },
    );
    return () => abort.abort();
  }, [tick]);
  useEffect(() => {
    if (refreshMs === null) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setTick((n) => n + 1);
    }, refreshMs);
    return () => window.clearInterval(timer);
  }, [refreshMs]);
  return { data, error, reload: () => setTick((n) => n + 1) };
}

/**
 * Asks the server to open the system's folder dialog, and goes to the add
 * page with the folder chosen. A browser cannot learn a folder's path itself.
 */
export function useChooseFolder(onChosen: (path: string) => void): { choosing: boolean; message: string | null; choose: () => void } {
  const [choosing, setChoosing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const choose = (): void => {
    setChoosing(true);
    setMessage(null);
    postJson(API.chooseFolder, {}, ChooseFolderResponseSchema)
      .then((answer) => {
        if (answer.result === "chosen" && answer.path !== null) onChosen(answer.path);
        else if (answer.result !== "cancelled") setMessage(answer.message ?? "The folder dialog could not be opened. Type the path instead.");
      })
      .catch((e: unknown) => setMessage(failure(e)))
      .finally(() => setChoosing(false));
  };
  return { choosing, message, choose };
}

function Fact({ icon, children, title }: { icon: "check" | "alert" | "note"; children: ReactNode; title: string }): ReactNode {
  return (
    <span title={title} className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-line-strong px-1.5 py-px text-xs text-muted">
      <Icon name={icon} className="size-3" />
      {children}
    </span>
  );
}

function Removal({ project, onDone, onCancel }: { project: TrackedProject; onDone: () => void; onCancel: () => void }): ReactNode {
  const [state, setState] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });
  const remove = (): void => {
    setState({ sending: true, error: null });
    postJson(API.removeProject, { id: project.id }, RemoveProjectResponseSchema).then(onDone, (e: unknown) => setState({ sending: false, error: failure(e) }));
  };
  return (
    <div role="group" aria-label={`Stop tracking ${project.name}`} className="mt-3 border-t border-line pt-3">
      <p className="text-sm leading-relaxed">
        <span className="font-semibold">Stop tracking this project?</span> It is taken off this list, and that is all.{" "}
        {project.state === "missing"
          ? "Nothing on disk is touched."
          : "Its files are left exactly as they are: the specs, .speckeeper/ with its evidence and run records, and your code. Nothing is deleted, and you can add the folder again at any time."}
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <button type="button" className={DANGER_SOLID} disabled={state.sending} onClick={remove}>Stop tracking</button>
        <button type="button" className={QUIET} disabled={state.sending} onClick={onCancel}>Keep it</button>
      </div>
      {state.error !== null ? <p role="alert" className="mt-2 text-sm text-error">It was not removed. {state.error}</p> : null}
    </div>
  );
}

function ProjectCard({ project, onChanged }: { project: TrackedProject; onChanged: () => void }): ReactNode {
  const [removing, setRemoving] = useState(false);
  const href = projectHref(project.id);
  const gone = project.state === "missing";
  const empty = project.totals !== null && project.totals.documents === 0;
  return (
    <li data-project={project.id} data-state={project.state} className={`rounded-lg border bg-surface px-4 py-3.5 ${gone ? "border-dashed border-error" : project.running ? "border-accent" : "border-line"}`}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold leading-snug [overflow-wrap:anywhere]">
            {gone ? project.name : <a href={href} className="no-underline hover:underline">{project.name}</a>}
          </h2>
          <p className="mt-0.5 font-mono text-xs text-muted [overflow-wrap:anywhere]">{project.path}</p>
        </div>
        {!removing ? (
          <button type="button" className="rounded px-1.5 py-0.5 text-xs text-muted hover:bg-sunken hover:text-ink" onClick={() => setRemoving(true)}>
            {gone ? "Remove from list…" : "Stop tracking…"}
          </button>
        ) : null}
      </div>

      {gone ? (
        <p className="mt-2.5 flex items-start gap-2 text-sm leading-relaxed">
          <Icon name="alert" className="mt-0.5 size-4 shrink-0 text-error" />
          <span>
            <span className="font-semibold">The folder is not there.</span> It was moved, renamed or deleted. If it moved, add it again from where it is now; its specs and history moved with it. Then remove this entry.
          </span>
        </p>
      ) : project.state === "unreadable" ? (
        <p role="alert" className="mt-2.5 text-sm leading-relaxed"><span className="font-semibold">This project cannot be read.</span> {project.problem}</p>
      ) : (
        <>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
            {project.git ? <Fact icon="check" title="The folder is in a Git repository: what SpecKeeper writes can be undone with Git">Git</Fact> : <Fact icon="alert" title="Not a Git repository: what SpecKeeper writes there cannot be undone with Git, and the analyzed revision is recorded as unknown">No Git</Fact>}
            {project.configured === false ? <Fact icon="note" title="There is no .speckeeper/project.toml yet. The specs can be read; set it up before documenting.">Not set up</Fact> : null}
            {project.totals !== null && !empty ? (
              <>
                <span className="text-xs text-muted">{plural(project.totals.documents, "document")}</span>
                <CountTrio counts={project.totals.rules} />
                <span className="border-l border-line pl-3" title="Implementation status of the rules in force"><StatusCounts counts={project.totals.status} compact /></span>
              </>
            ) : null}
            {project.inbox !== null && project.inbox > 0 ? (
              <a href={projectHref(project.id, INBOX)} className="inline-flex items-center gap-1 rounded-full border border-line-strong px-2 py-px text-xs font-semibold no-underline hover:bg-sunken">
                <Icon name="inbox" className="size-3.5" />
                {project.inbox} in the inbox
              </a>
            ) : null}
          </div>

          {empty && project.running === null ? (
            <p className="mt-2.5 text-sm leading-relaxed text-muted">
              No spec yet. <a className="ref" href={projectHref(project.id, START)}>Document its code</a> to write the first one.
            </p>
          ) : null}

          {project.running !== null ? (
            <a href={projectHref(project.id, runRoute(project.running.id))} className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm no-underline hover:underline">
              <OutcomeChip outcome="running" />
              <span className="font-mono text-[13px] [overflow-wrap:anywhere]">{asked(project.running)}</span>
              <span className="text-muted">{stepText(project.running)}</span>
            </a>
          ) : project.lastRun !== null ? (
            <a href={projectHref(project.id, runRoute(project.lastRun.id))} className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted no-underline hover:underline">
              <span>Last run</span>
              <OutcomeChip outcome={project.lastRun.outcome} />
              <span className="font-mono text-ink [overflow-wrap:anywhere]">{asked(project.lastRun)}</span>
              <Moment iso={project.lastRun.startedAt} />
            </a>
          ) : !empty ? (
            <p className="mt-2.5 text-xs text-muted">No run recorded yet.</p>
          ) : null}
          {project.problem !== null ? <p className="mt-2 text-xs text-muted [overflow-wrap:anywhere]">{project.problem}</p> : null}
        </>
      )}

      {removing ? <Removal project={project} onDone={onChanged} onCancel={() => setRemoving(false)} /> : null}
    </li>
  );
}

const WRITES = "Tracking a project writes only two places in it, .speckeeper/ and its spec folder. It never commits and never changes your code.";

function Empty({ folderDialog }: { folderDialog: boolean }): ReactNode {
  const { choosing, message, choose } = useChooseFolder((path) => navigateApp({ at: "add", path }));
  return (
    <div className="mx-auto mt-8 max-w-xl rounded-xl border border-line bg-surface px-6 py-8 text-center sm:px-10">
      <span className="mx-auto grid size-11 place-items-center rounded-lg bg-confirmed text-on-confirmed"><Icon name="book" className="size-6" /></span>
      <h2 className="mt-4 text-xl font-semibold tracking-tight">Track your first project</h2>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        Pick a folder with code in it. SpecKeeper reads the parts you choose, writes down what the code does as rules you can check line by line, and from then on tells you when a commit
        contradicts something you confirmed.
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {folderDialog ? (
          <button type="button" className={PRIMARY} disabled={choosing} onClick={choose}>{choosing ? "Waiting for the folder dialog…" : "Choose a folder…"}</button>
        ) : null}
        <a href={formatAppRoute(ADD)} className={`${folderDialog ? QUIET : PRIMARY} no-underline`}>{folderDialog ? "Type a path instead" : "Add a project"}</a>
      </div>
      {choosing ? <p className="mt-2 text-xs text-muted">The dialog opens on this computer. If you do not see it, it is behind this window.</p> : null}
      {message !== null ? <p role="alert" className="mt-3 text-sm text-error">{message}</p> : null}
      <p className="mt-5 text-xs leading-relaxed text-faint">{WRITES} You see what will be written before anything is.</p>
    </div>
  );
}

export function Projects(): ReactNode {
  const { data, error, reload } = useProjects();
  useEffect(() => {
    document.title = "Projects · SpecKeeper";
  }, []);
  const projects = data?.projects ?? [];
  return (
    <main className="mx-auto max-w-[52rem] px-4 pb-24 pt-6 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
        {projects.length > 0 ? <a href={formatAppRoute(ADD)} className={`${PRIMARY} ml-auto no-underline`}>Add a project</a> : null}
      </div>

      {error !== null ? (
        <p role="alert" className="mt-5 rounded-md border border-error bg-error-soft px-3 py-2.5 text-sm leading-relaxed"><span className="font-semibold">The list of projects cannot be read.</span> {error}</p>
      ) : null}
      {data?.setAside ? (
        <p className="mt-5 rounded-md border border-line-strong bg-surface px-3 py-2.5 text-sm leading-relaxed">
          <span className="font-semibold">The list of projects was damaged and has been started again.</span> The damaged file was kept as <span className="font-mono text-[13px] [overflow-wrap:anywhere]">{data.setAside}</span>. No
          project's files were touched: add the folders again.
        </p>
      ) : null}

      {!data ? (
        error === null ? <p className="py-16 text-center text-sm text-muted">Reading the projects…</p> : null
      ) : projects.length === 0 ? (
        <Empty folderDialog={data.folderDialog} />
      ) : (
        <ul className="mt-5 space-y-3" aria-label="Tracked projects">
          {projects.map((project) => <ProjectCard key={project.id} project={project} onChanged={reload} />)}
        </ul>
      )}

      {data ? (
        <p className="mt-8 text-xs leading-relaxed text-faint">
          This list is kept on this computer in <span className="font-mono [overflow-wrap:anywhere]">{data.registry}</span>, outside every project. {projects.length > 0 ? WRITES : null}
        </p>
      ) : null}
    </main>
  );
}
