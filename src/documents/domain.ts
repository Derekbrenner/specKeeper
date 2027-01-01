/**
 * The domain model (ONT-01, ONT-03): the one document of kind `domain` holds,
 * under `## Model`, a fenced `yaml` block that names the application's
 * concepts, actors and transitions. This file reads that block into a typed
 * `DomainModel` in which every entry and reference knows its exact place in
 * the Markdown file, validates the model within itself, builds the vocabulary
 * of names the rules may use, and finds those names in rule text.
 *
 * Pure: no file system, Git, network or model. Never throws on bad input;
 * problems are diagnostics. What needs the other documents (rule addresses in
 * force, one domain document per project, mentions in every rule) is checked
 * by `buildSpecSet`.
 *
 * The model is maintained by agents and checked mechanically. An entry has no
 * trust label and nothing in it waits for a person.
 */
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Code } from "mdast";
import { isMap, isNode, isScalar, parseDocument as parseYaml } from "yaml";
import { z } from "zod";
import type { Diagnostic, DiagnosticCode, Severity } from "./diagnostics.ts";
import { parseAddress } from "./ids.ts";
import type { SourceText, Span } from "./source.ts";

/** The heading of the section that holds the model. */
export const MODEL_SECTION = "Model";
export const CONCEPT_KINDS = ["entity", "value"] as const;
export const CARDINALITIES = ["one", "many"] as const;
/** The key of a concept, an actor or a transition: what other entries refer to it by. */
export const SLUG_PATTERN = /^[a-z][a-z0-9_-]*$/;
/** The name of a state axis, a derived property or a relation. */
export const PROPERTY_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

export type ConceptKind = (typeof CONCEPT_KINDS)[number];
export type Cardinality = (typeof CARDINALITIES)[number];

// ---------------------------------------------------------------------------
// The YAML as written
// ---------------------------------------------------------------------------

