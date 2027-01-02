/**
 * Planning changes to rules in force, at a person's request: reword one,
 * remove one, and dismiss a removal. What these have in common is that the
 * code does not follow yet, so each leaves work on the list of requirements
 * not implemented yet (PLAN-01 to PLAN-05):
 *
 * - a reworded rule is unimplemented, and keeps the wording it replaced and
 *   the code that wording cited, as how the rule is implemented today;
 * - a removed rule whose cited code is still there is listed as code to
 *   remove, until the quotes are gone or the person dismisses it.
 *
 * Shaped like the other requirement actions: each writes through the run
 * lifecycle, leaves a run record and reports a refusal instead of throwing.
 * These are a person's own acts: no agent tool calls them (MCP-04, TRUST-02).
 */
import { formatAddress, loadSpecSet, parseLocalId, parseRuleReference, tagsFor } from "../documents/index.ts";
import type { SpecItem } from "../documents/index.ts";
import { loadEvidence } from "../evidence/index.ts";
import type { Entry, RemovedRule, SourceReference } from "../evidence/index.ts";
import { headCommit, openRepository } from "../git/index.ts";
import { normalizeRuleText } from "../pipeline/match.ts";
import type { Project } from "../project/index.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { ChangeStep, DocumentChange, EvidenceUpdate, WriteSummary } from "../write/index.ts";
import { failure, locate } from "./actions.ts";
import type { RequirementActionOptions } from "./actions.ts";
import { readWorkingTree } from "./load.ts";
import { RemoveRequirementSchema, RewordRequirementSchema, describeInput } from "./schema.ts";
import type { RemoveRequirementInput, RewordRequirementInput } from "./schema.ts";
import { checkCode } from "./status.ts";

const isArchived = (rule: SpecItem): boolean => rule.section === "history" || rule.label === "superseded" || rule.label === "retired";

