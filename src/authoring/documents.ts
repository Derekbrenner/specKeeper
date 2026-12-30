/**
 * Documents as an author works with them: list them, read one with its
 * prose, create one, write its prose sections, front matter and links, and
 * delete one that has no rule left. Each write is one recorded run.
 *
 * Prose is every `##` section except Requirements, Examples and History,
 * which hold rules and change only through operations on rules.
 */
import { activeRules, archivedRules, examplesFor, formatAddress, loadSpecSet, subSectionKey, tagsFor } from "../documents/index.ts";
import type { DocumentKind, SpecDocument, SpecSet } from "../documents/index.ts";
import { isRuleSection } from "../edits/index.ts";
import type { EditOperation } from "../edits/index.ts";
import { documentPathFor } from "../requirements/index.ts";
import type { Project } from "../project/index.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { WriteSummary } from "../write/index.ts";
import { REFINES, actingOf, describeIssues, runOptions } from "./common.ts";
import type { AuthoringOptions } from "./common.ts";
import { DECISIONS_HEADING, QUESTIONS_HEADING } from "./decisions.ts";
import { RemoveDocumentSchema, WriteDocumentSchema } from "./schema.ts";
import type { RemoveDocumentInput, WriteDocumentInput } from "./schema.ts";

export interface DocumentOutline {
  readonly id: string;
  readonly kind: string | null;
  readonly title: string | null;
  readonly status: string | null;
  /** The spec file, relative to the project root. */
  readonly path: string;
  /** Globs naming the code the document covers. */
  readonly paths: readonly string[];
  readonly links: readonly { readonly rel: string; readonly target: string }[];
  /** Headings of its `##` sections, in file order. */
  readonly sections: readonly string[];
  readonly rules: { readonly confirmed: number; readonly observed: number; readonly disputed: number; readonly archived: number };
  /** False when the file has errors that block writes; `check` names them. */
  readonly writable: boolean;
}

export interface DocumentRule {
  readonly address: string;
  readonly label: string;
  readonly text: string;
  readonly examples: readonly string[];
  /** The sub-section of Requirements the rule stands in, by its heading; absent for a rule above the first one. */
  readonly subsection?: string;
  /** The general rule this exact one restates with today's values, when it names one. */
  readonly refines?: readonly string[];
  /** Exact rules elsewhere that name this one as the rule they refine. */
  readonly refined_by?: readonly string[];
}

export interface DocumentDetail extends DocumentOutline {
  /** The prose sections with their Markdown, in file order. */
  readonly prose: readonly { readonly heading: string; readonly body: string }[];
  readonly requirements: readonly DocumentRule[];
  /** The sub-sections of Requirements in file order: the heading, the prose under it ("" for none) and the IDs of its rules in force. */
  readonly subsections: readonly { readonly name: string; readonly description: string; readonly rules: readonly string[] }[];
}

/** Documents that can be addressed: a readable ID that no other file uses. */
function addressable(set: SpecSet): SpecDocument[] {
  return set.documents.filter((d) => d.id !== null && set.byId.get(d.id)!.length === 1);
}

function outline(set: SpecSet, doc: SpecDocument): DocumentOutline {
  const active = activeRules(doc);
  const count = (label: string): number => active.filter((r) => r.label === label).length;
  return {
    id: doc.id!,
    kind: doc.meta?.kind ?? null,
    title: doc.meta?.title ?? null,
    status: doc.status,
    path: doc.path,
    paths: doc.meta?.paths ?? [],
    links: doc.links.map((l) => ({ rel: l.rel, target: l.target })),
    sections: doc.sections.map((s) => s.name),
    rules: { confirmed: count("confirmed"), observed: count("observed"), disputed: count("disputed"), archived: archivedRules(doc).length },
    writable: !set.readOnlyPaths.has(doc.path),
  };
}

export async function listDocuments(project: Project): Promise<DocumentOutline[]> {
  const set = await loadSpecSet(project);
  return addressable(set).map((d) => outline(set, d));
}

/** Which rules name `address` in their `refines` tag, over the whole project. */
export function refinements(set: SpecSet): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const doc of addressable(set)) {
    for (const rule of activeRules(doc)) {
      if (rule.id === null) continue;
      for (const target of tagsFor(doc, rule.id)[REFINES] ?? []) by.set(target, [...(by.get(target) ?? []), formatAddress(doc.id!, rule.id)]);
    }
  }
  return by;
}

