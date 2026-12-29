import { allocateLocalId, examplesFor, isBarePrefix, isLocalId, staleTagIds, usedLocalIds } from "../documents/index.ts";
import type { Diagnostic, SpecDocument, SpecItem } from "../documents/index.ts";
import { Draft, EditError, appendItem, ownStyle, sectionBody, writeSection } from "./draft.ts";
import { EditOperationSchema, describeIssues, examplesOf } from "./operations.ts";
import type {
  ActiveLabel,
  AddOperation,
  AllocateIdsOperation,
  CutOperation,
  EditOperation,
  RemoveOperation,
  RetireOperation,
  RewriteOperation,
  SetMarkerOperation,
  SetMetaOperation,
  SetSectionOperation,
  SupersedeOperation,
  TagOperation,
} from "./operations.ts";
import type { EditEffect, EditFailure, EditResult } from "./result.ts";
import { changeMeta, changeTags, moveTags, tagSnapshot } from "./tags.ts";
import type { TagChange, TagSnapshot } from "./tags.ts";

export interface EditOptions {
  /** Path used in diagnostics. It is never read or written. */
  readonly path?: string;
  /** Spent IDs the document does not show, such as those of rejected rules (DOC-11). Never given to a new rule. */
  readonly reservedIds?: readonly string[];
}

const DEFAULT_PATH = "document.md";

/** Validates one operation from untyped input, such as model output or command-line arguments. */
export function parseOperation(
  input: unknown,
): { readonly ok: true; readonly operation: EditOperation } | { readonly ok: false; readonly error: EditFailure } {
  const parsed = EditOperationSchema.safeParse(input);
  if (parsed.success) return { ok: true, operation: parsed.data };
  return { ok: false, error: failure("invalid-operation", `invalid operation: ${describeIssues(parsed.error)}`, null) };
}

/** Applies one operation to a document's bytes. See `applyOperations`. */
export function applyOperation(bytes: Uint8Array, operation: EditOperation, options: EditOptions = {}): EditResult {
  return applyOperations(bytes, [operation], options);
}

/**
 * Applies operations in order to one document, each to the result of the one
 * before, and returns the new bytes or the first refusal. All or nothing.
 *
 * Pure and deterministic: no file system, Git, clock or model, and identical
 * inputs give identical bytes. The document is parsed again after every
 * operation and the result is checked: it must still be writable, must have
 * no error the document did not have before the operation, and must parse to
 * exactly the rules, examples and tags the operation should give. Bytes outside
 * the edited spans are copied untouched (DOC-06).
 *
 * Operations are validated against `EditOperationSchema` here too, so
 * untyped input may be passed.
 */
export function applyOperations(bytes: Uint8Array, operations: readonly EditOperation[], options: EditOptions = {}): EditResult {
  const draft = new Draft(bytes, options.path ?? DEFAULT_PATH, options.reservedIds);
  if (!draft.doc.writable) {
    const blocking = draft.doc.diagnostics.filter((d) => d.blocksWrites);
    const why = blocking.map((d) => `line ${d.line}: ${d.message}`).join("; ");
    return { ok: false, error: failure("not-writable", `the document cannot be written to: ${why}`, null, null, blocking) };
  }
  const effects: EditEffect[] = [];
  for (const [index, input] of operations.entries()) {
    const parsed = EditOperationSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: failure("invalid-operation", `invalid operation: ${describeIssues(parsed.error)}`, index) };
    }
    const op = parsed.data;
    const before = draft.doc;
    const expected = snapshot(before);
    try {
      effects.push(run(draft, op, expected));
      verify(before, draft.doc, expected, "id" in op && op.id !== undefined ? op.id : null);
    } catch (error) {
      if (!(error instanceof EditError)) throw error;
      return { ok: false, error: failure(error.reason, error.message, index, error.id, error.diagnostics) };
    }
  }
  const changed = effects.some((e) => e.changed);
  return { ok: true, bytes: changed ? draft.bytes : bytes, changed, document: draft.doc, effects };
}

function failure(
  reason: EditFailure["reason"],
  message: string,
  operationIndex: number | null,
  id: string | null = null,
  diagnostics: readonly Diagnostic[] = [],
): EditFailure {
  return { reason, message, operationIndex, id, diagnostics };
}

// ---------------------------------------------------------------------------
// Checking the result
// ---------------------------------------------------------------------------

