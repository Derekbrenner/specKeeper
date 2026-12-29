/**
 * Adding a requirement: a rule a person decided, with at least one example.
 * It arrives confirmed and not implemented, through the function
 * `speckeeper add` and the agent's `add_requirement` tool call.
 */
import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { AddRequirementResponseSchema, RequirementsResponseSchema } from "../../../server/shared/model.ts";
import type { AddRequirementResponse } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { LabelChip } from "../components/Label.tsx";
import { StatusChip } from "../components/Status.tsx";
import { PRIMARY, QUIET, failure } from "../components/ui.ts";
import { useResource } from "../hooks.ts";
import { REQUIREMENTS, formatRoute, requirementRoute } from "../router.ts";
import { Done, Field, INPUT, MONO_INPUT, NoUndo, Problem, SELECT, Written, parseTag } from "./parts.tsx";

const NEW = "(new)";
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

export function AddRequirement({ revision, document: preset }: { revision: string; document: string | null }): ReactNode {
  const found = useResource(scoped(`${API.requirements}?status=none-of-them`), RequirementsResponseSchema, revision);
  const [doc, setDoc] = useState<string | null>(preset);
  const [newId, setNewId] = useState("");
  const [title, setTitle] = useState("");
  const [paths, setPaths] = useState("");
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [examples, setExamples] = useState<readonly string[]>([""]);
  const [tags, setTags] = useState("");
  const [note, setNote] = useState("");
  const [acceptNoUndo, setAcceptNoUndo] = useState(false);
  const [state, setState] = useState<{ sending: boolean; error: string | null; refused: string | null; added: AddRequirementResponse | null }>({ sending: false, error: null, refused: null, added: null });

  const data = found.data;
  if (data === null) {
    return <div className="mx-auto max-w-[44rem] px-4 py-10 sm:px-6">{found.error !== null ? <p role="alert" className="text-sm text-error">The project could not be read. {found.error}</p> : <p className="text-sm text-muted">Reading the project…</p>}</div>;
  }
  const writable = data.documents.filter((d) => d.writable);
  const chosen = doc ?? writable[0]?.id ?? NEW;
  const creating = chosen === NEW;
  const tagPairs = tags.split(/[,\n]/).map((t) => t.trim()).filter((t) => t !== "");
  const badTag = tagPairs.find((t) => parseTag(t) === null) ?? null;
  const filled = examples.map(oneLine).filter((e) => e !== "");
  const ready = oneLine(text) !== "" && filled.length > 0 && (!creating || newId.trim() !== "") && badTag === null && (data.git || acceptNoUndo);
  // `LASER-03` is an ID; `LASER` is a prefix, and the next free number is taken.
  const named = name.trim();
  const isId = /-\d+$/.test(named);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!ready) return;
    const tagMap: Record<string, string[]> = {};
    for (const t of tagPairs) {
      const [key, value] = parseTag(t)!;
      tagMap[key] = [...new Set([...(tagMap[key] ?? []), value])];
    }
    const body = {
      document: creating ? newId.trim() : chosen,
      ...(named === "" ? {} : isId ? { id: named } : { prefix: named }),
      text: oneLine(text),
      examples: filled,
      ...(creating && title.trim() !== "" ? { title: title.trim() } : {}),
      ...(creating && paths.trim() !== "" ? { paths: paths.split(/[,\n]/).map((p) => p.trim()).filter((p) => p !== "") } : {}),
      ...(tagPairs.length > 0 ? { tags: tagMap } : {}),
      ...(note.trim() !== "" ? { note: note.trim() } : {}),
      ...(data.git ? {} : { acceptNoUndo }),
    };
    setState({ sending: true, error: null, refused: null, added: null });
    postJson(scoped(API.addRequirement), body, AddRequirementResponseSchema).then(
      (answer) => {
        if (!answer.ok) return setState({ sending: false, error: null, refused: answer.message ?? "It was refused.", added: null });
        setState({ sending: false, error: null, refused: null, added: answer });
        if (creating) setDoc(answer.documentId);
        setText("");
        setExamples([""]);
        setName("");
        setNote("");
      },
      (err: unknown) => setState({ sending: false, error: failure(err), refused: null, added: null }),
    );
  };

  const added = state.added;
  return (
    <main className="mx-auto max-w-[44rem] px-4 pb-24 pt-5 sm:px-6">
      <a className="inline-flex items-center gap-1 text-sm text-muted no-underline hover:text-ink" href={formatRoute(REQUIREMENTS)}><Icon name="chevron" className="size-3.5 rotate-180" />Work list</a>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight">Add a requirement</h1>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        A rule you have decided, with an example that shows it. It is written into the document as <LabelChip label="confirmed" showMeaning={false} /> and starts <StatusChip status="unimplemented" />, until code is cited for it.
      </p>

      {added !== null && added.address !== null ? (
        <div className="mt-5" data-added={added.address}>
          <Done title={`Added ${added.address}`}>
            <p>Confirmed, not implemented{added.documentCreated ? <>, in a new document at <span className="font-mono text-[13px]">{added.path}</span></> : null}.</p>
            {added.notes.map((n) => <p key={n} className="text-[13px] text-muted">{n}</p>)}
            <Written files={added.filesWritten} undo={added.undo} />
            <p className="mt-2 flex flex-wrap gap-2">
              <a className={`${PRIMARY} no-underline`} href={formatRoute(requirementRoute(added.address, true))}><Icon name="code" className="size-3.5" />Mark it implemented…</a>
              <a className={`${QUIET} no-underline`} href={formatRoute(requirementRoute(added.address))}>Open it</a>
              <a className={`${QUIET} no-underline`} href={formatRoute(REQUIREMENTS)}>Back to the work list</a>
            </p>
          </Done>
          <p className="mt-4 text-sm font-semibold">Add another</p>
        </div>
      ) : null}

      <form onSubmit={submit} className="mt-5 space-y-5" data-add-form="">
        <Field label="Document" htmlFor="add-document" hint={creating ? "A new document is created under the spec root, where speckeeper new would put it." : "The rule goes under Requirements in this document, and its example under Examples."}>
          <select id="add-document" value={chosen} onChange={(e) => setDoc(e.target.value)} className={`${SELECT} w-full py-1.5`}>
            {writable.map((d) => <option key={d.id} value={d.id}>{d.title} · {d.id}</option>)}
            <option value={NEW}>A new document…</option>
          </select>
        </Field>
        {creating ? (
          <div className="space-y-4 rounded-lg border border-line bg-surface px-4 py-4">
            <Field label="Document ID" htmlFor="add-doc-id" hint={<>Lower-case words joined by dots, such as <code className="code">combat.weapons</code>. It becomes the file <code className="code">{data.specRoot}/combat/weapons.md</code> and the first part of every rule's address.</>}>
              <input id="add-doc-id" value={newId} onChange={(e) => setNewId(e.target.value)} placeholder="combat.weapons" autoComplete="off" autoCapitalize="off" spellCheck={false} className={MONO_INPUT} />
            </Field>
            <Field label="Title" htmlFor="add-doc-title" optional><input id="add-doc-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Weapons" className={INPUT} /></Field>
            <Field label="Code it covers" htmlFor="add-doc-paths" optional hint="Globs, separated by commas. Sync looks at changes to these files when it checks this document.">
              <input id="add-doc-paths" value={paths} onChange={(e) => setPaths(e.target.value)} placeholder="src/combat/**" autoComplete="off" spellCheck={false} className={MONO_INPUT} />
            </Field>
          </div>
        ) : null}

        <Field label="The requirement" htmlFor="add-text" hint="One sentence that can be checked: what happens, and when.">
          <textarea id="add-text" value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={2000} placeholder="A laser overheats after five shots in a row." className={`${INPUT} text-[15px] leading-relaxed`} />
        </Field>

        <div>
          <p className="text-sm font-semibold">Examples</p>
          <p className="mt-1 text-xs leading-relaxed text-muted">At least one concrete case: given this, that happens. An example is what a test is later written from.</p>
          <ul className="mt-1.5 space-y-2">
            {examples.map((example, i) => (
              <li key={i} className="flex gap-2">
                <label htmlFor={`add-example-${i}`} className="sr-only">Example {i + 1}</label>
                <input id={`add-example-${i}`} value={example} onChange={(e) => setExamples(examples.map((x, j) => (j === i ? e.target.value : x)))} maxLength={2000} placeholder={i === 0 ? "Given five laser shots on ticks 1 to 5, a sixth on tick 6 does not fire." : "Another case"} className={INPUT} />
                {examples.length > 1 ? <button type="button" className="shrink-0 rounded px-2 text-xs text-muted hover:bg-sunken hover:text-ink" onClick={() => setExamples(examples.filter((_, j) => j !== i))} aria-label={`Remove example ${i + 1}`}>Remove</button> : null}
              </li>
            ))}
          </ul>
          <button type="button" className="mt-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-accent hover:bg-sunken" onClick={() => setExamples([...examples, ""])}><Icon name="plus" className="size-3" />Another example</button>
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Prefix or ID" htmlFor="add-name" optional hint={named === "" ? "Left empty, the document's usual prefix and the next free number are used." : isId ? <>The rule gets exactly the ID <code className="code">{named}</code>.</> : <>The rule gets the next free number after <code className="code">{named}-</code>.</>}>
            <input id="add-name" value={name} onChange={(e) => setName(e.target.value.toUpperCase())} placeholder="LASER or LASER-03" autoComplete="off" spellCheck={false} className={MONO_INPUT} />
          </Field>
          <Field label="Tags" htmlFor="add-tags" optional hint={badTag !== null ? <span className="text-error">“{badTag}” is not a tag: write key=value.</span> : <>As key=value, separated by commas.{data.model.dimensions.length > 0 ? <> In use: {data.model.dimensions.map((d) => d.key).join(", ")}.</> : null}</>}>
            <input id="add-tags" list="add-tag-values" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="feature=lasers" autoComplete="off" autoCapitalize="off" spellCheck={false} className={MONO_INPUT} />
            <datalist id="add-tag-values">{data.model.dimensions.flatMap((d) => d.values.map((v) => <option key={`${d.key}=${v.value}`} value={`${d.key}=${v.value}`} />))}</datalist>
          </Field>
        </div>
        <Field label="Note" htmlFor="add-note" optional hint="Kept with the rule's evidence: why it was added, or who asked."><input id="add-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className={INPUT} /></Field>

        <NoUndo git={data.git} accepted={acceptNoUndo} onChange={setAcceptNoUndo} />
        {state.refused !== null ? <Problem title="It was not added.">{state.refused}</Problem> : null}
        {state.error !== null ? <Problem title="It was not added.">{state.error}</Problem> : null}

        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <button type="submit" className={PRIMARY} disabled={!ready || state.sending}>{state.sending ? "Adding…" : "Add the requirement"}</button>
          <a href={formatRoute(REQUIREMENTS)} className={`${QUIET} no-underline`}>Cancel</a>
          <span className="text-xs text-muted">{oneLine(text) === "" ? "Write the requirement." : filled.length === 0 ? "Give at least one example." : creating && newId.trim() === "" ? "Give the new document an ID." : "Written to the spec file; nothing is committed."}</span>
        </div>
      </form>
    </main>
  );
}
