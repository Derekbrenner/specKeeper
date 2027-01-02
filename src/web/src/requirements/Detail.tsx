/**
 * One requirement, whole: what it says, its trust label and its
 * implementation status as two separate things (REV-05), the code it cites
 * with the same excerpts the reader shows, the tests named for it, who
 * entered it and through what, and every run that touched it. From here a
 * person cites code for it, clears a citation and sets its tags: the same
 * functions the command line and an agent's tools call.
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { RequirementResponseSchema, TagResponseSchema } from "../../../server/shared/model.ts";
import type { ImplementResponse, RequirementResponse, TagDimension } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { EvidenceView } from "../components/Evidence.tsx";
import { Icon } from "../components/Icons.tsx";
import { LabelChip } from "../components/Label.tsx";
import { Address, CopyButton } from "../components/RuleCard.tsx";
import { StatusChip } from "../components/Status.tsx";
import { PRIMARY, QUIET, failure } from "../components/ui.ts";
import { useResource } from "../hooks.ts";
import { LABELS } from "../labels.ts";
import { ALL_REQUIREMENTS, INBOX, formatRoute, runRoute, targetRoute } from "../router.ts";
import { OUTCOMES, changeText } from "../runs/format.ts";
import { Moment } from "../runs/parts.tsx";
import { originWord } from "../status.ts";
import { ClearCitation, ImplementForm } from "./Implement.tsx";
import { Done, INPUT, NoUndo, Written, parseTag } from "./parts.tsx";

type Requirement = RequirementResponse["requirement"];
const short = (commit: string): string => commit.slice(0, 10);

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }): ReactNode {
  return (
    <section className="border-t border-line px-4 py-3.5 sm:px-5">
      <h3 className="flex flex-wrap items-baseline justify-between gap-x-3 text-[11px] font-semibold uppercase tracking-wider text-faint">
        {title}
        {hint ? <span className="font-normal normal-case tracking-normal">{hint}</span> : null}
      </h3>
      <div className="mt-2 text-sm">{children}</div>
    </section>
  );
}

const CODE_STATE: Record<string, string> = {
  found: "The quote is in the file at the cited lines.",
  moved: "The quote is in the file, at other lines than recorded.",
  missing: "The file is gone, or no longer holds the quote.",
  unread: "The file may not be read: it is excluded, ignored or outside the project.",
  unchecked: "Not checked.",
};

/** Who entered the rule, and through what. */
function Entered({ r }: { r: Requirement }): ReactNode {
  const e = r.entered;
  if (e === null) return <p>{originWord(r.origin)}.</p>;
  return (
    <div data-entered={e.via}>
      <p className="leading-relaxed">
        {e.via === "agent" ? (
          <><span className="font-semibold">An agent</span> added it for a person, through the tool <code className="code">{e.tool}</code>{e.client ? <> of <span className="font-mono text-[13px]">{e.client}</span></> : null}.</>
        ) : e.via === "import" ? (
          <>
            <span className="font-semibold">Copied</span> from the project <span className="font-mono text-[13px]">{e.from?.project ?? "unknown"}</span>
            {e.from && e.from.commit !== "unknown" ? <> at commit <span className="font-mono text-[13px]">{short(e.from.commit)}</span></> : null}
            {e.from ? <>, where it was {e.from.label}</> : null}. It arrived confirmed: copying it was the decision.
          </>
        ) : (
          <><span className="font-semibold">A person</span> added it, through <code className="code">{e.tool}</code>{e.client ? <> of <span className="font-mono text-[13px]">{e.client}</span></> : null}: this workspace or the command line.</>
        )}
      </p>
      <p className="mt-0.5 text-xs text-muted"><Moment iso={e.time} /></p>
      {e.note ? <p className="mt-1 text-[13px] leading-relaxed text-muted [overflow-wrap:anywhere]">Note: {e.note}</p> : null}
    </div>
  );
}

