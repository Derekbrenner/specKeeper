/**
 * Adopt: the reconcile step after spec files were edited directly, by a
 * person or by an agent with its ordinary file tools. Markdown is the right
 * place to write prose and to word rules; what a file edit cannot carry is
 * the evidence beside it. `adopt` brings the two together, as one run:
 *
 * - validates, and names the documents it cannot touch because of errors;
 * - reports what changed outside a run: documents that are new, edited or
 *   gone, and rules that are new, reworded, moved or gone, by comparing the
 *   files with the evidence, with what SpecKeeper last wrote and with Git;
 * - gives rules written with a bare tag (`[SPEED]`) their IDs;
 * - carries the evidence of a rule that moved to another document or got
 *   another ID, when exactly one rule has the text the evidence was recorded
 *   for;
 * - records new and reworded rules as entered by whoever ran it, so that
 *   they show as an agent's when an agent did. A decision that has no
 *   evidence and stands as it did in Git, or as the tool last saw it, is
 *   nobody's new rule: a person wrote it before, and it is left alone;
 * - lists every rule whose label was changed in the file. Deleting
 *   `{observed}` confirms a rule (NEW-08), and only a person does that
 *   (TRUST-02, MCP-04): when an agent calls, an edit that makes a rule
 *   confirmed or takes `{disputed}` off one is refused, and with it the
 *   whole call, so that nothing is written and the files stay as they are.
 *   When a person runs it, the change is adopted as that person's;
 * - drops the evidence of rules that are gone;
 * - puts on the work list what the edit asks to be built or taken out
 *   (PLAN-02, PLAN-03): a confirmed rule that was reworded cites nothing any
 *   more and keeps the citations of its old wording as what it replaced, and
 *   a decision that was deleted while its cited code is still there is
 *   recorded as code to remove. An observed rule that is reworded and left
 *   observed keeps its citations: it still says what the code does.
 *
 * It never guesses: evidence that could belong to several rules, or to a
 * rule whose text also changed, stays where it is and is listed with the
 * candidates, to be settled by calling again with `carry`.
 */
import { z } from "zod";
import { activeRules, formatAddress, isBarePrefix, loadSpecSet, parseAddress, parseDocument, staleTagIds, tagsFor } from "../documents/index.ts";
import type { SpecDocument, SpecItem, SpecSet } from "../documents/index.ts";
import { digestText, loadEvidence, ruleProvenance, supplant } from "../evidence/index.ts";
import type { Entry, EvidenceMap, RemovedRule, RuleEvidence } from "../evidence/index.ts";
import { UNKNOWN_REVISION, fileStates, headCommit, openRepository, readBlobs } from "../git/index.ts";
import type { Project } from "../project/index.ts";
import { AddressSchema, checkCode, readWorkingTree, repairBeside } from "../requirements/index.ts";
import type { CarriedRepairs } from "../requirements/index.ts";
import { withRun } from "../runs/index.ts";
import { noteOwnWrites, ownRules, ownWrites, sameAsOwn } from "../write/own.ts";
import type { OwnRule } from "../write/own.ts";
import type { DocumentChange, EvidenceDraft, EvidenceUpdate, WriteSummary } from "../write/index.ts";
import { actingOf, describeIssues } from "./common.ts";
import type { AuthoringOptions } from "./common.ts";

export const AdoptSchema = z.strictObject({
  /** Decisions on what `adopt` listed as unreconciled: whose evidence goes to which rule. */
  carry: z.array(z.strictObject({ from: AddressSchema, to: AddressSchema })).max(200).optional(),
});
export type AdoptInput = z.input<typeof AdoptSchema>;

export interface Unreconciled {
  /** The address the evidence is recorded under, where no rule is any more. */
  readonly evidence: string;
  readonly reason: string;
  /** Rules it may belong to. Call again with carry: [{from: evidence, to: one of these}], or leave it: it is then kept. */
  readonly candidates: readonly string[];
}

/** A rule whose label is another than it was in Git and than the tool last saw: somebody changed the marker in the file. */
export interface LabelChange {
  /** Where the rule is now. A rule not numbered yet is named by its bare tag. */
  readonly address: string;
  readonly from: string;
  readonly to: string;
}

