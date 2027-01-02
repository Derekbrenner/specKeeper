/**
 * Decisions and open questions: the one place per project for the few
 * choices that shape the product, and for behavior nobody has decided on.
 *
 * They live in the project's document of kind `decision`, which the format
 * has had from the start (DOC-01), in two sections of a fixed shape:
 *
 *     ## Decisions
 *
 *     ### Speech engines
 *
 *     - **Choice today:** ...
 *     - **Why:** ...
 *     - **Depends on it:** ...
 *     - **Change it in:** ...
 *     - **Rules:** app.speech#VOICE-01
 *
 *     Optional Markdown: shipped text, or a summary and a pointer.
 *
 *     ## Open questions
 *
 *     ### Late cancel
 *
 *     - **Question:** ...
 *     - **Today:** ...
 *     - **Rules:** app.jobs#JOB-03
 *
 * One entry per decision, found by its title; not a rule per detail. Entries
 * are prose, so a person edits them freely: an entry is rewritten only when
 * it is recorded again, and the others keep their text, apart from the blank
 * lines between entries.
 */
import { loadSpecSet, parseAddress, resolveRule } from "../documents/index.ts";
import type { SpecDocument, SpecSet } from "../documents/index.ts";
import type { EditOperation } from "../edits/index.ts";
import type { Project } from "../project/index.ts";
import { documentPathFor } from "../requirements/index.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { WriteSummary } from "../write/index.ts";
import { actingOf, describeIssues, runOptions } from "./common.ts";
import type { AuthoringOptions } from "./common.ts";
import { RecordDecisionsSchema } from "./schema.ts";
import type { RecordDecisionsInput } from "./schema.ts";

export const DECISIONS_HEADING = "Decisions";
export const QUESTIONS_HEADING = "Open questions";
export const DECISIONS_TITLE = "Decisions and open questions";
export const DECISIONS_INTENT =
  "The few choices that shape this product and that a rebuilder would otherwise have to rediscover, each with why it was made and where to change it, followed by the questions nobody has decided yet. One entry per decision; exact values and rules are in the other documents.";

const DECISION_FIELDS = [
  ["choice", "Choice today"],
  ["why", "Why"],
  ["depends_on", "Depends on it"],
  ["change_in", "Change it in"],
] as const;
const QUESTION_FIELDS = [
  ["question", "Question"],
  ["today", "Today"],
] as const;
const RULES_LABEL = "Rules";

export interface Decision {
  readonly title: string;
  readonly choice: string;
  readonly why: string;
  readonly depends_on: string;
  readonly change_in: string;
  /** Markdown under the entry; empty when there is none. */
  readonly detail: string;
  readonly rules: readonly string[];
}

export interface OpenQuestion {
  readonly title: string;
  readonly question: string;
  readonly today: string;
  readonly rules: readonly string[];
}

export interface DecisionRecord {
  /** The decisions document; null when the project has none yet. */
  readonly document: string | null;
  readonly path: string | null;
  readonly decisions: readonly Decision[];
  readonly questions: readonly OpenQuestion[];
  /** Worth knowing, such as a second decisions document. */
  readonly notes: readonly string[];
}

