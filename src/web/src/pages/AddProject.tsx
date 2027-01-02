/**
 * Adding a project: choose a folder, see what tracking it means, then track
 * it. Nothing is written before the last step, and the page says what will be.
 */
import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { AddProjectResponseSchema, InspectProjectResponseSchema } from "../../../server/shared/model.ts";
import type { ClaudeCode, InspectProjectResponse, RepositoryResult } from "../../../server/shared/model.ts";
import { postJson } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import type { IconName } from "../components/Icons.tsx";
import { PRIMARY, QUIET, failure, plural } from "../components/ui.ts";
import { navigateApp } from "../hooks.ts";
import { PROJECTS, START, formatAppRoute, projectHref } from "../router.ts";
import { useChooseFolder, useProjects } from "./Projects.tsx";

/** What is done about a folder without Git when it is tracked. */
type RepositoryChoice = "none" | "git" | "github";

type Check = { at: "idle" } | { at: "checking" } | { at: "done"; found: InspectProjectResponse } | { at: "failed"; message: string };

function Line({ icon, tone = "muted", children }: { icon: IconName; tone?: "muted" | "good" | "warn"; children: ReactNode }): ReactNode {
  return (
    <li className="flex items-start gap-2.5">
      <Icon name={icon} className={`mt-0.5 size-4 shrink-0 ${tone === "good" ? "text-confirmed" : tone === "warn" ? "text-disputed" : "text-muted"} [--icon-cut:var(--surface)]`} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </li>
  );
}

const WRITTEN: Record<string, string> = {
  ".speckeeper/project.toml": "the project's settings: its ID, where the specs live and which files are never read",
  ".gitignore": "one line added, .speckeeper/local/, so that local run records are never committed",
};

const partName = (part: ClaudeCode["parts"][number]): string => (part.kind === "server" ? `the MCP server ${part.name}` : `the skill ${part.name}`);

function Parts({ parts }: { parts: ClaudeCode["parts"] }): ReactNode {
  return (
    <ul className="mt-1 space-y-0.5">
      {parts.map((part) => <li key={part.name}>{partName(part)}<span className="text-muted">, {part.detail ?? <>in <code className="code">{part.where}</code></>}</span></li>)}
    </ul>
  );
}

