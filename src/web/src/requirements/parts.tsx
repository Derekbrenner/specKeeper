/**
 * Small things the requirements pages share: form fields, the consent a
 * project without Git needs before a write, and the file chooser.
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { FileListResponseSchema } from "../../../server/shared/model.ts";
import { scoped } from "../api.ts";
import { Icon } from "../components/Icons.tsx";
import { useDebounced, useResource } from "../hooks.ts";

export const INPUT = "w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm text-ink placeholder:text-faint focus:border-accent focus:outline-none";
export const MONO_INPUT = `${INPUT} font-mono`;
export const SELECT = "min-w-0 max-w-full rounded-md border border-line-strong bg-surface py-1 pl-2 pr-7 text-sm text-ink focus:border-accent focus:outline-none";

export function Field({ label, hint, htmlFor, children, optional = false }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode; optional?: boolean }): ReactNode {
  return (
    <div>
      <label htmlFor={htmlFor} className="text-sm font-semibold">
        {label}
        {optional ? <span className="ml-1.5 font-normal text-muted">optional</span> : null}
      </label>
      <div className="mt-1.5">{children}</div>
      {hint ? <p className="mt-1.5 text-xs leading-relaxed text-muted">{hint}</p> : null}
    </div>
  );
}

export function Problem({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return (
    <div role="alert" className="rounded-md border border-error bg-error-soft px-3 py-2.5 text-sm leading-relaxed">
      <p className="font-semibold">{title}</p>
      <div className="mt-0.5 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

export function Done({ title, children }: { title: string; children?: ReactNode }): ReactNode {
  return (
    <div role="status" className="rounded-md border border-confirmed bg-confirmed-soft px-3 py-2.5 text-sm leading-relaxed">
      <p className="flex items-center gap-1.5 font-semibold"><Icon name="check" className="size-4 text-confirmed [--icon-cut:var(--confirmed-soft)]" />{title}</p>
      {children ? <div className="mt-1 [overflow-wrap:anywhere]">{children}</div> : null}
    </div>
  );
}

/**
 * A project that is not in a Git repository has no undo for what is written.
 * The command line asks before each write; here the person ticks a box.
 */
export function NoUndo({ git, accepted, onChange, what = "this project" }: { git: boolean; accepted: boolean; onChange: (accepted: boolean) => void; what?: string }): ReactNode {
  if (git) return null;
  return (
    <label className="flex items-start gap-2 rounded-md border border-disputed bg-disputed-soft px-3 py-2 text-[13px] leading-relaxed">
      <input type="checkbox" className="mt-1" checked={accepted} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="font-semibold">No Git here.</span> {what === "this project" ? "This project" : what} is not in a Git repository, so what is written cannot be undone with Git. Write it anyway.</span>
    </label>
  );
}

/** What was written, and how Git takes it back. Nothing is ever committed or staged. */
export function Written({ files, undo }: { files: readonly string[]; undo: { git: boolean; restorable: readonly string[]; unrestorable: readonly string[] } | null }): ReactNode {
  if (files.length === 0) return null;
  return (
    <p className="text-xs leading-relaxed text-muted">
      Wrote {files.map((f, i) => <span key={f}>{i > 0 ? ", " : ""}<span className="font-mono text-ink [overflow-wrap:anywhere]">{f}</span></span>)}. Not committed, not staged.
      {undo !== null && undo.git && undo.restorable.length > 0 ? <> To undo: <code className="code">git restore -- {undo.restorable.join(" ")}</code></> : null}
      {undo !== null && undo.git && undo.unrestorable.length > 0 ? <> Git cannot undo the change to {undo.unrestorable.join(", ")}: never committed.</> : null}
      {undo !== null && !undo.git ? " This folder is not in Git, so it cannot be undone with Git." : null}
    </p>
  );
}

/**
 * Chooses one of the project's files by name. Only names come from the
 * server, and only of files that may be cited: tracked or untracked but not
 * ignored, not excluded, not SpecKeeper's own.
 */
export function FilePicker({ id, onPick, placeholder, initial = "" }: { id: string; onPick: (path: string) => void; placeholder: string; initial?: string }): ReactNode {
  const [typed, setTyped] = useState(initial);
  const [open, setOpen] = useState(false);
  const q = useDebounced(typed.trim(), 120);
  const found = useResource(open ? scoped(`${API.files}?limit=40${q === "" ? "" : `&q=${encodeURIComponent(q)}`}`) : null, FileListResponseSchema, "");
  useEffect(() => setTyped(initial), [initial]);
  const files = found.data?.files ?? [];
  return (
    <div data-file-picker="">
      <div className="relative">
        <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint" />
        <input
          id={id}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && files.length > 0) {
              e.preventDefault();
              onPick(files[0]!);
              setTyped(files[0]!);
              setOpen(false);
            }
            if (e.key === "Escape") setOpen(false);
          }}
          placeholder={placeholder}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className={`${MONO_INPUT} pl-8`}
        />
      </div>
      {open ? (
        <div className="mt-1 rounded-md border border-line bg-surface">
          {found.error !== null ? (
            <p role="alert" className="px-3 py-2 text-[13px] text-error">The files could not be listed. {found.error}</p>
          ) : found.data === null ? (
            <p className="px-3 py-2 text-[13px] text-muted">Listing files…</p>
          ) : files.length === 0 ? (
            <p className="px-3 py-2 text-[13px] text-muted">No file of this project has a name like that. Ignored and excluded files, and SpecKeeper's own, are never listed.</p>
          ) : (
            <>
              <ul className="max-h-52 overflow-y-auto py-1" aria-label="Files of the project">
                {files.map((path) => (
                  <li key={path}>
                    <button
                      type="button"
                      className="block w-full px-3 py-1 text-left font-mono text-[13px] hover:bg-sunken focus-visible:bg-sunken focus-visible:outline-none [overflow-wrap:anywhere]"
                      onClick={() => {
                        onPick(path);
                        setTyped(path);
                        setOpen(false);
                      }}
                    >
                      {path}
                    </button>
                  </li>
                ))}
              </ul>
              {found.data.total > files.length ? <p className="border-t border-line px-3 py-1.5 text-xs text-muted">{files.length} of {found.data.total.toLocaleString()} shown. Type more of the name to narrow it.</p> : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** `key=value`, as typed: null when it is not one. */
export function parseTag(typed: string): readonly [string, string] | null {
  const at = typed.indexOf("=");
  if (at <= 0) return null;
  const key = typed.slice(0, at).trim();
  const value = typed.slice(at + 1).trim();
  return key === "" || value === "" ? null : [key, value];
}