function writeOptionsFor(options: RequirementActionOptions, command: string, args: readonly string[]) {
  return {
    dryRun: options.dryRun,
    yes: options.yes,
    confirm: options.confirm,
    lock: options.lock,
    now: options.now,
    observe: options.observe,
    command,
    args,
    actor: "person" as const,
    allowDirty: options.allowDirty ?? true,
    ...(options.ownWritesAreClean ? { ownWritesAreClean: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// Reword
// ---------------------------------------------------------------------------

export interface RewordReport {
  readonly command: "reword";
  readonly ok: boolean;
  /** The rule that was named. After the change it is in History, superseded. */
  readonly address: string;
  /** A sentence naming the address, when it is not the one given (ADDR-02); null when it is. */
  readonly taken: string | null;
  /** The rule that holds the new wording; null when nothing was written. For a dry run, null. */
  readonly replacement: { readonly address: string; readonly text: string } | null;
  /** The wording that was replaced and the code it cited, kept with the new rule. `code` is empty when the old wording cited none. */
  readonly replaced: { readonly address: string; readonly text: string; readonly code: readonly SourceReference[] } | null;
  /** Always unimplemented: no code is cited for the new wording yet. */
  readonly status: "unimplemented";
  readonly message: string | null;
  readonly write: WriteSummary;
}

/**
 * Rewords a rule in force. The new wording takes the rule's place as a
 * confirmed rule under the next ID, citing nothing, and the old rule moves
 * to History as superseded with its examples (DOC-03). The new rule's
 * evidence keeps the old wording and the code and tests it cited, under
 * `replaces`: that is how the rule is implemented today, and what whoever
 * builds the change has to look at.
 *
 * An observed rule can be reworded as well: asking for other behavior is a
 * decision, so the replacement is confirmed. A disputed rule is refused: a
 * person settles the dispute first. Also refused: an archived rule, and
 * wording the rule already has.
 */
export async function rewordRequirement(project: Project, input: RewordRequirementInput, options: RequirementActionOptions = {}): Promise<RewordReport> {
  const acting = options.acting ?? { via: "cli", tool: "reword" };
  const address = typeof input.address === "string" ? input.address : "";
  const report = (summary: WriteSummary, more: Partial<RewordReport>): RewordReport => ({ command: "reword", ok: false, address, taken: null, replacement: null, replaced: null, status: "unimplemented", message: null, write: summary, ...more });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = RewordRequirementSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeInput(parsed.error) });
  const { text, examples = [], note } = parsed.data;

  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const found = locate(set, parsed.data.address);
  if ("problem" in found) return report(await nothing(), { message: found.problem });
  const { document, rule, taken } = found;
  const answer = (summary: WriteSummary, more: Partial<RewordReport>): RewordReport => report(summary, { address: found.address, taken, ...more });
  const id = rule.id!;
  if (isArchived(rule)) return answer(await nothing(), { message: "the rule is archived: it is no longer in force" });
  if (rule.label === "disputed") return answer(await nothing(), { message: `the rule is disputed: settle that first with \`speckeeper resolve ${found.address}\`` });
  if (normalizeRuleText(rule.text) === normalizeRuleText(text)) return answer(await nothing(), { message: "the rule already reads so; nothing was changed" });
  if (parseLocalId(id).number === null) return answer(await nothing(), { message: `rule [${id}] has no number to count on from; run \`speckeeper check --fix\` first` });

  const time = (options.now?.() ?? new Date()).toISOString();
  const commit = await headCommit(await openRepository(project.projectRoot));
  const entered: Entry = { via: acting.via, tool: acting.tool, time, ...(acting.client === undefined ? {} : { client: acting.client }), ...(note === undefined ? {} : { note }) };
  // The evidence that counts: a rule already reworded by hand has its citations set aside (PLAN-02).
  // The replacement cites nothing. What the old wording cited goes with it as what it replaces; a rule reworded twice
  // before anything was built still replaces the wording the code was written for.
  const update: EvidenceUpdate = (_current, _rule, superseded) => {
    const old = superseded?.entry ?? null;
    // Built means cited, or marked implemented without a citation (MARK-03): either way the old wording is what there is.
    const built = old !== null && (old.sources.length > 0 || old.implemented !== undefined);
    const replaces = old === null ? undefined : built ? { id: superseded!.id, text: superseded!.text, sources: old.sources, tests: old.tests, time } : old.replaces;
    return { origin: "hand", commit, time, model: null, sources: [], tests: [], entered, ...(replaces === undefined ? {} : { replaces }) };
  };
  const steps: ChangeStep[] = [
    // Superseding is for a decision: an observed rule becomes one by being reworded on request.
    ...(rule.label === "observed" ? [{ operation: { op: "set-marker" as const, id, label: "confirmed" as const, expectLabel: "observed" as const }, expectText: rule.text }] : []),
    { operation: { op: "supersede", id, text, ...(examples.length > 0 ? { examples } : {}), expectLabel: "confirmed" }, evidence: update, expectText: rule.text },
  ];
  const args = [found.address, "--text", text, ...examples.flatMap((e) => ["--example", e]), ...(note === undefined ? [] : ["--note", note])];
  const summary = await applyAsRun(project, { documents: [{ path: document.path, steps }] }, writeOptionsFor(options, acting.tool, args));

  const name = formatAddress(document.id!, id);
  const moved = summary.rules.superseded.find((s) => s.from === name);
  const message = failure(summary, [document.path], name) ?? (moved === undefined && summary.outcome !== "dry-run" ? "nothing was written" : null);
  if (message !== null) return answer(summary, { message });
  const file = evidence.get(document.id!);
  const old = file?.ok ? (file.file.rules[id] ?? null) : null;
  const code = old === null ? [] : old.sources.length > 0 ? old.sources : (old.replaces?.sources ?? []);
  return answer(summary, {
    ok: !writeFailed(summary),
    replacement: moved === undefined ? null : { address: moved.to, text },
    replaced: { address: name, text: old !== null && old.sources.length === 0 && old.replaces?.text ? old.replaces.text : rule.text, code },
  });
}

// ---------------------------------------------------------------------------
// Remove, and dismiss a removal
// ---------------------------------------------------------------------------

export interface RemoveReport {
  readonly command: "remove";
  readonly ok: boolean;
  readonly address: string;
  /** A sentence naming the address, when it is not the one given (ADDR-02); null when it is. */
  readonly taken: string | null;
  /**
   * - `removed`: the rule moved to History as retired (for a dry run, would).
   * - `dismissed`: it is no longer listed as code to remove.
   * - `refused`: nothing was written; `message` says why.
   */
  readonly outcome: "removed" | "dismissed" | "refused";
  /** The cited code that is still there, so the rule is now listed as code to remove. Empty when it cited none, or none is left. */
  readonly codeToRemove: readonly SourceReference[];
  readonly message: string | null;
  readonly write: WriteSummary;
}

/**
 * Removes a rule in force: it moves to History as retired, with its examples
 * (DOC-03). When code it cited still holds its quotes, the removal is
 * recorded with those citations, and the work list shows it as code to
 * remove until the quotes are gone or `dismissRemoval` takes it off.
 *
 * A rule that was reworded and not built since cites nothing itself; the
 * code of the wording it replaced is then what is left to remove.
 * Refused: an archived rule, and a disputed one (settle the dispute first).
 */
export async function removeRequirement(project: Project, input: RemoveRequirementInput, options: RequirementActionOptions = {}): Promise<RemoveReport> {
  const acting = options.acting ?? { via: "cli", tool: "remove" };
  const address = typeof input.address === "string" ? input.address : "";
  const report = (summary: WriteSummary, more: Partial<RemoveReport>): RemoveReport => ({ command: "remove", ok: false, address, taken: null, outcome: "refused", codeToRemove: [], message: null, write: summary, ...more });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = RemoveRequirementSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeInput(parsed.error) });
  const { note } = parsed.data;

  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const found = locate(set, parsed.data.address);
  if ("problem" in found) return report(await nothing(), { message: found.problem });
  const { document, rule, taken } = found;
  const answer = (summary: WriteSummary, more: Partial<RemoveReport>): RemoveReport => report(summary, { address: found.address, taken, ...more });
  const id = rule.id!;
  if (isArchived(rule)) return answer(await nothing(), { message: "the rule is archived already: it is no longer in force" });
  if (rule.label === "disputed") return answer(await nothing(), { message: `the rule is disputed: settle that first with \`speckeeper resolve ${found.address}\`` });

  const file = evidence.get(document.id!);
  if (file && !file.ok) return answer(await nothing(), { message: `the evidence of ${document.id} cannot be read: ${file.message}; run \`speckeeper check\`` });
  const entry = file?.ok ? (file.file.rules[id] ?? null) : null;
  const cited = entry === null ? null : entry.sources.length > 0 ? entry : (entry.replaces ?? null);
  const readSource = await readWorkingTree(project, (cited?.sources ?? []).map((s) => s.path));
  const left = (cited?.sources ?? []).filter((s) => stillThere(checkCode(s, readSource).state));
  const time = (options.now?.() ?? new Date()).toISOString();
  const tags = tagsFor(document, id);
  const removed: RemovedRule[] =
    cited === null || left.length === 0
      ? []
      : [{ id, text: rule.text, sources: cited.sources, tests: cited.tests, ...(Object.keys(tags).length > 0 ? { tags: Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, [...v]])) } : {}), time, via: acting.via, tool: acting.tool, ...(acting.client === undefined ? {} : { client: acting.client }), ...(note === undefined ? {} : { note }) }];

  const change: DocumentChange = { path: document.path, steps: [{ operation: { op: "retire", id }, expectText: rule.text }], ...(removed.length > 0 ? { removed } : {}) };
  const args = [found.address, ...(note === undefined ? [] : ["--note", note])];
  const summary = await applyAsRun(project, { documents: [change] }, writeOptionsFor(options, acting.tool, args));
  const name = formatAddress(document.id!, id);
  const message = failure(summary, [document.path], name) ?? (!summary.rules.retired.includes(name) && summary.outcome !== "dry-run" ? "nothing was written" : null);
  if (message !== null) return answer(summary, { message });
  return answer(summary, { ok: !writeFailed(summary), outcome: "removed", codeToRemove: left });
}