const oneLine = (s: string): boolean => s.trim() !== "" && !/[\r\n]/.test(s);
const slug = z.string({ error: "must be a string" }).regex(SLUG_PATTERN, { error: "must match ^[a-z][a-z0-9_-]*$" });
const propertyName = z.string({ error: "must be a string" }).regex(PROPERTY_NAME_PATTERN, { error: "must match ^[A-Za-z][A-Za-z0-9_-]*$" });
/** A name or an alias: what rule text calls the entry. */
const term = z
  .string({ error: "must be a string" })
  .refine((s) => oneLine(s) && !/[[\]`]/.test(s), { error: "must be one nonblank line without brackets or backticks" });
const value = z.string({ error: "must be a string" }).refine(oneLine, { error: "must be one nonblank line" });
const prose = z.string({ error: "must be a string" }).refine((s) => s.trim() !== "", { error: "must not be blank" });
const ruleAddress = z
  .string({ error: "must be a string" })
  .refine((s) => parseAddress(s)?.localId != null, { error: "must be a rule address such as combat.weapons#LASER-01" });
const list = <T extends z.ZodType>(item: T) => z.array(item, { error: "must be a list" });

const RelationSchema = z.strictObject({
  /** The slug of the concept the relation leads to. */
  to: slug,
  /** How many of them; `one` when left out. */
  cardinality: z.enum(CARDINALITIES, { error: `must be one of ${CARDINALITIES.join(", ")}` }).optional(),
  summary: prose.optional(),
});

const ConceptSchema = z.strictObject({
  kind: z.enum(CONCEPT_KINDS, { error: `must be one of ${CONCEPT_KINDS.join(", ")}` }),
  /** The canonical name in rule text; the slug stands in when it is left out. */
  name: term.optional(),
  aliases: list(term).optional(),
  /** What tells one instance from another, in words. */
  identity: prose.optional(),
  /** Stored state: each axis with the values it can hold. The first value is the one an instance starts in. */
  state: z.record(propertyName, list(value).min(1, { error: "must name at least one value" })).optional(),
  /** Properties worked out from other data, each with its values when they are enumerable. */
  derived: z.record(propertyName, list(value)).optional(),
  relations: z.record(propertyName, RelationSchema).optional(),
  /** Addresses of the rules that always hold for the concept. The rules stay in the documents that own them. */
  invariants: list(ruleAddress).optional(),
  summary: prose.optional(),
});

const ActorSchema = z.strictObject({
  name: term.optional(),
  aliases: list(term).optional(),
  summary: prose.optional(),
});

const TransitionSchema = z.strictObject({
  /** The slug of the concept that changes. */
  concept: slug,
  /** The state axis of that concept the transition moves along. */
  axis: propertyName.optional(),
  /** The value or values it starts from; left out for a transition that creates the instance. */
  from: z.union([value, list(value).min(1)], { error: "must be a state value or a list of them" }).optional(),
  to: value.optional(),
  /** Slugs of those who can cause it: actors, and concepts that themselves act (ONT-07). */
  actors: list(slug).optional(),
  /** Slugs of other concepts it reads or changes. */
  touches: list(slug).optional(),
  /** Addresses of the rules that govern it. */
  rules: list(ruleAddress).optional(),
  /** The identifier of the check in the code that guards it. */
  check: value.optional(),
  summary: prose.optional(),
});

/**
 * The `Model` YAML: three mappings keyed by slug. Unknown fields are errors,
 * so that a misspelt key is found and not silently dropped.
 */
export const ModelSchema = z.strictObject({
  concepts: z.record(slug, ConceptSchema).nullish(),
  actors: z.record(slug, ActorSchema.nullable()).nullish(),
  transitions: z.record(slug, TransitionSchema).nullish(),
});
export type ModelData = z.infer<typeof ModelSchema>;

// ---------------------------------------------------------------------------
// The model as read, with positions
// ---------------------------------------------------------------------------

/** Where something stands in the Markdown file. */
export interface Located {
  /** Byte span in the file. */
  readonly span: Span;
  /** 1-based line and column in the file. */
  readonly line: number;
  readonly column: number;
}

/** A scalar of the model with its place: a name, an alias, a state value, a slug referred to, a rule address. */
export interface ModelValue extends Located {
  readonly value: string;
}

/** A state axis or a derived property: located at its name, with its values in order. */
export interface StateAxis extends Located {
  readonly name: string;
  readonly values: readonly ModelValue[];
}

/** A relation of a concept, located at its name. */
export interface Relation extends Located {
  readonly name: string;
  /** The slug of the concept it leads to. */
  readonly to: ModelValue;
  readonly cardinality: Cardinality;
  readonly summary: string | null;
}

/** What concepts and actors share: they are the vocabulary. Located at the slug. */
interface Named extends Located {
  readonly slug: string;
  /** The canonical name: `name` as declared, otherwise the slug. */
  readonly name: string;
  /** The `name` field, when there is one. Only a declared name is matched in prose. */
  readonly declaredName: ModelValue | null;
  readonly aliases: readonly ModelValue[];
  readonly summary: string | null;
  /** From the slug through the end of the entry's value. */
  readonly entrySpan: Span;
}

export interface Concept extends Named {
  readonly type: "concept";
  readonly kind: ConceptKind;
  readonly identity: string | null;
  /** Stored state axes. */
  readonly state: readonly StateAxis[];
  /** Derived properties. */
  readonly derived: readonly StateAxis[];
  readonly relations: readonly Relation[];
  /** Rule addresses, as written. */
  readonly invariants: readonly ModelValue[];
}

export interface Actor extends Named {
  readonly type: "actor";
}

/** A transition, located at its slug. */
export interface Transition extends Located {
  readonly slug: string;
  /** The slug of the concept that changes. */
  readonly concept: ModelValue;
  readonly axis: ModelValue | null;
  /** Empty when the transition names no starting value. */
  readonly from: readonly ModelValue[];
  readonly to: ModelValue | null;
  /** Slugs of those who cause it: actors, and concepts that themselves act. */
  readonly actors: readonly ModelValue[];
  readonly touches: readonly ModelValue[];
  /** Rule addresses, as written. */
  readonly rules: readonly ModelValue[];
  readonly check: string | null;
  readonly summary: string | null;
  readonly entrySpan: Span;
}

/** The parsed model. Every list is in file order. */
export interface DomainModel {
  readonly concepts: readonly Concept[];
  readonly actors: readonly Actor[];
  readonly transitions: readonly Transition[];
}

/** The fenced block the model is written in. */
export interface ModelBlock extends Located {
  /** The whole lines of the block, both fences included. */
  readonly span: Span;
  /** What stands between the fences: the YAML, to its last line ending. */
  readonly yamlSpan: Span;
  /** That text as written. */
  readonly yaml: string;
}

export interface ModelRead {
  /** The block, also when its YAML is wrong; null when the document has no `## Model` with a fenced `yaml` block. */
  readonly block: ModelBlock | null;
  /** Null when there is no block, or when its YAML does not parse or has the wrong shape. */
  readonly model: DomainModel | null;
  readonly diagnostics: Diagnostic[];
}

/** A level 2 section as `readModel` needs it; a `Section` of the document fits. */
export interface ModelSectionInput {
  readonly name: string;
  readonly headingSpan: Span;
  readonly bodySpan: Span;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Reads the model of a domain document: finds the fenced `yaml` block under
 * `## Model`, parses and validates it, and places every diagnostic at its
 * line and column in the Markdown file (ONT-03). None of them blocks writes:
 * a wrong model never endangers the bytes of a rule.
 */
export function readModel(src: SourceText, path: string, sections: readonly ModelSectionInput[]): ModelRead {
  const text = src.text;
  const diagnostics: Diagnostic[] = [];
  const reportAt = (severity: Severity, code: DiagnosticCode, message: string, start: number, end: number = start): void => {
    const pos = src.position(start);
    diagnostics.push({ severity, code, message, path, line: pos.line, column: pos.column, span: end > start ? src.span(start, end) : null, blocksWrites: false });
  };
  const located = (start: number, end: number): Located => ({ span: src.span(start, end), ...src.position(start) });

  const holders = sections.filter((s) => s.name === MODEL_SECTION);
  const section = holders[0];
  if (!section) {
    reportAt("note", "missing-model", "a domain document holds its model in a fenced `yaml` block under `## Model`; this one has no Model section", 0);
    return { block: null, model: null, diagnostics };
  }
  const indexOf = (byte: number): number => src.indexOfByte(byte);
  for (const again of holders.slice(1)) {
    reportAt("error", "duplicate-model", "second Model section; the model is read from the first", indexOf(again.headingSpan.start), indexOf(again.headingSpan.end));
  }

  // The Markdown parser decides what is a fenced block, as it does for rules.
  const bodyStart = indexOf(section.bodySpan.start);
  const tree = fromMarkdown(text.slice(bodyStart, indexOf(section.bodySpan.end)));
  const fences = tree.children.filter((n): n is Code => n.type === "code" && /^ya?ml$/i.test(n.lang ?? "") && n.position !== undefined);
  const fence = fences[0];
  if (!fence) {
    reportAt("note", "missing-model", "the Model section has no fenced `yaml` block", indexOf(section.headingSpan.start), indexOf(section.headingSpan.end));
    return { block: null, model: null, diagnostics };
  }
  for (const again of fences.slice(1)) {
    const at = bodyStart + (again.position!.start.offset ?? 0);
    reportAt("error", "duplicate-model", "second `yaml` block under Model; the model is read from the first", at, src.lineEnd(at).contentEnd);
  }

  // The YAML is the file's own text between the fence lines, so every offset
  // the YAML parser reports is an offset into the file.
  const fenceStart = bodyStart + (fence.position!.start.offset ?? 0);
  const fenceEnd = bodyStart + (fence.position!.end.offset ?? 0);
  const opening = src.lineEnd(fenceStart);
  const mark = FENCE.exec(text.slice(src.lineStart(fenceStart), opening.contentEnd))?.[1] ?? "```";
  const lastLine = src.lineStart(fenceEnd);
  const closing = lastLine > fenceStart ? FENCE.exec(text.slice(lastLine, fenceEnd))?.[1] : undefined;
  const closed = closing !== undefined && closing[0] === mark[0] && closing.length >= mark.length;
  const yamlStart = Math.min(opening.end, fenceEnd);
  const yamlEnd = closed ? Math.max(yamlStart, lastLine) : fenceEnd;
  const block: ModelBlock = {
    ...located(fenceStart, opening.contentEnd),
    span: src.span(src.lineStart(fenceStart), src.lineEnd(fenceEnd).end),
    yamlSpan: src.span(yamlStart, yamlEnd),
    yaml: text.slice(yamlStart, yamlEnd),
  };

  const at = (offset: number): number => yamlStart + offset;
  const ydoc = parseYaml(block.yaml, { uniqueKeys: true, prettyErrors: false });
  for (const err of ydoc.errors) {
    const code = err.code === "DUPLICATE_KEY" ? "duplicate-model-name" : "invalid-model";
    reportAt("error", code, `Model: ${err.message}`, at(err.pos[0]), at(err.pos[1]));
  }
  if (ydoc.errors.length > 0) return { block, model: null, diagnostics };

  const root = ydoc.contents;
  if (root === null) return { block, model: { concepts: [], actors: [], transitions: [] }, diagnostics };
  if (!isMap(root)) {
    reportAt("error", "invalid-model", "Model: must be a YAML mapping with concepts, actors and transitions", fenceStart, opening.contentEnd);
    return { block, model: null, diagnostics };
  }
  let raw: unknown;
  try {
    raw = ydoc.toJS();
  } catch (e) {
    reportAt("error", "invalid-model", `Model: ${e instanceof Error ? e.message : String(e)}`, fenceStart, opening.contentEnd);
    return { block, model: null, diagnostics };
  }

  type Path = readonly PropertyKey[];
  /** UTF-16 range in the file of the key of the pair at a path; null when there is none. */
  const keyRange = (keys: Path): [number, number] | null => {
    const parent = keys.length === 1 ? root : ydoc.getIn(keys.slice(0, -1), true);
    if (!isMap(parent)) return null;
    const wanted = String(keys[keys.length - 1]);
    const key = parent.items.find((p) => isScalar(p.key) && String(p.key.value) === wanted)?.key;
    return isScalar(key) && key.range ? [at(key.range[0]), at(key.range[1])] : null;
  };
  /** UTF-16 range of the node at a path, or of the nearest thing above it that has a place. */
  const valueRange = (keys: Path): [number, number] => {
    for (let n = keys.length; n > 0; n--) {
      const node = ydoc.getIn(keys.slice(0, n), true);
      if (isNode(node) && node.range) return [at(node.range[0]), at(node.range[1])];
      const key = keyRange(keys.slice(0, n));
      if (key) return key;
    }
    return [fenceStart, opening.contentEnd];
  };

  const parsed = ModelSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const label = (keys: Path): string => (keys.length === 0 ? "Model" : `Model: ${keys.map(String).join(".")}`);
      if (issue.code === "unrecognized_keys") {
        for (const key of issue.keys) {
          const hint = key === "sources" ? "; code sources are kept in the evidence file, not in the model" : "";
          reportAt("error", "invalid-model", `${label(issue.path)}: unknown field \`${key}\`${hint}`, ...(keyRange([...issue.path, key]) ?? valueRange(issue.path)));
        }
      } else if (issue.code === "invalid_key") {
        reportAt("error", "invalid-model", `${label(issue.path)}: this key ${issue.issues[0]?.message ?? "is not a valid name"}`, ...(keyRange(issue.path) ?? valueRange(issue.path)));
      } else {
        const missing = issue.path.length > 0 && keyRange(issue.path) === null && typeof issue.path[issue.path.length - 1] === "string";
        const message = missing ? `${label(issue.path.slice(0, -1))}: missing required field \`${String(issue.path[issue.path.length - 1])}\`` : `${label(issue.path)}: ${issue.message}`;
        reportAt("error", "invalid-model", message, ...valueRange(issue.path));
      }
    }
    return { block, model: null, diagnostics };
  }

  // From here the shape is known, so every path below names a node.
  const data = parsed.data;
  const scalar = (keys: Path, text: string): ModelValue => ({ value: text, ...located(...valueRange(keys)) });
  const scalars = (keys: Path, items: readonly string[] | undefined): ModelValue[] => (items ?? []).map((v, i) => scalar([...keys, i], v));
  const key = (keys: Path): Located => located(...(keyRange(keys) ?? valueRange(keys)));
  const entrySpan = (keys: Path): Span => {
    const start = (keyRange(keys) ?? valueRange(keys))[0];
    // A block mapping ends after its last line ending; the entry ends with its last character.
    let end = Math.max(start, valueRange(keys)[1]);
    while (end > start && /\s/.test(text[end - 1]!)) end -= 1;
    return src.span(start, end);
  };
  const axes = (keys: Path, record: Readonly<Record<string, readonly string[]>> | undefined): StateAxis[] =>
    Object.entries(record ?? {}).map(([name, values]) => ({ name, values: scalars([...keys, name], values), ...key([...keys, name]) }));
  const named = (keys: Path, slug: string, entry: { name?: string | undefined; aliases?: string[] | undefined; summary?: string | undefined }) => ({
    slug,
    name: entry.name ?? slug,
    declaredName: entry.name === undefined ? null : scalar([...keys, "name"], entry.name),
    aliases: scalars([...keys, "aliases"], entry.aliases),
    summary: entry.summary ?? null,
    entrySpan: entrySpan(keys),
    ...key(keys),
  });

  const model: DomainModel = {
    concepts: Object.entries(data.concepts ?? {}).map(([slug, c]): Concept => {
      const keys = ["concepts", slug];
      return {
        type: "concept",
        ...named(keys, slug, c),
        kind: c.kind,
        identity: c.identity ?? null,
        state: axes([...keys, "state"], c.state),
        derived: axes([...keys, "derived"], c.derived),
        relations: Object.entries(c.relations ?? {}).map(([name, r]): Relation => ({
          name,
          to: scalar([...keys, "relations", name, "to"], r.to),
          cardinality: r.cardinality ?? "one",
          summary: r.summary ?? null,
          ...key([...keys, "relations", name]),
        })),
        invariants: scalars([...keys, "invariants"], c.invariants),
      };
    }),
    actors: Object.entries(data.actors ?? {}).map(([slug, a]): Actor => ({ type: "actor", ...named(["actors", slug], slug, a ?? {}) })),
    transitions: Object.entries(data.transitions ?? {}).map(([slug, t]): Transition => {
      const keys = ["transitions", slug];
      return {
        slug,
        concept: scalar([...keys, "concept"], t.concept),
        axis: t.axis === undefined ? null : scalar([...keys, "axis"], t.axis),
        from: t.from === undefined ? [] : typeof t.from === "string" ? [scalar([...keys, "from"], t.from)] : scalars([...keys, "from"], t.from),
        to: t.to === undefined ? null : scalar([...keys, "to"], t.to),
        actors: scalars([...keys, "actors"], t.actors),
        touches: scalars([...keys, "touches"], t.touches),
        rules: scalars([...keys, "rules"], t.rules),
        check: t.check ?? null,
        summary: t.summary ?? null,
        entrySpan: entrySpan(keys),
        ...key(keys),
      };
    }),
  };

  for (const problem of checkModel(model)) {
    const start = indexOf(problem.at.span.start);
    reportAt(problem.severity, problem.code, problem.message, start, indexOf(problem.at.span.end));
  }
  return { block, model, diagnostics };
}

