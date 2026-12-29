import { allocateLocalId, formatAddress, loadSpecSet, parseAddress, parseLocalId, resolveAddress } from "../documents/index.ts";
import { ItemTextSchema } from "../edits/index.ts";
import { changeDigest, loadEvidence } from "../evidence/index.ts";
import type { Dismissal, Dispute } from "../evidence/index.ts";
import type { Project } from "../project/index.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { DocumentChange, EvidenceDraft, EvidenceUpdate, WriteSummary } from "../write/index.ts";
import type { ActionOptions, ActionTarget } from "./actions.ts";

/**
 * The three ways a person settles a dispute (GIT-06):
 * - `regression`: the rule is right and the code is wrong. The rule, its text
 *   and its marker stay; it is listed as a known regression until a sync finds
 *   the behavior restored.
 * - `intended`: the code is right. The rule and its examples move to History
 *   as `{superseded NEW}` and the replacement is added as a confirmed rule:
 *   the proposed text, or `text` when the person words it. Where the behavior
 *   was removed and no text is given, the rule is retired instead.
 * - `dismiss`: neither: the finding is wrong or does not matter. The marker
 *   comes off, the rule stays as it is and the same change is not raised again.
 */
export type Resolution =
  | { readonly kind: "regression" }
  | { readonly kind: "intended"; readonly text?: string | undefined; readonly example?: string | undefined }
  | { readonly kind: "dismiss"; readonly reason: string };

/** A disputed rule, how to settle it, and optionally the text the person saw: refused when the rule no longer reads that. */
export interface ResolveTarget extends ActionTarget {
  readonly resolution: Resolution;
}

export interface ResolveReport {
  readonly command: "resolve";
  readonly ok: boolean;
  readonly address: string;
  readonly resolution: Resolution["kind"];
  /** For a dry run, whether it would be. */
  readonly resolved: boolean;
  /** Why it was refused; null when it was not. */
  readonly message: string | null;
  /** `intended`: the confirmed rule that takes the old one's place; null when there is none. */
  readonly replacement: { readonly address: string; readonly text: string; readonly example: string | null } | null;
  /** `intended` for removed behavior: true when the rule was retired to History. */
  readonly retired: boolean;
  readonly write: WriteSummary;
}

const oneLine = (text: string): boolean => text.trim() !== "" && !/[\r\n\u2028\u2029]/.test(text);

/**
 * Settles the dispute on one rule, as `speckeeper resolve` and the inbox do.
 * A person's decision: it writes to a file with uncommitted changes, as
 * `confirmRules` does, calls no model (PRV-02) and is recorded as a `resolve`
 * run (REV-07). Refused, with nothing written and no run: an address that is
 * no rule, a rule that is not disputed, text that is not one line, a rule
 * reworded since the person read it, and `regression` for a rule that is one
 * already or about which nothing is recorded.
 */