/** The user's Claude Code setup: what is connected, and what tracking the project adds unless the box is cleared. */
function Connect({ claude, connect, onConnect }: { claude: ClaudeCode; connect: boolean; onConnect: (connect: boolean) => void }): ReactNode {
  const missing = claude.parts.filter((p) => p.state === "missing");
  const blocked = claude.parts.filter((p) => p.state === "blocked");
  return (
    <>
      <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-muted">Claude Code</h3>
      <ul className="mt-2 space-y-1.5 text-sm leading-relaxed" data-connect>
        {!claude.found ? <Line icon="note"><span className="font-medium">Claude Code was not found,</span> so it is not connected. Once it is installed, run <code className="code">speckeeper init</code> in the folder.</Line> : null}
        {claude.found && missing.length === 0 && blocked.length === 0 ? <Line icon="check" tone="good"><span className="font-medium">Connected already.</span> Its sessions have SpecKeeper's tools and skills in every project.</Line> : null}
        {missing.length > 0 ? (
          <li>
            <label className="flex items-start gap-2.5">
              <input type="checkbox" className="mt-1 size-4 shrink-0 accent-accent" checked={connect} onChange={(e) => onConnect(e.target.checked)} />
              <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">Connect Claude Code.</span> Adds these to your own Claude Code setup, outside this folder and for every project:<Parts parts={missing} /></span>
            </label>
          </li>
        ) : null}
        {blocked.length > 0 ? <Line icon="alert" tone="warn"><span className="font-medium">Not connected, and left as it is:</span><Parts parts={blocked} /></Line> : null}
      </ul>
    </>
  );
}

/** For a folder without Git: make it a repository, and put it on GitHub, unless a box is cleared. */
function MakeRepository({ plan, choice, onChoice }: { plan: NonNullable<InspectProjectResponse["repository"]>; choice: RepositoryChoice; onChoice: (choice: RepositoryChoice) => void }): ReactNode {
  const { github } = plan;
  return (
    <>
      <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-muted">Git</h3>
      <ul className="mt-2 space-y-1.5 text-sm leading-relaxed" data-repository={choice}>
        <li>
          <label className="flex items-start gap-2.5">
            <input type="checkbox" className="mt-1 size-4 shrink-0 accent-accent" checked={choice !== "none"} onChange={(e) => onChoice(!e.target.checked ? "none" : github !== null ? "github" : "git")} />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="font-medium">Make it a Git repository.</span> Runs <code className="code">git init</code> and commits everything in the folder that <code className="code">.gitignore</code> does not exclude.
              {plan.ignores.length > 0 ? <span className="text-muted"> Adds to <code className="code">.gitignore</code> first, to keep secrets and installed packages out: {plan.ignores.map((line, i) => <span key={line}>{i > 0 ? ", " : ""}<code className="code">{line}</code></span>)}.</span> : null}
            </span>
          </label>
        </li>
        {github !== null ? (
          <li>
            <label className="flex items-start gap-2.5">
              <input type="checkbox" className="mt-1 size-4 shrink-0 accent-accent" checked={choice === "github"} onChange={(e) => onChoice(e.target.checked ? "github" : "git")} />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium">Create a private GitHub repository and push to it:</span> <code className="code">{github.account}/{github.name}</code>. <span className="text-muted">Sends the committed files to GitHub. When you have one of that name already, a number is added.</span>
              </span>
            </label>
          </li>
        ) : (
          <Line icon="note"><span className="font-medium">No GitHub repository can be created.</span> {plan.githubProblem}</Line>
        )}
      </ul>
    </>
  );
}

/** What tracking the folder means, before anything is written. */
function Found({ found, onUse }: { found: InspectProjectResponse; onUse: (path: string) => void }): ReactNode {
  const [state, setState] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });
  const [connect, setConnect] = useState(true);
  const [repository, setRepository] = useState<RepositoryChoice>(found.repository === null ? "none" : found.repository.github !== null ? "github" : "git");
  /** Tracked, but not all that was asked for worked: said before going on. */
  const [left, setLeft] = useState<{ project: string; parts: ClaudeCode["parts"]; repository: RepositoryResult | null } | null>(null);
  const { problem } = found;
  if (problem !== null) {
    return (
      <div role="alert" data-problem={problem.code} className="mt-5 rounded-lg border border-error bg-error-soft px-4 py-3.5 text-sm leading-relaxed">
        <p className="font-semibold">This folder cannot be tracked.</p>
        <p className="mt-1 [overflow-wrap:anywhere]">{problem.message}</p>
        <p className="mt-1 font-mono text-xs text-muted [overflow-wrap:anywhere]">{found.path}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {problem.code === "already-tracked" && problem.projectId !== null ? <a className={`${PRIMARY} no-underline`} href={projectHref(problem.projectId)}>Open it</a> : null}
          {problem.code === "inside-project" && problem.projectId !== null ? <a className={`${PRIMARY} no-underline`} href={projectHref(problem.projectId, START)}>Open that project</a> : null}
          {problem.code === "inside-project" && problem.projectId === null && problem.suggestion !== null ? (
            <button type="button" className={PRIMARY} onClick={() => onUse(problem.suggestion!)}>Use {problem.suggestion} instead</button>
          ) : null}
        </div>
      </div>
    );
  }
  if (left !== null) {
    return (
      <div role="alert" className="mt-5 rounded-lg border border-line bg-surface px-4 py-3.5 text-sm leading-relaxed">
        <p className="font-semibold">{found.name} is tracked.{left.parts.length > 0 ? " Claude Code is not fully connected." : ""}</p>
        {left.parts.length > 0 ? <div className="[overflow-wrap:anywhere]"><Parts parts={left.parts} /></div> : null}
        {left.repository !== null ? [left.repository.problem, ...left.repository.notes].map((text) => (text === null ? null : <p key={text} className="mt-1 [overflow-wrap:anywhere]">{text}</p>)) : null}
        <a className={`${PRIMARY} mt-3 inline-block no-underline`} href={projectHref(left.project, START)}>Go on to the project</a>
      </div>
    );
  }
  const canConnect = found.claudeCode?.parts.some((p) => p.state === "missing") ?? false;
  const track = (): void => {
    setState({ sending: true, error: null });
    postJson(API.addProject, { path: found.path, connect: connect && canConnect, repository }, AddProjectResponseSchema).then(
      // Straight on to documenting: that is what tracking is for.
      (added) => {
        const known = new Set(found.claudeCode?.parts.filter((p) => p.state === "blocked").map((p) => p.name));
        const failed = (added.claudeCode?.parts ?? []).filter((p) => p.state === "blocked" && !known.has(p.name));
        const unfinished = added.repository !== null && (added.repository.problem !== null || added.repository.notes.length > 0) ? added.repository : null;
        if (failed.length > 0 || unfinished !== null) setLeft({ project: added.id, parts: failed, repository: unfinished });
        else navigateApp({ at: "project", project: added.id, route: START });
      },
      (e: unknown) => setState({ sending: false, error: failure(e) }),
    );
  };
  const specs = `${found.specRoot}/`;
  return (
    <section aria-label="What tracking this folder means" data-found={found.path} className="mt-5 rounded-lg border border-line bg-surface px-4 py-4 sm:px-5">
      <h2 className="text-lg font-semibold leading-snug [overflow-wrap:anywhere]">{found.name}</h2>
      <p className="mt-0.5 font-mono text-xs text-muted [overflow-wrap:anywhere]">{found.path}</p>

      <h3 className="mt-4 text-xs font-semibold uppercase tracking-wider text-muted">What is there now</h3>
      <ul className="mt-2 space-y-1.5 text-sm leading-relaxed">
        {found.git ? (
          <Line icon="check" tone="good"><span className="font-medium">A Git repository.</span> Whatever SpecKeeper writes shows in <code className="code">git status</code> and can be undone with Git.</Line>
        ) : (
          <Line icon="alert" tone="warn">
            <span className="font-medium">Not a Git repository.</span> {repository !== "none" ? (
              <>Tracking it makes it one, as chosen below.</>
            ) : (
              <>It works, with less of a safety net: what is written cannot be undone with Git, so you are asked before each run writes; the analyzed revision is recorded as unknown; and every file in the folder is listed, whatever .gitignore says.</>
            )}
          </Line>
        )}
        {found.configured ? (
          <Line icon="check" tone="good"><span className="font-medium">Already set up for SpecKeeper.</span> Its <code className="code">.speckeeper/project.toml</code> is kept as it is.</Line>
        ) : (
          <Line icon="note"><span className="font-medium">Not set up for SpecKeeper yet.</span> There is no <code className="code">.speckeeper/</code> folder.</Line>
        )}
        {found.specFiles > 0 ? (
          <Line icon="book"><span className="font-medium">{plural(found.specFiles, "Markdown file")} under <code className="code">{specs}</code></span> already. They are read as its specification and are not changed by tracking.</Line>
        ) : (
          <Line icon="book"><span className="font-medium">No specs yet</span> under <code className="code">{specs}</code>. The first run writes them.</Line>
        )}
        {found.notes.map((note) => <Line key={note} icon="note">{note}</Line>)}
      </ul>

      <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-muted">What tracking it does</h3>
      <ul className="mt-2 space-y-1.5 text-sm leading-relaxed">
        {found.wouldWrite.length === 0 ? (
          <Line icon="check" tone="good"><span className="font-medium">Writes nothing now.</span> Everything it needs is in place; the folder is only added to your list.</Line>
        ) : (
          <Line icon="pencil">
            <span className="font-medium">Writes {plural(found.wouldWrite.length, "file")} now:</span>
            <ul className="mt-1 space-y-0.5">
              {found.wouldWrite.map((file) => <li key={file}><code className="code">{file}</code>{WRITTEN[file] ? <span className="text-muted">, {WRITTEN[file]}</span> : null}</li>)}
            </ul>
          </Line>
        )}
        <Line icon="file">
          <span className="font-medium">From then on writes only under <code className="code">.speckeeper/</code> and <code className="code">{specs}</code>,</span> and only when you start a run or decide something in the Inbox.
        </Line>
        <Line icon="lock"><span className="font-medium">{repository === "none" ? "Never commits, never stages, never changes your code." : "After that first commit, never commits, never stages, never changes your code."}</span> Committing the specs is yours to do.</Line>
        <Line icon="send"><span className="font-medium">{repository === "github" ? "Sends the first commit to your private GitHub repository, and nothing else." : "Sends nothing anywhere by being tracked."}</span> Code goes to the model only when you start a run and approve the list of files it shows you.</Line>
      </ul>

      {found.repository !== null ? <MakeRepository plan={found.repository} choice={repository} onChoice={setRepository} /> : null}
      {found.claudeCode !== null ? <Connect claude={found.claudeCode} connect={connect} onConnect={setConnect} /> : null}

      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <button type="button" className={PRIMARY} disabled={state.sending} onClick={track}>{state.sending ? "Setting it up…" : "Track this project"}</button>
        <a href={formatAppRoute(PROJECTS)} className={`${QUIET} no-underline`}>Cancel</a>
        <span className="text-xs text-muted">Next: Opus can pick the folders to document, or you can.</span>
      </div>
      {state.error !== null ? <p role="alert" className="mt-2.5 text-sm text-error [overflow-wrap:anywhere]">It was not added. {state.error}</p> : null}
    </section>
  );
}