// ---------------------------------------------------------------------------
// Validation within the model (ONT-03)
// ---------------------------------------------------------------------------

/** A problem in a model, at the entry, value or reference it is about. */
export interface ModelProblem {
  readonly severity: Severity;
  readonly code: DiagnosticCode;
  readonly message: string;
  readonly at: Located;
}

/**
 * What two names are compared by: without regard to case or to the amount of
 * white space. `Trust  label` and `trust label` are one name.
 */
export function vocabularyKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Checks a model against itself: slugs, names and aliases are unique across
 * concepts and actors; a relation leads to a concept; a transition names a
 * concept and touched concepts that exist, under `actors` actors or concepts
 * that exist (a concept that itself acts is named there by its slug, ONT-07),
 * an axis that concept stores, and values that axis declares. A stored value no transition reaches,
 * on an axis some transition moves along, is advice. Rule addresses are checked by `buildSpecSet`, which has the rules.
 */
export function checkModel(model: DomainModel): ModelProblem[] {
  const problems: ModelProblem[] = [];
  const error = (code: DiagnosticCode, message: string, at: Located): void => void problems.push({ severity: "error", code, message, at });

  // One name, one entry.
  const taken = new Map<string, { entry: Concept | Actor; what: string; at: Located }>();
  const claim = (entry: Concept | Actor, what: string, name: string, at: Located): void => {
    const first = taken.get(vocabularyKey(name));
    if (!first) taken.set(vocabularyKey(name), { entry, what, at });
    else if (first.entry !== entry) {
      error("duplicate-model-name", `${what} "${name}" of ${entry.type} ${entry.slug} is already the ${first.what} of ${first.entry.type} ${first.entry.slug} (line ${first.at.line})`, at);
    }
  };
  const entries: (Concept | Actor)[] = [...model.concepts, ...model.actors];
  for (const entry of entries) claim(entry, "slug", entry.slug, entry);
  for (const entry of entries) {
    if (entry.declaredName) claim(entry, "name", entry.declaredName.value, entry.declaredName);
    for (const alias of entry.aliases) claim(entry, "alias", alias.value, alias);
  }

  const concepts = new Map(model.concepts.map((c) => [c.slug, c]));
  const actors = new Map(model.actors.map((a) => [a.slug, a]));
  const needConcept = (ref: ModelValue, where: string): Concept | null => {
    const found = concepts.get(ref.value) ?? null;
    if (!found) error("unknown-model-reference", `${where} names concept \`${ref.value}\`, which the model does not define${actors.has(ref.value) ? " (it is an actor)" : ""}`, ref);
    return found;
  };

  for (const concept of model.concepts) {
    for (const relation of concept.relations) needConcept(relation.to, `relation ${concept.slug}.${relation.name}`);
  }

  for (const t of model.transitions) {
    const where = `transition ${t.slug}`;
    const concept = needConcept(t.concept, where);
    for (const actor of t.actors) {
      // Whoever causes it: an actor, or a concept that itself acts.
      if (!actors.has(actor.value) && !concepts.has(actor.value)) error("unknown-model-reference", `${where} names actor \`${actor.value}\`, which the model defines neither as an actor nor as a concept`, actor);
    }
    for (const touched of t.touches) needConcept(touched, where);

    const states = [...t.from, ...(t.to ? [t.to] : [])];
    if (t.axis === null) {
      if (states.length > 0) error("undeclared-state", `${where} gives a state value and no \`axis\` to find it on`, states[0]!);
      continue;
    }
    if (states.length === 0) error("invalid-model", `${where} names axis \`${t.axis.value}\` and neither \`from\` nor \`to\``, t.axis);
    if (!concept) continue;
    const axis = concept.state.find((a) => a.name === t.axis!.value);
    if (!axis) {
      const derived = concept.derived.some((a) => a.name === t.axis!.value);
      error("undeclared-state", `${where} names axis \`${t.axis.value}\`, which concept ${concept.slug} ${derived ? "derives and does not store" : "does not declare under `state`"}`, t.axis);
      continue;
    }
    for (const state of states) {
      if (!axis.values.some((v) => v.value === state.value)) {
        error("undeclared-state", `${where} names state \`${state.value}\`, which axis \`${axis.name}\` of concept ${concept.slug} does not declare (${axis.values.map((v) => v.value).join(", ")})`, state);
      }
    }
  }

  for (const { concept, axis, values } of unreachableStates(model)) {
    problems.push({
      severity: "note",
      code: "unreachable-state",
      message: `no transition reaches ${values.map((v) => `\`${v.value}\``).join(", ")} on axis \`${axis.name}\` of concept ${concept.slug}`,
      at: values[0]!,
    });
  }
  return problems;
}

