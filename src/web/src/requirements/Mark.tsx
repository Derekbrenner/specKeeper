/**
 * Marking requirements implemented without citing code, and taking such
 * marks back: `speckeeper implement ... --mark | --unmark`, for one rule or
 * for everything the work list shows under its filters. It records the
 * person's word. No file is read, so a rule marked this way never goes stale.
 */
import { useState } from "react";
import type { ReactNode } from "react";
import { API } from "../../../server/shared/api.ts";
import { MarkUncitedResponseSchema } from "../../../server/shared/model.ts";
import type { MarkUncitedRequest } from "../../../server/shared/model.ts";
import { postJson, scoped } from "../api.ts";
import { QUIET, failure, plural } from "../components/ui.ts";
import { NoUndo } from "./parts.tsx";

const SMALL = "rounded border border-line-strong bg-surface px-2 py-0.5 text-xs text-ink hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-50";

/**
 * A button that marks or unmarks. `confirm` is shown first for a bulk
 * action, with how many rules it is about; one rule is marked at once.
 */
export function MarkButton({ request, label, confirm, git, small = false }: { request: Omit<MarkUncitedRequest, "acceptNoUndo">; label: string; confirm?: string; git: boolean; small?: boolean }): ReactNode {
  const [asking, setAsking] = useState(false);
  const [acceptNoUndo, setAcceptNoUndo] = useState(false);
  const [state, setState] = useState<{ sending: boolean; message: string | null; error: boolean }>({ sending: false, message: null, error: false });
  const send = (): void => {
    setState({ sending: true, message: null, error: false });
    postJson(scoped(API.markUncited), { ...request, ...(git ? {} : { acceptNoUndo }) }, MarkUncitedResponseSchema).then(
      (result) => {
        setAsking(false);
        const left = result.skipped.length > 0 ? ` ${plural(result.skipped.length, "rule")} left as ${result.skipped.length === 1 ? "it is" : "they are"}: ${result.skipped[0]!.reason}${result.skipped.length > 1 ? ", and others" : ""}.` : "";
        setState({ sending: false, error: !result.ok, message: result.ok ? `${plural(result.changed.length, "rule")} marked ${result.outcome === "marked" ? "implemented, no code cited" : "not implemented"}.${left}` : (result.message ?? "It was refused.") });
      },
      (e: unknown) => setState({ sending: false, message: failure(e), error: true }),
    );
  };
  const kind = request.implemented ? "mark" : "unmark";
  const note = state.message !== null ? <span role={state.error ? "alert" : "status"} className={`text-xs [overflow-wrap:anywhere] ${state.error ? "text-error" : "text-muted"}`}>{state.message}</span> : null;
  if (!asking) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <button type="button" className={small ? SMALL : QUIET} disabled={state.sending} data-mark={kind} onClick={() => (confirm === undefined && git ? send() : setAsking(true))}>{state.sending ? "Marking…" : label}</button>
        {note}
      </span>
    );
  }
  return (
    <span className="block basis-full space-y-2 rounded-md border border-line-strong bg-surface px-3 py-2.5">
      <span className="block text-[13px] leading-relaxed">{confirm ?? label}</span>
      <NoUndo git={git} accepted={acceptNoUndo} onChange={setAcceptNoUndo} />
      <span className="flex flex-wrap gap-2">
        <button type="button" className={QUIET} disabled={state.sending || (!git && !acceptNoUndo)} onClick={send} data-mark-confirm={kind}>{state.sending ? "Marking…" : label}</button>
        <button type="button" className={QUIET} onClick={() => setAsking(false)}>Cancel</button>
      </span>
      {note}
    </span>
  );
}
