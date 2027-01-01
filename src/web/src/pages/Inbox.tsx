/**
 * The inbox (UI-02 to UI-04): what waits for a decision, in the order
 * `speckeeper status` uses, each rule beside the code lines it cites. A list
 * can be cleared from the keyboard: j and k move, c confirms, e edits, x
 * rejects, and focus goes on to the next item after each decision. A dispute
 * is settled the same way: r keeps the rule (the code regressed), i accepts
 * the change as proposed, e rewords the proposal first, d dismisses the
 * finding. A finding that a test no longer checks its rule shows the test
 * before and now, and goes when either changes or d dismisses it with a
 * reason. Each says in one line what it does to the file before it does it.
 *
 * Every action here is a CLI command through the same safe write. Nothing is
 * committed and there is no undo of its own: the page says how Git takes a
 * decision back, and when it cannot.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import {
  ConfirmResponseSchema,
  DismissTestCheckResponseSchema,
  EditResponseSchema,
  INBOX_KINDS,
  InboxResponseSchema,
  RejectResponseSchema,
  ResolveResponseSchema,
  ReviewModeResponseSchema,
} from "../../../server/shared/model.ts";
import type { InboxItem, InboxKind, InboxResponse, ResolutionRequest, Undo } from "../../../server/shared/model.ts";
import { ApiFailure, postJson, scoped } from "../api.ts";
import { DisputeView, EvidenceView } from "../components/Evidence.tsx";
import { Icon } from "../components/Icons.tsx";
import { LabelChip } from "../components/Label.tsx";
import { RichLine, RichProvider } from "../components/RichText.tsx";
import { TestFindingView } from "../components/TestChecks.tsx";
import { Address, CopyButton } from "../components/RuleCard.tsx";
import { navigate, useCopy, useResource } from "../hooks.ts";
import { LABELS } from "../labels.ts";
import { conceptRoute, formatRoute, runRoute, targetRoute } from "../router.ts";
import type { Route } from "../router.ts";
import { asked } from "../runs/format.ts";
import { useLiveRuns } from "../runs/live.ts";
import { clock, stepText } from "../runs/parts.tsx";

const KINDS: Record<InboxKind, { title: string; one: string; lead: string }> = {
  dispute: { title: "Disputes", one: "dispute", lead: "The code contradicts a rule a person decided on." },
  regression: { title: "Known regressions", one: "known regression", lead: "Rules a person kept over the code. Each clears by itself when a commit makes the code follow the rule again and a sync sees it; until then it stays disputed. It can still be settled the other two ways." },
  "test-check": { title: "Tests that may no longer match their rule", one: "test that may not match its rule", lead: "Found by reading a rule beside a test cited for it, without running the test. Each clears by itself when the rule or the test changes." },
  "worth-confirming": { title: "Worth confirming", one: "worth confirming", lead: "Observed rules with a reason to decide on them, strongest first." },
  "hand-edited": { title: "Edited by hand", one: "edited by hand", lead: "Observed rules a person reworded. No run rewrites them; confirming makes the wording a decision." },
  "awaiting-review": { title: "Awaiting review", one: "awaiting review", lead: "Every other observed rule, because the review mode is all." },
};

const SIGNALS: Record<InboxItem["signals"][number], string> = {
  "likely-decision": "likely a decision",
  untested: "no covering test",
  "public-interface": "public interface",
};

const SHORTCUTS: readonly [string, string][] = [
  ["j  k", "Next and previous item"],
  ["c", "Confirm the focused rule"],
  ["e", "Edit its wording, then confirm (Enter saves)"],
  ["x", "Reject it (Enter confirms the rejection)"],
  ["r", "Dispute: keep the rule, the code regressed"],
  ["i", "Dispute: accept the change as proposed"],
  ["e", "Dispute: reword the proposal, then accept"],
  ["d", "Dispute or test: dismiss the finding (Enter confirms)"],
  ["s", "Select or unselect it"],
  ["a", "Select everything shown, or nothing"],
  ["Shift c", "Confirm the selection in one write"],
  ["Enter", "Open the rule in the Reader"],
  ["Esc", "Cancel an edit, a rejection or a dismissal"],
  ["?", "Show or hide this list"],
];

type Form = { readonly id: string; readonly kind: "edit" | "reject" | "intended" | "dismiss" | "dismiss-test" } | null;

interface Outcome {
  readonly tone: "done" | "problem";
  readonly text: string;
  /** Null when nothing was written. */
  readonly undo: Undo | null;
  /** The revision the action left. The note goes when the files change again from elsewhere. Null: keep it until dismissed. */
  readonly revision: string | null;
}

/** The run that produced an item, as its rule's history names it: `document, Jan 2, 2026, 03:04:05`. */
function runName(item: InboxItem): string | null {
  if (item.runId === null) return null;
  const run = item.rule?.runs?.find((r) => r.runId === item.runId);
  return run ? `${run.command}, ${clock(run.startedAt)}` : item.runId;
}

/** Why a decision was refused, in words a person can act on. */
function refusal(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof ApiFailure && e.status === 409 && /another writing command is (running|starting)/.test(message)) {
    return `Another command is writing to this project, so the decision was refused (${message}). Decide again when it has ended; Activity shows it.`;
  }
  return message;
}

type ItemLabel = "confirmed" | "observed" | "disputed";
/** Only a finding about a test can be about a rule that is confirmed: every other item is there for its label. */
const labelOf = (item: InboxItem): ItemLabel => {
  if (item.kind === "dispute" || item.kind === "regression") return "disputed";
  if (item.kind !== "test-check") return "observed";
  const label = item.rule?.label;
  return label === "observed" || label === "disputed" ? label : "confirmed";
};
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const oneLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, " ").trim();

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
}

function cardOf(id: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>("[data-inbox-item]")].find((el) => el.dataset["inboxItem"] === id) ?? null;
}

function Key({ children }: { children: ReactNode }): ReactNode {
  return <kbd className="rounded border border-current/30 px-1 font-mono text-[11px] font-normal opacity-80">{children}</kbd>;
}

const BUTTON = "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50";
const QUIET = `${BUTTON} border-line-strong bg-surface text-ink hover:bg-sunken`;
const PRIMARY = `${BUTTON} border-confirmed bg-confirmed text-on-confirmed [--icon-cut:var(--confirmed)] [&_svg]:text-on-confirmed`;
const DANGER = `${BUTTON} border-error bg-surface text-error hover:bg-error-soft`;
const DANGER_SOLID = `${BUTTON} border-error bg-error text-surface`;

/** How Git takes back what was just written, and when it cannot. There is no undo of the workspace's own. */
function UndoNote({ undo, copied, onCopy }: { undo: Undo; copied: string | null; onCopy: (text: string) => void }): ReactNode {
  const command = `git restore -- ${undo.restorable.join(" ")}`;
  const files = (list: readonly string[]): ReactNode => list.map((f, i) => <span key={f}>{i > 0 ? ", " : ""}<span className="font-mono [overflow-wrap:anywhere]">{f}</span></span>);
  if (!undo.git) return <p>This folder is not a Git repository, so the change cannot be undone here. Nothing was committed.</p>;
  return (
    <>
      {undo.restorable.length > 0 ? (
        <p>
          Nothing was committed. To undo, <code className="code">{command}</code> puts back the last committed version; <code className="code">git diff</code> shows the change first.{" "}
          <CopyButton text={command} copied={copied === command} onCopy={onCopy} label="Copy command" />
        </p>
      ) : null}
      {undo.unrestorable.length > 0 ? (
        <p>
          Git cannot undo the change to {files(undo.unrestorable)}: {undo.unrestorable.length === 1 ? "it has" : "they have"} never been committed. To take it back, edit the file by hand. Committing specs makes later
          decisions undoable with <code className="code">git restore</code>.
        </p>
      ) : null}
    </>
  );
}

