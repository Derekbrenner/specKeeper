/**
 * Requirements as an author adds and arranges them: several in one call,
 * each on a stated basis, and moved between documents with everything that
 * belongs to them. Each call is one recorded run.
 */
import { activeRules, examplesFor, formatAddress, loadSpecSet, nextLocalId, parseLocalId, resolveRule, tagsFor, usedLocalIds } from "../documents/index.ts";
import type { DocumentKind, SpecDocument, SpecItem, Tags } from "../documents/index.ts";
import { loadEvidence, spentIds } from "../evidence/index.ts";
import type { Entry, RuleEvidence } from "../evidence/index.ts";
import { UNKNOWN_REVISION, headCommit, openRepository } from "../git/index.ts";
import { normalizeRuleText } from "../pipeline/match.ts";
import type { Project } from "../project/index.ts";
import { checkCitations, defaultPrefix, documentPathFor } from "../requirements/index.ts";
import { dimensionNote, valueProblem } from "../requirements/tags.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import { projectLocalIds } from "../write/plan.ts";
import type { ChangeStep, DocumentChange, EvidenceDraft, WriteSummary } from "../write/index.ts";
import { REFINES, actingOf, describeIssues, runOptions } from "./common.ts";
import type { AuthoringOptions } from "./common.ts";
import { AddRequirementsSchema, MoveRequirementsSchema, NewRequirementSchema } from "./schema.ts";
import type { AddRequirementsInput, MoveRequirementsInput } from "./schema.ts";

const declined = "the change was not confirmed: this folder is not in a Git repository, so it needs --yes";

function titleFor(id: string): string {
  const name = id.split(".").filter((s) => s !== "").at(-1)!;
  const words = name.replace(/[-_]+/g, " ").trim() || name;
  return words[0]!.toUpperCase() + words.slice(1);
}

export interface AddedRequirement {
  /** Position in the `requirements` given, from 0. */
  readonly index: number;
  readonly ok: boolean;
  /** The address it got; null when it was not written. */
  readonly address: string | null;
  /** What is wrong with it, in words to act on. Empty when it was written. */
  readonly problems: readonly string[];
}

export interface AddRequirementsReport {
  /** True when every requirement was written. */
  readonly ok: boolean;
  /** How many were written. With `ok` false and `written` above 0, the others are named in `results`: send only those again. */
  readonly written: number;
  readonly documentId: string;
  readonly path: string;
  readonly documentCreated: boolean;
  readonly basis: "code" | "request" | null;
  readonly label: "observed" | "confirmed" | null;
  readonly results: readonly AddedRequirement[];
  readonly notes: readonly string[];
  /** Why nothing at all was written; null otherwise. */
  readonly message: string | null;
  readonly write: WriteSummary;
}

/**
 * Adds several requirements to one document in one write.
 *
 * - Basis `code`: each describes what the code does today. It is written
 *   `{observed}`, never confirmed, since only a person confirms; its
 *   citations are checked as `markImplemented` checks them, and recorded as
 *   the evidence of a run that read the code, so that the rule shows as
 *   implemented and `sync` keeps it up to date. It must cite code.
 * - Basis `request`: the owner asked for it. Confirmed and unimplemented, as
 *   `addRequirement` writes it; it cites nothing yet.
 *
 * Each requirement is checked on its own. Those that hold are written and
 * the others are reported with what is wrong, so only they need sending again.
 */