function Implementation({ data }: { data: RequirementResponse }): ReactNode {
  const r = data.requirement;
  const wrong = r.code.filter((c) => c.state !== "found");
  const done = r.implemented;
  return (
    <div className="space-y-3">
      {r.code.length === 0 ? (
        <p className="rounded-md border border-dashed border-line-strong px-3 py-2.5 text-[13px] leading-relaxed text-muted">No code is cited for this rule, so it counts as not implemented. That is a statement about what is recorded here, not about the code.</p>
      ) : null}

      {wrong.length > 0 ? (
        <ul className="space-y-1.5" aria-label="Citations that need attention">
          {wrong.map((c) => (
            <li key={`${c.path}:${c.lines[0]}`} data-citation-state={c.state} className={`rounded-md border px-3 py-2 text-[13px] leading-relaxed ${c.state === "moved" ? "border-line-strong bg-sunken" : "border-disputed bg-disputed-soft"}`}>
              <p className="flex flex-wrap items-baseline gap-x-2">
                <Icon name={c.state === "moved" ? "note" : "alert"} className="size-3.5 translate-y-0.5" />
                <span className="font-mono [overflow-wrap:anywhere]">{c.path}:{c.lines[0]}-{c.lines[1]}</span>
                <span className="font-semibold">{c.state === "moved" ? "moved" : c.state === "missing" ? "stale" : c.state}</span>
              </p>
              <p className="mt-0.5">{CODE_STATE[c.state] ?? c.state}{c.now !== null ? <> It is now at lines {c.now[0]} to {c.now[1]}.</> : null}</p>
            </li>
          ))}
        </ul>
      ) : null}
      {r.notes.length > 0 ? (
        <ul className="space-y-0.5 text-[13px] leading-relaxed text-muted" aria-label="Why the status is what it is">
          {r.notes.map((n) => <li key={n} className="[overflow-wrap:anywhere]">{n}</li>)}
        </ul>
      ) : null}

      {data.rule?.evidence && data.rule.evidence.sources.length > 0 ? <EvidenceView evidence={data.rule.evidence} tests={false} /> : r.code.length > 0 ? (
        <ul className="space-y-1 font-mono text-[13px]">{r.code.map((c) => <li key={`${c.path}:${c.lines[0]}`} className="[overflow-wrap:anywhere]">{c.path}:{c.lines[0]}-{c.lines[1]}</li>)}</ul>
      ) : null}

      <div>
        <p className="text-xs font-semibold text-muted">Tests <span className="font-normal">· test created (not run): the name is in the file; nothing here ran it or says it passes</span></p>
        {r.tests.length > 0 ? (
          <ul className="mt-1 space-y-1">
            {r.tests.map((t) => (
              <li key={`${t.path}::${t.name}`} data-test-state={t.state} className="text-[13px] leading-snug">
                <span className="mr-2 [overflow-wrap:anywhere]">{t.name}</span>
                <span className="inline-block font-mono text-xs text-muted [overflow-wrap:anywhere]">{t.path}</span>
                {t.state === "found" ? (
                  <span className="ml-2 text-xs text-muted">test created (not run)</span>
                ) : (
                  <span className="ml-2 text-xs font-semibold text-disputed">{t.state === "missing" ? "no longer in the file" : t.state === "unread" ? "the file may not be read" : "not checked"}</span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[13px] text-muted">No test is named for this rule.</p>
        )}
      </div>

      {r.code.length > 0 ? (
        <p className="text-[13px] leading-relaxed" data-code-state={r.codeState ?? ""}>
          {r.codeState === "committed" ? (
            <><span className="font-semibold">Committed.</span> Every cited file is in the last commit as cited{r.commit !== null && r.commit !== "unknown" ? <>; read at <span className="font-mono text-xs">{short(r.commit)}</span></> : null}.</>
          ) : r.codeState === "working-tree" ? (
            <><span className="font-semibold">Working tree only.</span> A cited file is not committed yet, or has changed since the last commit. Committing is yours to do.</>
          ) : (
            <><span className="font-semibold">Commit unknown.</span> {data.git ? "Whether the cited code is committed could not be told." : "This project is not in a Git repository."}</>
          )}
        </p>
      ) : null}

      {done !== null ? (
        <p className="text-xs leading-relaxed text-muted" data-implemented-by={done.by}>
          Cited by {done.by === "agent" ? "an agent" : done.by === "sync" ? "a sync run" : "a person"} through <code className="code">{done.tool}</code>
          {done.client ? <> of <span className="font-mono">{done.client}</span></> : null} · <Moment iso={done.time} />
          {done.commit !== null ? <> · committed then, at <span className="font-mono">{short(done.commit)}</span></> : <> · not committed then</>}
          {done.note ? <span className="block [overflow-wrap:anywhere]">Note: {done.note}</span> : null}
        </p>
      ) : r.code.length > 0 ? (
        <p className="text-xs leading-relaxed text-muted">{originWord(r.origin)}: the citations are the ones the run recorded when it read the code.</p>
      ) : null}
    </div>
  );
}

/** Tags as they are, with a way to add and remove one. Goes through `speckeeper tag`'s function. */
function TagEditor({ r, dimensions, git, onChanged }: { r: Requirement; dimensions: readonly TagDimension[]; git: boolean; onChanged: () => void }): ReactNode {
  const [typed, setTyped] = useState("");
  const [acceptNoUndo, setAcceptNoUndo] = useState(false);
  const [state, setState] = useState<{ sending: boolean; error: string | null; notes: readonly string[] }>({ sending: false, error: null, notes: [] });
  const send = (change: { set?: Record<string, string[]>; remove?: string[] }): void => {
    setState({ sending: true, error: null, notes: [] });
    postJson(scoped(API.tagRequirements), { targets: [r.address], ...change, ...(git ? {} : { acceptNoUndo }) }, TagResponseSchema).then(
      (result) => {
        const refusal = result.ok ? null : (result.message ?? result.results.find((x) => x.message !== null)?.message ?? "It was refused.");
        setState({ sending: false, error: refusal, notes: result.notes });
        if (result.ok) {
          setTyped("");
          onChanged();
        }
      },
      (e: unknown) => setState({ sending: false, error: failure(e), notes: [] }),
    );
  };
  const pair = parseTag(typed);
  const pairs = Object.entries(r.tags).flatMap(([key, values]) => values.map((value) => [key, value] as const));
  const suggestions = dimensions.flatMap((d) => d.values.map((v) => `${d.key}=${v.value}`)).filter((s) => !pairs.some(([k, v]) => `${k}=${v}` === s));
  return (
    <div data-tag-editor="">
      {pairs.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {pairs.map(([key, value]) => (
            <li key={`${key}=${value}`} className="inline-flex items-center gap-1 rounded-[4px] bg-sunken py-px pl-1.5 pr-0.5 font-mono text-xs">
              <a className="no-underline hover:underline" href={formatRoute({ ...ALL_REQUIREMENTS, tags: [`${key}=${value}`] })} title={`Every requirement tagged ${key}=${value}`}>
                <span className="text-faint">{key}=</span>{value}
              </a>
              <button
                type="button"
                disabled={state.sending || (!git && !acceptNoUndo)}
                onClick={() => {
                  const rest = (r.tags[key] ?? []).filter((v) => v !== value);
                  send(rest.length > 0 ? { set: { [key]: rest } } : { remove: [key] });
                }}
                className="rounded p-0.5 text-muted hover:bg-surface hover:text-ink disabled:opacity-40"
                aria-label={`Remove the tag ${key}=${value}`}
              >
                <Icon name="close" className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted">No tags. A tag such as <code className="code">feature=lasers</code> groups requirements on the board.</p>
      )}
      <form
        className="mt-2 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (pair !== null) send({ set: { [pair[0]]: [...new Set([...(r.tags[pair[0]] ?? []), pair[1]])] } });
        }}
      >
        <label htmlFor="add-tag" className="sr-only">Add a tag, as key=value</label>
        <input id="add-tag" list="tag-suggestions" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="feature=lasers" autoComplete="off" autoCapitalize="off" spellCheck={false} className={`${INPUT} flex-1 basis-40 py-1 font-mono text-[13px]`} />
        <datalist id="tag-suggestions">{suggestions.map((s) => <option key={s} value={s} />)}</datalist>
        <button type="submit" className={QUIET} disabled={pair === null || state.sending || (!git && !acceptNoUndo)}>{state.sending ? "Tagging…" : "Add tag"}</button>
      </form>
      {typed !== "" && pair === null ? <p className="mt-1 text-xs text-muted">Write it as key=value.</p> : null}
      <div className="mt-2"><NoUndo git={git} accepted={acceptNoUndo} onChange={setAcceptNoUndo} /></div>
      {state.error !== null ? <p role="alert" className="mt-1.5 text-[13px] leading-relaxed text-error [overflow-wrap:anywhere]">Not tagged. {state.error}</p> : null}
      {state.notes.map((n) => <p key={n} className="mt-1.5 text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">{n}</p>)}
    </div>
  );
}

const ACTIONS: Record<RequirementResponse["actions"][number]["what"], string> = { cited: "Cited code or named a test", cleared: "Cleared the citation", tagged: "Changed its tags" };

/** Every run that touched the rule: those that changed its words, and those that cited code for it or tagged it. */
function History({ data }: { data: RequirementResponse }): ReactNode {
  const rows = [
    ...(data.rule?.runs ?? []).map((run) => ({ key: `w:${run.runId}:${run.change}`, runId: run.runId, startedAt: run.startedAt, command: run.command, text: changeText(run.change, run.other), outcome: run.outcome, automatic: run.trigger === "automatic" })),
    ...data.actions.map((a) => ({ key: `a:${a.runId}`, runId: a.runId, startedAt: a.startedAt, command: a.command, text: ACTIONS[a.what], outcome: a.outcome, automatic: false })),
  ].sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
  if (rows.length === 0) {
    return <p className="rounded-md border border-dashed border-line-strong px-3 py-2.5 text-[13px] leading-relaxed text-muted">{data.rule?.runs === null ? "The run records could not be read." : "No record remains of a run that touched this rule. Run records are local to this machine and are removed by speckeeper purge."}</p>;
  }
  return (
    <ol className="space-y-2" aria-label="Runs that touched this rule, newest first">
      {rows.map((row) => (
        <li key={row.key} className="leading-snug">
          <a className="ref font-medium" href={formatRoute(runRoute(row.runId))} title="Open the run in Activity">{row.text}</a>{" "}
          <span className="text-muted">
            by <span className="font-mono text-[13px]">{row.command}</span>
            {row.command.startsWith("mcp.") ? ", an agent's tool" : row.automatic ? ", automatic" : ""}
          </span>
          <span className="block text-xs text-muted">
            <Moment iso={row.startedAt} />
            {row.outcome !== "succeeded" ? <> · the run {OUTCOMES[row.outcome].word.toLowerCase()}</> : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

export interface RequirementDetailProps {
  readonly address: string;
  readonly revision: string;
  readonly dimensions: readonly TagDimension[];
  /** Open straight into citing code. */
  readonly implement: boolean;
  readonly copied: string | null;
  readonly onCopy: (text: string) => void;
  readonly onClose: () => void;
  readonly onImplement: (open: boolean) => void;
}

export function RequirementDetail({ address, revision, dimensions, implement, copied, onCopy, onClose, onImplement }: RequirementDetailProps): ReactNode {
  const [bump, setBump] = useState(0);
  const found = useResource(scoped(`${API.requirement}?address=${encodeURIComponent(address)}`), RequirementResponseSchema, `${revision}:${bump}`);
  const [result, setResult] = useState<ImplementResponse | null>(null);
  useEffect(() => setResult(null), [address]);
  const data = found.data?.requirement.address === address ? found.data : null;

  if (data === null) {
    return (
      <div className="px-4 py-6 sm:px-5">
        <button type="button" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink" onClick={onClose}><Icon name="chevron" className="size-3.5 rotate-180" />Back to the list</button>
        {found.error !== null ? (
          <div role="alert" className="rounded-md border border-line-strong px-3 py-2.5 text-sm leading-relaxed">
            <p className="font-semibold">This requirement cannot be shown.</p>
            <p className="mt-0.5 text-muted [overflow-wrap:anywhere]">{found.error}</p>
            <p className="mt-0.5 font-mono text-xs text-muted [overflow-wrap:anywhere]">{address}</p>
          </div>
        ) : (
          <p className="text-sm text-muted">Reading the requirement…</p>
        )}
      </div>
    );
  }

  const r = data.requirement;
  const label = LABELS[r.label];
  const canMark = r.label === "confirmed";
  const finished = (answer: ImplementResponse): void => {
    setResult(answer);
    onImplement(false);
    setBump((n) => n + 1);
  };
  return (
    <article data-requirement={r.address} aria-label={`Requirement ${r.address}`} className="text-ink">
      <div className="px-4 pb-4 pt-3.5 sm:px-5">
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 text-xs text-muted [overflow-wrap:anywhere]">{data.docTitle ?? r.documentId} · <span className="font-mono">{r.path}:{r.line}</span></p>
          <button type="button" className="-mr-1 -mt-1 rounded p-1 text-muted hover:bg-sunken hover:text-ink" onClick={onClose} aria-label="Close the requirement"><Icon name="close" /></button>
        </div>
        <p className="mt-1 text-base"><Address address={r.address} fallback={r.ruleId} /></p>
        <p className="mt-2 text-[17px] leading-relaxed [overflow-wrap:anywhere]">{r.text}</p>
        {r.examples.length > 0 ? (
          <ul className="mt-2.5 space-y-1.5 border-l border-line-strong pl-3">
            {r.examples.map((example) => (
              <li key={example} className="text-sm leading-relaxed text-muted [overflow-wrap:anywhere]"><span className="mr-2 text-[11px] font-semibold uppercase tracking-wider text-faint">Example</span>{example}</li>
            ))}
          </ul>
        ) : null}

        {/* Two facts, kept apart: who decided the rule, and what the project holds for it. */}
        <dl className="mt-3.5 grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
          <div data-fact="label">
            <dt className="text-[11px] font-semibold uppercase tracking-wider text-faint">Label · who decided it</dt>
            <dd className="mt-1"><LabelChip label={r.label} showMeaning={false} /><span className="mt-1 block text-[13px] leading-relaxed text-muted">{label.explain}</span></dd>
          </div>
          <div data-fact="status">
            <dt className="text-[11px] font-semibold uppercase tracking-wider text-faint">Status · what is recorded</dt>
            <dd className="mt-1"><StatusChip status={r.status} phrase={data.phrase} /><span className="mt-1 block text-[13px] leading-relaxed text-muted">{data.phrase.charAt(0).toUpperCase() + data.phrase.slice(1)}.{r.status === "test-named" ? " A test is named for it; it was not run here." : ""}</span></dd>
          </div>
        </dl>

        <div className="-ml-1.5 mt-2.5 flex flex-wrap items-center gap-1">
          <CopyButton text={r.address} copied={copied === r.address} onCopy={onCopy} label="Copy address" />
          {data.docKey !== null && data.rule !== null ? <a className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted no-underline hover:bg-sunken hover:text-ink" href={formatRoute(targetRoute(false, data.docKey, data.rule.key))}><Icon name="book" className="size-3.5" />Open in the Reader</a> : null}
        </div>

        {r.dispute !== null ? (
          <p className="mt-3 rounded-md border border-disputed bg-disputed-soft px-3 py-2 text-[13px] leading-relaxed">
            <span className="font-semibold">{r.dispute.status === "regression" ? "Known regression." : "Disputed."}</span> The code no longer does this: {r.dispute.after} Decide it in the <a className="ref" href={formatRoute(INBOX)}>Inbox</a>.
          </p>
        ) : null}
      </div>

      {result !== null ? (
        <div className="px-4 pb-4 sm:px-5">
          <Done title={result.outcome === "cleared" ? "The citation is cleared." : result.outcome === "unchanged" ? "Nothing needed changing." : `Recorded: ${result.phrase ?? result.status ?? "implemented"}.`}>
            {result.outcome === "recorded" && result.codeState !== null ? <p>{result.codeState.committed ? "The cited code is committed." : "The cited code is only in the working tree: commit it when you are ready."}</p> : null}
            <Written files={result.filesWritten} undo={result.undo} />
          </Done>
        </div>
      ) : null}

      <Section title="Implementation" hint={r.code.length > 0 ? `${r.code.length} cited` : undefined}>
        {implement && canMark ? (
          <ImplementForm key={r.address} address={r.address} code={r.code} tests={r.tests} git={data.git} onDone={finished} onCancel={() => onImplement(false)} />
        ) : (
          <>
            <Implementation data={data} />
            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              {canMark ? (
                <button type="button" className={r.code.length === 0 || r.status === "stale" ? PRIMARY : QUIET} onClick={() => { setResult(null); onImplement(true); }} data-mark="">
                  <Icon name="code" className="size-3.5" />
                  {r.code.length === 0 ? "Mark implemented…" : r.status === "stale" ? "Cite the code again…" : "Change what is cited…"}
                </button>
              ) : (
                <p className="text-[13px] leading-relaxed text-muted">
                  {r.label === "observed"
                    ? <>Only a confirmed rule is marked by hand. This one was read from the code, and its citations are the run's. Confirm it in the <a className="ref" href={formatRoute(INBOX)}>Inbox</a> first.</>
                    : <>A disputed rule waits for a decision in the <a className="ref" href={formatRoute(INBOX)}>Inbox</a> before code is cited for it.</>}
                </p>
              )}
              {canMark && (r.code.length > 0 || r.tests.length > 0) ? <ClearCitation address={r.address} git={data.git} onDone={finished} /> : null}
            </div>
          </>
        )}
      </Section>

      <Section title="Tags"><TagEditor r={r} dimensions={dimensions} git={data.git} onChanged={() => setBump((n) => n + 1)} /></Section>

      <Section title="Entered" hint={r.origin}><Entered r={r} /></Section>

      {r.sessions.length > 0 ? (
        <Section title="Session citations" hint="local, never committed">
          <ul className="space-y-1.5">
            {r.sessions.map((s) => (
              <li key={`${s.session}:${s.event}:${s.bytes[0]}`} data-session-state={s.state} className="text-[13px] leading-relaxed">
                <span className="font-semibold">{s.use === "confirmation" ? "Confirmed by what a person said" : s.use === "rationale" ? "Rationale" : "Context for a dispute"}</span>{" "}
                <span className="text-muted">in session <span className="font-mono">{s.session}</span>, event <span className="font-mono">{s.event}</span>, bytes {s.bytes[0]} to {s.bytes[1]}</span>
                <span className={`block text-xs ${s.state === "available" ? "text-muted" : "text-disputed"}`}>
                  {s.state === "available" ? "Available: the session is stored on this machine." : s.state === "unavailable" ? <>Unavailable: {s.reason ?? "the session is not stored on this machine"}. The citation stays; the words are gone.</> : "Not checked."}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Runs"><History data={data} /></Section>
    </article>
  );
}
