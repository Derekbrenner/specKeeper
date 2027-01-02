/**
 * Marking rules implemented without citing code, and taking such marks back
 * (MARK-01 to MARK-03): one rule, a whole document or everything a filter
 * keeps, in one run. It is a statement on someone's word: no file is read
 * and nothing is compared with the code, so a rule marked this way never
 * goes stale. The mark is the `implemented` record of an entry that cites
 * no source; citing code later replaces it, and rewording the rule sets it
 * aside like a citation.
 *
 * Only what is safe in bulk is touched. Marking skips a rule that already
 * cites code and a disputed rule. Unmarking skips a rule that cites code:
 * a citation is taken back one rule at a time, with `implement --clear`.
 */
import { formatAddress, loadSpecSet, parseAddress, parseRuleReference, resolveRule } from "../documents/index.ts";
import { digestText, isMarkedUncited, loadEvidence } from "../evidence/index.ts";
import type { Implementation, RuleEvidence } from "../evidence/index.ts";
import { headCommit, openRepository } from "../git/index.ts";
import type { Project } from "../project/index.ts";
import { addressedRules } from "../review/model.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { DocumentChange, EvidenceDraft, EvidenceUpdate, WriteSummary } from "../write/index.ts";
import type { RequirementActionOptions } from "./actions.ts";
import { buildRequirements } from "./model.ts";
import type { RequirementsFilter } from "./model.ts";
import { MarkUncitedSchema, describeInput } from "./schema.ts";
import type { MarkUncitedInput } from "./schema.ts";
import { evidenceInForce } from "./status.ts";

export interface MarkUncitedReport {
  readonly command: "implement";
  readonly ok: boolean;
  /** `marked`: implemented, no code cited. `unmarked`: not implemented again. `refused`: nothing was written. */
  readonly outcome: "marked" | "unmarked" | "refused";
  /** The rules whose mark was set or taken back (for a dry run, would be). */
  readonly changed: readonly string[];
  /** One sentence for each rule whose address is not the one given (ADDR-02). */
  readonly taken: readonly string[];
  /** Rules that were named or matched and left as they are, and why. */
  readonly skipped: readonly { readonly address: string; readonly reason: string }[];
  readonly message: string | null;
  readonly write: WriteSummary;
}

/**
 * Marks the rules named, or all, that pass `filter`. The filter is the one
 * `speckeeper requirements` takes; a status in it is the status on record,
 * since no cited file is read here.
 */