/** A citation that still points at code: found where it was cited, or a few lines on. */
export const stillThere = (state: string): boolean => state === "found" || state === "moved";

/**
 * Takes a removed rule off the list of code to remove: the person decided
 * the code stays, or serves something else. Only the evidence file changes.
 */
export async function dismissRemoval(project: Project, input: RemoveRequirementInput, options: RequirementActionOptions = {}): Promise<RemoveReport> {
  const acting = options.acting ?? { via: "cli", tool: "remove" };
  const address = typeof input.address === "string" ? input.address : "";
  const report = (summary: WriteSummary, more: Partial<RemoveReport>): RemoveReport => ({ command: "remove", ok: false, address, taken: null, outcome: "refused", codeToRemove: [], message: null, write: summary, ...more });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = RemoveRequirementSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeInput(parsed.error) });
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const { documentId, localId } = parseRuleReference(parsed.data.address)!;
  const listedIn = (id: string): boolean => {
    const file = evidence.get(id);
    return file?.ok === true && (file.file.removed ?? []).some((r) => r.id === localId);
  };
  // No rule in force any more: what names it is the list of code to remove, by the same rules as `resolveRule` (ADDR-01 to ADDR-03).
  const elsewhere = documentId !== null && listedIn(documentId) ? [] : [...set.byId.keys()].filter(listedIn);
  if (elsewhere.length > 1) return report(await nothing(), { message: `several rules listed as code to remove have the ID ${localId}: name one of ${elsewhere.map((id) => formatAddress(id, localId)).join(", ")}` });
  const at = elsewhere[0] ?? documentId;
  if (at === null) return report(await nothing(), { message: `${localId} is not listed as code to remove` });
  const name = formatAddress(at, localId);
  const taken = elsewhere.length === 0 ? null : `${documentId === null ? `${localId} was given without its document` : `${parsed.data.address} is not listed as code to remove`}: ${name}, the only one listed with that ID, was taken`;
  const answer = (summary: WriteSummary, more: Partial<RemoveReport>): RemoveReport => report(summary, { address: name, taken, ...more });
  const holders = set.byId.get(at) ?? [];
  if (holders.length !== 1) return answer(await nothing(), { message: holders.length === 0 ? `no document has the ID ${at}` : `several files use the document ID ${at}; run \`speckeeper check\`` });
  if (!listedIn(at)) return answer(await nothing(), { message: `${name} is not listed as code to remove` });
  const args = [name, "--dismiss", ...(parsed.data.note === undefined ? [] : ["--note", parsed.data.note])];
  const summary = await applyAsRun(project, { documents: [{ path: holders[0]!.path, dismissRemoved: [localId] }] }, { ...writeOptionsFor(options, acting.tool, args), allowDirty: true });
  const message = failure(summary, [holders[0]!.path, ...summary.filesSkipped.map((f) => f.path)], null);
  if (message !== null) return answer(summary, { message });
  return answer(summary, { ok: !writeFailed(summary), outcome: "dismissed" });
}
