/**
 * What a person, or an agent acting for one, does to requirements: add one,
 * cite the code that implements one, and take a citation back. Shaped like
 * `confirmRules` and `rejectRule`: each takes a target and options, writes
 * through the run lifecycle and so leaves a run record (REV-07), and reports
 * a refusal instead of throwing. None calls a model.
 *
 * A requirement added here is confirmed: someone decided on it, even when an
 * agent typed it at their request. The evidence keeps who entered it and
 * through which tool, because the tool cannot tell an agent that was asked
 * from one that was not.
 */
import { activeRules, formatAddress, isBarePrefix, loadSpecSet, resolveRule } from "../documents/index.ts";
import type { SpecDocument, SpecItem, SpecSet, Tags } from "../documents/index.ts";
import { digestText, loadEvidence, readInside, sourceLines } from "../evidence/index.ts";
import type { Entry, Implementation, RuleEvidence, SourceReference, TestReference } from "../evidence/index.ts";
import { UNKNOWN_REVISION, fileStates, headCommit, notIgnored, openRepository, readBlobs } from "../git/index.ts";
import { findQuote } from "../model/verify.ts";
import { normalizeRuleText } from "../pipeline/match.ts";
import { NO_SLICES, slicesBeside } from "../plans/index.ts";
import type { CarriedSlices } from "../plans/index.ts";
import { STATE_DIR, isExcluded } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { createRedactor } from "../redact/index.ts";
import type { ActionOptions } from "../review/actions.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { EvidenceDraft, EvidenceUpdate, WriteSummary } from "../write/index.ts";
import { dimensionNote, valueProblem } from "./tags.ts";
import { AddRequirementSchema, ClearImplementationSchema, MarkImplementedSchema, describeInput } from "./schema.ts";
import type { AddRequirementInput, ClearImplementationInput, MarkImplementedInput } from "./schema.ts";
import { NO_REPAIRS, repairBeside } from "./repair.ts";
import type { CarriedRepairs } from "./repair.ts";
import { evidenceInForce, locateQuote, testNamed } from "./status.ts";
import type { RequirementStatus } from "./status.ts";

/** Who is acting, for the audit trail: a person at the command line, or an agent through a named tool. */
export interface Acting {
  readonly via: "cli" | "agent";
  /** The command or tool: `add`, `implement`, `mcp.add_requirement`, `mcp.mark_implemented`. It names the run record too. */
  readonly tool: string;
  /** The MCP client, as it named itself. Not verified. */
  readonly client?: string | undefined;
}

export interface RequirementActionOptions extends ActionOptions {
  /** Default: a person at the command line. */
  readonly acting?: Acting | undefined;
  /**
   * Write to a spec file with uncommitted changes too (APP-04). Default true,
   * as for the other decisions a person makes: the edit adds lines and
   * touches no other. The MCP server passes false unless the caller asks.
   */
  readonly allowDirty?: boolean | undefined;
  /**
   * Without `allowDirty`: an uncommitted spec file still counts as clean when
   * it holds exactly what SpecKeeper last wrote to it (`WriteOptions.ownWritesAreClean`).
   * The MCP server passes true: an agent's writes in a row then need no flag,
   * and a file a person edited and did not commit is still left alone.
   */
  readonly ownWritesAreClean?: boolean | undefined;
}

const MAX_CITED_BYTES = 4 * 1024 * 1024;
const at = (r: { path: string; lines: readonly [number, number] }): string => `${r.path}:${r.lines[0]}-${r.lines[1]}`;
const isArchived = (rule: SpecItem): boolean => rule.section === "history" || rule.label === "superseded" || rule.label === "retired";
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Where a document of this ID goes, as `speckeeper new` puts it: `combat.weapons` is `specs/combat/weapons.md`. */
export function documentPathFor(specRoot: string, id: string): string {
  return `${specRoot}/${id.split(".").filter((s) => s !== "").join("/")}.md`;
}

function titleFor(id: string): string {
  const name = id.split(".").filter((s) => s !== "").at(-1)!;
  const words = name.replace(/[-_]+/g, " ").trim() || name;
  return words[0]!.toUpperCase() + words.slice(1);
}

