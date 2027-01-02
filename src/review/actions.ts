import { examplesFor, formatAddress, loadSpecSet, parseAddress, parseRuleReference, resolveAddress, resolveRule } from "../documents/index.ts";
import type { SpecDocument, SpecItem, SpecSet } from "../documents/index.ts";
import { digestText, loadEvidence, readCitedLines, supplant } from "../evidence/index.ts";
import type { RejectedRule } from "../evidence/index.ts";
import type { Project } from "../project/index.ts";
import { applyAsRun } from "../runs/index.ts";
import type { RecordedWrite } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { ChangeStep, DocumentChange, EvidenceUpdate, WriteOptions, WriteRequest, WriteSummary } from "../write/index.ts";

/**
 * A person's decisions on observed rules, for the CLI and the workspace alike.
 *
 * Both write to files with uncommitted changes. The person has just named the
 * rule, the edit touches that rule's lines and nothing else, and specs a run
 * has only just written are uncommitted by nature. The skip of APP-04 protects
 * people from runs, not from themselves.
 *
 * Each one that reaches the files is recorded as a run (REV-07). One refused
 * before that, such as confirming a rule that is confirmed, is not.
 */
export type ActionOptions = Pick<WriteOptions, "dryRun" | "yes" | "confirm" | "lock" | "now" | "observe">;

/** A rule to act on, and optionally the text the person saw: the action is refused when it no longer reads that. */
export interface ActionTarget {
  readonly address: string;
  readonly expectText?: string;
}

export type ConfirmOutcome = "confirmed" | "already-confirmed" | "refused";

export interface ConfirmReport {
  readonly command: "confirm";
  /** One sentence for each rule whose address is not the one given (ADDR-02). */
  readonly taken: readonly string[];
  /** False when any rule was refused or a file could not be written. */
  readonly ok: boolean;
  /** One per rule, in the order given. For a dry run, what would happen. */
  readonly results: readonly { readonly address: string; readonly outcome: ConfirmOutcome; readonly message: string | null }[];
  readonly write: WriteSummary;
}

export interface RejectReport {
  readonly command: "reject";
  readonly ok: boolean;
  /** The rule that was taken. */
  readonly address: string;
  /** A sentence naming the address, when it is not the one given (ADDR-02); null when it is. */
  readonly taken: string | null;
  /** For a dry run, whether it would be. */
  readonly rejected: boolean;
  /** Why it was refused; null when it was not. */
  readonly message: string | null;
  /** What was taken out; null when nothing was. */
  readonly removed: { readonly text: string; readonly examples: readonly string[] } | null;
  /** Cited sources that could not be read, so a change to them will not reopen the question. */
  readonly unreadSources: readonly string[];
  readonly write: WriteSummary;
}

/** An empty request takes no lock and leaves no trace, not even a run record. */
function write(project: Project, request: WriteRequest, options: ActionOptions, run: Pick<RecordedWrite, "command" | "args" | "review">): Promise<WriteSummary> {
  return applyAsRun(project, request, { ...options, ...run, actor: "person", allowDirty: true });
}

/** What was named: one rule, by the address taken for it (ADDR-01 to ADDR-03), or a whole document. */
function find(set: SpecSet, given: string): { document: SpecDocument; rule: SpecItem | null; address: string; taken: string | null } | { problem: string } {
  if (parseRuleReference(given) !== null) {
    const found = resolveRule(set, given);
    return found.ok ? found : { problem: found.message };
  }
  const address = parseAddress(given);
  if (!address) return { problem: `"${given}" is not an address; write it as combat.weapons#LASER-01` };
  const found = resolveAddress(set, address);
  if (found.ok) return { ...found, address: given, taken: null };
  return { problem: found.reason === "unknown-document" ? `no document has the ID ${given}` : `several files use the document ID ${given}; run \`speckeeper check\`` };
}

const isArchived = (rule: SpecItem): boolean => rule.section === "history" || rule.label === "superseded" || rule.label === "retired";

/** What became of one rule, once the write is done. */
function failure(summary: WriteSummary, path: string, address: string): string | null {
  const file = summary.filesSkipped.find((f) => f.path === path);
  if (file) return file.message;
  const rule = summary.rules.skipped.find((s) => formatAddress(s.documentId, s.ruleId) === address);
  if (rule) return rule.message;
  return summary.outcome === "declined" ? "the change was not confirmed" : null;
}

/**
 * Confirms rules: each address is a rule, or a document for all its observed
 * rules (NEW-08). One write per document. Rules that cannot be confirmed are
 * refused one by one and the others go ahead.
 */