/**
 * Stored state values no transition leads to, by axis. Only an axis that at
 * least one transition names as its `axis` is looked at: one that no
 * transition names is a classification (a player is human or computer) and
 * never changes. The first value of an axis is the one an instance starts in,
 * so it needs no transition. An axis every value of which is reached is left
 * out.
 */
export function unreachableStates(model: DomainModel): { readonly concept: Concept; readonly axis: StateAxis; readonly values: readonly ModelValue[] }[] {
  const moved = new Set<string>();
  const reached = new Set<string>();
  for (const t of model.transitions) {
    if (t.axis) moved.add(`${t.concept.value}\n${t.axis.value}`);
    if (t.axis && t.to) reached.add(`${t.concept.value}\n${t.axis.value}\n${t.to.value}`);
  }
  const out: { concept: Concept; axis: StateAxis; values: ModelValue[] }[] = [];
  for (const concept of model.concepts) {
    for (const axis of concept.state) {
      if (!moved.has(`${concept.slug}\n${axis.name}`)) continue;
      const values = axis.values.slice(1).filter((v) => !reached.has(`${concept.slug}\n${axis.name}\n${v.value}`));
      if (values.length > 0) out.push({ concept, axis, values });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vocabulary: slug, name and alias to entry
// ---------------------------------------------------------------------------

/** A concept or an actor: something rule text can mention. */
export type VocabularyEntry = Concept | Actor;

/** One way of writing an entry. */
export interface VocabularyTerm {
  readonly entry: VocabularyEntry;
  readonly via: "slug" | "name" | "alias";
  /** The term as the model writes it. */
  readonly text: string;
}

/** The names of a model. Build it once with `buildVocabulary` and pass it to `findMentions`. */
export interface Vocabulary {
  /** Concepts, then actors, in file order. */
  readonly entries: readonly VocabularyEntry[];
  /** Every slug, declared name and alias by `vocabularyKey`. Where the model claims one name twice, the first claim holds. */
  readonly byKey: ReadonlyMap<string, VocabularyTerm>;
  /** Declared names and aliases: the terms matched in running text. A slug is matched only inside `[[ ]]`. */
  readonly terms: readonly VocabularyTerm[];
  /** Finds every term, and the regular plural of every name, in a text at once; null when there is none. Used by `findMentions`. */
  readonly matcher: RegExp | null;
}

const WORD_CHAR = "[\\p{L}\\p{N}_]";
/** The regular plurals of a word or of the last word of a term: in `s` or `es`. */
const pluralsOf = (s: string): readonly string[] => [`${s}s`, `${s}es`];
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

export function buildVocabulary(model: DomainModel): Vocabulary {
  const entries: VocabularyEntry[] = [...model.concepts, ...model.actors];
  const byKey = new Map<string, VocabularyTerm>();
  const terms: VocabularyTerm[] = [];
  const add = (term: VocabularyTerm): void => {
    const key = vocabularyKey(term.text);
    const first = byKey.get(key);
    // An entry's own name over its slug of the same spelling: the name is what prose matches.
    if (!first || (first.entry === term.entry && first.via === "slug")) byKey.set(key, term);
    // The same entry may declare one word in two cases (`Bomb` and `bomb`): both are terms.
    if (term.via !== "slug" && (!first || first.entry === term.entry) && !terms.some((t) => t.text.trim() === term.text.trim())) terms.push(term);
  };
  for (const entry of entries) add({ entry, via: "slug", text: entry.slug });
  for (const entry of entries) {
    if (entry.declaredName) add({ entry, via: "name", text: entry.declaredName.value });
    for (const alias of entry.aliases) add({ entry, via: "alias", text: alias.value });
  }
  // Longest first, so that `trust label` wins over `trust` where both start.
  const names = new Set(terms.filter((t) => t.via === "name").map((t) => vocabularyKey(t.text)));
  const patterns = [...new Set(terms.map((t) => vocabularyKey(t.text)))]
    .sort((a, b) => b.length - a.length)
    .map((t) => t.split(" ").map(escapeRegExp).join("\\s+") + (names.has(t) ? "(?:s|es)?" : ""));
  const matcher = patterns.length === 0 ? null : new RegExp(`(?<!${WORD_CHAR})(?:${patterns.join("|")})(?!${WORD_CHAR})`, "giu");
  return { entries, byKey, terms, matcher };
}

/** The entry a slug, name or alias stands for, whatever its case; null when the vocabulary has none. This is how `[[Name]]` resolves. */
export function resolveName(vocabulary: Vocabulary, name: string): VocabularyTerm | null {
  return vocabulary.byKey.get(vocabularyKey(name)) ?? null;
}

// ---------------------------------------------------------------------------
// Mentions in text (ONT-03)
// ---------------------------------------------------------------------------

/** A place where a text names a concept or an actor. Offsets are UTF-16 indexes into the text given. */
export interface Mention {
  readonly entry: VocabularyEntry;
  /** Whether it was written by slug, by canonical name or by an alias. */
  readonly via: VocabularyTerm["via"];
  /** The term of the model that matched. */
  readonly term: string;
  /** True for `[[Name]]`; false for a name found in running text. */
  readonly explicit: boolean;
  /** The name as the text writes it, without brackets. */
  readonly text: string;
  /** Start and end of the whole mention, the brackets of `[[Name]]` included. */
  readonly start: number;
  readonly end: number;
}

/** A `[[Name]]` the vocabulary has no entry for. */
export interface UnknownReference {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

export interface Mentions {
  /** In text order, never overlapping. */
  readonly mentions: readonly Mention[];
  readonly unknown: readonly UnknownReference[];
}

/**
 * A term that could be an everyday word: one word of letters only, with no
 * capital after its first letter (`Set`, `Run`, `marker`) or all in capitals
 * (`API`). `TrustLabel`, `rule_id` and `trust label` are not.
 */
export function isPlainWord(term: string): boolean {
  const word = term.trim();
  return /^\p{L}+$/u.test(word) && (!/^.+\p{Lu}/u.test(word) || /^\p{Lu}+$/u.test(word));
}

const MASK = "\ufffc";
const EXPLICIT = /\[\[([^[\]\r\n]+)\]\]/g;

/** The text with every inline code span, backticks included, overwritten: same length, nothing in it to match. */
function maskCode(text: string): string {
  let out = "";
  let at = 0;
  const ticks = /`+/g;
  for (let open = ticks.exec(text); open; open = ticks.exec(text)) {
    let close: RegExpExecArray | null = null;
    for (let next = ticks.exec(text); next; next = ticks.exec(text)) {
      if (next[0].length === open[0].length) {
        close = next;
        break;
      }
    }
    if (!close) {
      // No closing run of this length: these backticks are plain text. Go on after them.
      ticks.lastIndex = open.index + open[0].length;
      continue;
    }
    const end = close.index + close[0].length;
    out += text.slice(at, open.index) + MASK.repeat(end - open.index);
    at = end;
  }
  return out + text.slice(at);
}

/** True when nothing but white space and opening punctuation stands between `index` and the start of its sentence. */
function startsSentence(text: string, index: number): boolean {
  let i = index;
  while (i > 0 && /[\s"'“‘(\[*_]/.test(text[i - 1]!)) i -= 1;
  return i === 0 || /[.!?:;]/.test(text[i - 1]!);
}

/**
 * Finds the concepts and actors a text names (ONT-03). Deterministic, and the
 * same for rule text, examples and prose.
 *
 * 1. `[[Name]]` is always a mention. `Name` may be a slug, a name or an alias,
 *    in any case. One the vocabulary does not have is returned in `unknown`.
 * 2. Otherwise only declared names and aliases are looked for, as whole words:
 *    a match never touches a letter, a digit or `_` on either side. A slug is
 *    an identifier, not a word of the prose, and is never matched bare.
 * 3. A canonical `name` matches in any case and in its regular plural, in `s`
 *    or `es` on its last word (the plural of `isFormOf`): `Player` is found in
 *    "player", "players" and "Players", also as the first word of a sentence.
 *    That holds for an everyday word too: a concept named `Set` is found in
 *    "set the flag". A plural that is itself a slug, name or alias of another
 *    entry is left to that entry.
 * 4. An alias matches in no plural that the model does not declare. One that
 *    could not be an everyday word matches in any case: several words
 *    (`trust label`), or one word with a capital inside, a digit or
 *    punctuation (`TrustLabel`, `rule_id`).
 * 5. An alias that is one plain word (`marker`, `Charge`, `API`) matches only
 *    as the model writes it, case included, and one written with a capital
 *    and lower-case letters does not match as the first word of a sentence,
 *    where every word has a capital. Aliases are held to this because one
 *    found in a rule leads to advice to reword it.
 * 6. Where two terms start at one place the longer wins; where a name and an
 *    alias of one entry both fit, the one written exactly so does. Nothing is
 *    matched inside inline code or inside `[[ ]]`.
 */
export function findMentions(text: string, vocabulary: Vocabulary): Mentions {
  const mentions: Mention[] = [];
  const unknown: UnknownReference[] = [];
  let masked = maskCode(text);

  for (const m of masked.matchAll(EXPLICIT)) {
    const name = m[1]!.trim();
    const start = m.index;
    const end = start + m[0].length;
    const term = name === "" ? null : resolveName(vocabulary, name);
    if (term) mentions.push({ entry: term.entry, via: term.via, term: term.text, explicit: true, text: name, start, end });
    else unknown.push({ name, start, end });
    masked = masked.slice(0, start) + MASK.repeat(end - start) + masked.slice(end);
  }

  const matcher = vocabulary.matcher;
  if (matcher) {
    for (const m of masked.matchAll(matcher)) {
      const key = vocabularyKey(m[0]);
      const spelt = vocabulary.terms.filter((t) => vocabularyKey(t.text) === key);
      // The term written exactly so, when the model has one; otherwise the first that may match in another case;
      // otherwise the name this is the plural of, unless the model gives the plural to another entry.
      const owner = vocabulary.byKey.get(key)?.entry;
      const term =
        spelt.find((t) => t.text.trim() === m[0]) ??
        spelt.find((t) => t.via === "name" || !isPlainWord(t.text)) ??
        vocabulary.terms.find((t) => t.via === "name" && pluralsOf(vocabularyKey(t.text)).includes(key) && (!owner || owner === t.entry));
      if (!term) continue;
      if (term.via === "alias" && isPlainWord(term.text) && /^\p{Lu}\p{Ll}+$/u.test(m[0]) && startsSentence(masked, m.index)) continue;
      mentions.push({ entry: term.entry, via: term.via, term: term.text, explicit: false, text: m[0], start: m.index, end: m.index + m[0].length });
    }
  }
  mentions.sort((a, b) => a.start - b.start);
  return { mentions, unknown };
}

/**
 * Whether an alias is only another form of the canonical name: the same
 * words in another case or with other spacing (`trust label` for
 * `TrustLabel`), or their plural in `s` or `es`. Writing such an alias is
 * not drift.
 */
export function isFormOf(alias: string, name: string): boolean {
  const bare = (s: string): string => s.toLowerCase().replace(/[\s_-]+/g, "");
  const a = bare(alias);
  const n = bare(name);
  return a === n || pluralsOf(n).includes(a);
}

/** A mention that writes an alias where the canonical name was meant. */
export interface AliasDrift {
  readonly mention: Mention;
  /** The name to write instead. */
  readonly canonical: string;
}

/**
 * Alias drift in a text's mentions (ONT-03): a name found in running text by
 * an alias, when the entry declares a canonical `name` and the alias is not
 * just a form of it. `[[alias]]` is explicit and is not drift. The first use
 * of each alias is returned.
 */
export function aliasDrift(mentions: readonly Mention[]): AliasDrift[] {
  const seen = new Set<string>();
  const out: AliasDrift[] = [];
  for (const mention of mentions) {
    const name = mention.entry.declaredName?.value;
    if (mention.explicit || mention.via !== "alias" || name === undefined || isFormOf(mention.term, name)) continue;
    const key = vocabularyKey(mention.term);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ mention, canonical: name });
  }
  return out;
}

/**
 * Who causes transitions, in the order the matrix of actors by transition
 * shows them: every actor, then every concept some transition names under
 * `actors` (ONT-07), each in the model's order.
 */
export function actingEntries(model: DomainModel): VocabularyEntry[] {
  const named = new Set(model.transitions.flatMap((t) => t.actors.map((a) => a.value)));
  return [...model.actors, ...model.concepts.filter((c) => named.has(c.slug))];
}
