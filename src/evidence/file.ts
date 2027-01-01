import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { EVIDENCE_DIR } from "../project/index.ts";
import {
  DismissalSchema,
  DisputeSchema,
  DomainEntryEvidenceSchema,
  EVIDENCE_SCHEMA_VERSION,
  EntrySchema,
  EvidenceFileSchema,
  ImplementationSchema,
  RejectedRuleSchema,
  RemovedRuleSchema,
  ReplacedSchema,
  RuleEvidenceSchema,
  SessionCitationSchema,
  SourceReferenceSchema,
  TestCheckSchema,
  TestReferenceSchema,
} from "./schema.ts";
import type { DomainEntryEvidence, DomainEvidence, EvidenceFile, RuleEvidence } from "./schema.ts";

/**
 * Digest of a rule's text, or of cited source lines. Line endings count as
 * `\n`, so a checkout that converts them does not look like an edit.
 */
export function digestText(text: string): string {
  return `sha256:${createHash("sha256").update(text.replace(/\r\n?/g, "\n"), "utf8").digest("hex")}`;
}

/** Digest of a rule's examples: their texts, in order. */
export function examplesDigest(examples: readonly string[]): string {
  return digestText(JSON.stringify(examples.map((e) => e.replace(/\r\n?/g, "\n"))));
}

/** Path of a document's evidence file, relative to the project root. */
export function evidencePath(documentId: string): string {
  return `${EVIDENCE_DIR}/${documentId}.json`;
}

export function emptyEvidence(documentId: string): EvidenceFile {
  return { schema: EVIDENCE_SCHEMA_VERSION, document: documentId, rules: {}, rejected: [] };
}

/** True when there is nothing worth a file. */
export function isEmptyEvidence(file: EvidenceFile): boolean {
  return Object.keys(file.rules).length === 0 && file.rejected.length === 0 && (file.removed ?? []).length === 0 && (file.spent ?? []).length === 0 && isEmptyDomain(file.domain);
}

/** True when a domain document's evidence cites no code for any concept or transition (ONT-02). */
export function isEmptyDomain(domain: DomainEvidence | null | undefined): boolean {
  return domain == null || (Object.keys(domain.concepts).length === 0 && Object.keys(domain.transitions).length === 0);
}

/**
 * IDs the document's text may no longer show and that are never allocated
 * again (DOC-03, DOC-11): of rejected rules, of rules removed while their
 * code was still there, and those recorded as spent.
 */
export function spentIds(file: EvidenceFile | null | undefined): string[] {
  if (!file) return [];
  return [...new Set([...file.rejected.flatMap((r) => (r.id === null ? [] : [r.id])), ...(file.removed ?? []).map((r) => r.id), ...(file.spent ?? [])])];
}

// ---------------------------------------------------------------------------
// Serialization: keys in schema order, rules by ID, so equal content is equal bytes
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

/** `value` with its keys in the schema's order; undefined fields left out. */
function ordered(schema: z.ZodObject, value: Json, nested: Record<string, (v: never) => unknown> = {}): Json {
  const out: Json = {};
  for (const key of Object.keys(schema.shape)) {
    const v = value[key];
    if (v === undefined) continue;
    const inner = nested[key];
    if (!inner || v === null) out[key] = v;
    else out[key] = Array.isArray(v) ? v.map((x) => inner(x as never)) : inner(v as never);
  }
  return out;
}

const source = (v: Json): Json => ordered(SourceReferenceSchema, v);
const testRef = (v: Json): Json => ordered(TestReferenceSchema, v);
const proposed = (v: { text: string; example?: string }): Json =>
  v.example === undefined ? { text: v.text } : { text: v.text, example: v.example };

function orderedRule(rule: RuleEvidence): Json {
  return ordered(RuleEvidenceSchema, rule, {
    sources: source,
    tests: testRef,
    dispute: (v: Json) => ordered(DisputeSchema, v, { sources: source, tests: testRef, proposed }),
    dismissed: (v: Json) => ordered(DismissalSchema, v),
    sessions: (v: Json) => ordered(SessionCitationSchema, v),
    entered: (v: Json) => ordered(EntrySchema, v, { from: (f: Json) => ({ project: f["project"], commit: f["commit"], label: f["label"] }) }),
    implemented: (v: Json) => ordered(ImplementationSchema, v),
    replaces: (v: Json) => ordered(ReplacedSchema, v, { sources: source, tests: testRef }),
    checks: (v: Json) =>
      ordered(TestCheckSchema, v, {
        quotes: (q: Json) => ({ lines: q["lines"], quote: q["quote"] }),
        dismissed: (d: Json) => ({ reason: d["reason"], day: d["day"] }),
      }),
  });
}

