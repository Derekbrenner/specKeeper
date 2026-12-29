/**
 * Copying the requirements into another folder, to build the same thing
 * again somewhere new: every rule arrives confirmed and not implemented, and
 * no evidence, code or run record travels. A preview says what would be
 * copied, what is skipped and why, and what is held back, before anything is
 * written. The same function as `speckeeper copy`.
 */
import { useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { AddProjectResponseSchema, CopyResponseSchema, DISPUTED_SIDES } from "../../../server/shared/model.ts";
import type { CopyResponse } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { LabelChip } from "../components/Label.tsx";
import { StatusChip } from "../components/Status.tsx";
import { PRIMARY, QUIET, failure, plural } from "../components/ui.ts";
import { navigateApp } from "../hooks.ts";
import { useChooseFolder } from "../pages/Projects.tsx";
import { ALL_REQUIREMENTS, projectHref } from "../router.ts";
import { Done, MONO_INPUT, NoUndo, Problem } from "./parts.tsx";

type Side = (typeof DISPUTED_SIDES)[number];
const SIDES: Record<Side, { title: string; body: string }> = {
  hold: { title: "Leave them behind", body: "A disputed rule is an open question here. It is not copied; decide it in the Inbox first if you want it." },
  "as-written": { title: "Take the rule as written", body: "The rule is copied in its confirmed words, as if the code had never contradicted it." },
  proposed: { title: "Take what the code does now", body: "The replacement the dispute proposes is copied in place of the rule, under its new ID." },
};

function Report({ report, done }: { report: CopyResponse; done: boolean }): ReactNode {
  const { destination, documents } = report;
  const copied = documents.filter((d) => d.state === "copied");
  const skipped = documents.filter((d) => d.state === "skipped");
  const rules = copied.reduce((n, d) => n + d.rules.length, 0);
  const observed = copied.reduce((n, d) => n + d.wasObserved.length, 0);
  return (
    <div className="space-y-4 text-sm" data-copy-report={report.outcome}>
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">The destination</h3>
        <ul className="mt-2 space-y-1.5 leading-relaxed">
          <li className="font-mono text-[13px] [overflow-wrap:anywhere]">{destination.projectRoot}</li>
          <li>{done ? "It" : destination.exists ? "The folder exists. It" : "The folder does not exist yet and is created. It"} {destination.initialized ? <>{done ? "was set up" : "is set up"} as a SpecKeeper project{destination.initFiles.length > 0 ? <>: {destination.initFiles.map((f, i) => <span key={f}>{i > 0 ? ", " : ""}<code className="code">{f}</code></span>)}</> : null}.</> : <>is a SpecKeeper project already{destination.projectId !== null ? <> (<span className="font-mono text-[13px]">{destination.projectId}</span>)</> : null}; its settings are kept.</>}</li>
          <li>Specs go under <code className="code">{destination.specRoot}/</code>. {destination.git ? "It is in a Git repository: what is written shows in git status and is not committed." : "It is not in a Git repository, so the copy cannot be undone with Git. Nothing here runs git init."}</li>
        </ul>
      </div>

      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">{done ? "Copied" : "Would be copied"}</h3>
        {copied.length > 0 ? (
          <>
            <p className="mt-2 leading-relaxed">
              <span className="font-semibold">{plural(rules, "requirement")} in {plural(copied.length, "document")}</span>, each <LabelChip label="confirmed" showMeaning={false} /> and <StatusChip status="unimplemented" /> there.
              {observed > 0 ? <> {plural(observed, "is", "are")} only observed here and {observed === 1 ? "becomes" : "become"} confirmed by being copied: you are choosing what the new project is to do.</> : null}
            </p>
            <ul className="mt-2 divide-y divide-line rounded-md border border-line bg-surface">
              {copied.map((d) => (
                <li key={d.from} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2" data-copied={d.id ?? d.from}>
                  <span className="font-mono text-[13px] [overflow-wrap:anywhere]">{d.to}</span>
                  <span className="text-xs text-muted">{plural(d.rules.length, "rule")}{d.wasObserved.length > 0 ? `, ${d.wasObserved.length} observed here` : ""}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="mt-2 text-muted">Nothing.</p>
        )}
        <p className="mt-2 text-xs leading-relaxed text-muted">What does not travel: cited code and tests, run records, sessions, rejections, and History. The source project is only read.</p>
      </div>

      {skipped.length > 0 ? (
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">Skipped</h3>
          <ul className="mt-2 space-y-1.5">
            {skipped.map((d) => (
              <li key={d.from} data-skipped={d.id ?? d.from} className="rounded-md border border-disputed bg-disputed-soft px-3 py-2 leading-relaxed">
                <span className="font-mono text-[13px] [overflow-wrap:anywhere]">{d.from}</span>
                <span className="block text-[13px] [overflow-wrap:anywhere]">{d.reason ?? "It could not be copied."} Nothing there is overwritten.</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {report.held.length > 0 ? (
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">Held back as disputed</h3>
          <ul className="mt-2 space-y-1.5">
            {report.held.map((h) => (
              <li key={h.address} data-held={h.address} className="rounded-md border border-line-strong px-3 py-2 leading-relaxed">
                <span className="font-mono text-[13px]">{h.address}</span>
                <span className="block [overflow-wrap:anywhere]">{h.text}</span>
                <span className="block text-[13px] text-muted [overflow-wrap:anywhere]">{h.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {report.replaced.length > 0 ? (
        <p className="leading-relaxed text-muted">{report.replaced.map((r) => <span key={r.from} className="block"><span className="font-mono text-[13px] text-ink">{r.from}</span> {done ? "was" : "is"} copied as what its dispute proposes, <span className="font-mono text-[13px] text-ink">{r.to}</span>.</span>)}</p>
      ) : null}
    </div>
  );
}

export function CopyRequirements({ project, folderDialog }: { project: string; folderDialog: boolean }): ReactNode {
  const [typed, setTyped] = useState("");
  const [side, setSide] = useState<Side>("hold");
  const [acceptNoUndo, setAcceptNoUndo] = useState(false);
  const [state, setState] = useState<{ at: "idle" } | { at: "looking" } | { at: "preview"; report: CopyResponse } | { at: "copying"; report: CopyResponse } | { at: "done"; report: CopyResponse } | { at: "failed"; message: string }>({ at: "idle" });
  const [opening, setOpening] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });
  const latest = useRef(0);

  const preview = (folder: string, disputed: Side): void => {
    const to = folder.trim();
    if (to === "") return;
    const mine = ++latest.current;
    setState({ at: "looking" });
    postJson(scoped(API.copyPreview), { to, disputed }, CopyResponseSchema).then(
      (report) => mine === latest.current && setState({ at: "preview", report }),
      (e: unknown) => mine === latest.current && setState({ at: "failed", message: failure(e) }),
    );
  };
  const { choosing, message, choose } = useChooseFolder((path) => {
    setTyped(path);
    preview(path, side);
  });
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    preview(typed, side);
  };
  const copy = (report: CopyResponse): void => {
    setState({ at: "copying", report });
    postJson(scoped(API.copy), { to: report.destination.projectRoot, disputed: side, ...(report.destination.git ? {} : { acceptNoUndo }) }, CopyResponseSchema).then(
      (result) => setState({ at: "done", report: result }),
      (e: unknown) => setState({ at: "failed", message: failure(e) }),
    );
  };
  const open = (report: CopyResponse): void => {
    setOpening({ sending: true, error: null });
    postJson(API.addProject, { path: report.destination.projectRoot }, AddProjectResponseSchema).then(
      (added) => navigateApp({ at: "project", project: added.id, route: ALL_REQUIREMENTS }),
      (e: unknown) => setOpening({ sending: false, error: failure(e) }),
    );
  };

  const report = state.at === "preview" || state.at === "copying" || state.at === "done" ? state.report : null;
  const wouldCopy = report?.documents.some((d) => d.state === "copied") ?? false;
  return (
    <main className="mx-auto max-w-[46rem] px-4 pb-24 pt-5 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight">Copy the requirements to another project</h1>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        For building the same thing again in a new place. Every requirement of <span className="font-medium text-ink">{project}</span> is copied as a decision already made, <LabelChip label="confirmed" showMeaning={false} />, and as work still to do, <StatusChip status="unimplemented" />. You see what would happen before anything is written.
      </p>

      <form onSubmit={submit} className="mt-5">
        <label htmlFor="copy-to" className="text-sm font-semibold">Destination folder</label>
        <div className="mt-1.5 flex flex-wrap gap-2">
          <input
            id="copy-to"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              if (state.at !== "idle" && state.at !== "copying") {
                latest.current += 1;
                setState({ at: "idle" });
              }
            }}
            placeholder="/Users/you/code/sequel"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className={`${MONO_INPUT} flex-1 basis-64`}
          />
          {folderDialog ? <button type="button" className={QUIET} disabled={choosing} onClick={choose}>{choosing ? "Waiting for the dialog…" : "Choose…"}</button> : null}
          <button type="submit" className={report !== null ? QUIET : PRIMARY} disabled={typed.trim() === "" || state.at === "looking" || state.at === "copying"}>{state.at === "looking" ? "Looking…" : "Preview the copy"}</button>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-muted">{choosing ? "The folder dialog opens on this computer. If you do not see it, it is behind this window." : "A full path; ~/ is your home folder. A folder that does not exist is created. An existing project keeps its documents: one with the same ID is skipped, never overwritten."}</p>
        {message !== null ? <p role="alert" className="mt-2 text-sm text-error">{message}</p> : null}
      </form>

      {state.at === "failed" ? <div className="mt-5"><Problem title="The copy could not be looked at.">{state.message}</Problem></div> : null}

      {report !== null && report.outcome === "refused" && report.message !== null ? <div className="mt-5"><Problem title="Nothing can be copied there.">{report.message}</Problem></div> : null}
      {report !== null && report.outcome === "declined" ? <div className="mt-5"><Problem title="Nothing was copied.">{report.message ?? "The destination is not in Git, and writing without an undo was not accepted."}</Problem></div> : null}

      {report !== null && state.at !== "done" && (report.disputedInSource > 0) ? (
        <fieldset className="mt-5 rounded-lg border border-line bg-surface px-4 py-3.5" data-disputed-choice="">
          <legend className="px-1 text-sm font-semibold">{plural(report.disputedInSource, "rule is", "rules are")} disputed here. What should the copy do with {report.disputedInSource === 1 ? "it" : "them"}?</legend>
          <div className="space-y-2">
            {DISPUTED_SIDES.map((s) => (
              <label key={s} className="flex items-start gap-2.5 text-sm leading-relaxed">
                <input
                  type="radio"
                  name="disputed"
                  className="mt-1"
                  checked={side === s}
                  disabled={state.at === "copying"}
                  onChange={() => {
                    setSide(s);
                    preview(report.destination.projectRoot, s);
                  }}
                />
                <span><span className="font-medium">{SIDES[s].title}.</span> <span className="text-muted">{SIDES[s].body}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      {report !== null && (report.documents.length > 0 || report.held.length > 0) ? (
        <section aria-label={state.at === "done" ? "What was copied" : "What the copy would do"} className="mt-5 rounded-lg border border-line bg-surface px-4 py-4 sm:px-5">
          {state.at === "done" && report.outcome === "copied" ? (
            <div className="mb-4">
              <Done title={report.ok ? "Copied." : "Copied in part: something was skipped."}>
                <p className="text-[13px]">Wrote {plural(report.filesWritten.length, "file")}. Nothing was committed, and the source was only read.</p>
              </Done>
            </div>
          ) : null}
          <Report report={report} done={state.at === "done" && report.outcome === "copied"} />

          {state.at !== "done" ? (
            <div className="mt-5 space-y-3 border-t border-line pt-4">
              <NoUndo git={report.destination.git} accepted={acceptNoUndo} onChange={setAcceptNoUndo} what="The destination" />
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={PRIMARY} disabled={!wouldCopy || state.at === "copying" || (!report.destination.git && !acceptNoUndo)} onClick={() => copy(report)} data-copy="">
                  {state.at === "copying" ? "Copying…" : wouldCopy ? `Copy ${plural(report.documents.filter((d) => d.state === "copied").reduce((n, d) => n + d.rules.length, 0), "requirement")}` : "Nothing to copy"}
                </button>
                <span className="text-xs text-muted">Nothing has been written yet.</span>
              </div>
            </div>
          ) : report.outcome === "copied" ? (
            <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
              {report.destination.tracked !== null ? (
                <a className={`${PRIMARY} no-underline`} href={projectHref(report.destination.tracked, ALL_REQUIREMENTS)}><Icon name="arrow" className="size-3.5" />Open it</a>
              ) : (
                <button type="button" className={PRIMARY} disabled={opening.sending} onClick={() => open(report)} data-open-copy="">{opening.sending ? "Adding…" : "Add it to my projects and open it"}</button>
              )}
              <span className="text-xs text-muted">{report.destination.tracked !== null ? "The folder is in your project list already." : "Adding only puts the folder in your list; the copy has set it up."}</span>
              {opening.error !== null ? <p role="alert" className="basis-full text-sm text-error [overflow-wrap:anywhere]">It was not added. {opening.error}</p> : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}