/** The prefix a rule gets when none is given: the first word of the document's name, as `new` suggests. */
export function defaultPrefix(documentId: string): string {
  const word = (documentId.split(".").filter((s) => s !== "").at(-1) ?? "").split(/[-_]+/).find((w) => /^[a-z]/.test(w)) ?? "";
  const prefix = word.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/\d+$/, "");
  return prefix === "" || !isBarePrefix(prefix) ? "REQ" : prefix;
}

/** The rule that was named, and the address taken for it (ADDR-01 to ADDR-03). */
export function locate(set: SpecSet, given: string): { document: SpecDocument; rule: SpecItem; address: string; taken: string | null } | { problem: string } {
  const found = resolveRule(set, given);
  return found.ok ? found : { problem: found.message };
}

export function failure(summary: WriteSummary, paths: readonly string[], address: string | null): string | null {
  const file = summary.filesSkipped.find((f) => paths.includes(f.path));
  if (file) return `${file.path}: ${file.message}`;
  const rule = address === null ? undefined : summary.rules.skipped.find((s) => formatAddress(s.documentId, s.ruleId) === address);
  if (rule) return rule.message;
  return summary.outcome === "declined" ? "the change was not confirmed: this folder is not in a Git repository, so it needs --yes" : null;
}

// ---------------------------------------------------------------------------
// Add
// ---------------------------------------------------------------------------

export interface AddRequirementReport {
  readonly command: "add";
  readonly ok: boolean;
  /** The new rule's address; null when nothing was added. For a dry run, the one it would get. */
  readonly address: string | null;
  readonly documentId: string;
  /** The spec file, relative to the project root. */
  readonly path: string;
  /** True when the document was created for it. */
  readonly documentCreated: boolean;
  /** Always confirmed: adding it is the decision. */
  readonly label: "confirmed";
  /** The rule's own tags as asked for. Those its document gives all its rules come on top. */
  readonly tags: Tags;
  /** Worth knowing, such as a tag project.toml does not declare. */
  readonly notes: readonly string[];
  /** Always unimplemented: a new requirement cites no code. */
  readonly status: RequirementStatus;
  /** `agent` when it came through an MCP tool, otherwise `hand`. */
  readonly origin: "hand" | "agent";
  /** Why nothing was added; null when it was. */
  readonly message: string | null;
  readonly write: WriteSummary;
}

/**
 * Adds a requirement as a confirmed rule with its examples, at the end of
 * the document, creating the document where `speckeeper new` would when no
 * document has that ID. Its evidence records that it was entered through a
 * tool, by whom and when, and cites no code: it is unimplemented.
 *
 * Refused, with nothing written: input that is not one line of text with at
 * least one example, an ID that is taken, a rule the document already has in
 * the same words, and a file that cannot be written.
 */