export async function markUncited(project: Project, input: MarkUncitedInput, filter: RequirementsFilter = {}, options: RequirementActionOptions = {}): Promise<MarkUncitedReport> {
  const acting = options.acting ?? { via: "cli", tool: "implement" };
  const taken: string[] = [];
  const report = (summary: WriteSummary, more: Partial<MarkUncitedReport>): MarkUncitedReport => ({ command: "implement", ok: false, outcome: "refused", changed: [], skipped: [], message: null, write: summary, ...more, taken });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = MarkUncitedSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeInput(parsed.error) });
  const { implemented, targets = [], note } = parsed.data;

  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  // No cited file is read: who is selected depends on the record alone.
  const model = buildRequirements({ projectId: project.id, exclude: project.exclude, tagDimensions: project.tagDimensions, set, evidence, readSource: null, filter });
  const named: { documentId: string; localId: string | null }[] = [];
  for (const target of targets) {
    if (parseRuleReference(target) === null) {
      named.push(parseAddress(target)!);
      continue;
    }
    const found = resolveRule(set, target);
    if (!found.ok) return report(await nothing(), { message: found.candidates.length > 0 ? found.message : `no rule in force has the address ${target}` });
    if (found.taken !== null) taken.push(found.taken);
    named.push({ documentId: found.document.id!, localId: found.rule.id! });
  }
  const unknown = named.find((t) => !model.requirements.some((r) => r.documentId === t.documentId && (t.localId === null || r.ruleId === t.localId)) && !addressedRules(set, evidence).some((r) => r.documentId === t.documentId && (t.localId === null || r.ruleId === t.localId)));
  if (unknown) return report(await nothing(), { message: unknown.localId === null ? `no document with rules in force has the ID ${unknown.documentId}` : `no rule in force has the address ${formatAddress(unknown.documentId, unknown.localId)}` });
  const selected = model.requirements.filter((r) => named.length === 0 || named.some((t) => r.documentId === t.documentId && (t.localId === null || r.ruleId === t.localId)));
  if (selected.length === 0) return report(await nothing(), { message: "no rule matches, so nothing was marked" });

  const time = (options.now?.() ?? new Date()).toISOString();
  const head = await headCommit(await openRepository(project.projectRoot));
  const mark: Implementation = { commit: null, by: acting.via === "agent" ? "agent" : "person", tool: acting.tool, time, ...(acting.client === undefined ? {} : { client: acting.client }), ...(note === undefined ? {} : { note }) };
  const rules = new Map(addressedRules(set, evidence).map((r) => [formatAddress(r.documentId, r.ruleId), r]));
  const changes = new Map<string, Record<string, EvidenceUpdate>>();
  const changed: string[] = [];
  const skipped: { address: string; reason: string }[] = [];
  for (const r of selected) {
    const item = rules.get(r.address)!;
    const entry = evidenceInForce(item.rule, item.entry);
    const cites = (entry?.sources.length ?? 0) > 0;
    let update: EvidenceUpdate;
    if (implemented) {
      if (r.label === "disputed") skipped.push({ address: r.address, reason: "disputed: the code contradicts it; settle that with `speckeeper resolve` first" });
      else if (cites) skipped.push({ address: r.address, reason: "it cites code already" });
      else if (isMarkedUncited(entry)) skipped.push({ address: r.address, reason: "marked implemented already" });
      else {
        // The words as they are now are what is marked; what they replaced stays as history.
        update = (current, rule): EvidenceDraft => {
          const base: EvidenceDraft = current ?? { origin: "hand", commit: head, time, model: null, sources: [], tests: [] };
          const { digest: _, ...rest } = base as RuleEvidence;
          return { ...rest, ...(current !== null && current.digest !== digestText(rule.text) ? { origin: "hand" as const, model: null } : {}), digest: digestText(rule.text), sources: [], implemented: mark };
        };
        changes.set(item.document.path, { ...changes.get(item.document.path), [r.ruleId]: update });
        changed.push(r.address);
      }
    } else if (cites) skipped.push({ address: r.address, reason: `it cites code; take a citation back with \`speckeeper implement ${r.address} --clear\`` });
    else if (!isMarkedUncited(entry)) skipped.push({ address: r.address, reason: "not marked implemented" });
    else {
      update = (current) => {
        if (current === null) return null;
        const { implemented: _, digest: __, ...rest } = current;
        return { ...rest, digest: current.digest };
      };
      changes.set(item.document.path, { ...changes.get(item.document.path), [r.ruleId]: update });
      changed.push(r.address);
    }
  }
  if (changed.length === 0) return report(await nothing(), { skipped, message: `nothing to ${implemented ? "mark" : "unmark"}: ${skipped.length === 1 ? `${skipped[0]!.address}: ${skipped[0]!.reason}` : `all ${skipped.length} rules were left as they are; see skipped`}` });

  const documents: DocumentChange[] = [...changes].map(([path, evidenceChanges]) => ({ path, evidence: evidenceChanges }));
  const args = [...targets, ...(parsed.data.all ? ["--all"] : []), implemented ? "--mark" : "--unmark", ...(note === undefined ? [] : ["--note", note])];
  const summary = await applyAsRun(project, { documents }, { dryRun: options.dryRun, yes: options.yes, confirm: options.confirm, lock: options.lock, now: options.now, observe: options.observe, command: acting.tool, args, actor: "person", allowDirty: true });
  const failed = summary.filesSkipped.map((f) => `${f.path}: ${f.message}`);
  const declined = summary.outcome === "declined" ? "the change was not confirmed: this folder is not in a Git repository, so it needs --yes" : null;
  if (failed.length > 0 || declined !== null) return report(summary, { skipped, message: declined ?? failed.join("; ") });
  return report(summary, { ok: !writeFailed(summary), outcome: implemented ? "marked" : "unmarked", changed, skipped });
}