interface RawEntry {
  readonly title: string;
  /** The entry's lines after its heading, without blank lines at either end. */
  readonly text: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** True for each line that is outside fenced code. */
function outsideCode(lines: readonly string[]): boolean[] {
  let fence: string | null = null;
  return lines.map((line) => {
    const m = FENCE.exec(line);
    if (fence === null) {
      if (m) fence = m[1]![0]!.repeat(m[1]!.length);
      return m === null;
    }
    if (m && m[1]!.startsWith(fence) && line.trim() === m[1]) fence = null;
    return false;
  });
}

/** A line that would end the entry or the section it is in: a heading of level 1 to 3 outside code. */
export function breaksEntry(markdown: string): boolean {
  const lines = markdown.split("\n");
  const open = outsideCode(lines);
  return lines.some((line, i) => open[i] && /^ {0,3}#{1,3}(?:\s|$)/.test(line));
}

/** A section's body as what stands before the first entry and the entries, each from its `###` heading. */
export function splitEntries(body: string): { preamble: string; entries: RawEntry[] } {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const open = outsideCode(lines);
  const starts = lines.flatMap((line, i) => (open[i] && /^ {0,3}###\s+\S/.test(line) ? [i] : []));
  const trim = (part: readonly string[]): string => part.join("\n").replace(/^\n+/, "").replace(/\s+$/, "");
  return {
    preamble: trim(lines.slice(0, starts[0] ?? lines.length)),
    entries: starts.map((at, n) => ({
      title: lines[at]!.replace(/^ {0,3}###\s+/, "").replace(/\s+#+\s*$/, "").trim(),
      text: trim(lines.slice(at + 1, starts[n + 1] ?? lines.length)),
    })),
  };
}

/** The leading `- **Label:** value` lines of an entry by label, and what follows them. */
function readFields(text: string): { fields: Map<string, string>; detail: string } {
  const lines = text.split("\n");
  const fields = new Map<string, string>();
  let at = 0;
  for (; at < lines.length; at += 1) {
    const line = lines[at]!;
    if (line.trim() === "") continue;
    const m = /^[-*+]\s+\*\*(.+?):\*\*\s*(.*)$/.exec(line) ?? /^[-*+]\s+\*\*(.+?)\*\*:\s*(.*)$/.exec(line);
    if (!m) break;
    fields.set(m[1]!.trim().toLowerCase(), m[2]!.trim());
  }
  return { fields, detail: lines.slice(at).join("\n").replace(/\s+$/, "") };
}

const addresses = (value: string | undefined): string[] => (value ?? "").split(/[,\s]+/).map((a) => a.replace(/^`|`$/g, "")).filter((a) => parseAddress(a)?.localId != null);
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

function readDecision(raw: RawEntry): Decision {
  const { fields, detail } = readFields(raw.text);
  const get = (label: string): string => fields.get(label.toLowerCase()) ?? "";
  return { title: raw.title, choice: get("Choice today"), why: get("Why"), depends_on: get("Depends on it"), change_in: get("Change it in"), detail, rules: addresses(fields.get("rules")) };
}

function readQuestion(raw: RawEntry): OpenQuestion {
  const { fields, detail } = readFields(raw.text);
  const get = (label: string): string => fields.get(label.toLowerCase()) ?? "";
  // An entry written by hand as a paragraph is still a question: its text is what it asks.
  return { title: raw.title, question: get("Question") || (fields.size === 0 ? detail.replace(/\s+/g, " ") : ""), today: get("Today"), rules: addresses(fields.get("rules")) };
}

function renderEntry(title: string, fields: readonly (readonly [string, string])[], rules: readonly string[], detail: string): string {
  const lines = [`### ${title}`, "", ...fields.filter(([, value]) => value !== "").map(([label, value]) => `- **${label}:** ${value}`), ...(rules.length > 0 ? [`- **${RULES_LABEL}:** ${rules.join(", ")}`] : [])];
  const more = detail.replace(/\r\n?/g, "\n").replace(/^\n+/, "").replace(/\s+$/, "");
  return more === "" ? lines.join("\n") : `${lines.join("\n")}\n\n${more}`;
}

const renderDecision = (d: Decision): string => renderEntry(d.title, DECISION_FIELDS.map(([key, label]) => [label, d[key]] as const), d.rules, d.detail);
const renderQuestion = (q: OpenQuestion): string => renderEntry(q.title, QUESTION_FIELDS.map(([key, label]) => [label, q[key]] as const), q.rules, "");

function sectionText(doc: SpecDocument, heading: string): string | null {
  const section = doc.sections.find((s) => s.name === heading);
  return section ? Buffer.from(doc.bytes.subarray(section.headingSpan.end, section.span.end)).toString("utf8").replace(/\r\n?/g, "\n") : null;
}

/** The documents of kind `decision`, the one to write to first: by path. */
function decisionDocuments(set: SpecSet): SpecDocument[] {
  return set.documents.filter((d) => d.id !== null && d.meta?.kind === "decision" && set.byId.get(d.id)!.length === 1).sort((a, b) => (a.path < b.path ? -1 : 1));
}

function several(found: readonly SpecDocument[]): string[] {
  return found.length > 1 ? [`${found.length} documents are of kind decision (${found.map((d) => d.id).join(", ")}); entries are recorded in ${found[0]!.id}. One place per project is the point: merge the others into it`] : [];
}

export function decisionsOf(set: SpecSet): DecisionRecord {
  const found = decisionDocuments(set);
  const home = found[0] ?? null;
  return {
    document: home?.id ?? null,
    path: home?.path ?? null,
    decisions: found.flatMap((d) => splitEntries(sectionText(d, DECISIONS_HEADING) ?? "").entries.map(readDecision)),
    questions: found.flatMap((d) => splitEntries(sectionText(d, QUESTIONS_HEADING) ?? "").entries.map(readQuestion)),
    notes: several(found),
  };
}

export async function listDecisions(project: Project): Promise<DecisionRecord> {
  return decisionsOf(await loadSpecSet(project));
}

/** Where a project's decisions document goes when it has none: beside the product document, else beside the others. */
export function defaultDecisionsId(set: SpecSet): string {
  const ids = set.documents.flatMap((d) => (d.id === null ? [] : [d.id]));
  const product = set.documents.find((d) => d.meta?.kind === "product")?.id;
  const namespace = (id: string): string[] => id.split(".").slice(0, -1);
  let shared = product != null ? namespace(product) : ids.length > 0 ? namespace(ids[0]!) : [];
  if (product == null) for (const id of ids) shared = shared.filter((part, i) => namespace(id)[i] === part && shared.slice(0, i).every((p, j) => namespace(id)[j] === p));
  return [...shared, "decisions"].join(".");
}

export interface RecordedEntry {
  readonly kind: "decision" | "question";
  readonly title: string;
  readonly outcome: "added" | "updated" | "removed" | "unchanged" | "refused";
  readonly message: string | null;
}

export interface RecordDecisionsReport {
  readonly ok: boolean;
  readonly document: string | null;
  readonly path: string | null;
  readonly documentCreated: boolean;
  readonly results: readonly RecordedEntry[];
  /** Why nothing was written; null when it was, or nothing needed writing. */
  readonly message: string | null;
  readonly write: WriteSummary;
}

/**
 * Adds, updates or takes out decisions and open questions, by title. A field
 * left out keeps what the entry has; a new decision needs all four, a new
 * question its question and what happens today. All or nothing: when one
 * entry is refused, nothing is written and each says why.
 */
export async function recordDecisions(project: Project, input: RecordDecisionsInput, options: AuthoringOptions = {}): Promise<RecordDecisionsReport> {
  const acting = actingOf(options, "decide");
  const report = (write: WriteSummary, more: Partial<RecordDecisionsReport>): RecordDecisionsReport => ({ ok: false, document: null, path: null, documentCreated: false, results: [], message: null, write, ...more });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = RecordDecisionsSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeIssues(parsed.error) });
  const data = parsed.data;

  const set = await loadSpecSet(project);
  const found = decisionDocuments(set);
  const home = found[0] ?? null;
  const id = home?.id ?? data.document ?? defaultDecisionsId(set);
  if (home === null && set.byId.has(id)) return report(await nothing(), { message: `${id} exists and is not of kind decision; pass document with another ID for the decisions document` });
  const path = home?.path ?? documentPathFor(project.specRoot, id);

  const results: RecordedEntry[] = [];
  /** The rules an entry names, by the addresses taken for them (ADDR-01 to ADDR-03), and what to say about it. */
  const pointed = (given: readonly string[] | undefined): { rules?: string[]; problem: string | null; note: string | null } => {
    if (given === undefined) return { problem: null, note: null };
    const found = given.map((a) => ({ given: a, rule: resolveRule(set, a) }));
    const shared = found.flatMap(({ rule }) => (!rule.ok && rule.candidates.length > 0 ? [rule.message] : []));
    const missing = found.flatMap(({ given: a, rule }) => (!rule.ok && rule.candidates.length === 0 ? [a] : []));
    const problems = [...(missing.length > 0 ? [`no rule in force has the address ${missing.join(", ")}`] : []), ...shared];
    const taken = found.flatMap(({ rule }) => (rule.ok && rule.taken !== null ? [rule.taken] : []));
    return { rules: [...new Set(found.flatMap(({ rule }) => (rule.ok ? [rule.address] : [])))], problem: problems.length > 0 ? problems.join("; ") : null, note: taken.length > 0 ? taken.join("; ") : null };
  };

  /** Applies the given entries to one section and returns its new body. */
  function merge<T extends { title: string }>(
    kind: RecordedEntry["kind"],
    heading: string,
    given: readonly { title: string; remove?: boolean | undefined; rules?: string[] | undefined }[],
    read: (raw: RawEntry) => T,
    build: (given: never, before: T | null) => T | string,
    render: (entry: T) => string,
  ): string | null {
    const before = home ? (sectionText(home, heading) ?? "") : "";
    const { preamble, entries } = splitEntries(before);
    const parts = entries.map((e) => ({ title: e.title, text: `### ${e.title}\n\n${e.text}`.replace(/\s+$/, "") }));
    let changed = false;
    for (const item of given) {
      const at = parts.findIndex((p) => same(p.title, item.title));
      const result = (outcome: RecordedEntry["outcome"], message: string | null = null): void => void results.push({ kind, title: item.title, outcome, message });
      if (item.remove) {
        if (at < 0) result("unchanged", "there is no such entry");
        else {
          parts.splice(at, 1);
          changed = true;
          result("removed");
        }
        continue;
      }
      const { problem, note, ...rules } = pointed(item.rules);
      const built = problem ?? build({ ...item, ...rules } as never, at < 0 ? null : read(entries.find((e) => same(e.title, item.title))!));
      if (typeof built === "string") {
        result("refused", built);
        continue;
      }
      const text = render(built);
      if (at < 0) parts.push({ title: built.title, text });
      else if (parts[at]!.text === text) {
        result("unchanged", note);
        continue;
      } else parts[at] = { title: built.title, text };
      changed = true;
      result(at < 0 ? "added" : "updated", note);
    }
    // A new decisions document gets both sections, so that the place for each exists.
    if (!changed && home !== null) return null;
    return [...(preamble === "" ? [] : [preamble]), ...parts.map((p) => p.text)].join("\n\n");
  }

  const decisions = merge<Decision>(
    "decision",
    DECISIONS_HEADING,
    data.decisions ?? [],
    readDecision,
    (given: NonNullable<typeof data.decisions>[number], before) => {
      const next: Decision = {
        title: before?.title ?? given.title,
        choice: given.choice ?? before?.choice ?? "",
        why: given.why ?? before?.why ?? "",
        depends_on: given.depends_on ?? before?.depends_on ?? "",
        change_in: given.change_in ?? before?.change_in ?? "",
        detail: given.detail ?? before?.detail ?? "",
        rules: given.rules ?? before?.rules ?? [],
      };
      const missing = DECISION_FIELDS.filter(([key]) => next[key] === "").map(([key]) => key);
      if (missing.length > 0) return `a decision needs ${missing.join(", ")}: the choice today, why, what depends on it and where to change it`;
      if (breaksEntry(next.detail.replace(/\r\n?/g, "\n"))) return "detail must not hold a heading of level 1 to 3 (#, ##, ###) outside fenced code: it would start another entry or section. Use #### or put shipped text in a fenced block";
      return next;
    },
    renderDecision,
  );
  const questions = merge<OpenQuestion>(
    "question",
    QUESTIONS_HEADING,
    data.questions ?? [],
    readQuestion,
    (given: NonNullable<typeof data.questions>[number], before) => {
      const next: OpenQuestion = { title: before?.title ?? given.title, question: given.question ?? before?.question ?? "", today: given.today ?? before?.today ?? "", rules: given.rules ?? before?.rules ?? [] };
      const missing = QUESTION_FIELDS.filter(([key]) => next[key] === "").map(([key]) => key);
      return missing.length > 0 ? `an open question needs ${missing.join(" and ")}: what is to be decided, and what happens today` : next;
    },
    renderQuestion,
  );

  const refused = results.filter((r) => r.outcome === "refused");
  if (refused.length > 0) {
    return report(await nothing(), { document: home?.id ?? null, path: home?.path ?? null, results, message: `nothing was written: ${refused.map((r) => `${r.title}: ${r.message}`).join("; ")}` });
  }
  const steps: { operation: EditOperation }[] = [];
  if (home === null) steps.push({ operation: { op: "set-section", heading: "Intent", body: DECISIONS_INTENT } });
  if (decisions !== null) steps.push({ operation: { op: "set-section", heading: DECISIONS_HEADING, body: decisions } });
  if (questions !== null) steps.push({ operation: { op: "set-section", heading: QUESTIONS_HEADING, body: questions } });
  const product = set.documents.find((d) => d.meta?.kind === "product")?.id;
  const create = home ? {} : { create: { id, kind: "decision" as const, title: DECISIONS_TITLE, links: product == null ? [] : [{ rel: "related_to" as const, target: product }] } };
  const write = await applyAsRun(project, { documents: [{ path, ...create, steps }] }, { ...runOptions(options), command: acting.tool, args: results.map((r) => `${r.kind}:${r.title}`) });
  const skipped = write.filesSkipped.find((f) => f.path === path);
  const message = skipped ? `${path}: ${skipped.message}` : write.outcome === "declined" ? "the change was not confirmed: this folder is not in a Git repository, so it needs --yes" : null;
  if (message !== null) return report(write, { document: home?.id ?? null, path, results: results.map((r) => ({ ...r, outcome: "refused", message })), message });
  return report(write, { ok: !writeFailed(write), document: id, path, documentCreated: home === null, results, message: several(found)[0] ?? null });
}
