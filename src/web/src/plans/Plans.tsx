/**
 * Plans (VIEW-01 to VIEW-04): the dated files in plans/ and how far each has
 * come. Read-only. The progress is what the server works out from the rules a
 * plan names, and both pages load again whenever the project's revision moves,
 * so a rule marked implemented anywhere shows up here by itself.
 *
 * What a plan says is untrusted text: it is drawn from rich-text nodes or as
 * React text children, never as HTML (PRV-05).
 */
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { PlanDetailResponseSchema, PlanListResponseSchema } from "../../../server/shared/model.ts";
import type { PlanProgress, PlanRule, PlanSlice, PlanSummary } from "../../../server/shared/model.ts";
import { scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { LabelChip } from "../components/Label.tsx";
import { RichBody } from "../components/RichText.tsx";
import { Address } from "../components/RuleCard.tsx";
import { StatusChip } from "../components/Status.tsx";
import { plural } from "../components/ui.ts";
import { useResource } from "../hooks.ts";
import { PLANS, formatRoute, targetRoute } from "../router.ts";
import type { Route } from "../router.ts";
import { statusStyle } from "../status.ts";

const PAGE = "mx-auto max-w-[60rem] px-4 pb-24 pt-5 sm:px-6";

/** Where a plan stands, in its own words. A plain outline: it is neither a rule's label nor its status. */
function PlanStatus({ plan }: { plan: PlanSummary }): ReactNode {
  const look = plan.status === "approved" ? "border-ink font-semibold text-ink" : plan.status === "done" ? "border-line-strong bg-sunken text-ink" : "border-dashed border-line-strong text-muted";
  return <span data-plan-status={plan.status ?? ""} className={`rounded border px-1.5 py-0.5 text-xs ${look}`}>{plan.status ?? "no status"}</span>;
}

function Dates({ plan }: { plan: PlanSummary }): ReactNode {
  return (
    <span className="text-xs text-muted">
      {plan.written === null ? "no date" : <>written <time dateTime={plan.written}>{plan.written}</time></>}
      {plan.finished !== null ? <> · finished <time dateTime={plan.finished}>{plan.finished}</time></> : null}
    </span>
  );
}

function Progress({ progress: p }: { progress: PlanProgress }): ReactNode {
  if (p.total === 0) return <span className="mt-2 block text-sm text-muted" data-plan-progress="">No rules named</span>;
  const parts = [["implemented", p.implemented], ["stale", p.stale]] as const;
  return (
    <span className="mt-2 block" data-plan-progress={`${p.implemented}/${p.total}`}>
      <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm">
        <span className="tabular-nums"><span className="font-semibold">{p.implemented} of {p.total}</span> {p.total === 1 ? "rule" : "rules"} implemented</span>
        {p.stale > 0 ? <span className="text-xs font-semibold text-disputed">{p.stale} stale</span> : null}
        {p.missing > 0 ? <span className="text-xs font-semibold text-disputed">{p.missing} no longer in force or not found</span> : null}
      </span>
      <span className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
        {parts.map(([tag, n]) => (n > 0 ? <span key={tag} className={`${statusStyle(tag).fill} border-r border-surface last:border-r-0`} style={{ width: `${(n / p.total) * 100}%` }} /> : null))}
      </span>
    </span>
  );
}

function Unanswered({ count }: { count: number }): ReactNode {
  if (count === 0) return null;
  return <span className="mt-1.5 block text-[13px] leading-relaxed text-muted" data-plan-unanswered={count}>{plural(count, "slice")} fully cited, decisions and domain model not answered yet</span>;
}

function Problems({ problems, max = Infinity }: { problems: readonly string[]; max?: number }): ReactNode {
  if (problems.length === 0) return null;
  const left = problems.length - max;
  return (
    <span className="mt-2 flex items-start gap-2 text-[13px] leading-relaxed text-muted" data-plan-problems="">
      <Icon name="alert" className="mt-0.5 size-4 text-disputed" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {problems.slice(0, max).map((p, i) => <span key={i} className="block">{p}</span>)}
        {left > 0 ? <span className="block">And {left} more.</span> : null}
      </span>
    </span>
  );
}

function Notes({ notes }: { notes: readonly string[] }): ReactNode {
  return notes.map((n) => <p key={n} className="mt-3 text-[13px] leading-relaxed text-muted [overflow-wrap:anywhere]">{n}</p>);
}

function Failed({ children }: { children: ReactNode }): ReactNode {
  return <p role="alert" className="mt-6 rounded-md border border-error bg-error-soft px-3 py-2.5 text-sm [overflow-wrap:anywhere]">{children}</p>;
}

function PlanList({ revision }: { revision: string }): ReactNode {
  const { data, error } = useResource(scoped(API.plans), PlanListResponseSchema, revision);
  return (
    <main className={PAGE}>
      <h1 className="text-2xl font-semibold tracking-tight">Plans</h1>
      <p className="mt-1 max-w-prose text-sm leading-relaxed text-muted">How and in what order rules are to be built. A plan is a dated note that nobody maintains; its progress is worked out from the rules it names, as they are now.</p>
      {data === null ? (
        error !== null ? <Failed>The plans could not be read. {error}</Failed> : <p className="mt-10 text-sm text-muted">Reading the plans…</p>
      ) : (
        <>
          {error !== null ? <p role="alert" className="mt-3 text-sm text-error [overflow-wrap:anywhere]">This list may be out of date. {error}</p> : null}
          <Notes notes={data.notes} />
          {data.plans.length === 0 ? (
            <div className="mt-5 rounded-lg border border-dashed border-line-strong px-5 py-6 text-sm leading-relaxed">
              <p className="font-semibold">This project has no plans yet.</p>
              <p className="mt-1 text-muted">
                A plan is a Markdown file in the <code className="code">plans/</code> folder at the project root, such as <code className="code">plans/2026-01-31-search.md</code>, with a <code className="code">Status:</code> line and its slices under{" "}
                <code className="code">## Slices</code>, each naming its rules by address. Ask a coding agent to plan what is on the work list, or write one yourself; it shows here as soon as it is saved.
              </p>
            </div>
          ) : (
            <ul className="mt-5 space-y-2.5" aria-label="Plans, newest first">
              {data.plans.map((plan) => (
                <li key={plan.name}>
                  <a href={formatRoute({ page: "plans", name: plan.name })} data-plan={plan.name} className="block rounded-lg border border-line bg-surface px-4 py-3 no-underline outline-none hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent">
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="min-w-0 text-base font-semibold [overflow-wrap:anywhere]">{plan.title}</span>
                      <PlanStatus plan={plan} />
                      <span className="ml-auto"><Dates plan={plan} /></span>
                    </span>
                    <Progress progress={plan.progress} />
                    <Unanswered count={plan.unanswered} />
                    <Problems problems={plan.problems} max={3} />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </main>
  );
}

function Rule({ rule: r }: { rule: PlanRule }): ReactNode {
  const body = (
    <>
      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {r.status !== null ? <StatusChip status={r.status} phrase={r.phrase} /> : null}
        {r.label !== null ? <LabelChip label={r.label} showMeaning={false} /> : r.state === "superseded" || r.state === "retired" ? <LabelChip label={r.state} showMeaning={false} /> : null}
        <Address address={r.address} fallback={r.address} />
      </span>
      {r.text !== null ? <span className={`mt-1.5 block text-[15px] leading-relaxed [overflow-wrap:anywhere] ${r.state === "in-force" ? "text-ink" : "text-muted"}`}>{r.text}</span> : null}
    </>
  );
  const box = "block rounded-md border bg-surface px-3.5 py-2.5";
  return (
    <li data-plan-rule={r.address} data-state={r.state}>
      {r.link !== null ? (
        <a href={formatRoute(targetRoute(false, r.link.docKey, r.link.ruleKey))} className={`${box} border-line no-underline outline-none hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent`}>{body}</a>
      ) : (
        <div className={`${box} border-dashed border-line-strong`}>{body}</div>
      )}
      {r.problem !== null ? (
        <p className="mt-1 px-1 text-[13px] leading-relaxed text-muted [overflow-wrap:anywhere]">
          {r.supersededBy !== null ? (
            <>
              Replaced by{" "}
              {r.supersededByLink !== null ? <a className="ref font-mono text-xs" href={formatRoute(targetRoute(false, r.supersededByLink.docKey, r.supersededByLink.ruleKey))}>{r.supersededBy}</a> : <span className="font-mono text-xs">{r.supersededBy}</span>}.
            </>
          ) : r.state === "retired" ? "Retired: it is no longer in force." : "The specification has no rule with this address."}
        </p>
      ) : null}
    </li>
  );
}

/** How far the slice is, and what was answered for it once its rules were cited (BUILD-09, VIEW-06). */
function SliceState({ slice: { implemented, total, answer } }: { slice: PlanSlice }): ReactNode {
  if (total === 0 && answer === null) return null;
  return (
    <p className="mt-1 text-[13px] leading-relaxed text-muted [overflow-wrap:anywhere]" data-slice-progress={`${implemented}/${total}`} data-slice-answer={answer === null ? "" : answer === "unanswered" ? answer : "answered"}>
      {total > 0 ? <span className="tabular-nums">{implemented} of {total} implemented</span> : null}
      {total > 0 && answer !== null ? " · " : null}
      {answer === null ? null : answer === "unanswered" ? "decisions and domain model not answered yet" : (
        <>answered <time dateTime={answer.time}>{answer.time.slice(0, 10)}</time>: decisions {answer.decisions}, domain model {answer.domain}{answer.note !== null ? `. ${answer.note}` : ""}</>
      )}
    </p>
  );
}

function Slice({ slice }: { slice: PlanSlice }): ReactNode {
  return (
    <li data-plan-slice={slice.number ?? ""} className="border-t border-line pt-5">
      <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{slice.number !== null ? <span className="mr-1.5 tabular-nums text-muted">{slice.number}.</span> : null}{slice.title}</h3>
      <SliceState slice={slice} />
      {slice.rules.length > 0 ? <ul className="mt-3 space-y-2" aria-label={`Rules of ${slice.title}`}>{slice.rules.map((r) => <Rule key={r.address} rule={r} />)}</ul> : <p className="mt-2 text-sm text-muted">Names no rules.</p>}
      {slice.details.length > 0 ? (
        <dl className="mt-3 space-y-2 text-sm">
          {slice.details.map((d, i) => (
            <div key={i} className="gap-x-3 sm:grid sm:grid-cols-[6.5rem_minmax(0,1fr)]">
              <dt className="text-xs font-semibold leading-relaxed text-muted sm:pt-0.5">{d.name ?? <span className="sr-only">Note</span>}</dt>
              <dd className="min-w-0"><RichBody rich={d.rich} /></dd>
            </div>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

const HEADING = "mt-9 border-b border-line pb-1.5 text-[13px] font-semibold uppercase tracking-wider text-muted";

function PlanPage({ name, revision }: { name: string; revision: string }): ReactNode {
  const { data, error } = useResource(scoped(`${API.planDetail}?name=${encodeURIComponent(name)}`), PlanDetailResponseSchema, revision);
  const plan = data?.plan ?? null;
  return (
    <main className={PAGE}>
      <p className="text-sm"><a className="ref" href={formatRoute(PLANS)}>All plans</a></p>
      {data === null || plan === null ? (
        error !== null ? <Failed>This plan could not be read. {error}</Failed> : <p className="mt-10 text-sm text-muted">Reading the plan…</p>
      ) : (
        <>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">{plan.title}</h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <PlanStatus plan={plan} />
            <Dates plan={plan} />
            <span className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{plan.path}</span>
          </p>
          <Progress progress={plan.progress} />
          <Unanswered count={plan.unanswered} />
          <Problems problems={plan.problems} />
          {error !== null ? <p role="alert" className="mt-3 text-sm text-error [overflow-wrap:anywhere]">This page may be out of date. {error}</p> : null}
          <Notes notes={data.notes} />
          {plan.slices.length > 0 ? (
            <section>
              <h2 className={HEADING}>{plural(plan.sliceCount, "slice")}</h2>
              <ol className="mt-1 space-y-7 [&>li:first-child]:border-t-0">{plan.slices.map((s, i) => <Slice key={i} slice={s} />)}</ol>
            </section>
          ) : null}
          {plan.rich !== null ? (
            <section>
              <h2 className={HEADING}>The plan as written</h2>
              <RichBody rich={plan.rich} className="mt-4 text-[15px]" />
            </section>
          ) : null}
        </>
      )}
    </main>
  );
}

export function Plans({ route, revision }: { route: Extract<Route, { page: "plans" }>; revision: string }): ReactNode {
  return route.name === null ? <PlanList revision={revision} /> : <PlanPage key={route.name} name={route.name} revision={revision} />;
}