export function AddProject({ path }: { path: string | null }): ReactNode {
  const projects = useProjects(null);
  const [typed, setTyped] = useState(path ?? "");
  const [check, setCheck] = useState<Check>({ at: "idle" });
  const latest = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  const inspect = (folder: string): void => {
    const value = folder.trim();
    if (value === "") return;
    const mine = ++latest.current;
    setCheck({ at: "checking" });
    postJson(API.inspectProject, { path: value }, InspectProjectResponseSchema).then(
      (found) => {
        if (mine !== latest.current) return;
        setCheck({ at: "done", found });
        // Shown as it will be tracked: whole, with links resolved.
        if (found.ok) setTyped(found.path);
      },
      (e: unknown) => mine === latest.current && setCheck({ at: "failed", message: failure(e) }),
    );
  };
  const use = (folder: string): void => {
    setTyped(folder);
    inspect(folder);
  };
  const { choosing, message, choose } = useChooseFolder(use);

  useEffect(() => {
    document.title = "Add a project · SpecKeeper";
    if (path !== null) inspect(path);
    else input.current?.focus();
    // Once, for the folder the page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    inspect(typed);
  };
  const folderDialog = projects.data?.folderDialog ?? false;

  return (
    <main className="mx-auto max-w-[44rem] px-4 pb-24 pt-6 sm:px-6">
      <a className="inline-flex items-center gap-1 text-sm text-muted no-underline hover:text-ink" href={formatAppRoute(PROJECTS)}><Icon name="chevron" className="size-3.5 rotate-180" />Projects</a>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight">Add a project</h1>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">Choose the folder that holds the project: usually the top of its repository. You see what tracking it means before anything is written.</p>

      <form onSubmit={submit} className="mt-5">
        <label htmlFor="project-path" className="text-sm font-semibold">Folder</label>
        <div className="mt-1.5 flex flex-wrap gap-2">
          <input
            id="project-path"
            ref={input}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              if (check.at !== "idle") {
                latest.current += 1;
                setCheck({ at: "idle" });
              }
            }}
            placeholder="/Users/you/code/project"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className="min-w-0 flex-1 basis-64 rounded-md border border-line-strong bg-surface px-3 py-1.5 font-mono text-sm focus:border-accent focus:outline-none"
          />
          {folderDialog ? <button type="button" className={QUIET} disabled={choosing} onClick={choose}>{choosing ? "Waiting for the dialog…" : "Choose…"}</button> : null}
          <button type="submit" className={check.at === "done" && check.found.ok ? QUIET : PRIMARY} disabled={typed.trim() === "" || check.at === "checking"}>{check.at === "checking" ? "Looking…" : "Look at this folder"}</button>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-muted">
          {choosing
            ? "The folder dialog opens on this computer. If you do not see it, it is behind this window."
            : folderDialog
              ? "Choose opens this computer's folder dialog. You can also paste a path; ~/ is your home folder."
              : "Paste the folder's full path; ~/ is your home folder. In Finder, hold Option and right-click a folder to copy its path. In a terminal, pwd prints it."}
        </p>
        {message !== null ? <p role="alert" className="mt-2 text-sm text-error">{message}</p> : null}
      </form>

      {check.at === "failed" ? <p role="alert" className="mt-5 rounded-md border border-error bg-error-soft px-3 py-2.5 text-sm">The folder could not be looked at. {check.message}</p> : null}
      {check.at === "done" ? <Found key={check.found.path} found={check.found} onUse={use} /> : null}
    </main>
  );
}