export async function addRequirement(project: Project, input: AddRequirementInput, options: RequirementActionOptions = {}): Promise<AddRequirementReport> {
  const acting = options.acting ?? { via: "cli", tool: "add" };
  const origin = acting.via === "agent" ? "agent" : "hand";
  const documentId = typeof input.document === "string" ? input.document : "";
  const report = (summary: WriteSummary, more: Partial<AddRequirementReport>): AddRequirementReport => ({
    command: "add", ok: false, address: null, documentId, path: "", documentCreated: false, label: "confirmed", status: "unimplemented", tags: {}, notes: [], origin, message: null, write: summary, ...more,
  });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = AddRequirementSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeInput(parsed.error) });
  const { document: id, text, examples, tags = {} } = parsed.data;
  const declared = project.tagDimensions ?? [];
  const problem = Object.entries(tags).flatMap(([key, values]) => values.map((v) => valueProblem(declared, key, v))).find((p) => p !== null);
  if (problem) return report(await nothing(), { message: problem });
  const notes = Object.keys(tags).map((key) => dimensionNote(declared, key)).filter((n) => n !== null);

  const set = await loadSpecSet(project);
  const holders = set.byId.get(id) ?? [];
  if (holders.length > 1) return report(await nothing(), { message: `several files use the document ID ${id}; run \`speckeeper check\`` });
  const existing = holders[0] ?? null;
  const path = existing?.path ?? documentPathFor(project.specRoot, id);
  if (existing) {
    const same = activeRules(existing).find((r) => r.id !== null && normalizeRuleText(r.text) === normalizeRuleText(text));
    if (same) return report(await nothing(), { path, message: `${id} already has this rule, in the same words, as ${formatAddress(id, same.id!)}; nothing was added` });
  }

  const time = (options.now?.() ?? new Date()).toISOString();
  const commit = await headCommit(await openRepository(project.projectRoot));
  const { note, subsection, description } = parsed.data;
  const entered: Entry = { via: acting.via, tool: acting.tool, time, ...(acting.client === undefined ? {} : { client: acting.client }), ...(note === undefined ? {} : { note }) };
  const evidence: EvidenceDraft = { origin: "hand", commit, time, model: null, sources: [], tests: [], entered };
  const prefix = parsed.data.prefix ?? defaultPrefix(id);
  const named = parsed.data.id !== undefined ? { id: parsed.data.id } : { prefix };
  const create = existing ? {} : { create: { id, kind: "behavior" as const, title: parsed.data.title ?? titleFor(id), paths: parsed.data.paths ?? [] } };
  const args = [id, ...(parsed.data.id !== undefined ? ["--id", parsed.data.id] : ["--prefix", prefix]), "--text", text, ...examples.flatMap((e) => ["--example", e]), ...Object.entries(tags).flatMap(([key, values]) => values.flatMap((v) => ["--tag", `${key}=${v}`])), ...(subsection === undefined ? [] : ["--subsection", subsection]), ...(description === undefined ? [] : ["--description", description]), ...(note === undefined ? [] : ["--note", note])];

  const summary = await applyAsRun(
    project,
    { documents: [{ path, ...create, steps: [{ operation: { op: "add", ...named, label: "confirmed", text, examples, ...(Object.keys(tags).length > 0 ? { tags } : {}), ...(subsection === undefined ? {} : { subsection }), ...(description === undefined ? {} : { description }) }, evidence }] }] },
    {
      dryRun: options.dryRun,
      yes: options.yes,
      confirm: options.confirm,
      lock: options.lock,
      now: options.now,
      observe: options.observe,
      command: acting.tool,
      args,
      actor: "person",
      allowDirty: options.allowDirty ?? true,
      ...(options.ownWritesAreClean ? { ownWritesAreClean: true } : {}),
    },
  );
  const address = summary.rules.added[0] ?? null;
  const message = failure(summary, [path], address) ?? (address === null ? "nothing was written" : null);
  if (message !== null) return report(summary, { path, message });
  return report(summary, { ok: !writeFailed(summary), address, path, documentCreated: existing === null, tags, notes });
}

// ---------------------------------------------------------------------------
// Checking citations
// ---------------------------------------------------------------------------

/** A reference that does not hold, and why, in words the caller can act on. */
export interface CitationProblem {
  /** `src/a.ts:3-5`, or `src/a.test.ts "name"` for a test. */
  readonly reference: string;
  readonly kind: "path" | "range" | "quote" | "test";
  readonly reason: string;
}

export interface CheckedCitations {
  /** The code references that hold, with the source's own text as the quote. */
  readonly sources: SourceReference[];
  readonly tests: TestReference[];
  readonly problems: CitationProblem[];
  /** HEAD when every cited code file is committed and unchanged there; null when one is only in the working tree, or without Git. */
  readonly commit: string | null;
}

interface CitedSource {
  readonly path: string;
  readonly lines: readonly [number, number];
  readonly quote?: string | undefined;
}

/**
 * Checks references mechanically, as a run checks a model's (NEW-04): the
 * file exists, the range is inside it and the quote is inside the range; a
 * test's file exists and holds its name. Nothing is run and no test's result
 * is known. A file that is clean against HEAD is read from HEAD; any other
 * from the working tree, where an agent has usually just written it.
 *
 * A file project.toml excludes or Git ignores cannot be cited (PRV-01), nor
 * one outside the project or under `.speckeeper/`. Nor can text the project
 * redacts: a quote is kept in the evidence, which is committed (PRV-06).
 */