/** A form that opens below the fold is brought into view, buttons included. */
function useShown(): (el: HTMLFormElement | null) => void {
  return useCallback((el: HTMLFormElement | null) => el?.scrollIntoView({ block: "nearest" }), []);
}

function EditForm({ item, busy, onSubmit, onCancel }: { item: InboxItem; busy: boolean; onSubmit: (text: string) => void; onCancel: () => void }): ReactNode {
  const shown = useShown();
  const [text, setText] = useState(() => oneLine(item.text));
  const blank = text.trim() === "";
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!blank && !busy) onSubmit(oneLine(text));
  };
  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
    else if (e.key === "Escape") {
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <form ref={shown} onSubmit={submit} className="mt-3 scroll-mb-6 rounded-md border border-line-strong bg-sunken p-3" aria-label={`Edit ${item.address}`}>
      <label className="block text-xs font-semibold text-muted" htmlFor={`edit-${item.id}`}>New wording, one line</label>
      <textarea
        id={`edit-${item.id}`}
        autoFocus
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value.replace(/[\r\n]+/g, " "))}
        onKeyDown={onKey}
        onFocus={(e) => e.target.select()}
        spellCheck
        className="mt-1 block w-full resize-y rounded-md border border-line-strong bg-surface px-2.5 py-2 text-[15px] leading-relaxed text-ink focus:border-accent focus:outline-none"
      />
      <p className="mt-1.5 text-xs leading-relaxed text-muted">
        Saving rewrites the rule in {item.rule?.path ?? "its file"} and removes its <code className="code">{"{observed}"}</code> marker in one write. The wording is then yours: it is recorded as written by a person,
        with the same cited lines.
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="submit" className={PRIMARY} disabled={blank || busy}><Icon name="check" />Save and confirm <Key>Enter</Key></button>
        <button type="button" className={QUIET} onClick={onCancel}>Cancel <Key>Esc</Key></button>
      </div>
    </form>
  );
}

function RejectForm({ item, busy, onSubmit, onCancel }: { item: InboxItem; busy: boolean; onSubmit: (reason: string) => void; onCancel: () => void }): ReactNode {
  const shown = useShown();
  const [reason, setReason] = useState("");
  const examples = item.rule?.examples.length ?? 0;
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!busy) onSubmit(reason.trim());
  };
  return (
    <form ref={shown} onSubmit={submit} className="mt-3 scroll-mb-6 rounded-md border border-error bg-error-soft p-3" aria-label={`Reject ${item.address}`}>
      <p className="text-[13px] leading-relaxed text-ink">
        <span className="font-semibold">Rejecting removes this rule{examples > 0 ? ` and its ${examples === 1 ? "example" : `${examples} examples`}` : ""} from {item.rule?.path ?? "its file"}.</span> The rejection is
        recorded, and the tool does not propose the rule again while the lines it cites are unchanged.
      </p>
      <label className="mt-2 block text-xs font-semibold text-muted" htmlFor={`reject-${item.id}`}>Reason, optional</label>
      <input
        id={`reject-${item.id}`}
        autoFocus
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          }
        }}
        autoComplete="off"
        className="mt-1 block w-full rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none"
      />
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="submit" className={DANGER_SOLID} disabled={busy}><Icon name="remove" />Reject and remove <Key>Enter</Key></button>
        <button type="button" className={QUIET} onClick={onCancel}>Keep the rule <Key>Esc</Key></button>
      </div>
    </form>
  );
}

/** What each way of settling a dispute does to the files, in one line. */
function effects(item: InboxItem): { regression: string; intended: string; dismiss: string } {
  const path = item.rule?.path ?? "the spec file";
  const id = item.address.split("#")[1] ?? item.address;
  const dispute = item.rule?.dispute ?? null;
  const next = dispute?.proposed?.address?.split("#")[1] ?? null;
  return {
    regression: `The code is wrong. Changes no word of ${path}: [${id}] stays disputed and is listed as a known regression until the code follows it again.`,
    intended:
      dispute !== null && dispute.proposed === null && dispute.kind === "removed"
        ? `The behavior was removed on purpose. Rewrites ${path}: [${id}] moves to History as retired, with its examples, and nothing replaces it.`
        : `The rule should change. Rewrites ${path}: [${id}] moves to History as superseded, and ${next !== null ? `[${next}]` : "a new rule"} takes its place, confirmed, with the new wording.`,
    dismiss: `The finding is noise. Takes {disputed} off [${id}] in ${path}: the rule is confirmed again as it reads, and this change is not raised against it again.`,
  };
}

function IntendedForm({ item, busy, onSubmit, onCancel }: { item: InboxItem; busy: boolean; onSubmit: (text: string, example: string) => void; onCancel: () => void }): ReactNode {
  const shown = useShown();
  const proposed = item.rule?.dispute?.proposed ?? null;
  const [text, setText] = useState(() => oneLine(proposed?.text ?? ""));
  const [example, setExample] = useState(() => oneLine(proposed?.example ?? ""));
  const blank = text.trim() === "";
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!blank && !busy) onSubmit(oneLine(text), oneLine(example));
  };
  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement | HTMLInputElement>): void => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
    else if (e.key === "Escape") {
      e.stopPropagation();
      onCancel();
    }
  };
  const field = "mt-1 block w-full rounded-md border border-line-strong bg-surface px-2.5 py-2 leading-relaxed text-ink focus:border-accent focus:outline-none";
  return (
    <form ref={shown} onSubmit={submit} className="mt-3 scroll-mb-6 rounded-md border border-line-strong bg-surface p-3" aria-label={`Accept the change to ${item.address}`} data-resolve-form="intended">
      <label className="block text-xs font-semibold text-muted" htmlFor={`intended-${item.id}`}>The rule as it should read now, one line{proposed === null ? " (nothing was proposed, so write it)" : ""}</label>
      <textarea id={`intended-${item.id}`} autoFocus rows={3} value={text} onChange={(e) => setText(e.target.value.replace(/[\r\n]+/g, " "))} onKeyDown={onKey} spellCheck className={`${field} resize-y text-[15px]`} />
      <label className="mt-2 block text-xs font-semibold text-muted" htmlFor={`intended-example-${item.id}`}>Example, optional</label>
      <input id={`intended-example-${item.id}`} value={example} onChange={(e) => setExample(e.target.value)} onKeyDown={onKey} autoComplete="off" className={`${field} text-sm`} />
      <p className="mt-1.5 text-xs leading-relaxed text-muted">{effects(item).intended} {proposed !== null ? "Reworded, the new rule is recorded as written by a person; left as proposed, as the model's, confirmed by you." : ""}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="submit" className={PRIMARY} disabled={blank || busy}><Icon name="check" />Accept with this wording <Key>Enter</Key></button>
        <button type="button" className={QUIET} onClick={onCancel}>Cancel <Key>Esc</Key></button>
      </div>
    </form>
  );
}