/** With the citations repaired once the edits were adopted (CITE-03). */
export interface AdoptReport extends CarriedRepairs {
  /** False when a document has errors, a file could not be written, or something is left unreconciled. */
  readonly ok: boolean;
  /** True when nothing had changed outside a run: nothing was written and no run recorded. */
  readonly clean: boolean;
  readonly documents: { readonly new: readonly string[]; readonly edited: readonly string[]; readonly removed: readonly string[] };
  readonly rules: {
    readonly new: readonly string[];
    readonly allocated: readonly { readonly from: string; readonly to: string }[];
    readonly moved: readonly { readonly from: string; readonly to: string }[];
    readonly reworded: readonly string[];
    readonly removed: readonly string[];
    /** Every rule whose label was changed in the file. Adopted when a person ran it: a rule made confirmed is then that person's decision. */
    readonly relabeled: readonly LabelChange[];
  };
  /**
   * Label changes an agent may not make: a rule made confirmed, or a dispute settled. Not empty only when an agent
   * called; nothing at all was adopted then, and every file is as it was.
   */
  readonly refused: readonly LabelChange[];
  readonly unreconciled: readonly Unreconciled[];
  /** Errors `check` reports; their documents were left alone. */
  readonly errors: readonly string[];
  /**
   * What the edits put on the work list. `changed`: confirmed rules that were reworded and cited code; they are
   * unimplemented now and keep the old wording's citations as what they replaced. `toRemove`: decisions that were
   * deleted while their cited code is still there.
   */
  readonly worklist: { readonly changed: readonly string[]; readonly toRemove: readonly string[] };
  /** Observed rules that cite no code: cite it with mark_implemented, or they show as unimplemented. */
  readonly uncited: readonly string[];
  readonly message: string | null;
  readonly runId: string | null;
}

interface Orphan {
  readonly documentId: string;
  readonly ruleId: string;
  readonly address: string;
  readonly entry: RuleEvidence;
  /** False when no document has the ID any more. */
  readonly documentExists: boolean;
}
interface Unrecorded {
  readonly document: SpecDocument;
  readonly rule: SpecItem;
  readonly address: string;
}

/** Confirming a rule and settling a dispute are a person's acts. Making a decision observed again, or disputing a rule, is neither. */
const settles = (c: LabelChange): boolean => c.from !== c.to && (c.to === "confirmed" || c.from === "disputed");

function refusal(refused: readonly LabelChange[]): string {
  const confirmed = refused.filter((c) => c.to === "confirmed" && c.from !== "disputed");
  const disputes = refused.filter((c) => c.from === "disputed");
  const parts: string[] = [];
  if (confirmed.length > 0) {
    parts.push(
      `${confirmed.map((c) => c.address).join(", ")} ${confirmed.length === 1 ? "was" : "were"} observed and ${confirmed.length === 1 ? "has" : "have"} no {observed} marker in the file now, which would make ${confirmed.length === 1 ? "it" : "them"} confirmed. ` +
        `Only a person confirms a rule: put {observed} back and call again, or ask the user to run ${confirmed.map((c) => `\`speckeeper confirm ${c.address}\``).join(", ")}, or \`speckeeper adopt\` themselves, which adopts the edit as their decision`,
    );
  }
  if (disputes.length > 0) {
    parts.push(
      `${disputes.map((c) => c.address).join(", ")} ${disputes.length === 1 ? "was" : "were"} disputed and ${disputes.length === 1 ? "is" : "are"} not marked {disputed} in the file now. ` +
        `Only a person settles a dispute: put {disputed} back and call again, or ask the user to run ${disputes.map((c) => `\`speckeeper resolve ${c.address}\``).join(", ")}, or \`speckeeper adopt\` themselves`,
    );
  }
  return `nothing was adopted, and no file was changed: ${parts.join(". ")}.`;
}

const usable = (set: SpecSet): SpecDocument[] => set.documents.filter((d) => d.id !== null && set.byId.get(d.id)!.length === 1 && !set.readOnlyPaths.has(d.path));

