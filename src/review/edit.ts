import { examplesFor, formatAddress, loadSpecSet, parseAddress, resolveAddress } from "../documents/index.ts";
import { ItemTextSchema } from "../edits/index.ts";
import { supplant } from "../evidence/index.ts";
import type { Project } from "../project/index.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { ChangeStep, EvidenceUpdate, WriteSummary } from "../write/index.ts";
import { confirmedEvidence } from "./actions.ts";
import type { ActionOptions } from "./actions.ts";

/** A rule to reword and confirm, and the wording the person saw: the edit is refused when the rule no longer reads that. */
export interface EditTarget {
  readonly address: string;
  /** The new wording: one line, as a rule is written. */
  readonly text: string;
  readonly expectText?: string | undefined;
}

export interface EditConfirmReport {
  readonly command: "confirm";
  readonly ok: boolean;
  readonly address: string;
  /** For a dry run, what would happen. */
  readonly outcome: "confirmed" | "refused";
  /** Why it was refused; null when it was not. */
  readonly message: string | null;
  /** The wording before and after; null when it was refused or confirmed as it stood. */
  readonly reworded: { readonly before: string; readonly after: string } | null;
  readonly write: WriteSummary;
}

/**
 * Edit then confirm (UI-04): a person rewords an observed rule and makes it
 * their decision, in one write. The rule keeps its ID and its examples. Its
 * evidence becomes of hand origin, because the words are the person's now
 * (DOC-08). With other wording the rule is not implemented any more: the
 * lines it cited were read for the wording before, and are kept with that
 * wording as what the rule replaced (PLAN-02).
 *
 * Refused, with nothing written: a rule that is not observed, new wording
 * that is not one line of rule text, and a rule reworded since the person
 * read it. With the wording unchanged this is `confirmRules` for one rule.
 * Recorded as a `confirm` run, like the other decisions (REV-07).
 */
export async function editAndConfirmRule(project: Project, target: EditTarget, options: ActionOptions = {}): Promise<EditConfirmReport> {
  const args = [target.address, "--text", target.text];
  const apply = (steps: readonly ChangeStep[], path: string): Promise<WriteSummary> =>
    applyAsRun(project, { documents: steps.length === 0 ? [] : [{ path, steps }] }, {
      ...options,
      command: "confirm",
      args,
      actor: "person",
      allowDirty: true,
      review: (written, run) => {
        for (const s of written.rules.skipped) run.error(s.message, formatAddress(s.documentId, s.ruleId));
      },
    });
  const refused = async (message: string, summary?: WriteSummary): Promise<EditConfirmReport> => ({
    command: "confirm",
    ok: false,
    address: target.address,
    outcome: "refused",
    message,
    reworded: null,
    write: summary ?? (await apply([], "")),
  });

  const address = parseAddress(target.address);
  if (!address || address.localId === null) return refused(`"${target.address}" is not a rule's address; write it as combat.weapons#LASER-01`);
  const found = resolveAddress(await loadSpecSet(project), address);
  if (!found.ok) {
    if (found.reason === "unknown-document") return refused(`no document has the ID ${address.documentId}`);
    if (found.reason === "ambiguous-document") return refused(`several files use the document ID ${address.documentId}; run \`speckeeper check\``);
    return refused(`no rule [${address.localId}] in ${address.documentId}`);
  }
  const { document, rule } = found;
  if (!rule) return refused("name one rule, such as combat.weapons#LASER-01");
  if (rule.section === "history" || rule.label === "superseded" || rule.label === "retired") return refused("the rule is archived");
  if (rule.label === "disputed") return refused(`the rule is disputed; settle it with \`speckeeper resolve ${target.address}\``);
  if (rule.label !== "observed") return refused("the rule is confirmed already: a person decided on its wording. To change the decision, edit the document yourself");
  const text = ItemTextSchema.safeParse(target.text);
  if (!text.success) return refused(`the new wording ${text.error.issues[0]?.message ?? "is not valid"}`);
  if (document.status === "accepted" && examplesFor(document, rule).length === 0) {
    return refused("the document is accepted, so a confirmed rule needs an example; add one first");
  }

  const id = rule.id!;
  const before = target.expectText ?? rule.text;
  const changes = text.data !== before;
  const time = (options.now?.() ?? new Date()).toISOString();
  const confirmed = confirmedEvidence(time);
  // Other wording, now a decision: the cited code was read for the wording before, so it is kept as what the rule
  // replaced and the rule is not implemented until its new wording is cited (PLAN-02).
  const decided: EvidenceUpdate = (current, now) => {
    const next = typeof confirmed === "function" ? confirmed(current, now) : confirmed;
    return next === null ? null : supplant(next, { id, text: before, time });
  };
  const steps: ChangeStep[] = [
    // No evidence is given for the rewrite: the write path then records the new wording as written by hand.
    ...(changes ? [{ operation: { op: "rewrite" as const, id, text: text.data, expectLabel: "observed" as const }, expectText: before }] : []),
    {
      operation: { op: "set-marker", id, label: "confirmed", expectLabel: "observed" },
      evidence: changes ? decided : confirmed,
      expectText: changes ? text.data : before,
    },
  ];
  const summary = await apply(steps, document.path);

  const name = formatAddress(document.id!, id);
  const done = summary.rules.confirmed.includes(name);
  if (!done) {
    const message =
      summary.filesSkipped.find((f) => f.path === document.path)?.message ??
      summary.rules.skipped.find((s) => formatAddress(s.documentId, s.ruleId) === name)?.message ??
      (summary.outcome === "declined" ? "the change was not confirmed" : "nothing was written");
    return refused(message, summary);
  }
  return {
    command: "confirm",
    ok: !writeFailed(summary),
    address: target.address,
    outcome: "confirmed",
    message: null,
    reworded: summary.rules.rewritten.includes(name) ? { before, after: text.data } : null,
    write: summary,
  };
}
