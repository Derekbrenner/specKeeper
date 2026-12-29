/**
 * Starting `speckeeper document` from the workspace (UI-08, NEW-02): choose
 * which folders to document, then start. Starting sends nothing: the run
 * prepares its requests, shows every file it would send with sizes,
 * redactions and the estimated cost on its own page, and waits there for
 * approval. Below the plan is where sync stands, with the button that starts
 * one (sync/SyncPanel.tsx).
 *
 * The first run is small on purpose. A plan is one document per folder, and a
 * whole repository at once is slow, costs the most, and leaves more rules
 * than anyone reads; so a large plan starts with nothing ticked. Going through
 * its folders one by one is no better, so a model can tick them (NEW-11): it
 * is asked when the button is pressed, never by opening the page.
 */
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { AddProjectResponseSchema, PickFoldersResponseSchema, PlanResponseSchema, StartRunResponseSchema } from "../../../server/shared/model.ts";
import type { PickFoldersResponse, PlanResponse, PlannedDocument, StartRunRequest } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { PRIMARY, QUIET, failure, plural } from "../components/ui.ts";
import { navigate, useResource } from "../hooks.ts";
import { ACTIVITY, OVERVIEW, formatRoute, runRoute } from "../router.ts";
import { asked } from "../runs/format.ts";
import { useLiveRuns } from "../runs/live.ts";
import { stepText } from "../runs/parts.tsx";
import { SMALL_RUN, isSmall, pathsFor } from "../start/paths.ts";
import { SyncPanel } from "../sync/SyncPanel.tsx";

/** The folder a planned document stands for, as a person would name it. */
function folderOf(document: PlannedDocument): string {
  const glob = document.paths[0] ?? document.key;
  const folder = glob.replace(/\/?\*{1,2}$/, "");
  return folder === "" ? "Files at the top of the project" : `${folder}/`;
}

/** Selections above this are worth a second thought before they are sent. */
const LARGE = { documents: 8, files: 80 } as const;
const MODELS: readonly (readonly [string, string])[] = [
  ["opus", "opus: most careful, the default and the usual choice"],
  ["sonnet", "sonnet: faster and cheaper, a little less careful"],
  ["haiku", "haiku: fastest and cheapest, misses more"],
];

function Callout({ tone = "plain", icon, children }: { tone?: "plain" | "error" | "accent"; icon: "alert" | "note" | "activity" | "lock"; children: ReactNode }): ReactNode {
  const look = tone === "error" ? "border-error bg-error-soft" : tone === "accent" ? "border-accent bg-accent-soft" : "border-line-strong bg-surface";
  return (
    <div className={`mt-4 flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm leading-relaxed ${look}`}>
      <Icon name={icon} className={`mt-0.5 size-4 shrink-0 ${tone === "error" ? "text-error" : tone === "accent" ? "text-accent" : "text-muted"}`} />
      <div className="min-w-0 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

function DocumentRow({ document, checked, reason, onToggle }: { document: PlannedDocument; checked: boolean; reason: string | null; onToggle: () => void }): ReactNode {
  const id = `plan-${document.key}`;
  const blocked = document.blocked !== null;
  return (
    <li data-planned={document.key} className={`border-b border-line px-3 py-2 last:border-b-0 ${checked ? "bg-accent-soft" : ""}`}>
      <div className="flex items-start gap-3">
        <input id={id} type="checkbox" className="mt-1 size-4 shrink-0 accent-[var(--accent)]" checked={checked} disabled={blocked} onChange={onToggle} />
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className={`flex flex-wrap items-baseline gap-x-2 gap-y-0.5 ${blocked ? "text-muted" : "cursor-pointer"}`}>
            <span className="font-mono text-sm font-semibold [overflow-wrap:anywhere]">{folderOf(document)}</span>
            <span className="text-xs tabular-nums text-muted">{plural(document.files.length, "file")}{document.existing === null ? " · new document" : ""}</span>
          </label>
          {reason !== null ? <p className="mt-0.5 text-xs leading-relaxed text-ink [overflow-wrap:anywhere]" data-reason="">{reason}</p> : null}
          {document.existing !== null ? (
            <p className="mt-0.5 text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
              Adds to <span className="font-medium text-ink">{document.existing.title}</span> (<span className="font-mono">{document.existing.path}</span>). Rules already there are kept as they are.
            </p>
          ) : null}
          {blocked ? <p className="mt-1 text-xs text-error [overflow-wrap:anywhere]">Cannot be written to, so nothing would be sent for it: {document.blocked}</p> : null}
          {document.uncommitted && !blocked ? <p className="mt-1 text-xs text-disputed">Its spec file has uncommitted changes. New rules for it are skipped unless you allow that below.</p> : null}
          <details className="mt-1 text-xs text-muted">
            <summary className="cursor-pointer select-none hover:text-ink">Files</summary>
            <ul className="mt-1 max-h-48 space-y-px overflow-y-auto font-mono">{document.files.map((file) => <li key={file} className="[overflow-wrap:anywhere]">{file}</li>)}</ul>
          </details>
        </div>
      </div>
    </li>
  );
}

function SetUp({ onDone }: { onDone: () => void }): ReactNode {
  const [state, setState] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });
  const run = (): void => {
    setState({ sending: true, error: null });
    postJson(scoped(API.setUp), {}, AddProjectResponseSchema).then(onDone, (e: unknown) => setState({ sending: false, error: failure(e) }));
  };
  return (
    <Callout icon="note">
      <p><span className="font-semibold">This folder is tracked but not set up yet.</span> Its specs can be read, but a run needs its settings. Setting it up writes <code className="code">.speckeeper/project.toml</code> and adds one line, <code className="code">.speckeeper/local/</code>, to <code className="code">.gitignore</code>. Nothing else is touched, and nothing is committed.</p>
      <button type="button" className={`${PRIMARY} mt-2.5`} disabled={state.sending} onClick={run}>{state.sending ? "Setting it up…" : "Set up tracking"}</button>
      {state.error !== null ? <p role="alert" className="mt-2 text-error">It was not set up. {state.error}</p> : null}
    </Callout>
  );
}