function compare(set: SpecSet, evidence: EvidenceMap): { orphans: Orphan[]; unrecorded: Unrecorded[]; uncited: Unrecorded[]; reworded: Unrecorded[] } {
  const orphans: Orphan[] = [];
  const unrecorded: Unrecorded[] = [];
  const reworded: Unrecorded[] = [];
  /** Recorded, by an earlier adoption, as typed in and citing nothing: evidence can still be carried to these. */
  const uncited: Unrecorded[] = [];
  const documents = usable(set);
  for (const [documentId, parsed] of evidence) {
    if (!parsed.ok) continue;
    const holders = set.byId.get(documentId) ?? [];
    const doc = documents.find((d) => d.id === documentId);
    if (holders.length > 0 && !doc) continue;
    for (const [ruleId, entry] of Object.entries(parsed.file.rules)) {
      if (doc && doc.rules.some((r) => r.id === ruleId)) continue;
      if (doc && doc.history.some((r) => r.id === ruleId)) continue;
      orphans.push({ documentId, ruleId, address: formatAddress(documentId, ruleId), entry, documentExists: doc !== undefined });
    }
  }
  for (const doc of documents) {
    const parsed = evidence.get(doc.id!);
    if (parsed && !parsed.ok) continue;
    for (const rule of activeRules(doc)) {
      if (rule.id === null || isBarePrefix(rule.id)) continue;
      const entry = parsed?.file.rules[rule.id];
      const item = { document: doc, rule, address: formatAddress(doc.id!, rule.id) };
      if (!entry) unrecorded.push(item);
      else if (ruleProvenance(rule, entry) === "hand-edited" || ruleProvenance(rule, entry) === "stale") reworded.push(item);
      else if (entry.origin === "hand" && entry.sources.length === 0 && entry.tests.length === 0 && entry.implemented === undefined) uncited.push(item);
    }
  }
  return { orphans, unrecorded, uncited, reworded };
}