/** One document in full; null when no document has the ID. */
export async function getDocument(project: Project, id: string): Promise<DocumentDetail | null> {
  const set = await loadSpecSet(project);
  const doc = addressable(set).find((d) => d.id === id);
  if (!doc) return null;
  const refined = refinements(set);
  const decode = (from: number, to: number): string => Buffer.from(doc.bytes.subarray(from, to)).toString("utf8").replace(/\r\n?/g, "\n").replace(/^\n+/, "").replace(/\s+$/, "");
  const inForce = new Set(activeRules(doc));
  return {
    ...outline(set, doc),
    prose: doc.sections.filter((s) => !isRuleSection(s.name)).map((s) => ({ heading: s.name, body: decode(s.headingSpan.end, s.span.end) })),
    requirements: activeRules(doc).flatMap((rule): DocumentRule[] => {
      if (rule.id === null) return [];
      const address = formatAddress(doc.id!, rule.id);
      const refines = tagsFor(doc, rule.id)[REFINES] ?? [];
      const by = refined.get(address) ?? [];
      return [{ address, label: rule.label ?? "confirmed", text: rule.text, examples: examplesFor(doc, rule).map((e) => e.text), ...(rule.subsection === null ? {} : { subsection: rule.subsection }), ...(refines.length > 0 ? { refines } : {}), ...(by.length > 0 ? { refined_by: by } : {}) }];
    }),
    subsections: doc.sections.flatMap((s) => s.subsections).map((sub) => ({
      name: sub.name,
      description: sub.prose.replace(/\r\n?/g, "\n").trim(),
      rules: sub.items.flatMap((item) => (item.id !== null && inForce.has(item) ? [item.id] : [])),
    })),
  };
}

export interface WriteDocumentReport {
  readonly ok: boolean;
  readonly id: string;
  readonly path: string;
  readonly created: boolean;
  /** Headings written, added or taken out, and `front matter` when title, paths or links changed. */
  readonly changed: readonly string[];
  /** Why nothing was written; null when it was, or when nothing needed writing. */
  readonly message: string | null;
  readonly write: WriteSummary;
}

/**
 * Creates a document, or changes the prose and front matter of one that
 * exists. Sections are written as given, each replacing the section of that
 * heading; a section not named stays as it is. All or nothing per call.
 *
 * Refused: a section called Requirements, Examples or History, which hold
 * rules; a body with a `#` or `##` heading in it; a new document without a
 * title; and the decisions and open questions sections of the decisions
 * document, which `recordDecisions` keeps in their fixed shape.
 */
export async function writeDocument(project: Project, input: WriteDocumentInput, options: AuthoringOptions = {}): Promise<WriteDocumentReport> {
  const acting = actingOf(options, "write-document");
  const id = typeof input.id === "string" ? input.id : "";
  const report = (write: WriteSummary, more: Partial<WriteDocumentReport>): WriteDocumentReport => ({ ok: false, id, path: "", created: false, changed: [], message: null, write, ...more });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = WriteDocumentSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeIssues(parsed.error) });
  const data = parsed.data;

  const set = await loadSpecSet(project);
  const holders = set.byId.get(data.id) ?? [];
  if (holders.length > 1) return report(await nothing(), { message: `several files use the document ID ${data.id}; run \`speckeeper check\`` });
  const existing = holders[0] ?? null;
  const path = existing?.path ?? documentPathFor(project.specRoot, data.id);
  const kind = existing?.meta?.kind ?? data.kind ?? "behavior";
  if (existing && data.kind !== undefined && existing.meta?.kind !== data.kind) {
    return report(await nothing(), { path, message: `${data.id} exists and is of kind ${existing.meta?.kind}; a document's kind is not changed here. Leave kind out to write its sections` });
  }
  if (!existing && data.title === undefined) return report(await nothing(), { path, message: `no document has the ID ${data.id}, and a new document needs a title` });
  const sections = [...(data.intent === undefined ? [] : [{ heading: "Intent", body: data.intent as string | null }]), ...(data.sections ?? [])];
  const twice = sections.map((s) => s.heading).find((h, i, all) => all.indexOf(h) !== i);
  if (twice !== undefined) return report(await nothing(), { path, message: `the section "${twice}" is given twice` });
  const described = data.subsections ?? [];
  const again = described.map((s) => subSectionKey(s.name)).findIndex((k, i, all) => all.indexOf(k) !== i);
  if (again >= 0) return report(await nothing(), { path, message: `the sub-section "${described[again]!.name}" is given twice` });
  if (!existing && described.length > 0) {
    return report(await nothing(), { path, message: `no document has the ID ${data.id}, so it has no sub-section to describe; a sub-section is created by add_requirements, with the first rule that names it` });
  }
  if (kind === "decision") {
    const kept = sections.find((s) => s.heading === DECISIONS_HEADING || s.heading === QUESTIONS_HEADING);
    if (kept) return report(await nothing(), { path, message: `"${kept.heading}" in the decisions document has a fixed shape; record entries with record_decisions instead of writing the section` });
  }
  const unknownTarget = (data.links ?? []).map((l) => l.target).find((t) => t !== data.id && !set.byId.has(t));
  const notes = unknownTarget === undefined ? [] : [`the link target ${unknownTarget} is not a document yet; create it, or \`check\` reports the link`];

  const meta: EditOperation[] = [];
  if (existing && (data.title !== undefined || data.paths !== undefined || data.links !== undefined)) {
    meta.push({ op: "set-meta", ...(data.title === undefined ? {} : { title: data.title }), ...(data.paths === undefined ? {} : { paths: data.paths }), ...(data.links === undefined ? {} : { links: data.links }) });
  }
  // A sub-section's description is written between its heading and its first rule; the rules are not touched (PROSE-04).
  const descriptions = described.map((s): EditOperation => ({ op: "set-subsection", name: s.name, prose: s.description }));
  const steps = [...meta, ...sections.map((s): EditOperation => ({ op: "set-section", heading: s.heading, body: s.body })), ...descriptions].map((operation) => ({ operation }));
  const create = existing ? {} : { create: { id: data.id, kind: kind as DocumentKind, title: data.title!, paths: data.paths ?? [], links: data.links ?? [] } };
  const write = await applyAsRun(
    project,
    { documents: [{ path, ...create, steps }] },
    { ...runOptions(options), command: acting.tool, args: [data.id, ...sections.map((s) => `--section=${s.heading}`), ...described.map((s) => `--subsection=${s.name}`)] },
  );
  const skipped = write.filesSkipped.find((f) => f.path === path);
  const message = skipped ? `${path}: ${skipped.message}` : write.outcome === "declined" ? "the change was not confirmed: this folder is not in a Git repository, so it needs --yes" : null;
  if (message !== null) return report(write, { path, message });
  const changed = (write.rules.prose ?? []).filter((p) => p.startsWith(`${data.id}: `)).map((p) => p.slice(data.id.length + 2));
  return report(write, { ok: !writeFailed(write), path, created: existing === null, changed, message: notes.length > 0 ? notes.join("; ") : null });
}