type Picking = { at: "idle" } | { at: "asking" } | { at: "done"; found: PickFoldersResponse } | { at: "failed"; message: string };

/** Has Opus tick the folders worth documenting. What it chose is a start: every box can still be changed. */
function Pick({ picking, disabled, onPick }: { picking: Picking; disabled: boolean; onPick: () => void }): ReactNode {
  const done = picking.at === "done" ? picking.found : null;
  return (
    <div className="mt-3 rounded-lg border border-accent bg-accent-soft px-4 py-3.5 text-sm leading-relaxed" data-pick={picking.at}>
      <div aria-live="polite" className="[overflow-wrap:anywhere]">
        {done !== null ? (
          <>
            <p className="font-semibold">{done.picks.length === 0 ? "Opus found no folder worth documenting." : `Opus ticked ${plural(done.picks.length, "folder")}. They are listed first; change any of them.`}</p>
            <p className="mt-1">{done.about}</p>
            <p className="mt-1 text-muted">Left out: {done.leftOut}</p>
          </>
        ) : (
          <p><span className="font-semibold">Let Opus choose the folders.</span> It works out what this project is and ticks the folders that hold its behavior. It is sent the names of the folders and files listed here, and nothing that is in them.</p>
        )}
      </div>
      <button type="button" className={`${done === null ? PRIMARY : QUIET} mt-2.5`} disabled={disabled || picking.at === "asking"} onClick={onPick}>
        {picking.at === "asking" ? "Opus is looking at the names…" : done !== null ? "Choose again" : "Choose folders for me"}
      </button>
      {picking.at === "failed" ? <p role="alert" className="mt-2 text-error [overflow-wrap:anywhere]">No folders were chosen. {picking.message}</p> : null}
    </div>
  );
}

