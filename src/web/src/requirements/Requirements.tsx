/**
 * Requirements: the project's rules as a work list. It opens on what is not
 * implemented, says how many rules have each status, and filters by status,
 * label, origin, document, tag and text: the list `speckeeper requirements`
 * prints and an agent's `list_requirements` tool returns, read by the same
 * function. It loads again by itself when a spec file, an evidence file or a
 * cited file changes, so what an agent does in another process shows up here.
 *
 * Rule text, examples, tags and paths are untrusted text and reach the page
 * as React text children only (PRV-05).
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { RequirementsResponseSchema } from "../../../server/shared/model.ts";
import type { RemovedRequirement, Requirement, RequirementsResponse, RuleLabel } from "../../../server/shared/model.ts";
import { scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import type { IconName } from "../components/Icons.tsx";
import { LabelChip } from "../components/Label.tsx";
import { Address } from "../components/RuleCard.tsx";
import { StatusChip, StatusCounts, TagChips } from "../components/Status.tsx";
import { PRIMARY, QUIET, plural } from "../components/ui.ts";
import { navigate, useCopy, useDebounced, useMediaQuery, useResource } from "../hooks.ts";
import { LABELS } from "../labels.ts";
import { ALL_REQUIREMENTS, BOARD, REQUIREMENTS, formatRoute } from "../router.ts";
import type { RequirementsRoute } from "../router.ts";
import { STATUS_PHRASES, orderStatuses, originWord, statusStyle } from "../status.ts";
import { AddRequirement } from "./Add.tsx";
import { AgentAccess } from "./Agent.tsx";
import { CopyRequirements } from "./Copy.tsx";
import { RequirementDetail } from "./Detail.tsx";
import { MarkButton } from "./Mark.tsx";
import { SELECT } from "./parts.tsx";
import { SessionImport } from "./Session.tsx";

const TABS: readonly { view: RequirementsRoute["view"]; label: string; icon: IconName; route: RequirementsRoute }[] = [
  { view: "list", label: "Work list", icon: "list", route: REQUIREMENTS },
  { view: "board", label: "Board", icon: "board", route: BOARD },
  { view: "agent", label: "Agent access", icon: "terminal", route: { ...REQUIREMENTS, view: "agent" } },
  { view: "session", label: "Import a session", icon: "send", route: { ...REQUIREMENTS, view: "session" } },
  { view: "copy", label: "Copy to a project", icon: "copy", route: { ...REQUIREMENTS, view: "copy" } },
];

/** The route's filters as the query `speckeeper requirements` takes them. */
function queryOf(route: RequirementsRoute, groupBy: string | null): string {
  const query = new URLSearchParams();
  for (const key of ["status", "label", "origin", "document", "untagged"] as const) if (route[key].length > 0) query.set(key, route[key].join(","));
  for (const tag of route.tags) query.append("tag", tag);
  if (route.text.trim() !== "") query.set("text", route.text.trim());
  if (groupBy !== null) query.set("groupBy", groupBy);
  return query.size === 0 ? "" : `?${query.toString()}`;
}

/** The menu value for "no value of this tag". */
const NONE = "(none)";

const filtersOn = (route: RequirementsRoute): boolean => route.label.length + route.origin.length + route.document.length + route.tags.length + route.untagged.length > 0 || route.text.trim() !== "";

const at = (c: { path: string; lines: readonly number[]; state: string }): string => `${c.path}:${c.lines[0]}-${c.lines[1]}${c.state === "missing" ? " (no longer there)" : ""}`;