export async function checkCitations(project: Pick<Project, "projectRoot" | "exclude" | "redact">, code: readonly CitedSource[], tests: readonly TestReference[]): Promise<CheckedCitations> {
  const paths = [...new Set([...code.map((c) => c.path), ...tests.map((t) => t.path)])];
  const repository = paths.length > 0 ? await openRepository(project.projectRoot) : null;
  const head = await headCommit(repository);
  const blocked = new Map<string, string>();
  for (const path of paths) {
    if (path === STATE_DIR || path.startsWith(`${STATE_DIR}/`)) blocked.set(path, `${path} is SpecKeeper's own state, not code`);
    else if (isExcluded(project, path)) blocked.set(path, `${path} is excluded in project.toml and cannot be cited`);
  }
  const open = paths.filter((p) => !blocked.has(p));
  const states = repository ? await fileStates(repository, open) : new Map<string, "clean" | "modified" | "untracked">();
  const visible = repository ? await notIgnored(repository, open) : new Set(open);
  const clean = head === UNKNOWN_REVISION ? [] : open.filter((p) => states.get(p) === "clean");
  const blobs = repository && clean.length > 0 ? await readBlobs(repository, clean.map((path) => ({ commit: head, path }))) : [];
  const committed = new Map(clean.flatMap((path, i): [string, Buffer][] => (blobs[i] ? [[path, blobs[i]]] : [])));

  const texts = new Map<string, string>();
  for (const path of open) {
    // A regular file in the working tree, reached through no link; its text from HEAD when it is unchanged there.
    const present = await readInside(project.projectRoot, path);
    const bytes = present === null ? null : (committed.get(path) ?? present);
    if (bytes === null) blocked.set(path, `${path} does not exist in the project, or is not a regular file`);
    else if (!committed.has(path) && !visible.has(path)) blocked.set(path, `${path} is ignored by Git and cannot be cited`);
    else if (bytes.length > MAX_CITED_BYTES) blocked.set(path, `${path} is larger than ${MAX_CITED_BYTES} bytes`);
    else if (bytes.includes(0)) blocked.set(path, `${path} is a binary file`);
    else texts.set(path, bytes.toString("utf8"));
  }

  const problems: CitationProblem[] = [];
  const sources: SourceReference[] = [];
  const redactor = createRedactor(project.redact);
  for (const c of code) {
    const reference = at(c);
    const text = texts.get(c.path);
    if (text === undefined) {
      problems.push({ reference, kind: "path", reason: blocked.get(c.path)! });
      continue;
    }
    const total = text.split(/\r\n|\r|\n/).length - (/(\r\n|\r|\n)$/.test(text) ? 1 : 0);
    const cited = sourceLines(text, c.lines);
    if (cited === null) {
      problems.push({ reference, kind: "range", reason: `${c.path} has ${total} ${total === 1 ? "line" : "lines"}, so lines ${c.lines[0]}-${c.lines[1]} are not in it` });
      continue;
    }
    if (c.quote === undefined) {
      sources.push({ path: c.path, lines: [c.lines[0], c.lines[1]] });
      continue;
    }
    const found = findQuote(cited.replace(/\r\n?/g, "\n"), c.quote);
    if (found !== null) {
      // Compared in the whole file, redacted: a secret of several lines is not recognizable by one of them.
      const shown = sourceLines(redactor.text(text), c.lines);
      if (shown === null || findQuote(shown.replace(/\r\n?/g, "\n"), found) === null) {
        problems.push({ reference, kind: "quote", reason: "the quote holds a secret this project redacts, and quotes are committed with the evidence; quote other text from these lines" });
        continue;
      }
      sources.push({ path: c.path, lines: [c.lines[0], c.lines[1]], quote: found });
      continue;
    }
    const elsewhere = /[\p{L}\p{N}]/u.test(c.quote) ? locateQuote(text, c.quote) : null;
    problems.push({
      reference,
      kind: "quote",
      reason: !/[\p{L}\p{N}]/u.test(c.quote)
        ? "the quote holds no letter or digit, so it shows nothing; quote the code that carries the behavior"
        : elsewhere
          ? `the quote is not in lines ${c.lines[0]}-${c.lines[1]} of ${c.path}; it is at lines ${elsewhere[0]}-${elsewhere[1]}`
          : `the quote is not in ${c.path}: it must be text of the file, exact apart from indentation and line endings`,
    });
  }
  const named: TestReference[] = [];
  for (const t of tests) {
    const reference = `${t.path} "${t.name}"`;
    const text = texts.get(t.path);
    if (text === undefined) problems.push({ reference, kind: "path", reason: blocked.get(t.path)! });
    else if (!testNamed(text, t.name)) problems.push({ reference, kind: "test", reason: `${t.path} holds no test named "${t.name}"` });
    else named.push({ path: t.path, name: t.name });
  }
  const codePaths = [...new Set(code.map((c) => c.path))];
  const allCommitted = codePaths.length > 0 && codePaths.every((p) => committed.has(p));
  return { sources, tests: named, problems, commit: allCommitted ? head : null };
}