export async function addRequirements(project: Project, input: AddRequirementsInput, options: AuthoringOptions = {}): Promise<AddRequirementsReport> {
  const acting = actingOf(options, "add");
  const documentId = typeof input.document === "string" ? input.document : "";
  const report = (write: WriteSummary, more: Partial<AddRequirementsReport>): AddRequirementsReport => ({
    ok: false, written: 0, documentId, path: "", documentCreated: false, basis: null, label: null, results: [], notes: [], message: null, write, ...more,
  });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = AddRequirementsSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeIssues(parsed.error) });
  const { document: id, basis, note } = parsed.data;
  const label = basis === "code" ? "observed" : "confirmed";

  const set = await loadSpecSet(project);
  const holders = set.byId.get(id) ?? [];
  if (holders.length > 1) return report(await nothing(), { message: `several files use the document ID ${id}; run \`speckeeper check\`` });
  const existing = holders[0] ?? null;
  const path = existing?.path ?? documentPathFor(project.specRoot, id);
  const declaredTags = project.tagDimensions ?? [];
  const head = await headCommit(await openRepository(project.projectRoot));
  const time = (options.now?.() ?? new Date()).toISOString();

  const takenText = new Map((existing ? activeRules(existing) : []).flatMap((r): [string, string][] => (r.id === null ? [] : [[normalizeRuleText(r.text), formatAddress(id, r.id)]])));
  const takenIds = new Set(existing ? usedLocalIds(existing) : []);
  const results: AddedRequirement[] = [];
  const steps: ChangeStep[] = [];
  const order: number[] = [];
  const notes = new Set<string>();

  for (const [index, raw] of parsed.data.requirements.entries()) {
    const problems: string[] = [];
    const item = NewRequirementSchema.safeParse(raw);
    if (!item.success) {
      results.push({ index, ok: false, address: null, problems: [describeIssues(item.error)] });
      continue;
    }
    const r = item.data;
    const sameAs = takenText.get(normalizeRuleText(r.text));
    if (sameAs !== undefined) problems.push(`${id} already has this rule, in the same words, as ${sameAs}`);
    if (r.id !== undefined && takenIds.has(r.id)) problems.push(`[${r.id}] is already used in ${id}; an ID is never reused. Give a prefix instead and the next free ID is allocated`);
    const tags: Record<string, string[]> = { ...(r.tags as Record<string, string[]> | undefined) };
    if (r.refines !== undefined) {
      const target = resolveRule(set, r.refines);
      if (!target.ok) problems.push(target.candidates.length > 0 ? `refines: ${target.message}` : `refines names ${r.refines}, which is no rule in force; add the general rule first`);
      else {
        tags[REFINES] = [target.address];
        if (target.taken !== null) notes.add(`refines: ${target.taken}`);
      }
    }
    for (const [key, values] of Object.entries(tags)) {
      for (const v of values) {
        const p = valueProblem(declaredTags, key, v);
        if (p) problems.push(p);
      }
      const n = key === REFINES ? null : dimensionNote(declaredTags, key);
      if (n) notes.add(n);
    }

    let evidence: EvidenceDraft;
    const entered: Entry = { via: acting.via, tool: acting.tool, time, ...(acting.client === undefined ? {} : { client: acting.client }), ...((r.note ?? note) === undefined ? {} : { note: r.note ?? note }) };
    if (basis === "code") {
      if ((r.code ?? []).length === 0) problems.push("basis is code, so cite the code that shows it: code with path, lines and a quote. A requirement the owner asked for that is not built yet goes in a call with basis request");
      const checked = problems.length > 0 && (r.code ?? []).length === 0 ? null : await checkCitations(project, r.code ?? [], r.tests ?? []);
      for (const p of checked?.problems ?? []) problems.push(`${p.reference}: ${p.reason}`);
      evidence = { origin: "document", commit: checked?.commit ?? UNKNOWN_REVISION, time, model: null, sources: checked?.sources ?? [], tests: checked?.tests ?? [], entered };
      if (checked && checked.sources.length > 0 && checked.sources.every((s) => /\.(?:md|markdown|mdx|txt|rst|adoc)$/i.test(s.path))) {
        notes.add("some rules cite documentation only (a README or the like): that shows what the project says about itself, not what the code does. Cite the code where there is any");
      }
    } else {
      if ((r.code ?? []).length > 0 || (r.tests ?? []).length > 0) problems.push("basis is request, so the requirement starts unimplemented and cites nothing; cite the code with mark_implemented once it is written, or use basis code for behavior that exists");
      evidence = { origin: "hand", commit: head, time, model: null, sources: [], tests: [], entered };
    }
    if (problems.length > 0) {
      results.push({ index, ok: false, address: null, problems });
      continue;
    }
    takenText.set(normalizeRuleText(r.text), `item ${index} of this call`);
    if (r.id !== undefined) takenIds.add(r.id);
    const named = r.id !== undefined ? { id: r.id } : { prefix: r.prefix ?? defaultPrefix(id) };
    // Where the rule goes (BATCH-05): the end of the sub-section named, which is created with the description when the document has none of that name.
    const place = r.subsection === undefined ? {} : { subsection: r.subsection, ...(r.description === undefined ? {} : { description: r.description }) };
    steps.push({ operation: { op: "add", ...named, label, text: r.text, examples: r.examples, ...(Object.keys(tags).length > 0 ? { tags } : {}), ...place }, evidence });
    order.push(index);
    results.push({ index, ok: true, address: null, problems: [] });
  }

  const base = { path, basis, label, notes: [...notes] } as const;
  if (steps.length === 0) {
    return report(await nothing(), { ...base, results, message: "nothing was written: every requirement has a problem, listed in results" });
  }
  const create = existing ? {} : { create: { id, kind: (parsed.data.kind ?? "behavior") as DocumentKind, title: parsed.data.title ?? titleFor(id), paths: parsed.data.paths ?? [] } };
  const write = await applyAsRun(
    project,
    { documents: [{ path, ...create, steps }] },
    { ...runOptions(options), command: acting.tool, args: [id, `--basis=${basis}`, `--count=${steps.length}`, ...(note === undefined ? [] : ["--note", note])] },
  );
  const skipped = write.filesSkipped.find((f) => f.path === path);
  const failure = skipped ? `${path}: ${skipped.message}` : write.outcome === "declined" ? declined : write.rules.added.length !== steps.length ? "the document was not written as planned" : null;
  if (failure !== null) {
    return report(write, { ...base, results: results.map((r) => (r.ok ? { ...r, ok: false, problems: [failure] } : r)), message: `nothing was written: ${failure}` });
  }
  const addressOf = new Map(order.map((index, n) => [index, write.rules.added[n]!]));
  const done = results.map((r) => (r.ok ? { ...r, address: addressOf.get(r.index)! } : r));
  return report(write, { ...base, ok: !writeFailed(write) && done.every((r) => r.ok), written: steps.length, documentCreated: existing === null, results: done });
}