export async function resolveDispute(project: Project, target: ResolveTarget, options: ActionOptions = {}): Promise<ResolveReport> {
  const { resolution } = target;
  const args = [
    target.address,
    ...(resolution.kind === "regression" ? ["--regression"] : resolution.kind === "dismiss" ? ["--dismiss", resolution.reason] : ["--intended"]),
    ...(resolution.kind === "intended" && resolution.text !== undefined ? ["--text", resolution.text] : []),
    ...(resolution.kind === "intended" && resolution.example !== undefined ? ["--example", resolution.example] : []),
  ];
  const apply = (documents: readonly DocumentChange[]): Promise<WriteSummary> =>
    applyAsRun(project, { documents }, {
      ...options,
      command: "resolve",
      args,
      actor: "person",
      allowDirty: true,
      review: (written, run) => {
        for (const s of written.rules.skipped) run.error(s.message, formatAddress(s.documentId, s.ruleId));
      },
    });
  const report = (summary: WriteSummary, more: Partial<ResolveReport>): ResolveReport => ({
    command: "resolve", ok: false, address: target.address, resolution: resolution.kind, resolved: false, message: null, replacement: null, retired: false, write: summary, ...more,
  });
  const refused = async (message: string, summary?: WriteSummary): Promise<ResolveReport> => report(summary ?? (await apply([])), { message });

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
  if (rule.label !== "disputed") return refused(`the rule is ${rule.label}, not disputed; there is nothing to resolve`);

  const id = rule.id!;
  const name = formatAddress(document.id!, id);
  const parsed = (await loadEvidence(project.projectRoot)).get(document.id!);
  const dispute: Dispute | null = (parsed?.ok ? parsed.file.rules[id]?.dispute : undefined) ?? null;
  const time = (options.now?.() ?? new Date()).toISOString();
  const expectText = target.expectText ?? rule.text;
  let change: DocumentChange;
  let replacement: ResolveReport["replacement"] = null;
  let retired = false;

  if (resolution.kind === "regression") {
    if (!dispute) return refused("nothing is recorded about what contradicts the rule, so it cannot be listed as a known regression; run `speckeeper sync`, or remove {disputed} by hand");
    if (dispute.status === "regression") return refused("the rule is listed as a known regression already");
    if (rule.text !== expectText) return refused(`rule [${id}] was reworded since it was read; left alone`);
    const update: EvidenceUpdate = (current): EvidenceDraft | null => {
      if (current === null || !current.dispute) return current;
      const { digest: _, ...rest } = current;
      return { ...rest, dispute: { ...current.dispute, status: "regression" } };
    };
    change = { path: document.path, evidence: { [id]: update } };
  } else if (resolution.kind === "dismiss") {
    if (!oneLine(resolution.reason)) return refused("the reason must be one line of text");
    const dismissal: Dismissal | null = dispute && {
      reason: resolution.reason.trim(),
      commit: dispute.commit,
      path: dispute.path,
      change_digest: changeDigest(dispute.path, dispute.hunk),
      time,
    };
    // The write path drops the dispute when the marker comes off; what is kept of it is the dismissal.
    const update: EvidenceUpdate = (current): EvidenceDraft | null => {
      if (current === null || dismissal === null) return current;
      const { digest: _, ...rest } = current;
      const others = (current.dismissed ?? []).filter((d) => d.change_digest !== dismissal.change_digest);
      return { ...rest, dismissed: [...others, dismissal] };
    };
    change = { path: document.path, steps: [{ operation: { op: "set-marker", id, label: "confirmed", expectLabel: "disputed" }, evidence: update, expectText }] };
  } else {
    const text = resolution.text ?? dispute?.proposed?.text;
    const example = resolution.example ?? dispute?.proposed?.example;
    if (resolution.example !== undefined && resolution.text === undefined && !dispute?.proposed) return refused("an example needs the rule it is an example of; pass the new text too");
    if (text === undefined) {
      if (!dispute) return refused("nothing is recorded about what contradicts the rule, so there is no proposed text; pass the new text");
      // The behavior was removed on purpose: so is the rule.
      retired = true;
      change = { path: document.path, steps: [{ operation: { op: "retire", id, expectLabel: "disputed" }, expectText }] };
    } else {
      const wording = ItemTextSchema.safeParse(text);
      if (!wording.success) return refused(`the new text ${wording.error.issues[0]?.message ?? "is not valid"}`);
      const sample = example === undefined ? null : ItemTextSchema.safeParse(example);
      if (sample && !sample.success) return refused(`the example ${sample.error.issues[0]?.message ?? "is not valid"}`);
      if (parseLocalId(id).number === null) return refused(`rule [${id}] has no number to count on from; run \`speckeeper check --fix\` first`);
      // Whose words the new rule is: the model's as proposed, or the person's.
      const proposedAsIs = dispute?.proposed?.text === wording.data;
      const evidence: EvidenceDraft | null = dispute
        ? { origin: proposedAsIs ? "sync" : "hand", commit: dispute.commit, time, model: proposedAsIs ? (dispute.model ?? null) : null, sources: dispute.sources, tests: dispute.tests }
        : null;
      const spent = (parsed?.ok ? parsed.file.rejected : []).flatMap((r) => (r.id === null ? [] : [r.id]));
      replacement = { address: formatAddress(document.id!, allocateLocalId(document, parseLocalId(id).prefix, spent)), text: wording.data, example: sample?.data ?? null };
      change = {
        path: document.path,
        steps: [
          {
            operation: { op: "supersede", id, text: wording.data, ...(sample ? { example: sample.data } : {}), expectLabel: "disputed" },
            ...(evidence ? { evidence } : {}),
            expectText,
          },
        ],
      };
    }
  }

  const summary = await apply([change]);
  const message =
    summary.filesSkipped.find((f) => f.path === document.path)?.message ??
    summary.rules.skipped.find((s) => formatAddress(s.documentId, s.ruleId) === name)?.message ??
    (summary.outcome === "declined" ? "the change was not confirmed" : summary.filesWritten.length === 0 ? "nothing was written" : null);
  if (message !== null) return refused(message, summary);
  const moved = summary.rules.superseded.find((s) => s.from === name);
  return report(summary, {
    ok: !writeFailed(summary),
    resolved: true,
    replacement: replacement && { ...replacement, address: moved?.to ?? replacement.address },
    retired,
  });
}