// ---------------------------------------------------------------------------
// Mark implemented, and take it back
// ---------------------------------------------------------------------------

/** With the citations of other rules that were repaired beside it (CITE-03) and the slices it completed (BUILD-07); none when nothing was recorded. */
export interface ImplementReport extends CarriedRepairs, CarriedSlices {
  readonly command: "implement";
  readonly ok: boolean;
  /** The rule that was taken. */
  readonly address: string;
  /** A sentence naming the address, when it is not the one given (ADDR-02); null when it is. */
  readonly taken: string | null;
  /**
   * - `recorded`: the citations were written (for a dry run, would be).
   * - `unchanged`: exactly these citations were recorded already.
   * - `cleared`: the citations were removed.
   * - `refused`: nothing was written; `message` and `problems` say why.
   */
  readonly outcome: "recorded" | "unchanged" | "cleared" | "refused";
  /** The rule's status after this; null when it was refused. `test-named` means a named test exists, never that it passes. */
  readonly status: RequirementStatus | null;
  readonly message: string | null;
  /** Every reference that did not hold. Nothing is recorded while there is one. */
  readonly problems: readonly CitationProblem[];
  readonly code: readonly SourceReference[];
  readonly tests: readonly TestReference[];
  /** Where the cited code was when it was checked: the commit it is committed at, or the working tree. Null when refused or cleared. */
  readonly codeState: { readonly committed: boolean; readonly commit: string | null } | null;
  readonly write: WriteSummary;
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Records the code that implements a confirmed rule, and optionally the
 * tests that cover it. Every reference is checked first (`checkCitations`),
 * and nothing is recorded unless all of them hold. The Markdown is not
 * touched: status lives in the evidence.
 *
 * `code` replaces the cited code; left out, what is recorded is checked
 * again and kept. `tests` replaces the named tests; left out, they stay.
 *
 * Only a confirmed rule can be marked. An observed rule is the tool's own
 * account of code it read, and its citations belong to the run that wrote
 * it: confirm it first. A disputed rule is one the code contradicts: a
 * person settles that with `speckeeper resolve`, and marking it implemented
 * would hide the disagreement.
 */
export async function markImplemented(project: Project, input: MarkImplementedInput, options: RequirementActionOptions = {}): Promise<ImplementReport> {
  const acting = options.acting ?? { via: "cli", tool: "implement" };
  const address = typeof input.address === "string" ? input.address : "";
  const report = (summary: WriteSummary, more: Partial<ImplementReport>): ImplementReport => ({
    command: "implement", ok: false, address, taken: null, outcome: "refused", status: null, message: null, problems: [], code: [], tests: [], codeState: null, repaired: NO_REPAIRS.repaired, ambiguous: NO_REPAIRS.ambiguous, repairNote: null, ...NO_SLICES, write: summary, ...more,
  });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = MarkImplementedSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeInput(parsed.error) });

  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const found = locate(set, parsed.data.address);
  if ("problem" in found) return report(await nothing(), { message: found.problem });
  const { document, rule, address: name, taken } = found;
  // From here on every result names the rule that was taken.
  const answer = (summary: WriteSummary, more: Partial<ImplementReport>): ImplementReport => report(summary, { address: name, taken, ...more });
  const file = evidence.get(document.id!);
  if (file && !file.ok) return answer(await nothing(), { message: `the evidence of ${document.id} cannot be read: ${file.message}; run \`speckeeper check\`` });
  // Citations recorded for other wording of a confirmed rule are not this rule's (PLAN-02).
  const entry = evidenceInForce(rule, file?.ok ? (file.file.rules[rule.id!] ?? null) : null);
  // An observed rule someone typed, with no citation yet, is cited the same way: there is no run whose citations these would replace.
  const typed = rule.label === "observed" && (entry === null || (entry.origin === "hand" && entry.sources.length === 0) || entry.implemented !== undefined);
  const refusal = typed ? null : notMarkable(rule, name);
  if (refusal) return answer(await nothing(), { message: refusal });
  const code = parsed.data.code ?? entry?.sources ?? [];
  if (code.length === 0) return answer(await nothing(), { message: "no code is cited for this rule yet; cite it with a path, a line range and a quote before naming a test" });
  const tests = parsed.data.tests ?? entry?.tests ?? [];

  const checked = await checkCitations(project, code, tests);
  // Tests that were recorded before and are not restated stay as pointers, found or not.
  const problems = parsed.data.tests === undefined ? checked.problems.filter((p) => p.kind !== "test" && !tests.some((t) => p.reference === `${t.path} "${t.name}"`)) : checked.problems;
  if (problems.length > 0) {
    return answer(await nothing(), {
      problems,
      message: `${problems.length === 1 ? "a reference does" : `${problems.length} references do`} not hold, so nothing was recorded: ${problems.map((p) => `${p.reference}: ${p.reason}`).join("; ")}`,
    });
  }
  const keptTests = parsed.data.tests === undefined ? [...tests] : checked.tests;
  const time = (options.now?.() ?? new Date()).toISOString();
  const implemented: Implementation = {
    commit: checked.commit,
    by: acting.via === "agent" ? "agent" : "person",
    tool: acting.tool,
    time,
    ...(acting.client === undefined ? {} : { client: acting.client }),
    ...(parsed.data.note === undefined ? {} : { note: parsed.data.note }),
  };
  const head = await headCommit(await openRepository(project.projectRoot));
  const update: EvidenceUpdate = (current, now) => {
    const digest = digestText(now.text);
    const base: EvidenceDraft = current ?? { origin: "hand", commit: head, time, model: null, sources: [], tests: [] };
    const { digest: _, ...rest } = base as RuleEvidence;
    // Words a person changed since they were recorded are a person's (DOC-08).
    const reworded = current !== null && current.digest !== digest;
    const before = current?.implemented;
    const same = before !== undefined && sameJson({ ...before, time: null }, { ...implemented, time: null }) && sameJson(current!.sources, checked.sources) && sameJson(current!.tests, keptTests);
    return {
      ...rest,
      ...(reworded ? { origin: "hand" as const, model: null } : {}),
      // The commit the citations were read from; the working tree has none.
      commit: checked.commit ?? UNKNOWN_REVISION,
      digest,
      sources: checked.sources,
      tests: keptTests,
      implemented: same ? before : implemented,
    };
  };

  const args = [
    name,
    ...(parsed.data.code ?? []).flatMap((c) => ["--code", at(c), "--quote", oneLine(c.quote)]),
    ...(parsed.data.tests ?? []).flatMap((t) => ["--test", `${t.path}::${t.name}`]),
    ...(parsed.data.note === undefined ? [] : ["--note", parsed.data.note]),
  ];
  const summary = await write(project, document.path, { [rule.id!]: update }, options, acting.tool, args);
  const message = failure(summary, [document.path, ...summary.filesSkipped.map((f) => f.path)], name);
  if (message !== null) return answer(summary, { message });
  const status: RequirementStatus = checked.tests.length > 0 ? "test-named" : "implemented";
  // Code was cited, so the code changed: the citations of other rules follow what only moved (CITE-03).
  const { repaired, ambiguous, repairNote } = await repairBeside(project, { dryRun: options.dryRun, yes: options.yes, confirm: options.confirm, lock: options.lock, now: options.now });
  // BUILD-07: after the repairs, so that a slice is not held open by a citation that only moved.
  const slices = options.dryRun ? NO_SLICES : await slicesBeside(project, name);
  return answer(summary, {
    ok: !writeFailed(summary),
    ...slices,
    repaired,
    ambiguous,
    repairNote,
    outcome: summary.outcome === "unchanged" ? "unchanged" : "recorded",
    status,
    code: checked.sources,
    tests: keptTests,
    codeState: { committed: checked.commit !== null, commit: checked.commit },
  });
}