function Plan({ plan, onChanged }: { plan: PlanResponse; onChanged: () => void }): ReactNode {
  const { running } = useLiveRuns();
  const atWork = running[0];
  const usable = useMemo(() => plan.documents.filter((d) => d.blocked === null), [plan.documents]);
  const small = isSmall(plan.documents);
  // A small project is sent whole; a large one starts with nothing ticked.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(small ? usable.map((d) => d.key) : []));
  const [picking, setPicking] = useState<Picking>({ at: "idle" });
  const [filter, setFilter] = useState("");
  const [model, setModel] = useState(plan.model);
  const [dryRun, setDryRun] = useState(false);
  const [allowDirty, setAllowDirty] = useState(false);
  const [noUndo, setNoUndo] = useState(false);
  const [state, setState] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });

  const chosen = plan.documents.filter((d) => selected.has(d.key));
  const files = chosen.reduce((n, d) => n + d.files.length, 0);
  const large = chosen.length > LARGE.documents || files > LARGE.files;
  const anyUncommitted = chosen.some((d) => d.uncommitted);
  const reasons = useMemo(() => new Map(picking.at === "done" ? picking.found.picks.map((p) => [p.key, p.reason]) : []), [picking]);
  // What was chosen comes first, and stays there when it is unticked.
  const ordered = [...plan.documents.filter((d) => reasons.has(d.key)), ...plan.documents.filter((d) => !reasons.has(d.key))];
  const shown = filter.trim() === "" ? ordered : ordered.filter((d) => folderOf(d).toLowerCase().includes(filter.trim().toLowerCase()));
  const needsNoUndo = !plan.git && !dryRun;
  const ready = chosen.length > 0 && !atWork && plan.configured && (!needsNoUndo || noUndo) && !state.sending;
  const models = MODELS.some(([name]) => name === plan.model) ? MODELS : [[plan.model, `${plan.model}: this project's setting`] as const, ...MODELS];

  const toggle = (key: string): void => {
    const next = new Set(selected);
    if (!next.delete(key)) next.add(key);
    setSelected(next);
  };
  const pick = (): void => {
    setPicking({ at: "asking" });
    postJson(scoped(API.pickFolders), {}, PickFoldersResponseSchema).then(
      (found) => {
        setPicking({ at: "done", found });
        const known = new Set(usable.map((d) => d.key));
        setSelected(new Set(found.picks.map((p) => p.key).filter((key) => known.has(key))));
      },
      (e: unknown) => setPicking({ at: "failed", message: failure(e) }),
    );
  };
  const start = (): void => {
    // Everything ticked is no path at all: the whole project. Otherwise the folders and files that plan back to what was ticked.
    const paths = pathsFor(plan.documents, selected);
    const request: StartRunRequest = {
      command: "document",
      paths,
      ...(dryRun ? { dryRun: true } : {}),
      ...(model !== plan.model ? { model } : {}),
      ...(allowDirty && anyUncommitted ? { allowDirty: true } : {}),
      ...(needsNoUndo && noUndo ? { acceptNoUndo: true } : {}),
    };
    setState({ sending: true, error: null });
    postJson(scoped(API.startRun), request, StartRunResponseSchema).then(
      // A document run always has a record; only a sync with nothing new has none.
      (started) => navigate(started.run !== null ? runRoute(started.run.id) : ACTIVITY),
      (e: unknown) => setState({ sending: false, error: failure(e) }),
    );
  };

  const leftOut = [
    plan.leftOut.ignored > 0 ? `${plural(plan.leftOut.ignored, "file")} ignored by Git` : null,
    plan.leftOut.excluded > 0 ? `${plural(plan.leftOut.excluded, "file")} excluded by the project's settings (secrets, keys, build output)` : null,
    plan.leftOut.notSource > 0 ? `${plural(plan.leftOut.notSource, "file")} that ${plan.leftOut.notSource === 1 ? "is" : "are"} not source code` : null,
  ].filter((x) => x !== null);

  return (
    <>
      {!plan.configured ? <SetUp onDone={onChanged} /> : null}
      {atWork ? (
        <Callout tone="accent" icon="activity">
          <span className="font-semibold">A run is already at work here: <span className="font-mono text-[13px]">{asked(atWork)}</span>.</span> {stepText(atWork)}. It holds the project's lock, so another cannot start until it ends.{" "}
          <a className="ref" href={formatRoute(runRoute(atWork.id))}>Open the run</a> to follow or cancel it.
        </Callout>
      ) : null}
      {plan.notices.map((notice) => <Callout key={notice} icon="note">{notice}</Callout>)}
      {!plan.git ? (
        <Callout icon="alert">
          <span className="font-semibold">This folder is not a Git repository.</span> What a run writes cannot be undone with Git, the revision it analyzed is recorded as unknown, and every file in the folder is listed because no
          .gitignore says otherwise. A dry run writes nothing and is a safe first look.
        </Callout>
      ) : null}

      {plan.documents.length === 0 ? (
        <Callout icon="note">
          <p><span className="font-semibold">There is nothing to document.</span> No source file was found in this folder{leftOut.length > 0 ? `; left out were ${leftOut.join(", ")}` : ""}.</p>
          <p className="mt-1 text-muted">{plan.git ? "Only files Git tracks or would track are listed. If the code is new, check that it is not ignored." : "Check that this is the folder that holds the code."}</p>
        </Callout>
      ) : (
        <>
          <section aria-label="What to document" className="mt-5">
            <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
              <div className="min-w-0 flex-1 basis-72">
                <h2 className="text-base font-semibold">Choose what to document</h2>
                <p className="mt-0.5 text-sm leading-relaxed text-muted">
                  {plural(plan.files, "source file")} in {plural(plan.documents.length, "folder")}; each folder becomes one document of rules under <span className="font-mono text-[13px]">{plan.specRoot}/</span>. Only file names have been read so far.
                </p>
              </div>
              {plan.documents.length > 1 ? (
                <div className="flex gap-2 text-xs">
                  <button type="button" className="rounded px-1.5 py-1 text-muted hover:bg-sunken hover:text-ink" onClick={() => setSelected(new Set(usable.map((d) => d.key)))}>Select all</button>
                  <button type="button" className="rounded px-1.5 py-1 text-muted hover:bg-sunken hover:text-ink" onClick={() => setSelected(new Set())}>Clear</button>
                </div>
              ) : null}
            </div>

            {!small ? <Pick picking={picking} disabled={!plan.configured || atWork !== undefined} onPick={pick} /> : null}
            {!small && picking.at !== "done" ? (
              <p className="mt-2 text-xs leading-relaxed text-muted" data-start-small="">
                Or tick them yourself. This project is large, so nothing is ticked yet: a first run of up to {SMALL_RUN.documents} folders you know well comes back in a few minutes, and the rest can follow any time.
              </p>
            ) : null}

            {plan.documents.length > 12 ? (
              <label className="mt-3 block">
                <span className="sr-only">Filter folders</span>
                <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter folders…" spellCheck={false} className="w-full rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm focus:border-accent focus:outline-none sm:max-w-xs" />
              </label>
            ) : null}

            <ul className="mt-3 overflow-hidden rounded-lg border border-line bg-surface" aria-label="Proposed documents">
              {shown.map((d) => <DocumentRow key={d.key} document={d} checked={selected.has(d.key)} reason={reasons.get(d.key) ?? null} onToggle={() => toggle(d.key)} />)}
              {shown.length === 0 ? <li className="px-3 py-3 text-sm text-muted">No folder matches.</li> : null}
            </ul>
            {leftOut.length > 0 ? <p className="mt-2 text-xs leading-relaxed text-muted">Never read or sent: {leftOut.join(", ")}.</p> : null}
          </section>

          <section aria-label="Options" className="mt-6 space-y-3.5 rounded-lg border border-line bg-surface px-4 py-4">
            <label className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="font-semibold">Model</span>
              <select value={model} onChange={(e) => setModel(e.target.value)} className="rounded-md border border-line-strong bg-surface px-2 py-1 text-sm">
                {models.map(([name, label]) => <option key={name} value={name}>{label}</option>)}
              </select>
              <span className="text-xs text-muted">Asked through Claude Code on this computer, with the account it is logged in to.</span>
            </label>
            <label className="flex items-start gap-2.5 text-sm leading-relaxed">
              <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
              <span><span className="font-semibold">Dry run.</span> Show the rules and the exact change, and write nothing. The model is still asked, so it takes as long and costs the same.</span>
            </label>
            {anyUncommitted ? (
              <label className="flex items-start gap-2.5 text-sm leading-relaxed">
                <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={allowDirty} onChange={(e) => setAllowDirty(e.target.checked)} />
                <span><span className="font-semibold">Write to spec files that have uncommitted changes.</span> Without this they are skipped, so that your own edits and the run's are never mixed in one uncommitted change.</span>
              </label>
            ) : null}
            {needsNoUndo ? (
              <label className="flex items-start gap-2.5 text-sm leading-relaxed">
                <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={noUndo} onChange={(e) => setNoUndo(e.target.checked)} />
                <span><span className="font-semibold">Write without Git to undo it.</span> I understand that this run creates and changes files under <code className="code">{plan.specRoot}/</code> and <code className="code">.speckeeper/</code>, and that without Git there is no undo.</span>
              </label>
            ) : null}
          </section>

          {large ? (
            <Callout icon="alert">
              <span className="font-semibold">That is a large run: {plural(chosen.length, "document")} from {plural(files, "file")}.</span> It is asked one document at a time and may take a long while. You see the estimated cost before
              anything is sent, and you can cancel while it runs; what it has written by then stays.
            </Callout>
          ) : null}

          <div className="sticky bottom-0 mt-6 -mx-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line bg-bg px-4 py-3 sm:-mx-6 sm:px-6">
            <button type="button" className={PRIMARY} disabled={!ready} onClick={start} data-start="">{state.sending ? "Preparing…" : "Show what would be sent"}</button>
            <p className="min-w-0 flex-1 basis-64 text-xs leading-relaxed text-muted" aria-live="polite">
              {chosen.length === 0
                ? "Tick at least one folder."
                : `${plural(chosen.length, "document")} from ${plural(files, "file")}. Nothing is sent yet: next you see every file with its size and the estimated cost, and approve or decline.`}
              {chosen.length > 0 && needsNoUndo && !noUndo ? " Tick the box about writing without Git, or choose a dry run." : ""}
            </p>
          </div>
          {state.error !== null ? (
            <p role="alert" className="mt-3 rounded-md border border-error bg-error-soft px-3 py-2.5 text-sm leading-relaxed [overflow-wrap:anywhere]"><span className="font-semibold">The run was not started.</span> {state.error}</p>
          ) : null}
        </>
      )}
    </>
  );
}