export async function adoptEdits(project: Project, input: AdoptInput = {}, options: AuthoringOptions = {}): Promise<AdoptReport> {
  const acting = actingOf(options, "adopt");
  const empty: AdoptReport = { ok: false, clean: false, documents: { new: [], edited: [], removed: [] }, rules: { new: [], allocated: [], moved: [], reworded: [], removed: [], relabeled: [] }, refused: [], unreconciled: [], worklist: { changed: [], toRemove: [] }, errors: [], uncited: [], repaired: [], ambiguous: [], repairNote: null, message: null, runId: null };
  const parsed = AdoptSchema.safeParse(input);
  if (!parsed.success) return { ...empty, message: describeIssues(parsed.error) };
  const carry = new Map((parsed.data.carry ?? []).map((c) => [c.from, c.to]));

  const before = await loadSpecSet(project);
  const errors = before.diagnostics.filter((d) => d.severity === "error").map((d) => `${d.path}:${d.line}: ${d.message}`);
  const evidenceBefore = await loadEvidence(project.projectRoot);
  for (const [id, file] of evidenceBefore) if (!file.ok) errors.push(`the evidence of ${id} cannot be read: ${file.message}`);

  // Which files hold something no run wrote.
  const repository = await openRepository(project.projectRoot);
  const own = ownWrites(project);
  const paths = before.documents.map((d) => d.path);
  const states = repository ? await fileStates(repository, paths) : new Map<string, string>();
  const fresh: string[] = [];
  const edited: string[] = [];
  /** Files nobody edited outside a run. */
  const quiet = new Set<string>();
  for (const doc of before.documents) {
    const state = states.get(doc.path);
    if (sameAsOwn(own, doc.path, doc.bytes) || state === "clean") {
      quiet.add(doc.path);
      continue;
    }
    const known = own.has(doc.path) || state === "modified" || (doc.id !== null && evidenceBefore.has(doc.id));
    (known ? edited : fresh).push(doc.id ?? doc.path);
  }

  // What each rule was before the edit, as far as that is known: as the tool last accounted for it, and as it is in Git.
  // Both are read here, before this run writes anything.
  const head = await headCommit(repository);
  const accounted = ownRules(project);
  const atHead = new Map<string, SpecDocument | null>();
  const headDocument = async (path: string): Promise<SpecDocument | null> => {
    if (states.get(path) === "clean") return before.documents.find((d) => d.path === path) ?? null;
    if (repository === null || head === UNKNOWN_REVISION) return null;
    if (!atHead.has(path)) {
      const [blob] = await readBlobs(repository, [{ commit: head, path }]).catch(() => [null]);
      atHead.set(path, blob ? parseDocument(blob, path) : null);
    }
    return atHead.get(path) ?? null;
  };
  const pathOf = (documentId: string): string | undefined => before.byId.get(documentId)?.[0]?.path ?? [...accounted].find(([, file]) => file.document === documentId)?.[0];
  const wasAt = async (path: string | undefined, ruleId: string): Promise<OwnRule[]> => {
    if (path === undefined) return [];
    const own = accounted.get(path)?.rules[ruleId];
    const document = await headDocument(path);
    const rule = document === null ? undefined : activeRules(document).find((r) => r.id === ruleId);
    return [...(own ? [own] : []), ...(rule ? [{ label: rule.label!, digest: digestText(rule.text) }] : [])];
  };
  /**
   * A decision without evidence that is as it was: a person wrote it, before there was evidence or without asking for
   * any (DOC-07). It is not whoever runs this now that entered it. In a file the tool wrote before it kept account of
   * rules, that is taken from the file being as the tool left it.
   */
  const stands = async (u: Unrecorded): Promise<boolean> => {
    if (u.rule.label !== "confirmed") return false;
    const digest = digestText(u.rule.text);
    if ((await wasAt(u.document.path, u.rule.id!)).some((w) => w.label === "confirmed" && w.digest === digest)) return true;
    return !accounted.has(u.document.path) && quiet.has(u.document.path);
  };
  const split = async (list: readonly Unrecorded[]): Promise<{ entered: Unrecorded[]; standing: Unrecorded[] }> => {
    const entered: Unrecorded[] = [];
    const standing: Unrecorded[] = [];
    for (const u of list) ((await stands(u)) ? standing : entered).push(u);
    return { entered, standing };
  };

  const first = compare(before, evidenceBefore);
  const firstNew = (await split(first.unrecorded)).entered;
  const bare = usable(before).filter((d) => d.rules.some((r) => r.id !== null && isBarePrefix(r.id)) || staleTagIds(d).length > 0);

  // Labels changed in the files. A rule is compared with what it was where it stands; one that was cut and pasted
  // elsewhere, with the rules its evidence could go to.
  const relabeledInPlace: LabelChange[] = [];
  for (const doc of usable(before)) {
    if (states.get(doc.path) === "clean") continue;
    const file = evidenceBefore.get(doc.id!);
    for (const rule of activeRules(doc)) {
      if (rule.id === null || isBarePrefix(rule.id)) continue;
      const was = await wasAt(doc.path, rule.id);
      const address = formatAddress(doc.id!, rule.id);
      if (was.length > 0) {
        if (!was.some((w) => w.label === rule.label)) relabeledInPlace.push({ address, from: was[0]!.label, to: rule.label! });
      } else if (file?.ok && file.file.rules[rule.id]?.dispute !== undefined && rule.label !== "disputed") {
        // Not known from before, but a dispute is on record and no tool took the marker off: a tool clears the record with it.
        relabeledInPlace.push({ address, from: "disputed", to: rule.label! });
      }
    }
  }
  const pasted: Unrecorded[] = [
    ...first.unrecorded,
    ...first.uncited,
    ...usable(before).flatMap((d) => activeRules(d).filter((r) => r.id !== null && isBarePrefix(r.id)).map((rule) => ({ document: d, rule, address: formatAddress(d.id!, rule.id!) }))),
  ];
  const relabeledByMove: LabelChange[] = [];
  for (const o of first.orphans) {
    const was = await wasAt(pathOf(o.documentId), o.ruleId);
    if (was.length === 0) continue;
    const told = carry.get(o.address);
    for (const c of pasted.filter((u) => (told === undefined ? digestText(u.rule.text) === o.entry.digest : u.address === told))) {
      if (!was.some((w) => w.label === c.rule.label) && !relabeledByMove.some((x) => x.address === c.address)) relabeledByMove.push({ address: c.address, from: was[0]!.label, to: c.rule.label! });
    }
  }
  // An agent does not confirm a rule or settle a dispute, with a file edit no more than with a tool.
  const agent = acting.via === "agent";
  const refused = agent ? [...relabeledInPlace, ...relabeledByMove].filter(settles) : [];

  if (fresh.length + edited.length + first.orphans.length + firstNew.length + first.reworded.length + bare.length + relabeledInPlace.length === 0) {
    return { ...empty, ok: errors.length === 0, clean: true, errors, message: errors.length > 0 ? "nothing was adopted: the documents with errors have to be corrected first" : null };
  }
  if (options.dryRun || refused.length > 0) {
    const dry = "dry run: nothing was written. New and removed rules are listed before any is matched as moved";
    return {
      ...empty,
      ok: errors.length === 0 && refused.length === 0,
      documents: { new: fresh, edited, removed: [...new Set(first.orphans.filter((o) => !o.documentExists).map((o) => o.documentId))] },
      rules: { new: firstNew.map((u) => u.address), allocated: [], moved: [], reworded: first.reworded.map((u) => u.address), removed: first.orphans.map((o) => o.address), relabeled: [...relabeledInPlace, ...relabeledByMove] },
      refused,
      errors,
      message: refused.length === 0 ? dry : options.dryRun ? `${dry}. A real run would be refused: ${refusal(refused)}` : `${refusal(refused)} What changed is listed as a dry run would list it`,
    };
  }

  const time = (options.now?.() ?? new Date()).toISOString();
  const entered: Entry = { via: acting.via, tool: acting.tool, time, ...(acting.client === undefined ? {} : { client: acting.client }) };
  const writeOptions = { actor: "person" as const, allowDirty: true, yes: true };

  const adopted = await withRun(project, { command: acting.tool, args: [...carry].map(([from, to]) => `--carry=${from}=${to}`), lock: options.lock, now: options.now }, async (run) => {
    const summaries: WriteSummary[] = [];
    // First the IDs: evidence is recorded by ID, so every rule needs its own.
    if (bare.length > 0) {
      run.step("Giving new rules their IDs");
      summaries.push(
        await run.apply(
          { documents: bare.map((d) => ({ path: d.path, steps: [...(d.rules.some((r) => r.id !== null && isBarePrefix(r.id)) ? [{ operation: { op: "allocate-ids" as const } }] : []), ...(staleTagIds(d).length > 0 ? [{ operation: { op: "drop-stale-tags" as const } }] : [])] })) },
          writeOptions,
        ),
      );
    }
    const set = bare.length > 0 ? await loadSpecSet(project) : before;
    const evidence = await loadEvidence(project.projectRoot);
    const { orphans, unrecorded: withoutEvidence, uncited: bareOfCitations, reworded } = compare(set, evidence);
    // Decisions that stand as they did are nobody's new rules. Evidence can still be carried to them, as when their document got another ID.
    const { entered: unrecorded, standing } = await split(withoutEvidence);
    const targets = [...unrecorded, ...standing, ...bareOfCitations];

    // Whose evidence goes where. Only a match that is the only one possible is made without being told.
    let moves: { orphan: Orphan; to: Unrecorded; sameText: boolean }[] = [];
    const unreconciled: Unreconciled[] = [];
    const taken = new Set<string>();
    const byDigest = (o: Orphan): Unrecorded[] => targets.filter((u) => digestText(u.rule.text) === o.entry.digest && !taken.has(u.address));
    for (const o of orphans) {
      const told = carry.get(o.address);
      if (told === undefined) continue;
      const to = targets.find((u) => u.address === told);
      if (!to || taken.has(told)) unreconciled.push({ evidence: o.address, reason: `carry names ${told}, which is not a rule without citations of its own`, candidates: byDigest(o).map((u) => u.address) });
      else {
        taken.add(told);
        moves.push({ orphan: o, to, sameText: digestText(to.rule.text) === o.entry.digest });
      }
    }
    for (const address of carry.keys()) if (!orphans.some((o) => o.address === address)) unreconciled.push({ evidence: address, reason: "there is no evidence without a rule under this address", candidates: [] });
    const settled = new Set(moves.map((m) => m.orphan.address));
    const open = orphans.filter((o) => !settled.has(o.address) && !unreconciled.some((u) => u.evidence === o.address));
    const removed: Orphan[] = [];
    for (const o of open) {
      const same = byDigest(o);
      const rivals = open.filter((x) => x !== o && x.entry.digest === o.entry.digest);
      const exact = same.length > 1 ? same.filter((u) => u.rule.id === o.ruleId) : same;
      if (exact.length === 1 && rivals.length === 0) {
        taken.add(exact[0]!.address);
        moves.push({ orphan: o, to: exact[0]!, sameText: true });
      } else if (same.length > 0) {
        unreconciled.push({ evidence: o.address, reason: rivals.length > 0 ? "several rules that are gone had this text, so which one this is cannot be told" : "several rules have the text it was recorded for", candidates: same.map((u) => u.address) });
      } else {
        // The same ID elsewhere with other words may be this rule, moved and reworded. That is a guess, so it is asked.
        const sameId = targets.filter((u) => u.rule.id === o.ruleId && !taken.has(u.address));
        if (sameId.length > 0) unreconciled.push({ evidence: o.address, reason: "no rule has the text it was recorded for, but a rule elsewhere has its ID: if that is this rule, moved and reworded, say so with carry; otherwise it counts as removed and added", candidates: sameId.map((u) => u.address) });
        else removed.push(o);
      }
    }

    // A rule that went elsewhere with another label. What an agent may not do was refused above, before anything was
    // written; one that only shows now, because the rule it goes to got its ID in this run, is not carried.
    const relabeled: LabelChange[] = [...relabeledInPlace];
    const carried: typeof moves = [];
    for (const m of moves) {
      const was = await wasAt(pathOf(m.orphan.documentId), m.orphan.ruleId);
      const change = was.length > 0 && !was.some((w) => w.label === m.to.rule.label) ? { address: m.to.address, from: was[0]!.label, to: m.to.rule.label! } : null;
      if (change !== null && agent && settles(change)) {
        taken.delete(m.to.address);
        unreconciled.push({ evidence: m.orphan.address, reason: `the rule was ${change.from} and ${m.to.address} is ${change.to}: only a person confirms a rule or settles a dispute, so its evidence was not carried`, candidates: [m.to.address] });
        continue;
      }
      if (change !== null) relabeled.push(change);
      carried.push(m);
    }
    moves = carried;

    // What the files said before the edit, where Git has it: the wording a citation was recorded for, and whether the rule was a decision.
    const headRule = async (documentId: string, ruleId: string): Promise<{ document: SpecDocument; rule: SpecItem } | null> => {
      const path = set.byId.get(documentId)?.[0]?.path;
      const document = path === undefined ? null : await headDocument(path);
      const rule = document?.rules.find((r) => r.id === ruleId);
      return document && rule ? { document, rule } : null;
    };
    const wordingBefore = async (documentId: string, ruleId: string, digest: string): Promise<string | null> => {
      const found = await headRule(documentId, ruleId);
      return found !== null && digestText(found.rule.text) === digest ? found.rule.text : null;
    };
    const entryOf = (documentId: string, ruleId: string): RuleEvidence | null => {
      const file = evidence.get(documentId);
      return file?.ok ? (file.file.rules[ruleId] ?? null) : null;
    };
    const changed: string[] = [];

    // What each document's evidence becomes.
    const kept = new Set(unreconciled.map((u) => parseAddress(u.evidence)!.documentId));
    const updates = new Map<string, Record<string, EvidenceUpdate>>();
    const put = (doc: SpecDocument, id: string, update: EvidenceUpdate): void => void updates.set(doc.path, { ...updates.get(doc.path), [id]: update });
    // A rule a person just confirmed needs no hint to confirm it any more (NEW-08).
    const confirmedNow = new Set(relabeled.filter((c) => c.to === "confirmed").map((c) => c.address));
    const answered = <T extends { confirm_hint?: string | undefined }>(entry: T, address: string): T => {
      if (!confirmedNow.has(address)) return entry;
      const { confirm_hint: _, ...rest } = entry;
      return rest as T;
    };
    for (const m of moves) {
      const { digest: _, ...rest } = answered(m.orphan.entry, m.to.address);
      // Other words are the editor's. For an observed rule the citations stay as pointers: it still says what the code does.
      // A decision in other words is not built yet: what it cited is kept as what it replaced (PLAN-02).
      const reworded: EvidenceDraft = { ...rest, origin: "hand", model: null, time, entered };
      const decided = !m.sameText && m.to.rule.label === "confirmed";
      if (decided && (rest.sources.length > 0 || rest.implemented !== undefined)) changed.push(m.to.address);
      put(m.to.document, m.to.rule.id!, m.sameText ? (rest as EvidenceDraft) : decided ? supplant(reworded, { id: m.orphan.ruleId, text: await wordingBefore(m.orphan.documentId, m.orphan.ruleId, m.orphan.entry.digest), time }) : reworded);
    }
    const added = unrecorded.filter((u) => !taken.has(u.address));
    for (const u of added) put(u.document, u.rule.id!, { origin: "hand", commit: head, time, model: null, sources: [], tests: [], entered });
    for (const u of reworded) {
      const recorded = entryOf(u.document.id!, u.rule.id!);
      // A confirmed rule in other words asks for something the cited code was not written for (PLAN-02).
      const decided = u.rule.label === "confirmed";
      const was = decided && recorded !== null ? await wordingBefore(u.document.id!, u.rule.id!, recorded.digest) : null;
      if (decided && recorded !== null && (recorded.sources.length > 0 || recorded.implemented !== undefined)) changed.push(u.address);
      put(u.document, u.rule.id!, (current, rule) => {
        const { digest: _, ...rest } = answered(current!, u.address);
        const next = { ...rest, digest: digestText(rule.text), origin: "hand" as const, model: null, time, entered };
        return decided ? supplant(next, { id: rule.id!, text: was, time }) : next;
      });
    }
    for (const doc of usable(set)) {
      for (const rule of activeRules(doc)) {
        if (rule.id === null || !confirmedNow.has(formatAddress(doc.id!, rule.id)) || updates.get(doc.path)?.[rule.id] !== undefined || entryOf(doc.id!, rule.id) === null) continue;
        put(doc, rule.id, (current) => (current === null ? null : answered(current, formatAddress(doc.id!, rule.id!))));
      }
    }
    // A decision that was deleted while the code it cited is still there: code to remove (PLAN-03).
    const dropped = new Map<string, RemovedRule[]>();
    const candidates = removed.filter((o) => o.documentExists && (o.entry.sources.length > 0 || (o.entry.replaces?.sources.length ?? 0) > 0));
    const readSource = candidates.length > 0 ? await readWorkingTree(project, candidates.flatMap((o) => [...o.entry.sources, ...(o.entry.replaces?.sources ?? [])].map((s) => s.path))) : null;
    for (const o of candidates) {
      const cited = o.entry.sources.length > 0 ? o.entry : o.entry.replaces!;
      if (!cited.sources.some((s) => ["found", "moved"].includes(checkCode(s, readSource).state))) continue;
      const before = await headRule(o.documentId, o.ruleId);
      // Deleting an observed rule takes a description away, not a decision: the code is not asked to go.
      if (before !== null ? before.rule.label === "observed" : o.entry.origin !== "hand") continue;
      const tags = before === null ? {} : tagsFor(before.document, o.ruleId);
      const path = set.byId.get(o.documentId)![0]!.path;
      dropped.set(path, [
        ...(dropped.get(path) ?? []),
        {
          id: o.ruleId,
          text: before !== null && (o.entry.sources.length === 0 || digestText(before.rule.text) === o.entry.digest) ? before.rule.text : null,
          sources: cited.sources,
          tests: cited.tests,
          ...(Object.keys(tags).length > 0 ? { tags: Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, [...v]])) } : {}),
          time,
          via: acting.via,
          tool: acting.tool,
          ...(acting.client === undefined ? {} : { client: acting.client }),
        },
      ]);
    }
    const documents: DocumentChange[] = usable(set).map((d) => ({ path: d.path, ...(updates.has(d.path) ? { evidence: updates.get(d.path)! } : {}), ...(dropped.has(d.path) ? { removed: dropped.get(d.path)! } : {}), ...(kept.has(d.id!) ? {} : { repairEvidence: true }) }));
    // Evidence of documents that are gone goes too, unless some of it still waits for a decision.
    const gone = [...new Set(orphans.filter((o) => !o.documentExists).map((o) => o.documentId))];
    const dropOrphanEvidence = gone.length > 0 && !gone.some((id) => kept.has(id));
    run.step("Recording what changed");
    const written = await run.apply({ documents, dropOrphanEvidence }, writeOptions);
    summaries.push(written);
    for (const s of written.rules.skipped) run.error(s.message, formatAddress(s.documentId, s.ruleId));
    const pairs = moves.map((m) => ({ from: m.orphan.address, to: m.to.address }));
    run.moved(pairs);
    run.marked(relabeled);
    // From here on the files that were adopted are as this run left them: the next tool call finds nothing a person typed since.
    // A document that was left alone, for its errors or because it could not be written, is still to be adopted.
    const after = await loadSpecSet(project);
    const notWritten = new Set(summaries.flatMap((s) => s.filesSkipped.map((f) => f.path)));
    const adopted = new Set(usable(after).filter((d) => !notWritten.has(d.path)));
    noteOwnWrites(project, after.documents.map((d) => ({ path: d.path, bytes: d.bytes, ...(adopted.has(d) ? {} : { leftAlone: true }) })));

    const failed = summaries.flatMap((s) => s.filesSkipped.map((f) => `${f.path}: ${f.message}`));
    const finalEvidence = await loadEvidence(project.projectRoot);
    const uncited = usable(after).flatMap((d) => {
      const file = finalEvidence.get(d.id!);
      return activeRules(d).filter((r) => r.id !== null && r.label === "observed" && (file?.ok ? (file.file.rules[r.id]?.sources ?? []) : []).length === 0).map((r) => formatAddress(d.id!, r.id!));
    });
    const report: AdoptReport = {
      ...empty,
      ok: errors.length === 0 && failed.length === 0 && unreconciled.length === 0,
      clean: false,
      documents: { new: fresh, edited, removed: gone },
      rules: {
        new: added.map((u) => u.address),
        allocated: summaries.flatMap((s) => s.rules.allocated),
        moved: pairs,
        reworded: [...reworded.map((u) => u.address), ...moves.filter((m) => !m.sameText).map((m) => m.to.address)],
        removed: removed.map((o) => o.address),
        relabeled,
      },
      refused: [],
      unreconciled,
      worklist: { changed, toRemove: [...dropped].flatMap(([path, items]) => items.map((r) => formatAddress(after.documents.find((d) => d.path === path)!.id!, r.id))) },
      errors: [...errors, ...failed],
      uncited,
      message: unreconciled.length > 0 ? `${unreconciled.length} piece${unreconciled.length === 1 ? "" : "s"} of evidence could not be matched to a rule without guessing and ${unreconciled.length === 1 ? "was" : "were"} left as ${unreconciled.length === 1 ? "it is" : "they are"}; see unreconciled` : null,
      runId: run.id,
    };
    if (unreconciled.length > 0) run.finish("succeeded", report.message);
    return report;
  });
  // A run of its own, after the adoption is recorded: it cannot make that fail.
  const { repaired, ambiguous, repairNote } = await repairBeside(project, { yes: true, lock: options.lock, now: options.now });
  return { ...adopted, repaired, ambiguous, repairNote };
}