/**
 * Takes back what `markImplemented` recorded: the rule cites no code and no
 * test afterwards, so it is unimplemented again. For a mark that was wrong.
 * To cite other code instead, call `markImplemented` again: it replaces.
 * Only for a confirmed rule, as marking is.
 */
export async function clearImplementation(project: Project, input: ClearImplementationInput, options: RequirementActionOptions = {}): Promise<ImplementReport> {
  const acting = options.acting ?? { via: "cli", tool: "implement" };
  const address = typeof input.address === "string" ? input.address : "";
  const report = (summary: WriteSummary, more: Partial<ImplementReport>): ImplementReport => ({
    command: "implement", ok: false, address, taken: null, outcome: "refused", status: null, message: null, problems: [], code: [], tests: [], codeState: null, repaired: NO_REPAIRS.repaired, ambiguous: NO_REPAIRS.ambiguous, repairNote: null, ...NO_SLICES, write: summary, ...more,
  });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = ClearImplementationSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeInput(parsed.error) });
  const found = locate(await loadSpecSet(project), parsed.data.address);
  if ("problem" in found) return report(await nothing(), { message: found.problem });
  const { document, rule, address: name, taken } = found;
  const answer = (summary: WriteSummary, more: Partial<ImplementReport>): ImplementReport => report(summary, { address: name, taken, ...more });
  const refusal = notMarkable(rule, name);
  if (refusal) return answer(await nothing(), { message: refusal });

  const update: EvidenceUpdate = (current) => {
    if (current === null) return null;
    const { digest: _, implemented: __, ...rest } = current;
    return { ...rest, digest: current.digest, sources: [], tests: [] };
  };
  const args = [name, "--clear", ...(parsed.data.note === undefined ? [] : ["--note", parsed.data.note])];
  const summary = await write(project, document.path, { [rule.id!]: update }, options, acting.tool, args);
  const message = failure(summary, [document.path, ...summary.filesSkipped.map((f) => f.path)], name);
  if (message !== null) return answer(summary, { message });
  return answer(summary, { ok: !writeFailed(summary), outcome: summary.outcome === "unchanged" ? "unchanged" : "cleared", status: "unimplemented" });
}