export function serializeEvidence(file: EvidenceFile): string {
  const ids = Object.keys(file.rules).sort();
  const out: Json = {
    schema: file.schema,
    document: file.document,
    rules: Object.fromEntries(ids.map((id) => [id, orderedRule(file.rules[id]!)])),
  };
  if (file.rejected.length > 0) {
    out["rejected"] = file.rejected.map((r) =>
      ordered(RejectedRuleSchema, r, { sources: (s: Json) => ({ path: s["path"], lines: s["lines"], digest: s["digest"] }) }),
    );
  }
  if ((file.removed ?? []).length > 0) out["removed"] = file.removed!.map((r) => ordered(RemovedRuleSchema, r, { sources: source, tests: testRef }));
  if ((file.spent ?? []).length > 0) out["spent"] = [...new Set(file.spent)].sort();
  // The code a domain document's concepts and transitions cite (ONT-02), by slug in order; left out when nothing is cited.
  if (!isEmptyDomain(file.domain)) {
    const entries = (by: Readonly<Record<string, DomainEntryEvidence>>): Json =>
      Object.fromEntries(Object.keys(by).sort().map((slug) => [slug, ordered(DomainEntryEvidenceSchema, by[slug]!, { sources: source })]));
    out["domain"] = { concepts: entries(file.domain!.concepts), transitions: entries(file.domain!.transitions) };
  }
  return JSON.stringify(out, null, 2) + "\n";
}

/** True when the rule was marked implemented without citing code (MARK-01): a mark and no source. */
export const isMarkedUncited = (entry: Pick<RuleEvidence, "sources" | "implemented"> | null | undefined): boolean => entry != null && entry.sources.length === 0 && entry.implemented !== undefined;

/**
 * The entry of a rule whose wording a person just changed (PLAN-01, PLAN-02):
 * it cites nothing any more and carries no mark, so the rule is
 * unimplemented, and what it cited is kept under `replaces` with the wording
 * it was cited for. An entry that neither cited code nor was marked is
 * returned as it is: nothing was built, so there is nothing to remember. One
 * that was reworded before and not implemented since keeps what it replaced
 * then, because that is still the code there is. What its tests were compared
 * with (`checks`) stays: a test cited again for the new wording then needs a
 * recheck, instead of counting as never checked (CHECK-02).
 */
export function supplant<T extends Omit<RuleEvidence, "digest">>(entry: T, was: { readonly id: string; readonly text: string | null; readonly time: string }): T {
  if (entry.sources.length === 0 && entry.implemented === undefined) return entry;
  const { implemented: _, ...rest } = entry;
  return { ...rest, sources: [], tests: [], replaces: { id: was.id, text: was.text, sources: entry.sources, tests: entry.tests, time: was.time } } as unknown as T;
}

/** True when two entries say the same thing, whenever they were recorded. */
export function sameEvidence(a: RuleEvidence, b: RuleEvidence): boolean {
  const key = (e: RuleEvidence): string => JSON.stringify(orderedRule({ ...e, time: null }));
  return key(a) === key(b);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export type EvidenceParse = { readonly ok: true; readonly file: EvidenceFile } | { readonly ok: false; readonly message: string };

/** Parses an evidence file. `documentId` is the one its file name gives. */
export function parseEvidence(bytes: Uint8Array | string, documentId: string): EvidenceParse {
  let raw: unknown;
  try {
    raw = JSON.parse(typeof bytes === "string" ? bytes : new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (e) {
    return { ok: false, message: `not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  const parsed = EvidenceFileSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`).join("; ") };
  }
  if (parsed.data.document !== documentId) {
    return { ok: false, message: `names document ${parsed.data.document}, not ${documentId}` };
  }
  return { ok: true, file: parsed.data };
}

/** Every evidence file of a project by document ID. An unreadable one is present with its problem. */
export type EvidenceMap = ReadonlyMap<string, EvidenceParse>;

/** Reads all evidence. A project with none, or with the directory deleted, gives an empty map (DOC-07). */
export async function loadEvidence(projectRoot: string): Promise<EvidenceMap> {
  const map = new Map<string, EvidenceParse>();
  let names: string[];
  try {
    names = await readdir(join(projectRoot, EVIDENCE_DIR));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return map;
    throw e;
  }
  for (const name of names.sort()) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const id = name.slice(0, -".json".length);
    try {
      map.set(id, parseEvidence(await readFile(join(projectRoot, EVIDENCE_DIR, name)), id));
    } catch (e) {
      map.set(id, { ok: false, message: `cannot read file: ${(e as NodeJS.ErrnoException).code ?? String(e)}` });
    }
  }
  return map;
}
