/**
 * Tags in the requirements model: filtering by them, the dimensions in use,
 * and the planning view, which counts rules per value of one dimension
 * ("what is left per feature"). Pure. No dimension is special.
 */
import { tagValues, tagsFor } from "../documents/index.ts";
import type { Severity, SpecSet, TagEntry, Tags } from "../documents/index.ts";
import type { TagDimension } from "../project/index.ts";
import type { Requirement } from "./model.ts";

/** Keeps a rule that has one of `values` in the dimension or, with `none`, has no value there. */
export interface TagFilter {
  readonly key: string;
  readonly values: readonly string[];
  readonly none: boolean;
}

/** One filter per dimension from `key=value` pairs and dimensions that may be without a value. */
export function tagFilters(pairs: readonly (readonly [key: string, value: string])[], untagged: readonly string[] = []): TagFilter[] {
  const keys = [...new Set([...pairs.map(([key]) => key), ...untagged])];
  return keys.map((key) => ({ key, values: [...new Set(pairs.filter((p) => p[0] === key).map((p) => p[1]))], none: untagged.includes(key) }));
}

/** Every filter must hold; within one, any of its values does. */
export function matchesTags(tags: Tags, filters: readonly TagFilter[]): boolean {
  return filters.every(({ key, values, none }) => {
    const has = tagValues(tags, key);
    return has.length === 0 ? none : has.some((v) => values.includes(v));
  });
}