function notMarkable(rule: SpecItem, address: string): string | null {
  if (isArchived(rule)) return "the rule is archived";
  if (rule.label === "observed") {
    return `the rule is observed: it is the tool's account of code it read, and its citations belong to the run that wrote it. If it is a decision, confirm it first with \`speckeeper confirm ${address}\``;
  }
  if (rule.label === "disputed") {
    return `the rule is disputed: the code contradicts it, and a person settles that with \`speckeeper resolve ${address}\`. Marking it implemented would hide the disagreement`;
  }
  return rule.label === "confirmed" ? null : `the rule is ${rule.label}`;
}

/** An evidence-only write: the Markdown stays byte for byte, so uncommitted changes in it do not matter. */
function write(project: Project, path: string, evidence: Record<string, EvidenceUpdate>, options: RequirementActionOptions, command: string, args: readonly string[]): Promise<WriteSummary> {
  return applyAsRun(
    project,
    { documents: [{ path, evidence }] },
    {
      dryRun: options.dryRun,
      yes: options.yes,
      confirm: options.confirm,
      lock: options.lock,
      now: options.now,
      observe: options.observe,
      command,
      args,
      actor: "person",
      allowDirty: true,
      review: (written, run) => {
        for (const s of written.rules.skipped) run.error(s.message, formatAddress(s.documentId, s.ruleId));
      },
    },
  );
}