function DismissForm({ item, busy, onSubmit, onCancel }: { item: InboxItem; busy: boolean; onSubmit: (reason: string) => void; onCancel: () => void }): ReactNode {
  const shown = useShown();
  const [reason, setReason] = useState("");
  const blank = reason.trim() === "";
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!blank && !busy) onSubmit(oneLine(reason));
  };
  return (
    <form ref={shown} onSubmit={submit} className="mt-3 scroll-mb-6 rounded-md border border-line-strong bg-surface p-3" aria-label={`Dismiss the dispute on ${item.address}`} data-resolve-form="dismiss">
      <p className="text-[13px] leading-relaxed text-ink"><span className="font-semibold">Dismiss the finding.</span> {effects(item).dismiss}</p>
      <label className="mt-2 block text-xs font-semibold text-muted" htmlFor={`dismiss-${item.id}`}>Why it is not a contradiction, one line</label>
      <input
        id={`dismiss-${item.id}`}
        autoFocus
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          }
        }}
        autoComplete="off"
        placeholder="e.g. the change only renames a variable"
        className="mt-1 block w-full rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none"
      />
      <p className="mt-1.5 text-xs leading-relaxed text-muted">The reason is kept with the rule's evidence, beside the change it was about.</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="submit" className={PRIMARY} disabled={blank || busy}>Dismiss the finding <Key>Enter</Key></button>
        <button type="button" className={QUIET} onClick={onCancel}>Keep it disputed <Key>Esc</Key></button>
      </div>
    </form>
  );
}

function DismissTestForm({ item, busy, onSubmit, onCancel }: { item: InboxItem; busy: boolean; onSubmit: (reason: string) => void; onCancel: () => void }): ReactNode {
  const shown = useShown();
  const [reason, setReason] = useState("");
  const blank = reason.trim() === "";
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!blank && !busy) onSubmit(oneLine(reason));
  };
  return (
    <form ref={shown} onSubmit={submit} className="mt-3 scroll-mb-6 rounded-md border border-line-strong bg-surface p-3" aria-label={`Dismiss the finding about a test of ${item.address}`} data-dismiss-test-form="">
      <label className="block text-xs font-semibold text-muted" htmlFor={`dismiss-${item.id}`}>Why the finding does not matter, one line</label>
      <input
        id={`dismiss-${item.id}`}
        autoFocus
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          }
        }}
        autoComplete="off"
        placeholder="e.g. the amount is checked in a shared helper"
        className="mt-1 block w-full rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none"
      />
      <p className="mt-1.5 text-xs leading-relaxed text-muted">The reason is kept with the rule's evidence. The rule and the test stay as they are, and the pair is compared again when either changes.</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="submit" className={PRIMARY} disabled={blank || busy}>Dismiss the finding <Key>Enter</Key></button>
        <button type="button" className={QUIET} onClick={onCancel}>Keep it here <Key>Esc</Key></button>
      </div>
    </form>
  );
}

interface CardProps {
  readonly item: InboxItem;
  readonly active: boolean;
  readonly selected: boolean;
  readonly busy: boolean;
  /** False when decisions are off for the whole page, e.g. without Git and without consent. */
  readonly enabled: boolean;
  readonly form: NonNullable<Form>["kind"] | null;
  readonly notice: string | null;
  readonly onActivate: (id: string) => void;
  readonly onSelect: (id: string) => void;
  readonly onConfirm: (id: string) => void;
  readonly onForm: (form: Form) => void;
  readonly onEdit: (id: string, text: string) => void;
  readonly onReject: (id: string, reason: string) => void;
  readonly onResolve: (id: string, resolution: ResolutionRequest) => void;
  readonly onDismissTest: (id: string, reason: string) => void;
  readonly onDismissNotice: (id: string) => void;
}

const VIA: Record<NonNullable<InboxItem["domain"]>["entries"][number]["via"][number], string> = {
  invariant: "names this rule as an invariant",
  transition: "has a transition this rule governs",
  mention: "is named in this rule",
};

/**
 * What a dispute puts at stake in the domain model (ONT-03): the concepts and
 * actors the rule is tied to, and the other invariants of those concepts. It
 * only names them, each as a link; there is nothing to decide about them here.
 */
function AffectedDomain({ domain }: { domain: NonNullable<InboxItem["domain"]> }): ReactNode {
  return (
    <div className="mt-2.5 space-y-1 border-l border-line-strong pl-3 text-sm leading-relaxed" data-item-domain="">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-faint">In the domain model</p>
      <ul className="space-y-0.5">
        {domain.entries.map((e) => (
          <li key={e.slug} data-affected={e.slug}>
            <span className="text-muted">{e.type === "concept" ? "Concept" : "Actor"}</span>{" "}
            <a className="ref font-semibold" href={formatRoute(conceptRoute(e.slug))}>{e.name}</a>{" "}
            <span className="text-muted">{e.via.map((v) => VIA[v]).join(", and ")}</span>
          </li>
        ))}
      </ul>
      {domain.invariants.length > 0 ? (
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-muted">Invariants that go on holding</span>
          {domain.invariants.map((r) => (
            <a key={r.address} className="ref font-mono text-[13px]" href={formatRoute(targetRoute(false, r.docKey, r.ruleKey))} title={`${LABELS[r.label].word}; invariant of ${r.concepts.join(", ")}`}>{r.address}</a>
          ))}
        </p>
      ) : null}
    </div>
  );
}