/** A removed rule whose cited code is still there: code to take out. */
function RemovedRow({ r }: { r: RemovedRequirement }): ReactNode {
  return (
    <li data-to-remove={r.address} className="rounded-lg border border-dashed border-line-strong bg-surface px-3.5 py-3">
      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
        <span className="rounded border border-disputed px-1.5 py-0.5 font-semibold text-disputed">to remove</span>
        <span className="font-mono text-muted">{r.address}</span>
        <span className="text-muted">removed {r.removed.time.slice(0, 10)}</span>
      </span>
      <span className="mt-1.5 block text-[15px] leading-relaxed text-muted line-through [overflow-wrap:anywhere]">{r.text ?? "The wording was not recorded."}</span>
      <span className="mt-1.5 block text-xs text-muted [overflow-wrap:anywhere]">Code still there: {r.code.filter((c) => c.state !== "missing").map(at).join(", ")}</span>
      <span className="mt-1 block text-xs text-faint">If the code stays: <code className="code">speckeeper remove {r.address} --dismiss</code></span>
    </li>
  );
}

function Row({ r, route, selected, git }: { r: Requirement; route: RequirementsRoute; selected: boolean; git: boolean }): ReactNode {
  const stale = r.code.filter((c) => c.state === "missing" || c.state === "unread").length + r.tests.filter((t) => t.state === "missing").length;
  return (
    <li>
      <a
        href={formatRoute({ ...route, rule: r.address, implement: false })}
        data-requirement-row={r.address}
        aria-current={selected ? "true" : undefined}
        className={`block rounded-lg border bg-surface px-3.5 py-3 no-underline outline-none hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent ${selected ? "border-accent ring-1 ring-accent" : "border-line"}`}
      >
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <StatusChip status={r.status} />
          <LabelChip label={r.label} showMeaning={false} />
          <Address address={r.address} fallback={r.ruleId} />
          {r.change !== null ? <span data-change={r.change} className={`rounded border px-1.5 py-0.5 text-xs ${r.change === "changed" ? "border-disputed font-semibold text-disputed" : "border-line-strong text-muted"}`}>{r.change}</span> : null}
        </span>
        <span className="mt-1.5 block text-[15px] leading-relaxed text-ink [overflow-wrap:anywhere]">{r.text}</span>
        {r.change === "changed" && r.replaces ? (
          <span className="mt-1.5 block border-l-2 border-line-strong pl-2.5 text-[13px] leading-relaxed text-muted [overflow-wrap:anywhere]">
            <span className="block">Was{r.replaces.address === r.address ? "" : ` ${r.replaces.address}`}: {r.replaces.text ?? "the wording before was not recorded"}</span>
            <span className="block">{r.replaces.code.length === 0 ? "It was marked implemented with no code cited." : `Implemented today, for that wording: ${r.replaces.code.map(at).join(", ")}`}</span>
          </span>
        ) : null}
        <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <span>{r.marked && r.implemented ? `no code cited, marked by ${r.implemented.by === "agent" ? "an agent" : "a person"} on ${r.implemented.time.slice(0, 10)}` : r.code.length === 0 ? "no code cited" : plural(r.code.length, "citation")}</span>
          <span>{r.tests.length === 0 ? "no test named" : `${plural(r.tests.length, "test")} created (not run)`}</span>
          {stale > 0 ? <span className="font-semibold text-disputed">{plural(stale, "reference")} stale</span> : null}
          {r.entered?.via === "agent" ? <span title={r.entered.client ?? undefined}>added by an agent</span> : r.entered?.via === "import" ? <span>copied in</span> : r.origin === "session" ? <span>from a session</span> : null}
          {r.sessions.length > 0 ? <span>{plural(r.sessions.length, "session citation")}</span> : null}
          <TagChips tags={r.tags} link={false} />
        </span>
      </a>
      {r.status === "unimplemented" && r.label !== "disputed" ? (
        <span className="mt-1 block px-1"><MarkButton small git={git} label="Mark implemented, no citation" request={{ implemented: true, targets: [r.address] }} /></span>
      ) : r.marked ? (
        <span className="mt-1 block px-1"><MarkButton small git={git} label="Mark not implemented" request={{ implemented: false, targets: [r.address] }} /></span>
      ) : null}
    </li>
  );
}

