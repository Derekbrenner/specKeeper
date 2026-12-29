/**
 * Marking a requirement implemented: cite the code that does it by choosing a
 * file and selecting its lines, and optionally name a test. The quote is the
 * selected lines, taken from the file as the server read it: a person never
 * types one. Each reference is checked as it is added and again when saved;
 * a reference that does not hold is refused with the reason, and nothing is
 * recorded (the same function `speckeeper implement` and the agent's
 * `mark_implemented` tool call).
 *
 * Source lines are untrusted text: they are drawn as text children only.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { CheckCitationsResponseSchema, FileResponseSchema, ImplementResponseSchema } from "../../../server/shared/model.ts";
import type { CitationProblem, CitedCode, CitedTest, ImplementResponse } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { StatusChip } from "../components/Status.tsx";
import { DANGER, PRIMARY, QUIET, failure } from "../components/ui.ts";
import { useResource } from "../hooks.ts";
import { FilePicker, INPUT, NoUndo, Problem } from "./parts.tsx";

const MAX_QUOTE = 4000;

interface Citation {
  readonly path: string;
  readonly lines: readonly [number, number];
  /** Null for a recorded citation that has no quote: it has to be selected again before it can be saved. */
  readonly quote: string | null;
  /** What the check said: null while it runs, "" when it holds, else why it does not. */
  readonly check: string | null;
  readonly committed: boolean | null;
}

const refOf = (c: { path: string; lines: readonly [number, number] }): string => `${c.path}:${c.lines[0]}-${c.lines[1]}`;
const rangeWords = (lines: readonly [number, number]): string => (lines[1] > lines[0] ? `lines ${lines[0]} to ${lines[1]}` : `line ${lines[0]}`);

