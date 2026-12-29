/**
 * What `check` reports, and beside it what the playbook expects of a
 * documented project and is missing. The second part is advice, never an
 * error: a project may have reasons, and a person decides.
 */
import { activeRules, examplesFor, formatAddress, loadSpecSet, parseAddress, resolveAddress, tagsFor } from "../documents/index.ts";
import type { SpecDocument, SpecSet } from "../documents/index.ts";
import { isRuleSection } from "../edits/index.ts";
import { inspectEvidence, loadEvidence } from "../evidence/index.ts";
import type { EvidenceMap } from "../evidence/index.ts";
import type { Project } from "../project/index.ts";
import { inspectTags } from "../requirements/index.ts";
import { REFINES } from "./common.ts";
import { DECISIONS_HEADING, QUESTIONS_HEADING, decisionsOf } from "./decisions.ts";

export type AdviceCode =
  | "no-documents"
  | "no-product-document"
  | "rule-without-example"
  | "document-without-paths"
  | "implementation-detail"
  | "no-decisions"
  | "decision-incomplete"
  | "unknown-rule-named"
  | "documentation-only"
  | "observed-without-citation"
  | "no-rebuild-test";

export interface Advice {
  readonly code: AdviceCode;
  /** The document or rule it is about; null for the project. */
  readonly subject: string | null;
  readonly message: string;
}

export interface ProjectCheck {
  /** False when `check` has an error. Advice never makes it false. */
  readonly ok: boolean;
  readonly counts: { readonly documents: number; readonly rules: number; readonly errors: number; readonly notes: number; readonly advice: number; readonly decisions: number; readonly open_questions: number };
  /** As `speckeeper check` prints them. */
  readonly diagnostics: readonly { readonly severity: string; readonly code: string; readonly message: string; readonly path: string; readonly line: number }[];
  readonly advice: readonly Advice[];
}

const CODE_FILE = /(?<![\w/.-])[\w./-]*\w\.(?:py|pyi|ts|tsx|js|jsx|mjs|cjs|go|rs|java|kt|rb|php|cs|c|cc|cpp|h|hpp|swift|m|scala|sh|sql|html|css|scss|vue|svelte|toml|yaml|yml|json|ini|lock)\b/g;
const CALL = /(?<![\w.])[A-Za-z_][\w.]*\(\)/g;
const DOCUMENTATION = /\.(?:md|markdown|mdx|txt|rst|adoc)$/i;