/** Marks everything the list shows under its filters, in one step, or takes those marks back. */
function BulkMark({ route, data }: { route: RequirementsRoute; data: RequirementsResponse }): ReactNode {
  const open = data.model.requirements.filter((r) => r.status === "unimplemented" && r.label !== "disputed").length;
  const marked = data.model.requirements.filter((r) => r.marked).length;
  if (open + marked === 0) return null;
  const filter = { status: [...route.status], label: [...route.label], origin: [...route.origin], document: [...route.document], tag: [...route.tags], untagged: [...route.untagged], ...(route.text.trim() === "" ? {} : { text: route.text.trim() }) };
  return (
    <div className="mt-2 flex flex-wrap items-start gap-2" data-bulk-mark="">
      {open > 0 ? (
        <MarkButton small git={data.git} label={`Mark these ${open} implemented, no citation`} request={{ implemented: true, all: true, filter }} confirm={`${plural(open, "requirement")} shown here ${open === 1 ? "is" : "are"} not implemented. Marking records your word that ${open === 1 ? "it is" : "they are"} built: no code is cited and nothing is compared with the code, so ${open === 1 ? "it" : "they"} will never show as stale. Citing code later replaces the mark.`} />
      ) : null}
      {marked > 0 ? (
        <MarkButton small git={data.git} label={`Mark ${marked} not implemented again`} request={{ implemented: false, all: true, filter }} confirm={`${plural(marked, "requirement")} shown here ${marked === 1 ? "is" : "are"} marked implemented with no code cited. This takes ${marked === 1 ? "that mark" : "those marks"} back. Rules that cite code are left alone.`} />
      ) : null}
    </div>
  );
}

/** One filter as a menu. The route can hold several values of a filter; a menu sets one. */
function Menu({ label, value, options, onChange }: { label: string; value: string; options: readonly (readonly [string, string])[]; onChange: (value: string) => void }): ReactNode {
  return (
    <label className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted">
      <span className="shrink-0">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={SELECT}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  );
}