/** What a document says, without where it says it: used to check an edit did exactly its job. */
interface Entry {
  id: string | null;
  /** `observed`, `disputed`, `retired`, `superseded ID`, or null for no marker. */
  marker: string | null;
  text: string;
}
interface Snapshot {
  requirements: Entry[];
  examples: Entry[];
  history: Entry[];
  frontMatter: TagSnapshot;
}

function entry(item: SpecItem): Entry {
  const m = item.marker;
  const marker = m === null ? null : m.kind === "superseded" ? `superseded ${m.target}` : m.kind === "unknown" ? m.raw : m.kind;
  return { id: item.id, marker, text: item.text };
}

function snapshot(doc: SpecDocument): Snapshot {
  return { requirements: doc.rules.map(entry), examples: doc.examples.map(entry), history: doc.history.map(entry), frontMatter: tagSnapshot(doc) };
}

/** Line numbers move with every edit, so they are left out when comparing errors. */
const errorKey = (d: Diagnostic): string => `${d.code}|${d.message.replace(/\bline \d+/g, "line N")}`;

function verify(before: SpecDocument, after: SpecDocument, expected: Snapshot, id: string | null): void {
  const known = new Map<string, number>();
  for (const d of before.diagnostics) {
    if (d.severity === "error") known.set(errorKey(d), (known.get(errorKey(d)) ?? 0) + 1);
  }
  const fresh: Diagnostic[] = [];
  for (const d of after.diagnostics) {
    if (d.severity !== "error") continue;
    const left = known.get(errorKey(d)) ?? 0;
    if (left > 0) known.set(errorKey(d), left - 1);
    else fresh.push(d);
  }
  if (fresh.length > 0 || !after.writable) {
    const shown = fresh.length > 0 ? fresh : after.diagnostics.filter((d) => d.blocksWrites);
    throw new EditError(
      "new-errors",
      `the edit would leave the document invalid: ${shown.map((d) => `line ${d.line}: ${d.message}`).join("; ")}`,
      id,
      shown,
    );
  }
  if (JSON.stringify(snapshot(after)) !== JSON.stringify(expected)) {
    throw new EditError(
      "unexpected-result",
      "the edited document does not read back as the rules, examples and front matter the operation should give; nothing was changed",
      id,
    );
  }
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** Applies `op` to the draft and updates `expected` to what the document should then say. */
function run(draft: Draft, op: EditOperation, expected: Snapshot): EditEffect {
  switch (op.op) {
    case "add":
      return add(draft, op, expected);
    case "rewrite":
      return rewrite(draft, op, expected);
    case "set-marker":
      return setMarker(draft, op, expected);
    case "retire":
      return retire(draft, op, expected);
    case "remove":
      return remove(draft, op, expected);
    case "supersede":
      return supersede(draft, op, expected);
    case "allocate-ids":
      return allocateIds(draft, op, expected);
    case "drop-stale-tags":
      return dropStaleTags(draft, expected);
    case "tag":
      return tag(draft, op, expected);
    case "cut":
      return cut(draft, op, expected);
    case "set-section":
      return setSection(draft, op);
    case "set-meta":
      return setMeta(draft, op, expected);
  }
}

const isActive = (label: SpecItem["label"]): label is ActiveLabel =>
  label === "confirmed" || label === "observed" || label === "disputed";

/** The rule under Requirements with this ID, in force, carrying an allowed label. */
function activeRule(
  draft: Draft,
  id: string,
  expectLabel: ActiveLabel | ActiveLabel[] | undefined,
  allowed: readonly ActiveLabel[] | null = null,
): SpecItem & { label: ActiveLabel } {
  const rule = draft.doc.rules.find((r) => r.id === id);
  if (!rule) {
    if (draft.doc.history.some((i) => i.role === "rule" && i.id === id)) {
      throw new EditError("rule-archived", `rule [${id}] is in History and is no longer edited`, id);
    }
    throw new EditError("unknown-rule", `no rule [${id}] in ${draft.doc.id ?? draft.path}`, id);
  }
  const label = rule.label;
  if (!isActive(label)) {
    throw new EditError("rule-archived", `rule [${id}] is marked {${rule.marker?.raw ?? ""}} and is no longer edited`, id);
  }
  const wanted = expectLabel === undefined ? null : typeof expectLabel === "string" ? [expectLabel] : expectLabel;
  if (wanted && !wanted.includes(label)) {
    throw new EditError("label-mismatch", `rule [${id}] is ${label}, not ${wanted.join(" or ")}`, id);
  }
  if (allowed && !allowed.includes(label)) {
    throw new EditError("label-mismatch", `rule [${id}] is ${label}; this operation applies to ${allowed.join(" or ")} rules`, id);
  }
  return rule as SpecItem & { label: ActiveLabel };
}

function addRule(
  draft: Draft,
  expected: Snapshot,
  id: string,
  label: "confirmed" | "observed",
  text: string,
  examples: readonly string[],
): void {
  appendItem(draft, "requirements", { body: `[${id}] ${label === "observed" ? "{observed} " : ""}${text}`, own: null });
  expected.requirements.push({ id, marker: label === "observed" ? "observed" : null, text });
  for (const example of examples) {
    appendItem(draft, "examples", { body: `[${id}] ${example}`, own: null });
    expected.examples.push({ id, marker: null, text: example });
  }
}

function add(draft: Draft, op: AddOperation, expected: Snapshot): EditEffect {
  let id = op.id;
  if (id === undefined) {
    id = allocateLocalId(draft.doc, op.prefix!, draft.reserved);
  } else if (usedLocalIds(draft.doc).includes(id)) {
    throw new EditError("duplicate-id", `[${id}] is already used in ${draft.doc.id ?? draft.path}; an ID is never reused`, id);
  }
  if (draft.reserved.includes(id)) {
    throw new EditError("duplicate-id", `[${id}] belonged to a rejected rule of ${draft.doc.id ?? draft.path}; an ID is never reused`, id);
  }
  // Tags left behind by a rule someone deleted say nothing about the new one.
  follow(draft, expected, id, null);
  addRule(draft, expected, id, op.label, op.text, examplesOf(op) ?? []);
  if (op.tags !== undefined) retag(draft, expected, id, { set: op.tags });
  return { op: "add", id, label: op.label, changed: true };
}

/** Replaces an item's text and nothing else of it. */
function replaceText(draft: Draft, item: SpecItem, text: string): boolean {
  if (item.text === text) return false;
  const headEnd = item.marker?.span.end ?? item.tagSpan?.end ?? item.textSpan.start;
  const gap = item.textSpan.start === headEnd && item.tagSpan !== null ? " " : "";
  draft.splice(item.textSpan.start, item.textSpan.end - item.textSpan.start, gap + text);
  return true;
}

function rewrite(draft: Draft, op: RewriteOperation, expected: Snapshot): EditEffect {
  const id = op.id;
  let changed = false;
  const rule = activeRule(draft, id, op.expectLabel);
  if (op.text !== undefined) {
    changed = replaceText(draft, rule, op.text);
    expected.requirements.find((e) => e.id === id)!.text = op.text;
  }
  // Examples are matched by position: the first text rewrites the rule's first
  // example, and so on. Texts beyond the examples the rule has are appended to
  // Examples. Examples beyond the texts given are left alone.
  const texts = examplesOf(op) ?? [];
  const expectedExamples = expected.examples.filter((e) => e.id === id);
  for (const [i, text] of texts.entries()) {
    const existing = draft.doc.examples.filter((e) => e.id === id)[i];
    if (existing) {
      if (replaceText(draft, existing, text)) changed = true;
      expectedExamples[i]!.text = text;
    } else {
      appendItem(draft, "examples", { body: `[${id}] ${text}`, own: null });
      expected.examples.push({ id, marker: null, text });
      changed = true;
    }
  }
  return { op: "rewrite", id, changed };
}

function setMarker(draft: Draft, op: SetMarkerOperation, expected: Snapshot): EditEffect {
  const id = op.id;
  const rule = activeRule(draft, id, op.expectLabel);
  const from = rule.label;
  if (from === op.label) return { op: "set-marker", id, from, to: op.label, changed: false };
  const marker = rule.marker;
  if (op.label === "confirmed") {
    // Remove the marker and the space after it; keep that space when the marker touched the tag.
    const spaced = marker!.span.start > rule.tagSpan!.end;
    const end = spaced ? rule.textSpan.start : marker!.span.end;
    draft.splice(marker!.span.start, end - marker!.span.start, "");
  } else if (marker) {
    draft.splice(marker.span.start, marker.span.end - marker.span.start, `{${op.label}}`);
  } else {
    const at = rule.textSpan.start;
    const lead = at === rule.tagSpan!.end ? " " : "";
    draft.splice(at, 0, `${lead}{${op.label}}${rule.text === "" ? "" : " "}`);
  }
  expected.requirements.find((e) => e.id === id)!.marker = op.label === "confirmed" ? null : op.label;
  return { op: "set-marker", id, from, to: op.label, changed: true };
}

/**
 * Moves a rule and then its examples, in file order, to the end of History,
 * the rule's marker replaced by `marker`. Each item is cut as its whole lines
 * and its text bytes are carried over unchanged.
 */
function moveToHistory(draft: Draft, rule: SpecItem, marker: string, expected: Snapshot): void {
  const id = rule.id!;
  const cut = (item: SpecItem, from: number): Uint8Array => {
    const body = draft.bytes.slice(from, item.span.end - Buffer.byteLength(item.lineEnding));
    draft.splice(item.span.start, item.span.end - item.span.start, "");
    return body;
  };

  const rest = cut(rule, rule.textSpan.start);
  const head = Buffer.from(`[${id}] {${marker}}${rest.length > 0 ? " " : ""}`, "utf8");
  appendItem(draft, "history", { body: Buffer.concat([head, rest]), own: ownStyle(rule) });
  const at = expected.requirements.findIndex((e) => e.id === id);
  const [moved] = expected.requirements.splice(at, 1);
  expected.history.push({ id, marker, text: moved!.text });

  for (;;) {
    const example = draft.doc.examples.find((e) => e.id === id);
    if (!example) break;
    const body = cut(example, example.tagSpan!.start);
    appendItem(draft, "history", { body, own: ownStyle(example) });
    expected.history.push({ id, marker: null, text: example.text });
  }
  expected.examples = expected.examples.filter((e) => e.id !== id);
}

function retire(draft: Draft, op: RetireOperation, expected: Snapshot): EditEffect {
  const rule = activeRule(draft, op.id, op.expectLabel);
  moveToHistory(draft, rule, "retired", expected);
  follow(draft, expected, op.id, null);
  return { op: "retire", id: op.id, changed: true };
}

/**
 * Cuts an observed rule and its examples, each as its whole lines, and leaves
 * every other byte alone. Nothing is kept in History, so the caller has to
 * remember the ID as spent.
 */
function remove(draft: Draft, op: RemoveOperation, expected: Snapshot): EditEffect {
  takeOut(draft, op.id, activeRule(draft, op.id, op.expectLabel, ["observed"]), expected);
  return { op: "remove", id: op.id, changed: true };
}

/** `remove` for a rule that goes on in another document: a decided rule can be moved too. A disputed one stays until it is settled. */
function cut(draft: Draft, op: CutOperation, expected: Snapshot): EditEffect {
  takeOut(draft, op.id, activeRule(draft, op.id, op.expectLabel, ["confirmed", "observed"]), expected);
  return { op: "cut", id: op.id, changed: true };
}

function takeOut(draft: Draft, id: string, rule: SpecItem, expected: Snapshot): void {
  draft.splice(rule.span.start, rule.span.end - rule.span.start, "");
  for (let example; (example = draft.doc.examples.find((e) => e.id === id)); ) {
    draft.splice(example.span.start, example.span.end - example.span.start, "");
  }
  expected.requirements = expected.requirements.filter((e) => e.id !== id);
  expected.examples = expected.examples.filter((e) => e.id !== id);
  follow(draft, expected, id, null);
}

/**
 * Writes a prose section and checks that this is all that happened: the
 * bytes before the section and from the next section on are the same, the
 * document has the same sections otherwise, and the section reads back as the
 * body given. The rules, examples and front matter are checked by `verify`.
 */
function setSection(draft: Draft, op: SetSectionOperation): EditEffect {
  const before = draft.doc;
  const bytes = draft.bytes;
  const existing = before.sections.find((s) => s.name === op.heading);
  const history = before.sections.find((s) => s.role === "history");
  const from = existing?.span.start ?? history?.span.start ?? bytes.length;
  const to = existing?.span.end ?? from;
  const changed = writeSection(draft, op.heading, op.body);
  if (!changed) return { op: "section", heading: op.heading, changed: false };
  const after = draft.doc;
  const tail = bytes.length - to;
  const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;
  if (!same(bytes.subarray(0, from), draft.bytes.subarray(0, from)) || !same(bytes.subarray(to), draft.bytes.subarray(draft.bytes.length - tail))) {
    throw new EditError("unexpected-result", "writing the section would change text outside it; nothing was changed");
  }
  const names = before.sections.map((s) => s.name);
  const wanted = op.body === null ? names.filter((n) => n !== op.heading) : existing ? names : history ? [...names.slice(0, before.sections.indexOf(history)), op.heading, ...names.slice(before.sections.indexOf(history))] : [...names, op.heading];
  if (JSON.stringify(after.sections.map((s) => s.name)) !== JSON.stringify(wanted)) {
    throw new EditError("invalid-operation", `the body of "${op.heading}" must not hold a level 1 or 2 heading (# or ##), which would start another section; use ### inside a section, and write other sections with calls of their own`);
  }
  if (op.body !== null) {
    const written = after.sections.find((s) => s.name === op.heading)!;
    const text = Buffer.from(draft.bytes.subarray(written.headingSpan.end, written.span.end)).toString("utf8");
    if (sectionBody(text, after.lineEnding) !== sectionBody(op.body, after.lineEnding)) {
      throw new EditError("unexpected-result", `the section "${op.heading}" does not read back as the text given; nothing was changed`);
    }
  }
  return { op: "section", heading: op.heading, changed: true };
}

function setMeta(draft: Draft, op: SetMetaOperation, expected: Snapshot): EditEffect {
  const changed = changeMeta(draft, op);
  expected.frontMatter = tagSnapshot(draft.doc);
  const meta = draft.doc.meta;
  const reads =
    meta !== null &&
    (op.title === undefined || meta.title === op.title) &&
    (op.paths === undefined || JSON.stringify(meta.paths ?? []) === JSON.stringify(op.paths)) &&
    (op.links === undefined || JSON.stringify((meta.links ?? []).map((l) => [l.rel, l.target])) === JSON.stringify(op.links.map((l) => [l.rel, l.target])));
  if (!reads) throw new EditError("unexpected-result", "the front matter does not read back as the title, paths and links given; nothing was changed");
  return { op: "meta", changed };
}

function supersede(draft: Draft, op: SupersedeOperation, expected: Snapshot): EditEffect {
  const rule = activeRule(draft, op.id, op.expectLabel, ["confirmed", "disputed"]);
  const prefix = /^(.+)-\d+$/.exec(op.id)![1]!;
  const newId = allocateLocalId(draft.doc, prefix, draft.reserved);
  moveToHistory(draft, rule, `superseded ${newId}`, expected);
  addRule(draft, expected, newId, "confirmed", op.text, examplesOf(op) ?? []);
  // The replacement carries on under the tags the old rule had.
  follow(draft, expected, op.id, newId);
  return { op: "supersede", id: op.id, newId, changed: true };
}

/** Takes a rule's own tags along to its new ID, or out when it has none any more. */
function follow(draft: Draft, expected: Snapshot, from: string, to: string | null): void {
  moveTags(draft, from, to);
  expected.frontMatter = tagSnapshot(draft.doc);
}

function retag(draft: Draft, expected: Snapshot, id: string | null, change: TagChange): boolean {
  const result = changeTags(draft, id, change);
  expected.frontMatter = result.expected;
  return result.changed;
}

function tag(draft: Draft, op: TagOperation, expected: Snapshot): EditEffect {
  const id = op.id ?? null;
  if (id !== null) activeRule(draft, id, undefined);
  return { op: "tag", id, changed: retag(draft, expected, id, op) };
}

/**
 * Takes out the entries of `rule_tags` that `check` reports as naming no rule.
 * It changes the front matter only, so it is reported as a change to the
 * document's tags. An entry that cannot be taken out safely stays, with its note.
 */
function dropStaleTags(draft: Draft, expected: Snapshot): EditEffect {
  let changed = false;
  for (const id of staleTagIds(draft.doc)) {
    const before = draft.bytes;
    follow(draft, expected, id, null);
    changed ||= draft.bytes !== before;
  }
  return { op: "tag", id: null, changed };
}

function allocateIds(draft: Draft, op: AllocateIdsOperation, expected: Snapshot): EditEffect {
  const allocated: { from: string; to: string }[] = [];
  for (;;) {
    const doc = draft.doc;
    const rule = doc.rules.find(
      (r) => r.id !== null && isLocalId(r.id) && isBarePrefix(r.id) && (op.prefix === undefined || r.id === op.prefix),
    );
    if (!rule) break;
    const from = rule.id!;
    const to = allocateLocalId(doc, from, draft.reserved);
    const tagged = [rule, ...examplesFor(doc, rule)].sort((a, b) => b.idSpan!.start - a.idSpan!.start);
    for (const item of tagged) draft.splice(item.idSpan!.start, item.idSpan!.end - item.idSpan!.start, to);
    for (const e of [...expected.requirements, ...expected.examples]) if (e.id === from) e.id = to;
    follow(draft, expected, from, to);
    allocated.push({ from, to });
  }
  return { op: "allocate-ids", allocated, changed: allocated.length > 0 };
}