export interface MoveRequirementsReport {
  readonly ok: boolean;
  /** Each rule's address before and after. Empty when nothing was moved. */
  readonly moved: readonly { readonly from: string; readonly to: string }[];
  /** Per address, why it cannot be moved. Nothing is moved while there is one. */
  readonly problems: readonly { readonly address: string; readonly reason: string }[];
  /** An address taken instead of the one given, and places that still name an old address in their text, to correct by hand or with the prose tools. */
  readonly notes: readonly string[];
  readonly message: string | null;
  readonly write: WriteSummary;
}

/**
 * Moves rules to another document with their text, label, examples, tags
 * and evidence. A rule's address is its document and its ID, so the address
 * changes: the ID is kept when the target has never used it (so a rule
 * moved back gets a new one), otherwise the
 * next free one with the same prefix is given. The run records each old and
 * new address, and `refines` tags that named an old address follow.
 *
 * All or nothing: refused as a whole when any rule cannot be moved (unknown,
 * archived, disputed, already in the target) or a file cannot be written.
 * The source's text keeps no trace of the rule; its ID is recorded as spent
 * in the source's evidence and is not given to another rule there (DOC-03).
 */
export async function moveRequirements(project: Project, input: MoveRequirementsInput, options: AuthoringOptions = {}): Promise<MoveRequirementsReport> {
  const acting = actingOf(options, "move");
  const report = (write: WriteSummary, more: Partial<MoveRequirementsReport>): MoveRequirementsReport => ({ ok: false, moved: [], problems: [], notes: [], message: null, write, ...more });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = MoveRequirementsSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeIssues(parsed.error) });

  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const targets = set.byId.get(parsed.data.to) ?? [];
  if (targets.length === 0) return report(await nothing(), { message: `no document has the ID ${parsed.data.to}; create it first (write_document, or \`speckeeper new\`)` });
  if (targets.length > 1) return report(await nothing(), { message: `several files use the document ID ${parsed.data.to}; run \`speckeeper check\`` });
  const target = targets[0]!;
  const targetEvidence = evidence.get(target.id!);
  if (targetEvidence && !targetEvidence.ok) return report(await nothing(), { message: `the evidence of ${target.id} cannot be read: ${targetEvidence.message}; run \`speckeeper check\`` });
  const spokenFor = projectLocalIds(set, evidence);
  const used = new Set([...usedLocalIds(target), ...(targetEvidence?.ok ? spentIds(targetEvidence.file) : [])]);

  const problems: { address: string; reason: string }[] = [];
  const moves: { from: string; to: string; source: SpecDocument; rule: SpecItem; id: string; entry: RuleEvidence | null }[] = [];
  const addresses = new Set<string>();
  const taken: string[] = [];
  for (const given of parsed.data.addresses) {
    const found = resolveRule(set, given);
    const address = found.ok ? found.address : given;
    if (addresses.has(address)) continue;
    addresses.add(address);
    if (found.ok && found.taken !== null) taken.push(found.taken);
    const refuse = (reason: string): void => void problems.push({ address, reason });
    if (!found.ok) refuse(found.candidates.length > 0 ? found.message : found.reason === "unknown-document" ? "no document has that ID" : found.reason === "ambiguous-document" ? "several files use that document ID" : given.includes("#") ? "the document has no such rule" : "no rule in force has that ID");
    else if (found.document === target) refuse(`it is in ${target.id} already`);
    else if (found.rule.section === "history" || found.rule.label === "retired" || found.rule.label === "superseded") refuse("the rule is archived");
    else if (found.rule.label === "disputed") refuse("the rule is disputed; a person settles the dispute first, with `speckeeper resolve`");
    else if (found.rule.label !== "confirmed" && found.rule.label !== "observed") refuse(`the rule is ${found.rule.label}`);
    else {
      const file = evidence.get(found.document.id!);
      if (file && !file.ok) {
        refuse(`the evidence of ${found.document.id} cannot be read; run \`speckeeper check\``);
        continue;
      }
      const old = found.rule.id!;
      const id = used.has(old) ? nextLocalId(parseLocalId(old).prefix, spokenFor) : old;
      used.add(id);
      spokenFor.add(id);
      moves.push({ from: address, to: formatAddress(target.id!, id), source: found.document, rule: found.rule, id, entry: file?.ok ? (file.file.rules[old] ?? null) : null });
    }
  }
  if (problems.length > 0) return report(await nothing(), { problems, message: `nothing was moved: ${problems.map((p) => `${p.address}: ${p.reason}`).join("; ")}` });

  const renamed = new Map(moves.map((m) => [m.from, m.to]));
  const follow = (tags: Tags): Record<string, string[]> => Object.fromEntries(Object.entries(tags).map(([key, values]) => [key, key === REFINES ? values.map((v) => renamed.get(v) ?? v) : [...values]]));
  const changes = new Map<string, ChangeStep[]>([[target.path, []]]);
  const stepsOf = (path: string): ChangeStep[] => changes.get(path) ?? changes.set(path, []).get(path)!;
  for (const m of moves) {
    const tags = follow(tagsFor(m.source, m.rule.id!));
    const { digest: _, ...carried } = m.entry ?? ({} as RuleEvidence);
    stepsOf(target.path).push({
      operation: { op: "add", id: m.id, label: m.rule.label as "confirmed" | "observed", text: m.rule.text, examples: examplesFor(m.source, m.rule).map((e) => e.text), ...(Object.keys(tags).length > 0 ? { tags } : {}) },
      ...(m.entry === null ? {} : { evidence: carried as EvidenceDraft }),
    });
    stepsOf(m.source.path).push({ operation: { op: "cut", id: m.rule.id!, expectLabel: m.rule.label as "confirmed" | "observed" }, expectText: m.rule.text });
  }
  // Rules that stay where they are and refine one that moved point at its new address.
  const moving = new Set(moves.map((m) => m.from));
  for (const doc of set.documents) {
    if (doc.id === null || set.byId.get(doc.id)!.length > 1 || set.readOnlyPaths.has(doc.path)) continue;
    for (const rule of activeRules(doc)) {
      if (rule.id === null || moving.has(formatAddress(doc.id, rule.id))) continue;
      const refines = tagsFor(doc, rule.id)[REFINES] ?? [];
      if (refines.some((v) => renamed.has(v))) stepsOf(doc.path).unshift({ operation: { op: "tag", id: rule.id, set: { [REFINES]: refines.map((v) => renamed.get(v) ?? v) } } });
    }
  }
  const documents: DocumentChange[] = [...changes].map(([path, steps]) => ({ path, steps }));
  const write = { ...runOptions(options), command: acting.tool, args: [...addresses, "--to", parsed.data.to] };

  // Both ends are planned before either is written: a rule is never cut from one file while the other refuses it.
  const planned = await applyAsRun(project, { documents }, { ...write, dryRun: true });
  const blocked = [...planned.filesSkipped.map((f) => `${f.path}: ${f.message}`), ...planned.rules.skipped.map((s) => `${formatAddress(s.documentId, s.ruleId)}: ${s.message}`)];
  if (blocked.length > 0 || planned.rules.added.length !== moves.length || (planned.rules.cut ?? []).length !== moves.length) {
    return report(planned, { message: `nothing was moved: ${blocked.join("; ") || "the documents could not be changed as planned"}` });
  }
  if (options.dryRun) return report(planned, { ok: true, moved: moves.map(({ from, to }) => ({ from, to })), notes: taken });

  const summary = await applyAsRun(project, { documents }, {
    ...write,
    review: (written, run) => run.moved(moves.filter((m) => written.rules.added.includes(m.to)).map(({ from, to }) => ({ from, to }))),
  });
  const failed = summary.filesSkipped.map((f) => `${f.path}: ${f.message}`);
  const message = summary.outcome === "declined" ? declined : failed.length > 0 ? `the move was not carried out in full: ${failed.join("; ")}. Run \`speckeeper check\`` : null;
  const done = moves.filter((m) => summary.rules.added.includes(m.to)).map(({ from, to }) => ({ from, to }));
  const after = await loadSpecSet(project);
  const notes = done.flatMap(({ from, to }) =>
    after.documents.filter((d) => Buffer.from(d.bytes).toString("utf8").includes(from)).map((d) => `${d.id ?? d.path} still names ${from} in its text; it is ${to} now`),
  );
  return report(summary, { ok: message === null && !writeFailed(summary), moved: done, notes: [...taken, ...notes], message });
}