function Filters({ route, data, set }: { route: RequirementsRoute; data: RequirementsResponse; set: (change: Partial<RequirementsRoute>) => void }): ReactNode {
  const { counts, dimensions } = data.model;
  const [typed, setTyped] = useState(route.text);
  const text = useDebounced(typed, 200);
  useEffect(() => {
    if (text !== route.text) set({ text });
    // Only when the typed words settle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  const origins = [...new Set([...Object.keys(counts.origin), ...route.origin])];
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2" role="group" aria-label="Filters">
      <label className="relative min-w-0 flex-1 basis-56">
        <span className="sr-only">Search the requirements</span>
        <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint" />
        <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Words in a rule, an example or an ID" autoComplete="off" spellCheck={false} className="w-full rounded-md border border-line-strong bg-surface py-1.5 pl-8 pr-3 text-sm placeholder:text-faint focus:border-accent focus:outline-none" />
      </label>
      <Menu label="Label" value={route.label[0] ?? ""} onChange={(v) => set({ label: v === "" ? [] : [v] })} options={[["", "any"], ...(["confirmed", "observed", "disputed"] as const).map((l) => [l, `${LABELS[l as RuleLabel].word.toLowerCase()} (${counts.label[l] ?? 0})`] as const)]} />
      <Menu label="Entered" value={route.origin[0] ?? ""} onChange={(v) => set({ origin: v === "" ? [] : [v] })} options={[["", "any way"], ...origins.map((o) => [o, `${originWord(o).toLowerCase()} (${counts.origin[o] ?? 0})`] as const)]} />
      {data.documents.length > 1 || route.document.length > 0 ? (
        <Menu label="Document" value={route.document[0] ?? ""} onChange={(v) => set({ document: v === "" ? [] : [v] })} options={[["", "any"], ...data.documents.map((d) => [d.id, `${d.title} (${d.rules})`] as const)]} />
      ) : null}
      {dimensions.map((d) => {
        const chosen = route.tags.find((t) => t.startsWith(`${d.key}=`)) ?? (route.untagged.includes(d.key) ? NONE : "");
        return (
          <Menu
            key={d.key}
            label={d.key}
            value={chosen}
            onChange={(v) => set({ tags: [...route.tags.filter((t) => !t.startsWith(`${d.key}=`)), ...(v !== "" && v !== NONE ? [v] : [])], untagged: [...route.untagged.filter((k) => k !== d.key), ...(v === NONE ? [d.key] : [])] })}
            options={[["", "any"], ...d.values.map((v) => [`${d.key}=${v.value}`, `${v.value} (${v.rules})`] as const), [NONE, `no ${d.key} (${d.untagged})`]]}
          />
        );
      })}
      {filtersOn(route) ? <button type="button" className="rounded px-1.5 py-0.5 text-xs text-accent underline" onClick={() => { setTyped(""); set({ label: [], origin: [], document: [], tags: [], untagged: [], text: "" }); }}>Clear filters</button> : null}
    </div>
  );
}

/** Counts per status over every rule in force. Each is a filter; several can be on. */
function StatusBar({ route, data, set }: { route: RequirementsRoute; data: RequirementsResponse; set: (change: Partial<RequirementsRoute>) => void }): ReactNode {
  const { counts } = data.model;
  const tags = orderStatuses([...new Set([...data.statuses.map((s) => s.tag), ...Object.keys(counts.status)])]);
  const pill = (on: boolean): string => `inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm ${on ? "border-ink bg-ink font-semibold text-bg" : "border-line-strong bg-surface text-ink hover:bg-sunken"}`;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
      {tags.map((tag) => {
        const on = route.status.includes(tag);
        const style = statusStyle(tag);
        const phrase = data.statuses.find((s) => s.tag === tag)?.phrase ?? STATUS_PHRASES[tag] ?? tag;
        return (
          <button key={tag} type="button" aria-pressed={on} title={phrase} data-status-filter={tag} onClick={() => set({ status: on ? route.status.filter((s) => s !== tag) : [...route.status, tag] })} className={pill(on)}>
            <Icon name={style.icon} className="size-4" />
            {style.word}
            <span className="tabular-nums">{counts.status[tag] ?? 0}</span>
          </button>
        );
      })}
      <button type="button" aria-pressed={route.status.length === 0} onClick={() => set({ status: [] })} className={pill(route.status.length === 0)} data-status-filter="all">
        All <span className="tabular-nums">{counts.total}</span>
      </button>
    </div>
  );
}

function EmptyList({ route, data }: { route: RequirementsRoute; data: RequirementsResponse }): ReactNode {
  const { counts } = data.model;
  const box = "mt-4 rounded-lg border border-dashed border-line-strong px-5 py-6 text-sm leading-relaxed";
  if (counts.total === 0) {
    return (
      <div className={box}>
        <p className="font-semibold">This project has no requirements yet.</p>
        <p className="mt-1 text-muted">Add one here, let an agent add them through the project's tools, copy them in from another project, or document the code that is already written from the Reader.</p>
        <p className="mt-3 flex flex-wrap gap-2">
          <a className={`${PRIMARY} no-underline`} href={formatRoute({ ...REQUIREMENTS, view: "add" })}><Icon name="plus" className="size-3.5" />Add a requirement</a>
          <a className={`${QUIET} no-underline`} href={formatRoute({ ...REQUIREMENTS, view: "agent" })}>Connect an agent</a>
        </p>
      </div>
    );
  }
  const onlyUnimplemented = route.status.join() === "unimplemented" && !filtersOn(route);
  return (
    <div className={box}>
      <p className="font-semibold">{onlyUnimplemented ? "Nothing is left to implement." : "No requirement matches these filters."}</p>
      <p className="mt-1 text-muted">
        {onlyUnimplemented ? <>Every one of the {plural(counts.total, "rule")} in force cites code or is marked implemented. </> : null}
        <a className="ref" href={formatRoute(ALL_REQUIREMENTS)}>Show all {counts.total}</a>
      </p>
    </div>
  );
}