/** File and function names in text meant to be free of them. Text inside fenced code is skipped: an example of input may look like anything. */
export function implementationNames(markdown: string): string[] {
  let fenced = false;
  const found = new Set<string>();
  for (const line of markdown.split(/\r\n?|\n/)) {
    if (/^ {0,3}(?:`{3,}|~{3,})/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    for (const m of line.matchAll(CODE_FILE)) found.add(m[0]);
    for (const m of line.matchAll(CALL)) found.add(m[0]);
  }
  return [...found];
}

function prose(doc: SpecDocument): string {
  return doc.sections.filter((s) => !isRuleSection(s.name)).map((s) => Buffer.from(doc.bytes.subarray(s.headingSpan.end, s.span.end)).toString("utf8")).join("\n");
}

export function adviseSet(set: SpecSet, evidence: EvidenceMap): Advice[] {
  const advice: Advice[] = [];
  const say = (code: AdviceCode, subject: string | null, message: string): void => void advice.push({ code, subject, message });
  const documents = set.documents.filter((d) => d.id !== null && d.meta !== null && set.byId.get(d.id)!.length === 1);
  if (documents.length === 0) {
    say("no-documents", null, "the project has no specification yet; document_project says how to write one");
    return advice;
  }
  const product = documents.filter((d) => d.meta!.kind === "product");
  if (product.length === 0) say("no-product-document", null, "no document is of kind product: one should say what the project is for, for whom, what it does not do, how the specification is organized and when a rebuild counts as complete");
  else if (!product.some((d) => /rebuild|recreate|re-create|complete when/i.test(prose(d)))) {
    say("no-rebuild-test", product[0]!.id, "the product document does not say how the specification is organized or when a rebuild counts as complete");
  }

  for (const doc of documents) {
    const id = doc.id!;
    const kind = doc.meta!.kind;
    const rules = activeRules(doc).filter((r) => r.id !== null);
    const file = evidence.get(id);
    for (const rule of rules) {
      const address = formatAddress(id, rule.id!);
      if (examplesFor(doc, rule).length === 0) say("rule-without-example", address, "the rule has no example; every rule has one, with concrete values");
      const entry = file?.ok ? file.file.rules[rule.id!] : undefined;
      if (rule.label === "observed") {
        const sources = entry?.sources ?? [];
        if (sources.length === 0) say("observed-without-citation", address, "the rule is observed but cites no code, so nothing shows where it was read from");
        else if (sources.every((s) => DOCUMENTATION.test(s.path))) say("documentation-only", address, `the rule rests on documentation only (${[...new Set(sources.map((s) => s.path))].join(", ")}): cite the code that does it, or say in the rule's document that it is a claim of the documentation`);
      }
      for (const target of tagsFor(doc, rule.id!)[REFINES] ?? []) {
        const address2 = parseAddress(target);
        const found = address2 ? resolveAddress(set, address2) : null;
        if (!found || !found.ok || !found.rule) say("unknown-rule-named", address, `refines names ${target}, which is no rule in force`);
      }
    }
    if (rules.length > 0 && (doc.meta!.paths ?? []).length === 0 && kind !== "decision") {
      say("document-without-paths", id, "the document names no paths, so `sync` cannot tell which code changes concern it; give it the globs of the code it covers");
    }
    if (kind === "product" || kind === "behavior") {
      const names = [...new Set([...implementationNames(prose(doc)), ...rules.flatMap((r) => implementationNames([r.text, ...examplesFor(doc, r).map((e) => e.text)].join("\n")))])];
      if (names.length > 0) {
        say("implementation-detail", id, `a ${kind} document should hold for a rebuild in other technology, and this one names files or functions: ${names.slice(0, 8).join(", ")}${names.length > 8 ? `, and ${names.length - 8} more` : ""}. Say what a user or caller observes, and keep such names in the implementation document, unless a user depends on them`);
      }
    }
  }

  const record = decisionsOf(set);
  if (record.decisions.length === 0) {
    say("no-decisions", record.document, `no decision is recorded${record.document === null ? ": the project has no document of kind decision" : ""}. Record the few choices a rebuilder would otherwise have to rediscover (engines or models, shipped content, setup and run, platform), one entry each, with record_decisions`);
  }
  for (const d of record.decisions) {
    const missing = [["choice", d.choice], ["why", d.why], ["depends on it", d.depends_on], ["change it in", d.change_in]].filter(([, v]) => v === "").map(([k]) => k);
    if (missing.length > 0) say("decision-incomplete", `${DECISIONS_HEADING}: ${d.title}`, `the decision does not say ${missing.join(", ")}`);
  }
  for (const entry of [...record.decisions.map((d) => ({ where: DECISIONS_HEADING, ...d })), ...record.questions.map((q) => ({ where: QUESTIONS_HEADING, ...q }))]) {
    const gone = entry.rules.filter((a) => {
      const found = resolveAddress(set, parseAddress(a)!);
      return !found.ok || !found.rule;
    });
    if (gone.length > 0) say("unknown-rule-named", `${entry.where}: ${entry.title}`, `it names ${gone.join(", ")}, which ${gone.length === 1 ? "is no rule" : "are no rules"} in force`);
  }
  return advice;
}

/** `check` and the advice together, from the files as they are. Reads only. */
export async function checkProject(project: Project): Promise<ProjectCheck> {
  const set = await loadSpecSet(project);
  const evidence = await loadEvidence(project.projectRoot);
  const diagnostics = [...set.diagnostics, ...inspectEvidence(set, evidence), ...inspectTags(set, project.tagDimensions ?? [])]
    .map(({ severity, code, message, path, line }) => ({ severity, code, message, path, line }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  const advice = adviseSet(set, evidence);
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const record = decisionsOf(set);
  return {
    ok: errors === 0,
    counts: {
      documents: set.documents.length,
      rules: set.documents.reduce((n, d) => n + activeRules(d).length, 0),
      errors,
      notes: diagnostics.length - errors,
      advice: advice.length,
      decisions: record.decisions.length,
      open_questions: record.questions.length,
    },
    diagnostics,
    advice,
  };
}
