/**
 * A run's diff, file by file (UI-05). Added and removed lines keep their `+`
 * and `-` in a column of their own and each has its own edge, so color is
 * never the only sign. Long lines wrap: a spec line is prose.
 *
 * A large diff stays usable: only the first files are open, an open file
 * shows its first lines, and more are drawn on request. Nothing is left out
 * silently: what is not drawn is counted, and what the server did not send is
 * said.
 *
 * Diff text is untrusted and is drawn as text (PRV-05).
 */
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "../components/Icons.tsx";
import { parseDiff } from "./format.ts";
import type { DiffFile, DiffLine } from "./format.ts";

/** Lines of one file drawn at first, and added by each "show more". */
const FIRST_LINES = 400;
const MORE_LINES = 2000;
/** Files open at first, as long as the lines drawn stay under `OPEN_LINES`. */
const OPEN_FILES = 12;
const OPEN_LINES = 1500;

const KIND: Record<DiffLine["kind"], { row: string; sign: string; word: string | null }> = {
  "+": { row: "border-l-confirmed bg-confirmed-soft", sign: "+", word: "added" },
  "-": { row: "border-l-error border-dashed bg-error-soft", sign: "−", word: "removed" },
  " ": { row: "border-l-transparent", sign: "", word: null },
  "@": { row: "border-l-transparent bg-sunken text-muted", sign: "", word: null },
  "\\": { row: "border-l-transparent text-faint italic", sign: "", word: null },
};

function Line({ line }: { line: DiffLine }): ReactNode {
  const style = KIND[line.kind];
  if (line.kind === "@") return <div className={`border-l-[3px] px-3 py-0.5 ${style.row}`}>{line.text}</div>;
  return (
    <div data-diff={line.kind === " " || line.kind === "\\" ? undefined : style.word} className={`flex border-l-[3px] ${style.row}`}>
      <span className="w-8 shrink-0 select-none pr-1.5 text-right tabular-nums text-faint sm:w-10">{line.oldLine ?? ""}</span>
      <span className="w-8 shrink-0 select-none pr-1.5 text-right tabular-nums text-faint sm:w-10">{line.newLine ?? ""}</span>
      <span className="w-4 shrink-0 select-none text-center font-bold text-ink sm:w-5" aria-hidden="true">{style.sign}</span>
      {style.word !== null ? <span className="sr-only">{style.word}: </span> : null}
      <span className="min-w-0 flex-1 whitespace-pre-wrap pr-3 text-ink [overflow-wrap:anywhere]">{line.text === "" ? " " : line.text}</span>
    </div>
  );
}

const CHANGE: Record<DiffFile["change"], string> = { created: "new file", deleted: "deleted", changed: "changed" };

function File({ file, open, onToggle }: { file: DiffFile; open: boolean; onToggle: () => void }): ReactNode {
  const [shown, setShown] = useState(FIRST_LINES);
  const rest = file.lines.length - shown;
  return (
    <section data-diff-file={file.path} className="overflow-hidden rounded-md border border-line bg-surface">
      <h4 className="m-0">
        <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 bg-sunken px-3 py-2 text-left hover:bg-line">
          <Icon name="chevron" className={`size-3.5 text-muted transition-transform ${open ? "rotate-90" : ""}`} />
          <span className="min-w-0 font-mono text-[13px] font-semibold [overflow-wrap:anywhere]">{file.path === "" ? "(no file name)" : file.path}</span>
          <span className="text-xs text-muted">{CHANGE[file.change]}</span>
          <span className="ml-auto whitespace-nowrap font-mono text-xs tabular-nums text-muted">
            <span title={`${file.added} lines added`}>+{file.added}</span> <span title={`${file.removed} lines removed`}>−{file.removed}</span>
          </span>
        </button>
      </h4>
      {open ? (
        <div className="border-t border-line font-mono text-xs leading-[1.6] [tab-size:2]">
          {file.lines.slice(0, shown).map((line, i) => <Line key={i} line={line} />)}
          {rest > 0 ? (
            <div className="flex flex-wrap items-center gap-3 border-t border-line bg-sunken px-3 py-2 font-sans text-[13px]">
              <span className="text-muted">{rest.toLocaleString()} more {rest === 1 ? "line" : "lines"} of this file not drawn yet.</span>
              <button type="button" className="rounded border border-line-strong bg-surface px-2 py-0.5 font-medium hover:bg-sunken" onClick={() => setShown((n) => n + MORE_LINES)}>
                Show {Math.min(rest, MORE_LINES).toLocaleString()} more
              </button>
              {rest > MORE_LINES ? (
                <button type="button" className="rounded border border-line-strong bg-surface px-2 py-0.5 font-medium hover:bg-sunken" onClick={() => setShown(file.lines.length)}>
                  Show all {file.lines.length.toLocaleString()}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function DiffView({ diff, label }: { diff: string; label: string }): ReactNode {
  const files = useMemo(() => parseDiff(diff), [diff]);
  const [toggled, setToggled] = useState<ReadonlySet<number>>(new Set());
  // Open from the top while the page stays light.
  const openAtFirst = useMemo(() => {
    const open = new Set<number>();
    let lines = 0;
    files.forEach((file, i) => {
      if (i >= OPEN_FILES || (i > 0 && lines >= OPEN_LINES)) return;
      open.add(i);
      lines += Math.min(file.lines.length, FIRST_LINES);
    });
    return open;
  }, [files]);
  const isOpen = (i: number): boolean => openAtFirst.has(i) !== toggled.has(i);
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const closed = files.filter((_, i) => !isOpen(i)).length;
  const setAll = (open: boolean): void => setToggled(new Set(files.flatMap((_, i) => (openAtFirst.has(i) === open ? [] : [i]))));
  return (
    <div role="group" aria-label={label}>
      <p className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
        <span>
          {files.length} {files.length === 1 ? "file" : "files"} · <span className="font-mono tabular-nums">+{added.toLocaleString()}</span> added ·{" "}
          <span className="font-mono tabular-nums">−{removed.toLocaleString()}</span> removed
        </span>
        {files.length > 1 ? (
          <button type="button" className="rounded px-1.5 py-0.5 text-accent underline" onClick={() => setAll(closed > 0)}>
            {closed > 0 ? `Open all ${files.length} files` : "Close all files"}
          </button>
        ) : null}
        {closed > 0 && toggled.size === 0 ? <span>The diff is long, so {closed} {closed === 1 ? "file is" : "files are"} closed to begin with.</span> : null}
      </p>
      <div className="space-y-2.5">
        {files.map((file, i) => (
          <File
            key={`${i}:${file.path}`}
            file={file}
            open={isOpen(i)}
            onToggle={() =>
              setToggled((t) => {
                const next = new Set(t);
                if (!next.delete(i)) next.add(i);
                return next;
              })
            }
          />
        ))}
      </div>
    </div>
  );
}