/** A dimension that is in use or declared in project.toml, over every rule in force. */
export interface DimensionInUse {
  readonly key: string;
  /** Declared in project.toml. */
  readonly declared: boolean;
  readonly description: string | null;
  /** True when project.toml lists the values there may be. */
  readonly restricted: boolean;
  /** Declared values in their order, then the others by name. `rules` counts the rules with the value. */
  readonly values: readonly { readonly value: string; readonly declared: boolean; readonly rules: number }[];
  /** Rules with at least one value here, and rules with none. */
  readonly tagged: number;
  readonly untagged: number;
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Declared dimensions in their order, then the others by name. `documents` adds values no rule has yet. */
export function dimensionsInUse(requirements: readonly Pick<Requirement, "tags">[], declared: readonly TagDimension[] = [], documents: readonly Tags[] = []): DimensionInUse[] {
  const all = [...requirements.map((r) => r.tags), ...documents];
  const others = [...new Set(all.flatMap((t) => Object.keys(t)))].filter((k) => !declared.some((d) => d.key === k)).sort(byName);
  return [...declared.map((d) => d.key), ...others].map((key): DimensionInUse => {
    const known = declared.find((d) => d.key === key);
    const listed = known?.values ?? [];
    const found = [...new Set(all.flatMap((t) => tagValues(t, key)))].filter((v) => !listed.includes(v)).sort(byName);
    const tagged = requirements.filter((r) => tagValues(r.tags, key).length > 0).length;
    return {
      key,
      declared: known !== undefined,
      description: known?.description ?? null,
      restricted: known !== undefined && known.values !== null,
      values: [...listed, ...found].map((value) => ({ value, declared: listed.includes(value), rules: requirements.filter((r) => tagValues(r.tags, key).includes(value)).length })),
      tagged,
      untagged: requirements.length - tagged,
    };
  });
}

/** Counts by status tag and by label; one with no rule is absent. */
export interface GroupCounts {
  readonly rules: number;
  readonly status: Readonly<Record<string, number>>;
  readonly label: Readonly<Record<string, number>>;
}

export interface RequirementGroup extends GroupCounts {
  /** Null for the rules with no value in the dimension. */
  readonly value: string | null;
  /** Listed for the dimension in project.toml. */
  readonly declared: boolean;
}

export interface RequirementGroups {
  /** The dimension grouped by. */
  readonly dimension: string;
  /** Each rule once, however many values it has: never the sum of the groups. */
  readonly total: GroupCounts;
  /** Rules with more than one value. Each is counted in full in every one of its groups. */
  readonly multiValued: number;
  /** What the groups' `rules` add up to. Equal to `total.rules` when `multiValued` is 0. */
  readonly sumOfGroups: number;
  /** Declared values in their order, those with no rule included; then the others by name; the group without a value is always there and always last. */
  readonly groups: readonly RequirementGroup[];
}

function countRules(requirements: readonly Requirement[]): GroupCounts {
  const status: Record<string, number> = {};
  const label: Record<string, number> = {};
  for (const r of requirements) {
    status[r.status] = (status[r.status] ?? 0) + 1;
    label[r.label] = (label[r.label] ?? 0) + 1;
  }
  return { rules: requirements.length, status, label };
}

/** Counts these requirements per value of a dimension. Give it a model's `requirements`, already filtered. */
export function groupRequirements(requirements: readonly Requirement[], dimension: string, declared: readonly TagDimension[] = []): RequirementGroups {
  const listed = declared.find((d) => d.key === dimension)?.values ?? [];
  const found = [...new Set(requirements.flatMap((r) => tagValues(r.tags, dimension)))].filter((v) => !listed.includes(v)).sort(byName);
  const groups: RequirementGroup[] = [...listed, ...found].map((value) => ({
    value,
    declared: listed.includes(value),
    ...countRules(requirements.filter((r) => tagValues(r.tags, dimension).includes(value))),
  }));
  groups.push({ value: null, declared: false, ...countRules(requirements.filter((r) => tagValues(r.tags, dimension).length === 0)) });
  return {
    dimension,
    total: countRules(requirements),
    multiValued: requirements.filter((r) => tagValues(r.tags, dimension).length > 1).length,
    sumOfGroups: groups.reduce((n, g) => n + g.rules, 0),
    groups,
  };
}

// ---------------------------------------------------------------------------
// Declared dimensions
// ---------------------------------------------------------------------------

/** Why a value is not one the project lists; null when it may be used. */
export function valueProblem(declared: readonly TagDimension[], key: string, value: string): string | null {
  const values = declared.find((d) => d.key === key)?.values ?? null;
  return values === null || values.includes(value) ? null : `"${value}" is not a value of ${key} in project.toml; it lists ${values.join(", ")}`;
}

/** What to say about a dimension the project does not declare; null when it is declared, or none are. */
export function dimensionNote(declared: readonly TagDimension[], key: string): string | null {
  return declared.length === 0 || declared.some((d) => d.key === key) ? null : `${key} is not a tag declared in project.toml; it declares ${declared.map((d) => d.key).join(", ")}`;
}

export type TagFindingCode = "undeclared-tag" | "undeclared-tag-value";

/** Shaped like a diagnostic. */
export interface TagFinding {
  readonly severity: Severity;
  readonly code: TagFindingCode;
  readonly message: string;
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

/**
 * Compares the tags in the documents with the dimensions project.toml
 * declares. Nothing to say when it declares none.
 *
 * - A value missing from a list is an error: the project wrote down which
 *   values there are, and a misspelled one quietly splits a feature in two.
 * - A dimension that is not declared is a note: declaring `feature` is not
 *   meant to stop anyone from trying out `layer`.
 */
export function inspectTags(set: SpecSet, declared: readonly TagDimension[]): TagFinding[] {
  if (declared.length === 0) return [];
  return set.documents.flatMap((doc) => {
    const tags = doc.frontMatter?.tags;
    if (!tags || !doc.source) return [];
    const source = doc.source;
    const check = (entry: TagEntry, where: string): TagFinding[] => {
      const finding = (severity: Severity, code: TagFindingCode, message: string, at: number): TagFinding => ({ severity, code, message: `${where}: ${message}`, path: doc.path, ...source.positionOfByte(at) });
      const note = dimensionNote(declared, entry.key);
      if (note !== null) return [finding("note", "undeclared-tag", note, entry.keySpan.start)];
      return entry.values.flatMap((v) => {
        const problem = valueProblem(declared, entry.key, v);
        return problem === null ? [] : [finding("error", "undeclared-tag-value", problem, (entry.valueSpan ?? entry.keySpan).start)];
      });
    };
    return [...tags.document.flatMap((e) => check(e, "tags")), ...tags.rules.flatMap((r) => r.entries.flatMap((e) => check(e, `rule_tags.${r.id}`)))];
  });
}

/** The tags of every document whose rules count. */
export const documentTags = (set: SpecSet): Tags[] => set.documents.filter((d) => d.meta !== null).map((d) => tagsFor(d, null));