export async function confirmRules(project: Project, targets: readonly ActionTarget[], options: ActionOptions = {}): Promise<ConfirmReport> {
  const set = await loadSpecSet(project);
  const results: { address: string; outcome: ConfirmOutcome; message: string | null }[] = [];
  const planned = new Map<string, { path: string; at: number }>();
  const steps = new Map<string, ChangeStep[]>();
  const time = (options.now?.() ?? new Date()).toISOString();
  const seen = new Set<string>();
  const taken: string[] = [];

  for (const target of targets) {
    const found = find(set, target.address);
    if ("problem" in found) {
      results.push({ address: target.address, outcome: "refused", message: found.problem });
      continue;
    }
    const { document } = found;
    if (found.taken !== null) taken.push(found.taken);
    const rules = found.rule ? [found.rule] : document.rules.filter((r) => r.label === "observed" && r.id !== null);
    for (const rule of rules) {
      const name = formatAddress(document.id!, rule.id!);
      if (seen.has(name)) continue;
      seen.add(name);
      const refuse = (message: string): void => void results.push({ address: name, outcome: "refused", message });
      if (isArchived(rule)) refuse("the rule is archived");
      else if (rule.label === "confirmed") results.push({ address: name, outcome: "already-confirmed", message: "the rule is confirmed already" });
      else if (rule.label === "disputed") refuse(`the rule is disputed; settle it with \`speckeeper resolve ${name}\``);
      else if (document.status === "accepted" && examplesFor(document, rule).length === 0) {
        refuse("the document is accepted, so a confirmed rule needs an example; add one first");
      } else {
        planned.set(name, { path: document.path, at: results.length });
        results.push({ address: name, outcome: "confirmed", message: null });
        const step: ChangeStep = {
          operation: { op: "set-marker", id: rule.id!, label: "confirmed", expectLabel: "observed" },
          evidence: confirmedEvidence(time),
          expectText: target.expectText ?? rule.text,
        };
        steps.set(document.path, [...(steps.get(document.path) ?? []), step]);
      }
    }
  }

  const documents = [...steps].map(([path, s]): DocumentChange => ({ path, steps: s }));
  const summary = await write(project, { documents }, options, {
    command: "confirm",
    args: targets.map((t) => t.address),
    review: (written, run) => {
      for (const r of results) if (r.outcome === "refused") run.error(r.message!, r.address);
      for (const s of written.rules.skipped) run.error(s.message, formatAddress(s.documentId, s.ruleId));
    },
  });
  for (const [address, { path, at }] of planned) {
    const message = failure(summary, path, address);
    if (message !== null) results[at] = { address, outcome: "refused", message };
  }
  return { command: "confirm", taken, ok: !writeFailed(summary) && results.every((r) => r.outcome !== "refused"), results, write: summary };
}

/**
 * The Markdown says that the rule is a decision now. Its evidence keeps
 * saying where the wording and the behavior came from, as it does when the
 * marker is deleted by hand (NEW-08). Two things change: the hint to confirm
 * it has been answered, and wording a person changed is of hand origin (DOC-08).
 */
export function confirmedEvidence(time: string): EvidenceUpdate {
  return (current, rule) => {
    if (current === null) return null;
    const { confirm_hint: _, ...rest } = current;
    const digest = digestText(rule.text);
    if (digest === current.digest) return rest;
    // Reworded by hand since it was recorded, and now a decision: the cited lines were read for the wording before,
    // so they are kept as what the rule replaced and it is not implemented until the new wording is cited (PLAN-02).
    return supplant({ ...rest, origin: "hand" as const, model: null, time, digest }, { id: rule.id!, text: null, time });
  };
}

/**
 * Rejects an observed rule: it and its examples leave the document, and the
 * evidence file remembers its ID, its text and the lines it cited, so that no
 * run proposes it again while those are unchanged (NEW-10, DOC-11).
 */
export async function rejectRule(
  project: Project,
  target: ActionTarget & { readonly reason?: string | undefined },
  options: ActionOptions = {},
): Promise<RejectReport> {
  const set = await loadSpecSet(project);
  const found = find(set, target.address);
  const { address, taken } = "problem" in found ? { address: target.address, taken: null } : found;
  const refused = async (message: string, summary?: WriteSummary): Promise<RejectReport> => ({
    command: "reject",
    ok: false,
    address,
    taken,
    rejected: false,
    message,
    removed: null,
    unreadSources: [],
    write: summary ?? (await write(project, { documents: [] }, options, { command: "reject" })),
  });
  if ("problem" in found) return refused(found.problem);
  const { document, rule } = found;
  if (!rule) return refused("name one rule, such as combat.weapons#LASER-01; a whole document is not rejected at once");
  if (isArchived(rule)) return refused("the rule is archived already");
  if (rule.label === "disputed") return refused(`the rule is a human decision the code contradicts; settle it with \`speckeeper resolve ${address}\``);
  if (rule.label !== "observed") {
    return refused("the rule is confirmed: a person decided on it, and reject only removes observed rules. To drop the decision, edit the document yourself");
  }

  const parsed = (await loadEvidence(project.projectRoot)).get(document.id!);
  const entry = parsed?.ok ? parsed.file.rules[rule.id!] : undefined;
  const cited = entry?.sources ?? [];
  const lines = await readCitedLines(project, cited.map((s) => ({ ...s, commit: entry!.commit })));
  const record = {
    id: rule.id!,
    sources: cited.flatMap((s, i) => (lines[i] ? [{ path: s.path, lines: s.lines, digest: digestText(lines[i].text) }] : [])),
    ...(target.reason === undefined ? {} : { reason: target.reason }),
    time: (options.now?.() ?? new Date()).toISOString(),
  };
  // A reworded rule is rejected in the tool's words too: those are the ones a rerun would propose.
  const digests = new Set([digestText(rule.text), ...(entry ? [entry.digest] : [])]);
  const reject = [...digests].map((digest): RejectedRule => ({ ...record, digest }));

  const operation = { op: "remove" as const, id: rule.id!, expectLabel: "observed" as const };
  const change: DocumentChange = { path: document.path, steps: [{ operation, expectText: target.expectText ?? rule.text }], reject };
  const summary = await write(project, { documents: [change] }, options, {
    command: "reject",
    args: [address, ...(target.reason === undefined ? [] : ["--reason", target.reason])],
    review: (written, run) => {
      for (const s of written.rules.skipped) run.error(s.message, address);
    },
  });
  const message = failure(summary, document.path, address);
  if (message !== null) return refused(message, summary);
  return {
    command: "reject",
    ok: !writeFailed(summary),
    address,
    taken,
    rejected: true,
    message: null,
    removed: { text: rule.text, examples: examplesFor(document, rule).map((e) => e.text) },
    unreadSources: cited.filter((_, i) => !lines[i]).map((s) => `${s.path}:${s.lines[0]}-${s.lines[1]}`),
    write: summary,
  };
}