function List({ route, revision }: { route: RequirementsRoute; revision: string }): ReactNode {
  const wide = useMediaQuery("(min-width: 1100px)");
  const { copied, copy } = useCopy();
  const found = useResource(scoped(`${API.requirements}${queryOf(route, null)}`), RequirementsResponseSchema, revision);
  const data = found.data;
  const set = (change: Partial<RequirementsRoute>): void => navigate({ ...route, ...change }, { replace: true });
  const open = route.rule !== null;

  const detail = route.rule !== null ? (
    <RequirementDetail
      key={route.rule}
      address={route.rule}
      revision={revision}
      dimensions={data?.model.dimensions ?? []}
      implement={route.implement}
      copied={copied}
      onCopy={copy}
      onClose={() => navigate({ ...route, rule: null, implement: false })}
      onImplement={(on) => set({ implement: on })}
    />
  ) : null;

  // On a narrow screen an open requirement takes the page; the list is one step back.
  if (open && !wide) return <div className="mx-auto max-w-[52rem] pb-24">{detail}</div>;

  const list = (
    <div className="min-w-0 px-4 pb-24 pt-5 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Requirements</h1>
          <p className="mt-1 max-w-prose text-sm leading-relaxed text-muted">What the project is to do, and what is recorded as done. A status says whether code is cited and a test is named for a rule; nothing here runs a test.</p>
        </div>
        <a className={`${PRIMARY} no-underline`} href={formatRoute({ ...REQUIREMENTS, view: "add" })} data-add=""><Icon name="plus" className="size-3.5" />Add a requirement</a>
      </div>

      {data === null ? (
        found.error !== null ? <p role="alert" className="mt-6 rounded-md border border-error bg-error-soft px-3 py-2.5 text-sm [overflow-wrap:anywhere]">The requirements could not be read. {found.error}</p> : <p className="mt-10 text-sm text-muted">Reading the requirements…</p>
      ) : (
        <>
          <StatusBar route={route} data={data} set={set} />
          <Filters route={route} data={data} set={set} />
          {found.error !== null ? <p role="alert" className="mt-3 text-sm text-error [overflow-wrap:anywhere]">This list may be out of date. {found.error}</p> : null}
          {data.model.notes.map((n) => <p key={n} className="mt-3 text-[13px] leading-relaxed text-muted [overflow-wrap:anywhere]">{n}</p>)}
          {data.model.toRemove.length > 0 ? (
            <>
              <p className="mt-4 text-xs text-muted">{plural(data.model.toRemove.length, "removed rule")} whose code is still there</p>
              <ul className="mt-2 space-y-2" aria-label="Code to remove">{data.model.toRemove.map((r) => <RemovedRow key={r.address} r={r} />)}</ul>
            </>
          ) : null}
          {data.model.requirements.length === 0 ? (
            <EmptyList route={route} data={data} />
          ) : (
            <>
              <p className="mt-4 text-xs text-muted" aria-live="polite">
                {data.model.matched === data.model.counts.total ? plural(data.model.matched, "requirement") : `${data.model.matched.toLocaleString()} of ${plural(data.model.counts.total, "requirement")}`}
                {!data.model.checked ? " · cited files were not read, so stale citations are not known" : ""}
              </p>
              <BulkMark route={route} data={data} />
              <ul className="mt-2 space-y-2" aria-label="Requirements">
                {data.model.requirements.map((r) => <Row key={r.address} r={r} route={route} selected={r.address === route.rule} git={data.git} />)}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );

  if (!open) return <div className="mx-auto max-w-[60rem]">{list}</div>;
  return (
    <div className="mx-auto grid max-w-[1560px] grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      {list}
      <div className="sticky top-[5.5rem] h-[calc(100dvh-5.5rem)] overflow-y-auto border-l border-line bg-surface">{detail}</div>
    </div>
  );
}

/** Rules grouped by one tag: how much of each feature is done. Totals are of the rules, never the sum of the groups. */
function Board({ route, revision }: { route: RequirementsRoute; revision: string }): ReactNode {
  const all = useResource(scoped(API.requirements), RequirementsResponseSchema, revision);
  const dimensions = all.data?.model.dimensions ?? [];
  const by = route.by ?? dimensions.find((d) => d.key === "feature")?.key ?? dimensions[0]?.key ?? null;
  const found = useResource(by === null ? null : scoped(`${API.requirements}${queryOf(route, by)}`), RequirementsResponseSchema, revision);
  const grouped = found.data?.grouped?.dimension === by ? found.data.grouped : null;
  const statuses = orderStatuses([...new Set([...(found.data?.statuses.map((s) => s.tag) ?? []), ...Object.keys(grouped?.total.status ?? {})])]);
  const dimension = dimensions.find((d) => d.key === by);
  const set = (change: Partial<RequirementsRoute>): void => navigate({ ...route, ...change }, { replace: true });

  return (
    <div className="mx-auto max-w-[60rem] px-4 pb-24 pt-5 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight">Board</h1>
      <p className="mt-1 max-w-prose text-sm leading-relaxed text-muted">The requirements grouped by a tag, with how many in each group have each status and label. Open a group for its list.</p>

      {all.data === null ? (
        all.error !== null ? <p role="alert" className="mt-6 text-sm text-error">The requirements could not be read. {all.error}</p> : <p className="mt-10 text-sm text-muted">Reading the requirements…</p>
      ) : by === null ? (
        <div className="mt-5 rounded-lg border border-dashed border-line-strong px-5 py-6 text-sm leading-relaxed">
          <p className="font-semibold">No requirement has a tag yet.</p>
          <p className="mt-1 text-muted">
            A tag is a key and a value, such as <code className="code">feature=lasers</code> or <code className="code">layer=sim</code>. Set one on a requirement from its page in the work list, when adding it, with <code className="code">speckeeper tag</code>, or let an agent set it with
            its <code className="code">tag_requirements</code> tool. The board then groups by any key you use.
          </p>
          <p className="mt-3"><a className={`${QUIET} no-underline`} href={formatRoute(ALL_REQUIREMENTS)}>Open the work list</a></p>
        </div>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Menu label="Group by" value={by} onChange={(v) => set({ by: v })} options={[...(dimensions.some((d) => d.key === by) ? [] : [[by, by] as const]), ...dimensions.map((d) => [d.key, d.declared ? d.key : `${d.key} (not declared in project.toml)`] as const)]} />
            <Menu label="Status" value={route.status[0] ?? ""} onChange={(v) => set({ status: v === "" ? [] : [v] })} options={[["", "any"], ...statuses.map((s) => [s, statusStyle(s).word.toLowerCase()] as const)]} />
            <Menu label="Label" value={route.label[0] ?? ""} onChange={(v) => set({ label: v === "" ? [] : [v] })} options={[["", "any"], ["confirmed", "confirmed"], ["observed", "observed"], ["disputed", "disputed"]]} />
          </div>
          {dimension?.description ? <p className="mt-2 text-[13px] leading-relaxed text-muted [overflow-wrap:anywhere]">{by}: {dimension.description}</p> : null}

          {grouped === null ? (
            found.error !== null ? <p role="alert" className="mt-6 text-sm text-error [overflow-wrap:anywhere]">The board could not be read. {found.error}</p> : <p className="mt-8 text-sm text-muted">Counting…</p>
          ) : (
            <>
              <p className="mt-4 text-sm" data-board-total="">
                <span className="font-semibold">{plural(grouped.total.rules, "requirement")}</span>
                <span className="ml-3 align-middle"><StatusCounts counts={grouped.total.status} /></span>
              </p>
              {grouped.multiValued > 0 ? <p className="mt-1 text-xs leading-relaxed text-muted">{plural(grouped.multiValued, "requirement has", "requirements have")} more than one {by} and {grouped.multiValued === 1 ? "is" : "are"} counted in each of {grouped.multiValued === 1 ? "its" : "their"} groups, so the groups add up to {grouped.sumOfGroups}, not {grouped.total.rules}.</p> : null}
              <ul className="mt-3 space-y-2" aria-label={`Groups by ${by}`}>
                {grouped.groups.map((g) => {
                  const href = formatRoute({ ...ALL_REQUIREMENTS, status: route.status, label: route.label, tags: g.value === null ? [] : [`${by}=${g.value}`], untagged: g.value === null ? [by] : [] });
                  const done = (g.status["implemented"] ?? 0) + (g.status["test-named"] ?? 0);
                  return (
                    <li key={g.value ?? NONE} data-group={g.value ?? ""}>
                      <a href={href} className={`block rounded-lg border bg-surface px-4 py-3 no-underline hover:border-line-strong ${g.value === null ? "border-dashed border-line-strong" : "border-line"}`} title={g.value === null ? `Requirements with no ${by}` : `Requirements tagged ${by}=${g.value}`}>
                        <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                          <span className={`text-base font-semibold [overflow-wrap:anywhere] ${g.value === null ? "text-muted" : ""}`}>{g.value ?? `No ${by}`}</span>
                          <span className="text-sm tabular-nums text-muted">{plural(g.rules, "requirement")}</span>
                          {g.value !== null && dimension?.restricted && !g.declared ? <span className="text-xs text-disputed">not a value listed in project.toml</span> : null}
                          <span className="ml-auto text-xs tabular-nums text-muted">{g.rules === 0 ? "nothing here" : `${done} of ${g.rules} cite code`}</span>
                        </span>
                        {g.rules > 0 ? (
                          <>
                            <span className="mt-2 flex h-2 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
                              {statuses.map((s) => ((g.status[s] ?? 0) > 0 ? <span key={s} className={`${statusStyle(s).fill} border-r border-surface last:border-r-0`} style={{ width: `${((g.status[s] ?? 0) / Math.max(1, Object.values(g.status).reduce((a, b) => a + b, 0))) * 100}%` }} /> : null))}
                            </span>
                            <span className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1">
                              <StatusCounts counts={g.status} />
                              <span className="text-xs text-muted">{(["confirmed", "observed", "disputed"] as const).filter((l) => (g.label[l] ?? 0) > 0).map((l) => `${g.label[l]} ${l}`).join(" · ")}</span>
                            </span>
                          </>
                        ) : null}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

export function Requirements({ route, revision, id, project, folderDialog }: { route: RequirementsRoute; revision: string; id: string; project: string; folderDialog: boolean }): ReactNode {
  return (
    <div>
      <nav aria-label="Requirements" className="sticky top-12 z-20 flex h-10 items-stretch gap-1 overflow-x-auto border-b border-line bg-bg px-3 sm:px-5">
        {TABS.map((tab) => {
          const active = route.view === tab.view;
          return (
            <a key={tab.view} href={formatRoute(tab.route)} aria-current={active ? "page" : undefined} className={`flex shrink-0 items-center gap-1.5 border-b-2 px-2 text-[13px] no-underline ${active ? "border-ink font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}>
              <Icon name={tab.icon} className="size-3.5" />
              {tab.label}
            </a>
          );
        })}
      </nav>
      {route.view === "list" ? (
        <List route={route} revision={revision} />
      ) : route.view === "board" ? (
        <Board route={route} revision={revision} />
      ) : route.view === "add" ? (
        <AddRequirement revision={revision} document={route.document[0] ?? null} />
      ) : route.view === "copy" ? (
        <CopyRequirements project={project} folderDialog={folderDialog} />
      ) : route.view === "session" ? (
        <SessionImport project={id} fileDialog={folderDialog} />
      ) : (
        <AgentAccess revision={revision} project={project} />
      )}
    </div>
  );
}