export interface RemoveDocumentReport {
  readonly ok: boolean;
  readonly id: string;
  readonly path: string;
  readonly message: string | null;
  readonly write: WriteSummary;
}

/**
 * Deletes a document and the evidence of its rules. The IDs it used, those
 * in History included, stay on record as spent, so that a document written
 * again under its ID does not give them to other rules (DOC-03). Refused while it has a
 * rule in force (move those with `moveRequirements`, or a person retires
 * them) and while another document links to it.
 */
export async function removeDocument(project: Project, input: RemoveDocumentInput, options: AuthoringOptions = {}): Promise<RemoveDocumentReport> {
  const acting = actingOf(options, "remove-document");
  const id = typeof input.id === "string" ? input.id : "";
  const report = (write: WriteSummary, more: Partial<RemoveDocumentReport>): RemoveDocumentReport => ({ ok: false, id, path: "", message: null, write, ...more });
  const nothing = (): Promise<WriteSummary> => applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true });
  const parsed = RemoveDocumentSchema.safeParse(input);
  if (!parsed.success) return report(await nothing(), { message: describeIssues(parsed.error) });
  const set = await loadSpecSet(project);
  const holders = set.byId.get(parsed.data.id) ?? [];
  if (holders.length === 0) return report(await nothing(), { message: `no document has the ID ${parsed.data.id}` });
  if (holders.length > 1) return report(await nothing(), { message: `several files use the document ID ${parsed.data.id}; run \`speckeeper check\`` });
  const doc = holders[0]!;
  const linking = set.documents.filter((d) => d !== doc && d.links.some((l) => l.target === parsed.data.id)).map((d) => d.id ?? d.path);
  if (linking.length > 0) return report(await nothing(), { path: doc.path, message: `${linking.join(", ")} ${linking.length === 1 ? "links" : "link"} to ${parsed.data.id}; take the link out first (write_document with links)` });
  const write = await applyAsRun(project, { documents: [{ path: doc.path, delete: true }] }, { ...runOptions(options), command: acting.tool, args: [parsed.data.id] });
  const skipped = write.filesSkipped.find((f) => f.path === doc.path);
  const message = skipped ? `${doc.path}: ${skipped.message}` : write.outcome === "declined" ? "the change was not confirmed: this folder is not in a Git repository, so it needs --yes" : null;
  return report(write, { ok: message === null && !writeFailed(write), path: doc.path, message });
}
