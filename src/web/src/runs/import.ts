/**
 * What the pages work out about an import and an audit before they draw
 * them. Pure: no DOM. Erasable TypeScript so Node can test it.
 */
import type { AuditCorrectionRecord, AuditRecord, ImportStep, OutboundPreview } from "../../../runs/schema.ts";
import { pathsFor } from "../../../pipeline/paths.ts";
import type { PlannedFiles } from "../../../pipeline/paths.ts";
import type { StartRunRequest } from "../../../server/shared/model.ts";

/** A feature of the map as the page was given it: its folders by the plan's keys. */
export interface MapFeature {
  readonly name: string;
  readonly scope: string;
  readonly reason: string;
  readonly keys: readonly string[];
}

type DocumentRequest = Extract<StartRunRequest, { command: "document" }>;

/**
 * The part of a start request that says what to document, from the feature
 * map and the folders still ticked (UI-14): what `speckeeper document --pick`
 * passes on. A feature keeps the folders that are ticked and is left out when
 * none is; the paths are those that plan back to exactly the ticked folders.
 * Null when nothing is ticked.
 */
export function mappedImport(
  documents: readonly (PlannedFiles & { readonly paths: readonly string[] })[],
  features: readonly MapFeature[],
  ticked: ReadonlySet<string>,
): Pick<DocumentRequest, "paths"> & { features: NonNullable<DocumentRequest["features"]> } | null {
  const byKey = new Map(documents.map((d) => [d.key, d]));
  const taken = new Set<string>();
  const kept = features.flatMap((f) => {
    // A folder is in one feature at most: the first that names it.
    const keys = f.keys.filter((key) => ticked.has(key) && byKey.has(key) && !taken.has(key));
    for (const key of keys) taken.add(key);
    return keys.length === 0 ? [] : [{ name: f.name, scope: f.scope, paths: keys.flatMap((key) => byKey.get(key)!.paths) }];
  });
  if (kept.length === 0) return null;
  return { paths: pathsFor(documents, taken), features: kept };
}

/** How many of a feature's folders are ticked, for its own checkbox: all, some or none. */
export function featureTicks(feature: MapFeature, ticked: ReadonlySet<string>, usable: ReadonlySet<string>): "all" | "some" | "none" {
  const open = feature.keys.filter((key) => usable.has(key));
  const on = open.filter((key) => ticked.has(key)).length;
  return on === 0 ? "none" : on === open.length ? "all" : "some";
}

const STEP_NAMES: Record<ImportStep["name"], string> = {
  writing: "Writing the documents from what was found",
  overview: "The product document and the decisions",
  audit: "Audit of the whole specification",
};

export interface StepLine {
  readonly key: "reading" | ImportStep["name"];
  readonly what: string;
  readonly requests: number | null;
  readonly tokens: number | null;
  readonly costUsd: number | null;
  /** What the figures rest on; null for the files, whose sizes are known. */
  readonly basis: string | null;
}

/**
 * The steps of an import with each one's share of the estimate, the reading of
 * the files first (NEW-19): what `speckeeper document --pick` prints with its
 * plan. Empty for a run that is no import of mapped features.
 */
export function stepLines(preview: Pick<OutboundPreview, "steps" | "estimatedTokens" | "estimatedCostUsd">): StepLine[] {
  const steps = preview.steps ?? [];
  if (steps.length === 0) return [];
  const figures = steps.map((s) => s.actual ?? s);
  const less = (total: number | null, parts: readonly (number | null)[]): number | null => (total === null || parts.some((p) => p === null) ? null : Math.max(0, total - parts.reduce<number>((n, p) => n + p!, 0)));
  return [
    { key: "reading", what: "Reading the files", requests: null, tokens: less(preview.estimatedTokens, figures.map((f) => f.estimatedTokens)), costUsd: less(preview.estimatedCostUsd, figures.map((f) => f.estimatedCostUsd)), basis: null },
    ...steps.map((s, i): StepLine => ({ key: s.name, what: STEP_NAMES[s.name], requests: figures[i]!.requests, tokens: figures[i]!.estimatedTokens, costUsd: figures[i]!.estimatedCostUsd, basis: s.actual === null ? s.basis : null })),
  ];
}

export const CORRECTION_KINDS: readonly (readonly [AuditCorrectionRecord["kind"], string])[] = [
  ["combine", "Documents combined"],
  ["merge", "Rules merged"],
  ["move", "Rules moved"],
  ["remove", "Rules removed"],
  ["correct", "Rules corrected"],
];

/** An audit's corrections by kind, in the order `speckeeper audit` prints them; kinds without any are left out. */
export function correctionGroups(audit: Pick<AuditRecord, "corrections">): { readonly kind: AuditCorrectionRecord["kind"]; readonly title: string; readonly corrections: readonly AuditCorrectionRecord[] }[] {
  return CORRECTION_KINDS.flatMap(([kind, title]) => {
    const corrections = audit.corrections.filter((c) => c.kind === kind);
    return corrections.length === 0 ? [] : [{ kind, title, corrections }];
  });
}

/** `381 rules in 36 documents`. */
export function specSize(size: AuditRecord["before"]): string {
  return `${size.rules.toLocaleString()} ${size.rules === 1 ? "rule" : "rules"} in ${size.documents.toLocaleString()} ${size.documents === 1 ? "document" : "documents"}`;
}