export function Start({ revision, project }: { revision: string; project: string }): ReactNode {
  const [again, setAgain] = useState(0);
  const { runs } = useLiveRuns();
  // Read again when the specs change and when a run starts or ends: both change what a run would do.
  const ended = [...runs.values()].filter((r) => r.outcome !== "running").length;
  const resource = useResource(scoped(API.plan), PlanResponseSchema, `${revision}#${again}#${runs.size}#${ended}`);
  useEffect(() => {
    document.title = "Document code · SpecKeeper";
  }, []);
  const plan = resource.data;
  return (
    <main className="mx-auto max-w-[48rem] px-4 pb-24 pt-6 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight">Document the code</h1>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        SpecKeeper reads the folders you choose and writes down what the code does as rules, each with the lines it came from. They arrive marked <span className="font-medium text-ink">observed</span>: a description of the code, not
        yet a statement of what you want. Confirming the ones that matter is what turns them into your spec.
      </p>
      {resource.error !== null ? (
        <Callout tone="error" icon="alert">
          <p><span className="font-semibold">The project could not be surveyed.</span> {resource.error}</p>
          <button type="button" className={`${QUIET} mt-2`} onClick={() => setAgain((n) => n + 1)}>Try again</button>
        </Callout>
      ) : null}
      {plan === null ? (
        resource.error === null ? <p className="py-12 text-center text-sm text-muted">Listing the project's files…</p> : null
      ) : (
        // Its choices start from the plan it was first given.
        <Plan key={`${plan.configured}:${plan.documents.length}`} plan={plan} onChanged={() => setAgain((n) => n + 1)} />
      )}
      {plan !== null && plan.configured ? (
        <section className="mt-10" aria-label="Keeping the spec in step">
          <h2 className="text-base font-semibold">Then keep it in step with the code</h2>
          <p className="mb-3 mt-0.5 text-sm leading-relaxed text-muted">Once code is documented, sync compares each new commit with the rules: observed rules follow the code, and a change that contradicts a rule you decided on becomes a dispute in the Inbox.</p>
          <SyncPanel revision={revision} project={project} secondary />
        </section>
      ) : null}
      <p className="mt-8 text-xs text-faint">
        <a className="hover:text-ink" href={formatRoute(OVERVIEW)}>Back to the spec</a> · <a className="hover:text-ink" href={formatRoute(ACTIVITY)}>Earlier runs</a>
      </p>
    </main>
  );
}