function ItemCard(props: CardProps): ReactNode {
  const { item, active, selected, busy, enabled, form, notice } = props;
  const { rule } = item;
  const label = labelOf(item);
  const style = LABELS[label];
  const decided = item.kind === "dispute" || item.kind === "regression";
  const can = (action: "confirm" | "edit" | "reject" | "resolve"): boolean => item.actions[action] && enabled && !busy;
  const dispute = rule?.dispute ?? null;
  const does = effects(item);
  /** With a proposal, or behavior that was removed, accepting needs no words from the person. */
  const direct = dispute !== null && (dispute.proposed !== null || dispute.kind === "removed");
  const href = formatRoute(targetRoute(false, item.docKey, rule?.key ?? null));
  const closeForm = (): void => {
    props.onForm(null);
    cardOf(item.id)?.focus({ preventScroll: true });
  };
  return (
    <article
      data-inbox-item={item.id}
      tabIndex={0}
      aria-current={active ? "true" : undefined}
      aria-busy={busy || undefined}
      aria-label={`${KINDS[item.kind].one}: ${item.address}`}
      className={`scroll-mb-24 scroll-mt-[calc(3.75rem+var(--inbox-bar,5rem))] rounded-r-lg border-y border-r border-line px-4 py-3.5 outline-none transition-opacity ${style.edge} ${label === "disputed" ? "bg-disputed-soft" : "bg-surface"} ${
        active ? "ring-2 ring-accent" : ""
      } ${busy ? "opacity-60" : ""}`}
      onFocus={() => props.onActivate(item.id)}
      onMouseDown={() => props.onActivate(item.id)}
    >
      <div className="lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-7">
        <div className="min-w-0">
          <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {item.actions.confirm ? (
              <label className="-m-1 flex cursor-pointer items-center p-1" title="Select for bulk confirm (s)">
                <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={selected} disabled={!enabled || busy} onChange={() => props.onSelect(item.id)} />
                <span className="sr-only">Select {item.address}</span>
              </label>
            ) : null}
            <LabelChip label={label} />
            <a className="no-underline hover:underline" href={href} title="Open in the Reader"><Address address={item.address} fallback={item.address} /></a>
            <span className="ml-auto text-xs text-muted">{item.docTitle}</span>
          </header>

          <div className="mt-2 text-[17px] leading-relaxed text-ink [overflow-wrap:anywhere]">
            {rule ? <RichLine rich={rule.rich} /> : item.text}
          </div>

          {item.reason !== null || item.signals.length > 0 ? (
            <p className="mt-2 text-sm leading-relaxed">
              <span className="font-semibold">Why decide:</span>{" "}
              {item.reason ?? item.signals.map((s) => SIGNALS[s]).join(", ")}
              {item.reason !== null && item.signals.length > 0 ? <span className="ml-2 text-xs text-muted">{item.signals.map((s) => SIGNALS[s]).join(" · ")}</span> : null}
            </p>
          ) : null}

          {rule && rule.examples.length > 0 ? (
            <ul className="mt-2.5 space-y-1.5 border-l border-line-strong pl-3">
              {rule.examples.map((example) => (
                <li key={example.line} className="text-sm leading-relaxed text-muted [overflow-wrap:anywhere]">
                  <span className="mr-2 text-[11px] font-semibold uppercase tracking-wider text-faint">Example</span>
                  <RichLine rich={example.rich} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[13px] text-muted">No example.</p>
          )}

          {item.domain !== null && item.domain.entries.length > 0 ? <AffectedDomain domain={item.domain} /> : null}

          {item.runId !== null ? (
            <p className="mt-2 text-xs text-muted" data-item-run={item.runId}>
              {decided ? "Raised by the run" : "Written by the run"}{" "}
              <a className="ref" href={formatRoute(runRoute(item.runId))} title="Open the run in Activity">{runName(item)}</a>
            </p>
          ) : null}

          {notice !== null ? (
            <div role="alert" className="mt-3 flex items-start gap-2 rounded-md border border-error bg-error-soft px-3 py-2 text-sm leading-relaxed">
              <Icon name="error" className="mt-0.5 size-4 text-error" />
              <p className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="font-semibold">Nothing was changed.</span> {notice}</p>
              <button type="button" className="-mr-1 rounded p-0.5 text-muted hover:text-ink" aria-label="Dismiss" onClick={() => props.onDismissNotice(item.id)}><Icon name="close" className="size-3.5" /></button>
            </div>
          ) : null}

          {form === "edit" ? (
            <EditForm item={item} busy={busy} onSubmit={(text) => props.onEdit(item.id, text)} onCancel={closeForm} />
          ) : form === "reject" ? (
            <RejectForm item={item} busy={busy} onSubmit={(reason) => props.onReject(item.id, reason)} onCancel={closeForm} />
          ) : form === "intended" ? (
            <IntendedForm item={item} busy={busy} onSubmit={(text, example) => props.onResolve(item.id, { kind: "intended", text, ...(example === "" ? {} : { example }) })} onCancel={closeForm} />
          ) : form === "dismiss" ? (
            <DismissForm item={item} busy={busy} onSubmit={(reason) => props.onResolve(item.id, { kind: "dismiss", reason })} onCancel={closeForm} />
          ) : form === "dismiss-test" ? (
            <DismissTestForm item={item} busy={busy} onSubmit={(reason) => props.onDismissTest(item.id, reason)} onCancel={closeForm} />
          ) : item.test !== null ? (
            <div className="mt-3">
              <p className="text-[13px] leading-relaxed text-muted">Change the test or the rule so that they say the same again, or dismiss the finding.</p>
              <button type="button" className={`${QUIET} mt-2`} disabled={item.blocked !== null || !enabled || busy} onClick={() => props.onForm({ id: item.id, kind: "dismiss-test" })} data-dismiss-test="">Dismiss… <Key>d</Key></button>
              {item.blocked !== null ? <p className="mt-1.5 text-xs leading-relaxed text-muted">{item.blocked}</p> : null}
            </div>
          ) : decided ? (
            <div className="mt-3" data-resolve="">
              <p className="mb-1.5 text-xs font-semibold text-muted">{item.kind === "regression" ? "Settle it another way" : "Which is right, the rule or the code?"}</p>
              <ul className="space-y-2.5" role="group" aria-label="Resolve the dispute">
                {item.kind === "dispute" ? (
                  <li>
                    <button type="button" className={QUIET} disabled={!can("resolve") || dispute === null} onClick={() => props.onResolve(item.id, { kind: "regression" })} data-resolve-regression="">Keep the rule <Key>r</Key></button>
                    <span className="mt-1 block text-xs leading-relaxed text-muted">{dispute === null ? "Not possible: nothing is recorded about what contradicts the rule." : does.regression}</span>
                  </li>
                ) : null}
                <li>
                  <span className="flex flex-wrap gap-2">
                    {direct ? (
                      <button type="button" className={PRIMARY} disabled={!can("resolve")} onClick={() => props.onResolve(item.id, { kind: "intended" })} data-resolve-intended="">
                        <Icon name="check" />{dispute.proposed === null ? "Retire the rule" : "Accept the change"} <Key>i</Key>
                      </button>
                    ) : null}
                    {dispute === null || dispute.proposed !== null ? (
                      <button type="button" className={QUIET} disabled={!can("resolve")} onClick={() => props.onForm({ id: item.id, kind: "intended" })} data-resolve-reword="">
                        <Icon name="pencil" />{dispute === null ? "Write the new rule…" : "Reword, then accept…"} <Key>e</Key>
                      </button>
                    ) : null}
                  </span>
                  <span className="mt-1 block text-xs leading-relaxed text-muted">{does.intended}</span>
                </li>
                <li>
                  <button type="button" className={QUIET} disabled={!can("resolve")} onClick={() => props.onForm({ id: item.id, kind: "dismiss" })} data-resolve-dismiss="">Dismiss… <Key>d</Key></button>
                  <span className="mt-1 block text-xs leading-relaxed text-muted">{does.dismiss}</span>
                </li>
              </ul>
              {item.blocked !== null ? <p className="mt-1.5 text-xs leading-relaxed text-muted">{item.blocked}</p> : null}
            </div>
          ) : (
            <div className="mt-3">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={PRIMARY} disabled={!can("confirm")} onClick={() => props.onConfirm(item.id)}><Icon name="check" />Confirm <Key>c</Key></button>
                <button type="button" className={QUIET} disabled={!can("edit")} onClick={() => props.onForm({ id: item.id, kind: "edit" })}><Icon name="pencil" />Edit, then confirm <Key>e</Key></button>
                <button type="button" className={DANGER} disabled={!can("reject")} onClick={() => props.onForm({ id: item.id, kind: "reject" })}><Icon name="remove" />Reject… <Key>x</Key></button>
              </div>
              {item.blocked !== null ? <p className="mt-1.5 text-xs leading-relaxed text-muted">{item.blocked}</p> : null}
            </div>
          )}
        </div>

        <div className="mt-4 min-w-0 space-y-4 border-t border-line pt-3.5 lg:mt-0 lg:border-l lg:border-t-0 lg:pl-7 lg:pt-0">
          {decided ? (
            rule?.dispute ? (
              <DisputeView dispute={rule.dispute} />
            ) : (
              <p className="text-[13px] leading-relaxed text-muted">The rule is marked <code className="code">{"{disputed}"}</code> and nothing is recorded about what contradicts it: the marker was set by hand, or the evidence was lost.</p>
            )
          ) : null}
          {item.test !== null ? <TestFindingView finding={item.test} /> : null}
          {rule?.evidence ? (
            <EvidenceView evidence={rule.evidence} checks={item.testChecks} />
          ) : (
            <p className="text-[13px] leading-relaxed text-muted">No evidence is recorded for this rule, so it has no cited source lines and no covering tests. It is treated as written by hand.</p>
          )}
        </div>
      </div>
    </article>
  );
}

function ModeSwitch({ data, busy, onChange }: { data: InboxResponse; busy: boolean; onChange: (mode: "exceptions" | "all") => void }): ReactNode {
  const mode = data.review.reviewMode;
  const options: readonly ["exceptions" | "all", string, string][] = [
    ["exceptions", "Exceptions", "Disputes and a short list of rules worth confirming wait here. Everything else is reviewed as an ordinary diff."],
    ["all", "All rules", "Every observed rule waits here until a person confirms or rejects it."],
  ];
  return (
    <div className="flex items-center gap-2" role="group" aria-label="Review mode">
      <span className="text-xs text-muted">Review</span>
      <div className="inline-flex overflow-hidden rounded-md border border-line-strong">
        {options.map(([value, word, explain]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            disabled={busy || (!data.configured && mode !== value)}
            title={data.configured ? explain : `${explain} This project has no .speckeeper/project.toml, so the mode is the default; run \`speckeeper init\` to be able to change it.`}
            onClick={() => (mode === value ? undefined : onChange(value))}
            className={`px-2.5 py-1 text-xs font-medium disabled:cursor-not-allowed ${mode === value ? "bg-ink text-bg" : "bg-surface text-muted hover:text-ink disabled:opacity-50"}`}
          >
            {word}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Inbox({ revision, route }: { revision: string; route: Extract<Route, { page: "inbox" }> }): ReactNode {
  const [bump, setBump] = useState(0);
  const inbox = useResource(scoped(API.inbox), InboxResponseSchema, `${revision}#${bump}`);
  const data = inbox.data;
  const { copied, copy } = useCopy();

  const { running } = useLiveRuns();
  const atWork = running[0] ?? null;
  // The run filter is in the address, so a run's page can link to what it produced.
  const runFilter = route.run;
  const setRunFilter = (run: string | null): void => navigate({ page: "inbox", run }, { replace: true });
  const [docFilter, setDocFilter] = useState<string | null>(null);
  const [labelFilter, setLabelFilter] = useState<ItemLabel | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [form, setForm] = useState<Form>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [notices, setNotices] = useState<ReadonlyMap<string, string>>(new Map());
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [acceptNoUndo, setAcceptNoUndo] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [wholeAsk, setWholeAsk] = useState(false);
  const wantFocus = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const bar = useRef<HTMLDivElement>(null);

  // Items acted on are hidden at once; the answer that follows no longer has them.
  useEffect(() => setGone(new Set()), [data]);
  // What the last action did is old news once the files have changed again from elsewhere.
  const liveRevision = data?.revision ?? null;
  useEffect(() => {
    setOutcome((o) => (o !== null && o.revision !== null && liveRevision !== null && o.revision !== liveRevision ? null : o));
  }, [liveRevision]);

  const items = useMemo(() => (data ? data.items.filter((i) => !gone.has(i.id)) : []), [data, gone]);
  const shown = useMemo(
    () => items.filter((i) => (docFilter === null || i.documentId === docFilter) && (labelFilter === null || labelOf(i) === labelFilter) && (runFilter === null || i.runId === runFilter)),
    [items, docFilter, labelFilter, runFilter],
  );
  const runs = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const i of items) {
      if (i.runId === null) continue;
      const entry = map.get(i.runId);
      if (entry) entry.count += 1;
      else map.set(i.runId, { id: i.runId, name: runName(i) ?? i.runId, count: 1 });
    }
    // Newest first: a run's ID begins with its start time.
    return [...map.values()].sort((a, b) => (a.id < b.id ? 1 : -1));
  }, [items]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const documents = useMemo(() => {
    const map = new Map<string, { id: string; title: string; count: number }>();
    for (const i of items) {
      const entry = map.get(i.documentId);
      if (entry) entry.count += 1;
      else map.set(i.documentId, { id: i.documentId, title: i.docTitle, count: 1 });
    }
    return [...map.values()];
  }, [items]);
  const enabled = data !== null && (data.git || acceptNoUndo);
  const confirmable = shown.filter((i) => i.actions.confirm);
  const selected = confirmable.filter((i) => selection.has(i.id));

  // A filter that no longer matches anything is dropped rather than leaving an empty page.
  useEffect(() => {
    if (docFilter !== null && data && !data.items.some((i) => i.documentId === docFilter)) setDocFilter(null);
  }, [data, docFilter]);
  useEffect(() => setWholeAsk(false), [docFilter, data]);

  // Focus follows the decision: once the list has settled, the wanted card takes it.
  useLayoutEffect(() => {
    const id = wantFocus.current;
    if (id === null) return;
    if (id === "") {
      heading.current?.focus({ preventScroll: true });
      wantFocus.current = null;
      return;
    }
    const el = cardOf(id);
    if (!el) return;
    wantFocus.current = null;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  });

  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const set = (): void => document.documentElement.style.setProperty("--inbox-bar", `${el.offsetHeight}px`);
    set();
    const observer = new ResizeObserver(set);
    observer.observe(el);
    return () => observer.disconnect();
  }, [data !== null]);

  const refresh = useCallback(() => setBump((n) => n + 1), []);

  /** After a decision: hide what was decided, say what was refused, and move focus to the next item. */
  const settle = useCallback(
    (acted: readonly string[], done: readonly string[], refused: ReadonlyMap<string, string>, next: Outcome) => {
      const order = shown.map((i) => i.id);
      const doneSet = new Set(done);
      if (done.length > 0) {
        const last = Math.max(...done.map((id) => order.indexOf(id)));
        const first = Math.min(...done.map((id) => order.indexOf(id)).filter((i) => i >= 0), order.length);
        const target = order.slice(last + 1).find((id) => !doneSet.has(id)) ?? order.slice(0, first).reverse().find((id) => !doneSet.has(id)) ?? "";
        wantFocus.current = target;
        setActive(target === "" ? null : target);
        setGone((g) => new Set([...g, ...done]));
        setSelection((s) => new Set([...s].filter((id) => !doneSet.has(id))));
      } else if (acted[0] !== undefined && form === null) {
        wantFocus.current = acted[0];
      }
      setNotices((n) => {
        const map = new Map(n);
        for (const id of acted) map.delete(id);
        for (const [id, message] of refused) map.set(id, message);
        return map;
      });
      // A refused edit or rejection keeps its form, and what was typed in it, under the reason.
      setForm((f) => (f !== null && doneSet.has(f.id) ? null : f));
      setOutcome(next);
      refresh();
    },
    [shown, refresh, form],
  );

  const run = useCallback(
    async (acted: readonly string[], work: () => Promise<{ done: string[]; refused: Map<string, string>; outcome: Outcome }>) => {
      setBusy((b) => new Set([...b, ...acted]));
      try {
        const result = await work();
        settle(acted, result.done, result.refused, result.outcome);
      } catch (e) {
        setOutcome({ tone: "problem", text: `Nothing was changed. ${refusal(e)}`, undo: null, revision: null });
        refresh();
      } finally {
        setBusy((b) => new Set([...b].filter((id) => !acted.includes(id))));
      }
    },
    [settle, refresh],
  );

  const confirm = useCallback(
    (ids: readonly string[], wholeDocument: string | null = null) => {
      const targets = ids.flatMap((id) => {
        const item = byId.get(id);
        return item && item.actions.confirm ? [{ address: item.address, expectText: item.text }] : [];
      });
      if (!enabled || (targets.length === 0 && wholeDocument === null)) return;
      const acted = wholeDocument === null ? ids : confirmable.filter((i) => i.documentId === wholeDocument).map((i) => i.id);
      void run(acted, async () => {
        const body = { targets: wholeDocument === null ? targets : [{ address: wholeDocument }], ...(data?.git ? {} : { acceptNoUndo: true }) };
        const result = await postJson(scoped(API.confirm), body, ConfirmResponseSchema);
        const idOf = new Map(items.filter((i) => i.kind !== "test-check").map((i) => [i.address, i.id]));
        const done: string[] = [];
        const refused = new Map<string, string>();
        const unlisted: string[] = [];
        let count = 0;
        for (const r of result.results) {
          const id = idOf.get(r.address);
          if (r.outcome === "refused") {
            if (id !== undefined) refused.set(id, r.message ?? "The rule was not confirmed.");
            else unlisted.push(`${r.address}: ${r.message ?? "not confirmed"}`);
          } else {
            if (r.outcome === "confirmed") count += 1;
            if (id !== undefined) done.push(id);
          }
        }
        const one = result.results.length === 1 ? result.results[0]!.address : null;
        const text =
          count === 0
            ? `Nothing was confirmed. ${refused.size + unlisted.length > 0 ? "The reason is shown on each rule." : ""} ${unlisted.join(" ")}`.trim()
            : `Confirmed ${one ?? plural(count, "rule")}.${refused.size + unlisted.length > 0 ? ` ${plural(refused.size + unlisted.length, "rule was", "rules were")} left alone. ${unlisted.join(" ")}` : ""}`;
        return { done, refused, outcome: { tone: result.ok ? "done" : "problem", text, undo: result.filesWritten.length > 0 ? result.undo : null, revision: result.revision } };
      });
    },
    [byId, enabled, confirmable, run, data, items],
  );

  const edit = useCallback(
    (id: string, text: string) => {
      const item = byId.get(id);
      if (!item || !enabled) return;
      void run([id], async () => {
        const result = await postJson(scoped(API.edit), { address: item.address, expectText: item.text, text, ...(data?.git ? {} : { acceptNoUndo: true }) }, EditResponseSchema);
        const ok = result.outcome === "confirmed";
        return {
          done: ok ? [id] : [],
          refused: new Map(ok ? [] : [[id, result.message ?? "The rule was not changed."]]),
          outcome: {
            tone: ok ? "done" : "problem",
            text: ok ? `${result.reworded ? "Reworded and confirmed" : "Confirmed"} ${item.address}.` : `${item.address} was not changed. The reason is shown on the rule.`,
            undo: result.filesWritten.length > 0 ? result.undo : null,
            revision: result.revision,
          },
        };
      });
    },
    [byId, enabled, run, data],
  );

  const reject = useCallback(
    (id: string, reason: string) => {
      const item = byId.get(id);
      if (!item || !enabled) return;
      void run([id], async () => {
        const body = { address: item.address, expectText: item.text, ...(reason === "" ? {} : { reason }), ...(data?.git ? {} : { acceptNoUndo: true }) };
        const result = await postJson(scoped(API.reject), body, RejectResponseSchema);
        const unread = result.unreadSources.length > 0 ? ` Its cited lines could not be read (${result.unreadSources.join(", ")}), so a change to them will not bring the rule back.` : "";
        return {
          done: result.rejected ? [id] : [],
          refused: new Map(result.rejected ? [] : [[id, result.message ?? "The rule was not rejected."]]),
          outcome: {
            tone: result.rejected ? "done" : "problem",
            text: result.rejected ? `Rejected and removed ${item.address}.${unread}` : `${item.address} was not rejected. The reason is shown on the rule.`,
            undo: result.filesWritten.length > 0 ? result.undo : null,
            revision: result.revision,
          },
        };
      });
    },
    [byId, enabled, run, data],
  );

  const resolve = useCallback(
    (id: string, resolution: ResolutionRequest) => {
      const item = byId.get(id);
      if (!item || !enabled || !item.actions.resolve) return;
      void run([id], async () => {
        const body = { address: item.address, expectText: item.text, resolution, ...(data?.git ? {} : { acceptNoUndo: true }) };
        const result = await postJson(scoped(API.resolve), body, ResolveResponseSchema);
        const done =
          resolution.kind === "regression"
            ? `Kept ${item.address}: it is listed as a known regression until the code follows it again. No rule text changed.`
            : resolution.kind === "dismiss"
              ? `Dismissed the finding against ${item.address}. The rule is confirmed again as it reads.`
              : result.retired
                ? `Retired ${item.address}: it is in History now, and nothing replaces it.`
                : `Accepted the change: ${result.replacement?.address ?? "a new rule"} replaces ${item.address}, which is in History as superseded.`;
        return {
          // A rule kept as a regression stays on the page, under its own heading; the answer that follows moves it.
          done: result.resolved ? [id] : [],
          refused: new Map(result.resolved ? [] : [[id, result.message ?? "The dispute was not resolved."]]),
          outcome: {
            tone: result.resolved ? "done" : "problem",
            text: result.resolved ? done : `${item.address} was not resolved. The reason is shown on the rule.`,
            undo: result.filesWritten.length > 0 ? result.undo : null,
            revision: result.revision,
          },
        };
      });
    },
    [byId, enabled, run, data],
  );

  const dismissTest = useCallback(
    (id: string, reason: string) => {
      const item = byId.get(id);
      if (!item || !enabled || item.test === null) return;
      const { path, name, digests } = item.test;
      void run([id], async () => {
        const result = await postJson(scoped(API.dismissTestCheck), { address: item.address, path, name, reason, expect: digests, ...(data?.git ? {} : { acceptNoUndo: true }) }, DismissTestCheckResponseSchema);
        return {
          done: result.dismissed ? [id] : [],
          refused: new Map(result.dismissed ? [] : [[id, result.message ?? "The finding was not dismissed."]]),
          outcome: {
            tone: result.dismissed ? "done" : "problem",
            text: result.dismissed ? `Dismissed the finding about a test of ${item.address}. The rule and the test are unchanged.` : `The finding about ${item.address} was not dismissed. The reason is shown on it.`,
            undo: result.filesWritten.length > 0 ? result.undo : null,
            revision: result.revision,
          },
        };
      });
    },
    [byId, enabled, run, data],
  );

  const setMode = (mode: "exceptions" | "all"): void => {
    setModeBusy(true);
    postJson(scoped(API.reviewMode), { mode }, ReviewModeResponseSchema)
      .then((r) =>
        setOutcome({
          tone: "done",
          text: r.mode === "all" ? "Review mode is now all: every observed rule waits here. project.toml was changed." : "Review mode is now exceptions: only disputes and rules worth confirming wait here. project.toml was changed.",
          undo: null,
          revision: r.revision,
        }),
      )
      .catch((e: unknown) => setOutcome({ tone: "problem", text: `The review mode was not changed. ${refusal(e)}`, undo: null, revision: null }))
      .finally(() => {
        setModeBusy(false);
        refresh();
      });
  };

  const toggle = useCallback((id: string) => {
    setSelection((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const selectAll = (): void => setSelection(selected.length === confirmable.length ? new Set() : new Set(confirmable.map((i) => i.id)));

  // --- Keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") {
        if (helpOpen) setHelpOpen(false);
        else if (form) {
          setForm(null);
          cardOf(form.id)?.focus({ preventScroll: true });
        } else if (wholeAsk) setWholeAsk(false);
        return;
      }
      if (isTyping(e.target) || form !== null) return;
      const order = shown.map((i) => i.id);
      const at = active === null ? -1 : order.indexOf(active);
      const current = at >= 0 ? shown[at]! : null;
      const move = (delta: number): void => {
        if (order.length === 0) return;
        const next = at < 0 ? (delta > 0 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, at + delta));
        const id = order[next]!;
        setActive(id);
        const el = cardOf(id);
        el?.focus({ preventScroll: true });
        el?.scrollIntoView({ block: "nearest" });
      };
      /** A decision key needs a focused item. Without one, the first press only shows where the cursor is. */
      const on = (action: (item: InboxItem) => void): void => {
        e.preventDefault();
        if (current === null) move(1);
        else if (!busy.has(current.id)) action(current);
      };
      // A key held on a button or link belongs to it.
      const onControl = e.target instanceof HTMLElement && e.target.closest("button,a,input,select,summary") !== null;
      switch (e.key) {
        case "j":
          e.preventDefault();
          move(1);
          break;
        case "k":
          e.preventDefault();
          move(-1);
          break;
        case "c":
          on((item) => (item.actions.confirm ? confirm([item.id]) : undefined));
          break;
        case "C":
          e.preventDefault();
          if (selected.length > 0) confirm(selected.map((i) => i.id));
          break;
        case "e":
          on((item) => {
            if (item.actions.edit && enabled) setForm({ id: item.id, kind: "edit" });
            // On a dispute, the wording to edit is the proposed one.
            else if (item.actions.resolve && enabled && (item.rule?.dispute == null || item.rule.dispute.proposed !== null)) setForm({ id: item.id, kind: "intended" });
          });
          break;
        case "r":
          on((item) => (item.kind === "dispute" && item.actions.resolve && item.rule?.dispute != null ? resolve(item.id, { kind: "regression" }) : undefined));
          break;
        case "i":
          on((item) => {
            if (!item.actions.resolve || !enabled) return;
            const dispute = item.rule?.dispute ?? null;
            if (dispute !== null && (dispute.proposed !== null || dispute.kind === "removed")) resolve(item.id, { kind: "intended" });
            else setForm({ id: item.id, kind: "intended" });
          });
          break;
        case "d":
          on((item) => {
            if (!enabled) return;
            if (item.actions.resolve) setForm({ id: item.id, kind: "dismiss" });
            else if (item.test !== null && item.blocked === null) setForm({ id: item.id, kind: "dismiss-test" });
          });
          break;
        case "x":
          on((item) => (item.actions.reject && enabled ? setForm({ id: item.id, kind: "reject" }) : undefined));
          break;
        case "s":
          on((item) => (item.actions.confirm && enabled ? toggle(item.id) : undefined));
          break;
        case "a":
          e.preventDefault();
          if (enabled) selectAll();
          break;
        case "Enter":
        case "o":
          if (!onControl && current) window.location.hash = formatRoute(targetRoute(false, current.docKey, current.rule?.key ?? null));
          break;
        case "?":
          setHelpOpen((open) => !open);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!data) {
    return (
      <main className="mx-auto max-w-2xl px-5 py-14">
        <h1 className="text-[26px] font-semibold tracking-tight">Inbox</h1>
        {inbox.error ? (
          <p role="alert" className="mt-3 rounded-md border border-error bg-error-soft px-3 py-2.5 text-sm leading-relaxed">
            <span className="font-semibold">The inbox cannot be read.</span> {inbox.error}
          </p>
        ) : (
          <p className="mt-3 text-sm text-muted">Reading what waits for a decision…</p>
        )}
      </main>
    );
  }

  const { review } = data;
  const counts = Object.fromEntries(INBOX_KINDS.map((k) => [k, items.filter((i) => i.kind === k).length])) as Record<InboxKind, number>;
  const labelCounts = { confirmed: items.filter((i) => labelOf(i) === "confirmed").length, observed: items.filter((i) => labelOf(i) === "observed").length, disputed: items.filter((i) => labelOf(i) === "disputed").length };
  const filtered = docFilter !== null || labelFilter !== null || runFilter !== null;
  const whole = docFilter === null ? null : review.documents.find((d) => d.id === docFilter) ?? null;
  const wholeListed = docFilter === null ? 0 : items.filter((i) => i.documentId === docFilter && i.actions.confirm).length;

  return (
    <div>
      <div ref={bar} className="sticky top-12 z-20 border-b border-line bg-bg/95 backdrop-blur">
        <div className="mx-auto max-w-[78rem] px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold tracking-tight outline-none">
              Inbox <span className="ml-1 font-normal text-muted" aria-live="polite">{items.length === 0 ? "nothing waiting" : `${items.length} waiting`}</span>
            </h1>
            <p className="flex flex-wrap gap-x-3 text-xs text-muted">
              {INBOX_KINDS.filter((k) => counts[k] > 0).map((k) => (
                <span key={k}><span className="font-semibold tabular-nums text-ink">{counts[k]}</span> {counts[k] === 1 ? KINDS[k].one : KINDS[k].title.toLowerCase()}</span>
              ))}
            </p>
            <div className="ml-auto flex items-center gap-3">
              <ModeSwitch data={data} busy={modeBusy} onChange={setMode} />
              <button type="button" className="hidden rounded-md px-2 py-1 text-xs text-muted hover:bg-sunken hover:text-ink sm:block" onClick={() => setHelpOpen(true)}>Keys <Key>?</Key></button>
            </div>
          </div>

          {items.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
              <label className="flex items-center gap-1.5 text-xs text-muted">
                Document
                <select
                  value={docFilter ?? ""}
                  onChange={(e) => setDocFilter(e.target.value === "" ? null : e.target.value)}
                  className="max-w-[16rem] rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-ink"
                >
                  <option value="">All documents ({items.length})</option>
                  {documents.map((d) => <option key={d.id} value={d.id}>{d.title} ({d.count})</option>)}
                </select>
              </label>
              <div className="flex items-center gap-1.5" role="group" aria-label="Filter by label">
                <span className="text-xs text-muted">Label</span>
                {(["confirmed", "observed", "disputed"] as const).filter((label) => label !== "confirmed" || labelCounts.confirmed > 0 || labelFilter === "confirmed").map((label) => {
                  const on = labelFilter === label;
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={on}
                      disabled={labelCounts[label] === 0 && !on}
                      onClick={() => setLabelFilter(on ? null : label)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium disabled:opacity-50 ${
                        on ? "border-ink bg-ink text-bg [--icon-cut:var(--ink)]" : "border-line bg-surface text-muted hover:text-ink [--icon-cut:var(--surface)]"
                      }`}
                    >
                      <Icon name={LABELS[label].icon} className="size-3.5" />
                      {LABELS[label].word} {labelCounts[label]}
                    </button>
                  );
                })}
              </div>
              {runs.length > 0 || runFilter !== null ? (
                <label className="flex items-center gap-1.5 text-xs text-muted">
                  Run
                  <select
                    value={runFilter ?? ""}
                    onChange={(e) => setRunFilter(e.target.value === "" ? null : e.target.value)}
                    className="max-w-[16rem] rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-ink"
                    title="Show only what one run produced: the rules it wrote, or the disputes it raised"
                  >
                    <option value="">All runs</option>
                    {runs.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.count})</option>)}
                    {runFilter !== null && !runs.some((r) => r.id === runFilter) ? <option value={runFilter}>{runFilter} (0)</option> : null}
                  </select>
                </label>
              ) : null}
              {filtered ? <button type="button" className="rounded px-1.5 py-0.5 text-xs text-accent underline" onClick={() => { setDocFilter(null); setLabelFilter(null); setRunFilter(null); }}>Show all</button> : null}
              {confirmable.length > 1 ? (
                <button type="button" className="ml-auto rounded-md px-2 py-1 text-xs text-muted hover:bg-sunken hover:text-ink" disabled={!enabled} onClick={selectAll}>
                  {selected.length === confirmable.length ? "Select none" : `Select all ${confirmable.length} shown`} <Key>a</Key>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <main className="mx-auto max-w-[78rem] px-4 pb-32 pt-5 sm:px-6">
        {!data.git ? (
          <div className="mb-5 rounded-md border border-line-strong bg-surface px-4 py-3 text-sm leading-relaxed">
            <p><span className="font-semibold">This folder is not a Git repository.</span> A decision made here changes the spec files and cannot be undone with Git.</p>
            <label className="mt-2 flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={acceptNoUndo} onChange={(e) => setAcceptNoUndo(e.target.checked)} />
              Let me decide here anyway
            </label>
          </div>
        ) : null}

        {review.problems.length > 0 ? (
          <div className="mb-5 flex items-start gap-2 rounded-md border border-error bg-error-soft px-4 py-3 text-sm leading-relaxed">
            <Icon name="error" className="mt-0.5 size-4 text-error" />
            <p>
              <span className="font-semibold">{plural(review.problems.length, "error")} may keep rules out of this list.</span> The first: <span className="font-mono text-[13px] [overflow-wrap:anywhere]">{review.problems[0]!.path}:{review.problems[0]!.line}</span>{" "}
              {review.problems[0]!.message}. See <a className="ref" href={formatRoute({ page: "reader", view: "attention" })}>Needs attention</a> in the Reader.
            </p>
          </div>
        ) : null}

        {atWork ? (
          <div data-run-at-work={atWork.id} className="mb-5 flex items-start gap-2.5 rounded-md border border-accent bg-accent-soft px-4 py-3 text-sm leading-relaxed">
            <Icon name="activity" className="mt-0.5 size-4 text-accent motion-safe:animate-pulse" />
            <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="font-semibold">A run is in progress: <span className="font-mono text-[13px]">{asked(atWork)}</span>.</span> {stepText(atWork)}. It holds the project's lock, so a decision made here now is refused and
              changes nothing. Decide when it has ended; this notice goes away by itself. <a className="ref" href={formatRoute(runRoute(atWork.id))}>Open the run</a>
            </p>
          </div>
        ) : null}

        <div aria-live="polite" role="status">
          {outcome ? (
            <div data-outcome={outcome.tone} className={`mb-5 flex items-start gap-2.5 rounded-md border px-4 py-3 text-sm leading-relaxed ${outcome.tone === "done" ? "border-line-strong bg-surface [--icon-cut:var(--surface)]" : "border-error bg-error-soft"}`}>
              <Icon name={outcome.tone === "done" ? "check" : "error"} className={`mt-0.5 size-4 ${outcome.tone === "done" ? "text-confirmed" : "text-error"}`} />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-medium [overflow-wrap:anywhere]">{outcome.text}</p>
                {outcome.undo ? <div className="space-y-1 text-[13px] text-muted"><UndoNote undo={outcome.undo} copied={copied} onCopy={copy} /></div> : null}
              </div>
              <button type="button" className="-mr-1 rounded p-0.5 text-muted hover:text-ink" aria-label="Dismiss" onClick={() => setOutcome(null)}><Icon name="close" className="size-3.5" /></button>
            </div>
          ) : null}
        </div>

        {whole && whole.rules.observed > 0 ? (
          <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-line bg-surface px-4 py-2.5 text-sm">
            <span className="min-w-0 flex-1 basis-64 leading-relaxed">
              <span className="font-semibold">{whole.title ?? whole.id}</span> has {plural(whole.rules.observed, "observed rule")}
              {whole.rules.observed > wholeListed ? `, ${whole.rules.observed - wholeListed} of them not listed here` : ""}.
            </span>
            {wholeAsk ? (
              <>
                <span className="text-muted">Confirm all {whole.rules.observed} in one write{whole.rules.observed > wholeListed ? ", including the ones you have not seen here" : ""}?</span>
                <button type="button" className={PRIMARY} disabled={!enabled} onClick={() => { setWholeAsk(false); confirm([], docFilter); }}><Icon name="check" />Confirm {whole.rules.observed}</button>
                <button type="button" className={QUIET} onClick={() => setWholeAsk(false)}>Cancel</button>
              </>
            ) : (
              <button type="button" className={QUIET} disabled={!enabled} onClick={() => setWholeAsk(true)}>Confirm the whole document…</button>
            )}
          </div>
        ) : null}

        {items.length === 0 ? (
          <div className="mx-auto mt-10 max-w-xl text-center">
            <p className="inline-flex items-center gap-2 text-base font-semibold [--icon-cut:var(--bg)]"><Icon name="check" className="size-5 text-confirmed" />Nothing is waiting for a decision.</p>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              {review.totals.rules.confirmed} confirmed, {review.totals.rules.observed} observed and {review.totals.rules.disputed} disputed across {plural(review.totals.documents, "document")}.{" "}
              {review.reviewMode === "exceptions" && review.totals.rules.observed > 0
                ? "The review mode is exceptions, so observed rules with no particular reason to decide on them are not listed. They are in the Reader, and switching the mode to all rules lists every one here."
                : ""}
            </p>
            <p className="mt-3 text-sm"><a className="ref" href={formatRoute({ page: "reader", view: "overview" })}>Open the Reader</a></p>
          </div>
        ) : shown.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted">
            {runFilter !== null && docFilter === null && labelFilter === null ? "Nothing waiting here was produced by that run." : "Nothing matches the filters."}{" "}
            <button type="button" className="text-accent underline" onClick={() => { setDocFilter(null); setLabelFilter(null); setRunFilter(null); }}>Show all {items.length}</button>
          </p>
        ) : (
          <RichProvider value={{ combined: false, terms: [] }}>
            {INBOX_KINDS.map((kind) => {
              const list = shown.filter((i) => i.kind === kind);
              if (list.length === 0) return null;
              return (
                <section key={kind} aria-labelledby={`inbox-${kind}`} className="mb-8">
                  <h2 id={`inbox-${kind}`} className="mb-1 flex items-baseline gap-2.5 text-[13px] font-semibold uppercase tracking-wider text-muted">
                    {KINDS[kind].title}
                    <span className="font-normal normal-case tracking-normal text-faint">{list.length}</span>
                  </h2>
                  <p className="mb-3 text-[13px] text-muted">{KINDS[kind].lead}</p>
                  <div className="space-y-3">
                    {list.map((item) => (
                      <ItemCard
                        key={item.id}
                        item={item}
                        active={active === item.id}
                        selected={selection.has(item.id)}
                        busy={busy.has(item.id)}
                        enabled={enabled}
                        form={form?.id === item.id ? form.kind : null}
                        notice={notices.get(item.id) ?? null}
                        onActivate={setActive}
                        onSelect={toggle}
                        onConfirm={(id) => confirm([id])}
                        onForm={setForm}
                        onEdit={edit}
                        onReject={reject}
                        onResolve={resolve}
                        onDismissTest={dismissTest}
                        onDismissNotice={(id) => setNotices((n) => new Map([...n].filter(([key]) => key !== id)))}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </RichProvider>
        )}
      </main>

      {selected.length > 0 ? (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line-strong bg-surface shadow-pop">
          <div className="mx-auto flex max-w-[78rem] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6">
            <span className="text-sm font-semibold" aria-live="polite">{selected.length} selected</span>
            <span className="hidden text-xs text-muted sm:inline">Confirming removes each rule's <code className="code">{"{observed}"}</code> marker, one write per document.</span>
            <div className="ml-auto flex items-center gap-2">
              <button type="button" className={QUIET} onClick={() => setSelection(new Set())}>Clear</button>
              <button type="button" className={PRIMARY} disabled={!enabled} onClick={() => confirm(selected.map((i) => i.id))}><Icon name="check" />Confirm {selected.length} <Key>Shift c</Key></button>
            </div>
          </div>
        </div>
      ) : null}

      {helpOpen ? (
        <div className="fixed inset-0 z-50 grid place-items-center p-4" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
          <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close shortcuts" onClick={() => setHelpOpen(false)} />
          <div className="relative w-full max-w-sm rounded-xl border border-line bg-surface p-5 shadow-pop">
            <h2 className="text-sm font-semibold">Keyboard</h2>
            <dl className="mt-3 max-h-[70vh] space-y-2 overflow-y-auto text-sm">
              {SHORTCUTS.map(([keys, what]) => (
                <div key={keys} className="flex items-baseline gap-3">
                  <dt className="w-16 shrink-0 font-mono text-xs text-muted">{keys}</dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      ) : null}
    </div>
  );
}
