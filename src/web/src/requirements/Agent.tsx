/**
 * Agent access: how a coding agent is given this project's requirements.
 * The page shows the exact commands, built from where this installation and
 * this project really are: first the one that connects the agent in every
 * folder (the MCP server serves every tracked project), then the one that
 * pins this project. It says what the tools do and what none of them can
 * do, and lists what agents have done. It registers nothing anywhere: the
 * person runs the command themselves.
 */
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { AgentAccessResponseSchema } from "../../../server/shared/model.ts";
import { scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { CopyButton } from "../components/RuleCard.tsx";
import { QUIET } from "../components/ui.ts";
import { useCopy, useDebounced, useResource } from "../hooks.ts";
import { ACTIVITY, REQUIREMENTS, formatRoute, runRoute } from "../router.ts";
import { asked } from "../runs/format.ts";
import { useLiveRuns } from "../runs/live.ts";
import { Moment, OutcomeChip } from "../runs/parts.tsx";
import { Problem } from "./parts.tsx";

/** The first sentence of a tool's description: what it does, without the instructions meant for the agent. */
function firstSentence(text: string): string {
  const end = text.search(/\.(\s|$)/);
  return end < 0 ? text : text.slice(0, end + 1);
}

export function AgentAccess({ revision, project }: { revision: string; project: string }): ReactNode {
  const { copied, copy } = useCopy();
  // A tool call by an agent is a run: the list follows them as they happen.
  const changes = useDebounced(useLiveRuns().changes, 150);
  const found = useResource(scoped(API.agentAccess), AgentAccessResponseSchema, `${revision}:${changes}`);
  const data = found.data;
  if (data === null) {
    return <div className="mx-auto max-w-[46rem] px-4 py-10 sm:px-6">{found.error !== null ? <p role="alert" className="text-sm text-error">Agent access could not be read. {found.error}</p> : <p className="text-sm text-muted">Reading…</p>}</div>;
  }
  const reads = data.tools.filter((t) => !t.writes);
  const writes = data.tools.filter((t) => t.writes);
  const tool = (t: (typeof data.tools)[number]): ReactNode => (
    <li key={t.name} data-tool={t.name} className="leading-relaxed">
      <span className="font-mono text-[13px] font-semibold">{t.name}</span>
      <span className="block text-[13px] text-muted [overflow-wrap:anywhere]">{firstSentence(t.description) || t.title}</span>
      {t.description.length > firstSentence(t.description).length ? (
        <details className="mt-0.5 text-xs text-muted">
          <summary className="cursor-pointer">What the agent is told</summary>
          <p className="mt-1 leading-relaxed [overflow-wrap:anywhere]">{t.description}</p>
        </details>
      ) : null}
    </li>
  );
  return (
    <main className="mx-auto max-w-[46rem] px-4 pb-24 pt-5 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight">Agent access</h1>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        A coding agent such as Claude Code can read <span className="font-medium text-ink">{project}</span>'s requirements, add ones you ask for, and mark them implemented as it writes the code. It sees the list you see in the <a className="ref" href={formatRoute(REQUIREMENTS)}>work list</a>, and what it does shows up there while you watch.
      </p>

      <section aria-label="Connect Claude Code" className="mt-5 rounded-lg border border-line bg-surface px-4 py-4 sm:px-5">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold"><Icon name="terminal" />Connect Claude Code</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-muted">Run one of these once in a terminal. This page does not run them and changes no configuration of yours.</p>

        <h3 className="mt-3.5 text-[13px] font-semibold">For every folder</h3>
        <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
          Works wherever you start Claude Code. The agent acts on the project of the folder the session is in, and can name any other project you track; its <span className="font-mono text-xs text-ink">list_projects</span> tool shows which there are.
        </p>
        <pre data-agent-command="user" className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-md border border-line bg-sunken px-3 py-2.5 font-mono text-[13px] leading-relaxed [overflow-wrap:anywhere]">{data.userCommand}</pre>
        <p className="-ml-1.5 mt-1.5"><CopyButton text={data.userCommand} copied={copied === data.userCommand} onCopy={copy} label="Copy the command" /></p>

        <h3 className="mt-4 text-[13px] font-semibold">For one folder only</h3>
        <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
          Run it from the folder you start Claude Code in. There the agent acts on <span className="font-medium text-ink">{project}</span> unless a call names another project, whatever that folder is.
        </p>
        <pre data-agent-command="project" className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-md border border-line bg-sunken px-3 py-2.5 font-mono text-[13px] leading-relaxed [overflow-wrap:anywhere]">{data.command}</pre>
        <p className="-ml-1.5 mt-1.5"><CopyButton text={data.command} copied={copied === data.command} onCopy={copy} label="Copy the command" /></p>

        {data.problem !== null ? <div className="mt-2"><Problem title="These commands would not work as they are.">{data.problem}</Problem></div> : null}
        <details className="mt-3 text-[13px]">
          <summary className="cursor-pointer text-muted">For another MCP client</summary>
          <p className="mt-2 leading-relaxed text-muted">A server over standard input and output. Program <code className="code">{data.server.command}</code>, with these arguments in order:</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-6 font-mono text-xs">{data.server.args.map((a, i) => <li key={i} className="[overflow-wrap:anywhere]">{a}</li>)}</ol>
          <p className="mt-2 leading-relaxed text-muted">Its default project is the one of the folder the client starts it in. To make it this project wherever it is started, add:</p>
          <ol start={data.server.args.length + 1} className="mt-1 list-decimal space-y-0.5 pl-6 font-mono text-xs">{data.server.projectArgs.map((a, i) => <li key={i} className="[overflow-wrap:anywhere]">{a}</li>)}</ol>
        </details>
      </section>

      <section aria-label="What the tools do" className="mt-6 grid gap-x-8 gap-y-5 sm:grid-cols-2">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Tools that only read</h2>
          <ul className="mt-2 space-y-2.5">{reads.map(tool)}</ul>
        </div>
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Tools that write</h2>
          <ul className="mt-2 space-y-2.5">{writes.map(tool)}</ul>
          <p className="mt-2.5 text-xs leading-relaxed text-muted">Each write is a run in Activity, marked as the agent's, with the client's name. Nothing is committed.</p>
        </div>
      </section>

      <section aria-label="What no tool can do" className="mt-6">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">What no tool can do</h2>
        <ul className="mt-2 space-y-1.5 text-sm leading-relaxed">
          {data.cannot.map((c) => <li key={c} className="flex items-start gap-2"><Icon name="lock" className="mt-0.5 size-4 text-muted" /><span className="min-w-0 [overflow-wrap:anywhere]">{c}</span></li>)}
        </ul>
      </section>

      <section aria-label="What agents have done" className="mt-6">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">What agents have done here</h2>
        {data.runs.length === 0 ? (
          <p className="mt-2 rounded-md border border-dashed border-line-strong px-3 py-2.5 text-[13px] leading-relaxed text-muted">Nothing yet. When an agent adds a requirement, tags one or marks one implemented, the run is listed here and in Activity.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line rounded-md border border-line bg-surface">
            {data.runs.map((run) => (
              <li key={run.id} data-agent-run={run.command}>
                <a href={formatRoute(runRoute(run.id))} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 no-underline hover:bg-sunken">
                  <OutcomeChip outcome={run.outcome} />
                  <span className="min-w-0 flex-1 basis-48 truncate font-mono text-[13px]" title={asked(run)}>{asked(run)}</span>
                  <span className="text-xs text-muted"><Moment iso={run.startedAt} /></span>
                </a>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2.5"><a className={`${QUIET} no-underline`} href={formatRoute(ACTIVITY)}>All runs in Activity</a></p>
      </section>
    </main>
  );
}