/** A file's lines, with a range to select. Click a line, then Shift-click another; or drag; or type the numbers. */
function LinePicker({ path, onCite, onClose }: { path: string; onCite: (lines: [number, number], quote: string) => void; onClose: () => void }): ReactNode {
  const file = useResource(scoped(`${API.file}?path=${encodeURIComponent(path)}`), FileResponseSchema, "");
  const [range, setRange] = useState<{ anchor: number; head: number } | null>(null);
  const dragging = useRef(false);
  useEffect(() => {
    const up = (): void => void (dragging.current = false);
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);
  useEffect(() => setRange(null), [path]);

  const lines = file.data?.path === path ? file.data.lines : null;
  const from = range === null ? null : Math.min(range.anchor, range.head);
  const to = range === null ? null : Math.max(range.anchor, range.head);
  const quote = lines !== null && from !== null && to !== null ? lines.slice(from - 1, to).join("\n") : "";
  const empty = !/[\p{L}\p{N}]/u.test(quote);
  const tooLong = quote.length > MAX_QUOTE;
  const clamp = (n: number): number => Math.max(1, Math.min(lines?.length ?? 1, Math.round(n) || 1));

  return (
    <div data-line-picker={path} className="rounded-md border border-line-strong bg-surface">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-2">
        <span className="min-w-0 font-mono text-[13px] font-semibold [overflow-wrap:anywhere]">{path}</span>
        {file.data?.state === "modified" ? <span className="text-xs text-disputed" title="The file differs from the last commit">changed since the last commit</span> : null}
        {file.data?.state === "untracked" ? <span className="text-xs text-disputed" title="Git does not track this file yet">not committed yet</span> : null}
        <button type="button" className="ml-auto rounded px-1.5 py-0.5 text-xs text-muted hover:bg-sunken hover:text-ink" onClick={onClose}>Choose another file</button>
      </div>
      {file.error !== null ? (
        <p role="alert" className="px-3 py-3 text-sm text-error [overflow-wrap:anywhere]">This file cannot be cited. {file.error}</p>
      ) : lines === null ? (
        <p className="px-3 py-3 text-sm text-muted">Reading the file…</p>
      ) : lines.length === 0 ? (
        <p className="px-3 py-3 text-sm text-muted">The file is empty: there is nothing in it to cite.</p>
      ) : (
        <>
          <p className="px-3 pt-2 text-xs leading-relaxed text-muted">Select the lines that do what the requirement says: click a line, then Shift-click another, or drag across them.</p>
          <div
            role="listbox"
            aria-multiselectable="true"
            aria-label={`Lines of ${path}`}
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setRange((r) => {
                const head = clamp((r?.head ?? (step > 0 ? 0 : 2)) + step);
                return { anchor: e.shiftKey && r !== null ? r.anchor : head, head };
              });
            }}
            className="mx-3 mt-2 max-h-[22rem] select-none overflow-auto rounded-md border border-line bg-sunken py-1.5 font-mono text-xs leading-[1.55] outline-none [tab-size:2] focus-visible:border-accent"
          >
            <div className="w-max min-w-full">
              {lines.map((line, i) => {
                const n = i + 1;
                const on = from !== null && to !== null && n >= from && n <= to;
                return (
                  <div
                    key={n}
                    role="option"
                    aria-selected={on}
                    data-line={n}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      dragging.current = true;
                      setRange((r) => (e.shiftKey && r !== null ? { anchor: r.anchor, head: n } : { anchor: n, head: n }));
                    }}
                    onMouseEnter={() => {
                      if (dragging.current) setRange((r) => (r === null ? { anchor: n, head: n } : { anchor: r.anchor, head: n }));
                    }}
                    className={`flex cursor-pointer border-l-[3px] ${on ? "border-accent bg-mark" : "border-transparent hover:bg-surface"}`}
                  >
                    <span className={`w-11 shrink-0 pr-2.5 text-right tabular-nums ${on ? "font-bold text-ink" : "text-faint"}`}>{n}</span>
                    <span className="whitespace-pre pr-3 text-ink">{line === "" ? " " : line}</span>
                  </div>
                );
              })}
            </div>
          </div>
          {file.data?.truncated ? <p className="px-3 pt-1.5 text-xs text-muted">Only the first {lines.length.toLocaleString()} of {file.data.total.toLocaleString()} lines are shown; lines further down cannot be selected here.</p> : null}
          <div className="flex flex-wrap items-end gap-x-3 gap-y-2 px-3 py-2.5">
            <label className="text-xs text-muted">
              From line
              <input type="number" min={1} max={lines.length} value={from ?? ""} onChange={(e) => e.target.value !== "" && setRange({ anchor: clamp(Number(e.target.value)), head: Math.max(clamp(Number(e.target.value)), to ?? 0) })} className={`${INPUT} mt-1 block w-24 py-1 tabular-nums`} />
            </label>
            <label className="text-xs text-muted">
              To line
              <input type="number" min={1} max={lines.length} value={to ?? ""} onChange={(e) => e.target.value !== "" && setRange({ anchor: Math.min(from ?? clamp(Number(e.target.value)), clamp(Number(e.target.value))), head: clamp(Number(e.target.value)) })} className={`${INPUT} mt-1 block w-24 py-1 tabular-nums`} />
            </label>
            <button type="button" className={PRIMARY} disabled={from === null || to === null || empty || tooLong} onClick={() => from !== null && to !== null && onCite([from, to], quote)} data-cite="">
              {from === null || to === null ? "Cite the selected lines" : `Cite ${rangeWords([from, to])}`}
            </button>
            <span className="min-w-0 flex-1 basis-40 text-xs leading-relaxed text-muted" aria-live="polite">
              {from === null
                ? "Nothing selected yet."
                : empty
                  ? "These lines hold no letter or digit, so they show nothing. Select the code that carries the behavior."
                  : tooLong
                    ? `That is ${quote.length.toLocaleString()} characters; a citation holds at most ${MAX_QUOTE.toLocaleString()}. Select fewer lines: the few that matter.`
                    : "The quote is these lines, as they are in the file."}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/** Test names that a file seems to declare, to choose from. A name can still be typed. */
function testNames(lines: readonly string[]): string[] {
  const names = new Set<string>();
  for (const line of lines) {
    const quoted = /\b(?:test|it|describe|specify)(?:\.\w+)?\(\s*(["'`])(.+?)\1/.exec(line);
    const named = /\b(?:def|fn|func)\s+([Tt]est\w*)/.exec(line);
    names.add(quoted?.[2] ?? named?.[1] ?? "");
  }
  names.delete("");
  return [...names].slice(0, 200);
}

function TestPicker({ onAdd }: { onAdd: (test: { path: string; name: string }) => void }): ReactNode {
  const [path, setPath] = useState<string | null>(null);
  const [name, setName] = useState("");
  const file = useResource(path === null ? null : scoped(`${API.file}?path=${encodeURIComponent(path)}`), FileResponseSchema, "");
  const names = useMemo(() => (file.data && file.data.path === path ? testNames(file.data.lines) : []), [file.data, path]);
  return (
    <div className="space-y-2">
      <FilePicker id="test-file" onPick={setPath} placeholder="Find the test file by name, e.g. weapons.test" />
      {path !== null ? (
        <div className="rounded-md border border-line bg-surface px-3 py-2.5">
          <p className="font-mono text-[13px] [overflow-wrap:anywhere]">{path}</p>
          {file.error !== null ? <p role="alert" className="mt-1 text-[13px] text-error">This file cannot be read. {file.error}</p> : null}
          <label htmlFor="test-name" className="mt-2 block text-xs font-semibold text-muted">The test's name, as written in the file</label>
          <div className="mt-1 flex flex-wrap gap-2">
            <input id="test-name" list="test-names" value={name} onChange={(e) => setName(e.target.value)} placeholder={names[0] ?? "missed laser deals no damage"} autoComplete="off" spellCheck={false} className={`${INPUT} flex-1 basis-56`} />
            <datalist id="test-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
            <button
              type="button"
              className={QUIET}
              disabled={name.trim() === ""}
              onClick={() => {
                onAdd({ path, name: name.trim() });
                setName("");
                setPath(null);
              }}
              data-add-test=""
            >
              Name this test
            </button>
          </div>
          {names.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1" aria-label="Tests found in the file">
              {names.slice(0, 12).map((n) => (
                <button key={n} type="button" onClick={() => setName(n)} className={`max-w-full truncate rounded-[4px] border px-1.5 py-px text-xs ${n === name ? "border-ink bg-ink text-bg" : "border-line-strong text-muted hover:text-ink"}`}>{n}</button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface ImplementFormProps {
  readonly address: string;
  readonly code: readonly CitedCode[];
  readonly tests: readonly CitedTest[];
  readonly git: boolean;
  readonly onDone: (result: ImplementResponse) => void;
  readonly onCancel: () => void;
}

export function ImplementForm({ address, code, tests: recordedTests, git, onDone, onCancel }: ImplementFormProps): ReactNode {
  // What is recorded is where the form starts: a citation that moved is offered where it is now.
  const [citations, setCitations] = useState<readonly Citation[]>(() => code.map((c) => ({ path: c.path, lines: c.now ?? c.lines, quote: c.quote, check: c.state === "found" || c.state === "moved" ? "" : c.state === "missing" ? "the file no longer holds this quote: remove it, or select the lines again" : null, committed: null })));
  const [tests, setTests] = useState<readonly { path: string; name: string }[]>(() => recordedTests.map((t) => ({ path: t.path, name: t.name })));
  const [touched, setTouched] = useState({ code: false, tests: false });
  const [file, setFile] = useState<string | null>(null);
  const [testOpen, setTestOpen] = useState(false);
  const [note, setNote] = useState("");
  const [acceptNoUndo, setAcceptNoUndo] = useState(false);
  const [state, setState] = useState<{ sending: boolean; error: string | null; refused: ImplementResponse | null }>({ sending: false, error: null, refused: null });

  const cite = (path: string, lines: [number, number], quote: string): void => {
    const added: Citation = { path, lines, quote, check: null, committed: null };
    setCitations((list) => [...list.filter((c) => refOf(c) !== refOf(added)), added]);
    setTouched((t) => ({ ...t, code: true }));
    setFile(null);
    setState((s) => ({ ...s, refused: null }));
    // Checked now, so a reference that does not hold is known before anything is saved.
    const settle = (check: string, committed: boolean | null): void => setCitations((list) => list.map((c) => (c === added ? { ...c, check, committed } : c)));
    postJson(scoped(API.checkCitations), { code: [{ path, lines, quote }], tests: [] }, CheckCitationsResponseSchema).then(
      (answer) => settle(answer.problems[0]?.reason ?? "", git ? answer.commit !== null : null),
      (e: unknown) => settle(failure(e), null),
    );
  };

  const unquoted = touched.code && citations.some((c) => c.quote === null);
  const nothing = citations.length === 0;
  const changed = touched.code || touched.tests || note.trim() !== "";
  const save = (): void => {
    setState({ sending: true, error: null, refused: null });
    const body = {
      address,
      ...(touched.code ? { code: citations.map((c) => ({ path: c.path, lines: c.lines, quote: c.quote })) } : {}),
      ...(touched.tests ? { tests } : {}),
      ...(note.trim() === "" ? {} : { note: note.trim() }),
      ...(git ? {} : { acceptNoUndo }),
    };
    postJson(scoped(API.implement), body, ImplementResponseSchema).then(
      (result) => {
        if (result.ok) onDone(result);
        else setState({ sending: false, error: null, refused: result });
      },
      (e: unknown) => setState({ sending: false, error: failure(e), refused: null }),
    );
  };
  const problemOf = (reference: string): CitationProblem | undefined => state.refused?.problems.find((p) => p.reference === reference);

  return (
    <div data-implement={address} className="space-y-4">
      <section aria-label="Cited code">
        <h4 className="text-sm font-semibold">Code that does this</h4>
        {citations.length > 0 ? (
          <ul className="mt-1.5 space-y-1.5">
            {citations.map((c) => {
              const refused = problemOf(refOf(c))?.reason ?? (c.check !== null && c.check !== "" ? c.check : null);
              return (
                <li key={refOf(c)} data-citation={refOf(c)} className={`rounded-md border px-3 py-2 ${refused !== null ? "border-error bg-error-soft" : "border-line bg-surface"}`}>
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13px]">
                    <span className="font-mono [overflow-wrap:anywhere]">{c.path}</span>
                    <span className="text-muted">{rangeWords(c.lines)}</span>
                    <span className="ml-auto flex items-center gap-2">
                      {refused !== null ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-error"><Icon name="error" className="size-3.5" />does not hold</span>
                      ) : c.check === null ? (
                        <span className="text-xs text-muted">{c.quote === null ? "recorded without a quote" : "checking…"}</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-confirmed [--icon-cut:var(--surface)]"><Icon name="check" className="size-3.5" />holds{c.committed === true ? ", committed" : c.committed === false ? ", not committed yet" : ""}</span>
                      )}
                      <button
                        type="button"
                        className="rounded px-1.5 py-0.5 text-xs text-muted hover:bg-sunken hover:text-ink"
                        onClick={() => {
                          setCitations((list) => list.filter((x) => x !== c));
                          setTouched((t) => ({ ...t, code: true }));
                        }}
                        aria-label={`Remove the citation of ${c.path}, ${rangeWords(c.lines)}`}
                      >
                        Remove
                      </button>
                    </span>
                  </div>
                  {c.quote !== null ? <pre className="mt-1 max-h-24 overflow-auto whitespace-pre font-mono text-xs leading-[1.5] text-muted [tab-size:2]">{c.quote}</pre> : null}
                  {refused !== null ? <p className="mt-1 text-[13px] leading-relaxed text-error [overflow-wrap:anywhere]">{refused}</p> : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-1 text-[13px] leading-relaxed text-muted">No code is cited yet. Choose the file that implements this requirement, then select the lines.</p>
        )}
        <div className="mt-2">
          {file === null ? (
            <FilePicker id="code-file" onPick={setFile} placeholder={citations.length > 0 ? "Cite more code: find a file by name" : "Find a file by name, e.g. weapons.ts"} />
          ) : (
            <LinePicker path={file} onCite={(lines, quote) => cite(file, lines, quote)} onClose={() => setFile(null)} />
          )}
        </div>
      </section>

      <section aria-label="Named tests">
        <h4 className="text-sm font-semibold">A test for it <span className="font-normal text-muted">optional</span></h4>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">Naming a test records that one was written. It is checked to be in the file. It is not run, and nothing here says it passes.</p>
        {tests.length > 0 ? (
          <ul className="mt-1.5 space-y-1.5">
            {tests.map((t) => {
              const refused = problemOf(`${t.path} "${t.name}"`)?.reason ?? null;
              return (
                <li key={`${t.path}::${t.name}`} data-test={`${t.path}::${t.name}`} className={`flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-md border px-3 py-2 text-[13px] ${refused !== null ? "border-error bg-error-soft" : "border-line bg-surface"}`}>
                  <span className="[overflow-wrap:anywhere]">{t.name}</span>
                  <span className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{t.path}</span>
                  <button
                    type="button"
                    className="ml-auto rounded px-1.5 py-0.5 text-xs text-muted hover:bg-sunken hover:text-ink"
                    onClick={() => {
                      setTests((list) => list.filter((x) => x !== t));
                      setTouched((s) => ({ ...s, tests: true }));
                    }}
                    aria-label={`Remove the test ${t.name}`}
                  >
                    Remove
                  </button>
                  {refused !== null ? <p className="basis-full text-error [overflow-wrap:anywhere]">{refused}</p> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        <div className="mt-2">
          {testOpen ? (
            <TestPicker
              onAdd={(t) => {
                setTests((list) => [...list.filter((x) => x.path !== t.path || x.name !== t.name), t]);
                setTouched((s) => ({ ...s, tests: true }));
                setTestOpen(false);
                setState((s) => ({ ...s, refused: null }));
              }}
            />
          ) : (
            <button type="button" className={QUIET} onClick={() => setTestOpen(true)}><Icon name="plus" className="size-3.5" />Name a test</button>
          )}
        </div>
      </section>

      <div>
        <label htmlFor="implement-note" className="text-sm font-semibold">Note <span className="font-normal text-muted">optional</span></label>
        <input id="implement-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Anything worth knowing later" className={`${INPUT} mt-1.5`} />
      </div>

      <NoUndo git={git} accepted={acceptNoUndo} onChange={setAcceptNoUndo} />

      {state.refused !== null ? (
        <Problem title="Nothing was recorded.">
          <p>{state.refused.message ?? "A reference does not hold."}</p>
          {state.refused.problems.length > 0 ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {state.refused.problems.map((p) => <li key={`${p.reference}:${p.kind}`}><span className="font-mono text-[13px]">{p.reference}</span>: {p.reason}</li>)}
            </ul>
          ) : null}
        </Problem>
      ) : null}
      {state.error !== null ? <Problem title="It was not saved.">{state.error}</Problem> : null}
      {unquoted ? <p className="text-[13px] text-error">A recorded citation has no quote. Remove it, or cite its lines again by selecting them.</p> : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <button type="button" className={PRIMARY} disabled={state.sending || nothing || unquoted || !changed || (!git && !acceptNoUndo) || citations.some((c) => c.check === null && c.quote !== null && touched.code)} onClick={save} data-save="">
          {state.sending ? "Checking…" : "Check and mark implemented"}
        </button>
        <button type="button" className={QUIET} onClick={onCancel}>Cancel</button>
        <span className="text-xs text-muted">{nothing ? "Cite at least one range of code." : !changed ? "Nothing is changed yet." : "Every reference is checked again before anything is written."}</span>
      </div>
    </div>
  );
}

/** Takes the citation back: the rule is not implemented again. Asked twice, since it drops what was recorded. */
export function ClearCitation({ address, git, onDone }: { address: string; git: boolean; onDone: (result: ImplementResponse) => void }): ReactNode {
  const [asking, setAsking] = useState(false);
  const [acceptNoUndo, setAcceptNoUndo] = useState(false);
  const [state, setState] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });
  if (!asking) return <button type="button" className={QUIET} onClick={() => setAsking(true)} data-clear="">Clear the citation…</button>;
  const clear = (): void => {
    setState({ sending: true, error: null });
    postJson(scoped(API.clearImplementation), { address, ...(git ? {} : { acceptNoUndo }) }, ImplementResponseSchema).then(
      (result) => {
        if (result.ok) onDone(result);
        else setState({ sending: false, error: result.message ?? "It was refused." });
      },
      (e: unknown) => setState({ sending: false, error: failure(e) }),
    );
  };
  return (
    <div className="basis-full space-y-2 rounded-md border border-line-strong bg-surface px-3 py-2.5">
      <p className="text-[13px] leading-relaxed">Clearing removes the cited code and the named tests from this rule's evidence. The rule stays as it is, and becomes <StatusChip status="unimplemented" /> again. The code is not touched.</p>
      <NoUndo git={git} accepted={acceptNoUndo} onChange={setAcceptNoUndo} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className={DANGER} disabled={state.sending || (!git && !acceptNoUndo)} onClick={clear} data-clear-confirm="">{state.sending ? "Clearing…" : "Clear the citation"}</button>
        <button type="button" className={QUIET} onClick={() => setAsking(false)}>Keep it</button>
      </div>
      {state.error !== null ? <p role="alert" className="text-[13px] text-error [overflow-wrap:anywhere]">It was not cleared. {state.error}</p> : null}
    </div>
  );
}
