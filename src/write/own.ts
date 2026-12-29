/**
 * What SpecKeeper itself last wrote to each spec file, as a digest, kept in
 * `.speckeeper/local/` and so never committed. It answers one question for
 * the rule about uncommitted changes (APP-04): does this file hold anything
 * a person typed since the tool wrote it? When it does not, another write by
 * the tool loses nobody's work, and every such write is a run with its diff.
 *
 * Best effort: a record that cannot be read or written means "not known",
 * and the file then counts as changed by a person.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { activeRules, isBarePrefix, parseDocument } from "../documents/index.ts";
import type { SpecLocation } from "../documents/index.ts";
import { digestText } from "../evidence/index.ts";
import { LOCAL_DIR } from "../project/index.ts";
import { checkWritePath } from "./paths.ts";

export const OWN_WRITES_PATH = `${LOCAL_DIR}/own-writes.json`;
/**
 * Beside the digests: the rules in force each file had when the tool last
 * accounted for them, with label and text digest. It answers what a digest
 * cannot: which rule's label did somebody change in the file since, such as
 * an `{observed}` marker that was deleted (NEW-08), and which rules were
 * there already. A rule somebody typed or relabeled is not in it, or is in
 * it as it was, until `adopt` has adopted the edit.
 */
export const OWN_RULES_PATH = `${LOCAL_DIR}/own-rules.json`;

/** A rule as the tool last accounted for it. */
export interface OwnRule {
  readonly label: string;
  /** `digestText` of its wording. */
  readonly digest: string;
}
export interface OwnRules {
  /** The document's ID then. */
  readonly document: string | null;
  readonly rules: Readonly<Record<string, OwnRule>>;
}

const digest = (bytes: Uint8Array): string => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** Path to digest; empty when nothing is recorded. */
export function ownWrites(location: SpecLocation): ReadonlyMap<string, string> {
  try {
    const value: unknown = JSON.parse(readFileSync(checkWritePath(location, OWN_WRITES_PATH, "state"), "utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) return new Map();
    return new Map(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return new Map();
  }
}

/** True when `bytes` are exactly what the tool last wrote to `path`. */
export const sameAsOwn = (own: ReadonlyMap<string, string>, path: string, bytes: Uint8Array): boolean => own.get(path) === digest(bytes);

/** Path to the rules the tool last accounted for there; empty when nothing is recorded. A file with no entry is not known. */
export function ownRules(location: SpecLocation): ReadonlyMap<string, OwnRules> {
  try {
    const value: unknown = JSON.parse(readFileSync(checkWritePath(location, OWN_RULES_PATH, "state"), "utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) return new Map();
    const out = new Map<string, OwnRules>();
    for (const [path, entry] of Object.entries(value)) {
      const e = entry as { document?: unknown; rules?: unknown } | null;
      if (typeof e !== "object" || e === null || typeof e.rules !== "object" || e.rules === null) continue;
      const rules: Record<string, OwnRule> = {};
      for (const [id, r] of Object.entries(e.rules as Record<string, { label?: unknown; digest?: unknown } | null>)) {
        if (typeof r?.label === "string" && typeof r.digest === "string") rules[id] = { label: r.label, digest: r.digest };
      }
      out.set(path, { document: typeof e.document === "string" ? e.document : null, rules });
    }
    return out;
  } catch {
    return new Map();
  }
}

function rulesIn(bytes: Uint8Array, path: string): OwnRules {
  const doc = parseDocument(bytes, path);
  const rules: Record<string, OwnRule> = {};
  for (const r of activeRules(doc)) if (r.id !== null && !isBarePrefix(r.id)) rules[r.id] = { label: r.label!, digest: digestText(r.text) };
  return { document: doc.id, rules };
}

function save(location: SpecLocation, path: string, value: Record<string, unknown>): void {
  const file = checkWritePath(location, path, "state");
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2) + "\n");
  renameSync(temporary, file);
}

/**
 * Records what was just written; null bytes for a file that was deleted. Call while holding the project's lock.
 *
 * `base` is what the file held before the write. Somebody may have edited
 * the file since the tool last accounted for it, and the write went on top
 * of that edit: so only the rules this write added or changed are recorded
 * as they are now, and the others are kept as they were last accounted for,
 * or left out when they never were. The edit is then still there for `adopt`
 * to see. Without `base` the whole file counts as accounted for, which is
 * what `adopt` says when it has adopted it. A file `adopt` saw and left
 * alone, for its errors, is noted as seen with `leftAlone`: none of its rules
 * is accounted for by that.
 */
export function noteOwnWrites(
  location: SpecLocation,
  written: readonly { readonly path: string; readonly bytes: Uint8Array | null; readonly base?: Uint8Array | null; /** The file was seen and left alone: its rules are not accounted for. */ readonly leftAlone?: boolean }[],
): void {
  if (written.length === 0) return;
  try {
    const before = ownWrites(location);
    const next = new Map(before);
    const rules = new Map(ownRules(location));
    for (const { path, bytes, base, leftAlone } of written) {
      if (bytes === null) {
        next.delete(path);
        rules.delete(path);
        continue;
      }
      next.set(path, digest(bytes));
      if (leftAlone) {
        // Seen, so not reported as edited again, and nothing more: what was accounted for stays, and without any, nothing is.
        if (!rules.has(path)) rules.set(path, { document: null, rules: {} });
        continue;
      }
      const now = rulesIn(bytes, path);
      // Created by this write, adopted as a whole, or the tool's own from before this record was kept.
      if (base === undefined || base === null || (!rules.has(path) && before.get(path) === digest(base))) {
        rules.set(path, now);
        continue;
      }
      const edited = rulesIn(base, path).rules;
      const known = rules.get(path)?.rules ?? {};
      const kept: Record<string, OwnRule> = {};
      for (const [id, rule] of Object.entries(now.rules)) {
        const was = edited[id];
        const untouched = was !== undefined && was.label === rule.label && was.digest === rule.digest;
        if (!untouched) kept[id] = rule;
        else if (known[id] !== undefined) kept[id] = known[id];
      }
      rules.set(path, { document: now.document, rules: kept });
    }
    save(location, OWN_WRITES_PATH, Object.fromEntries(next));
    try {
      save(location, OWN_RULES_PATH, Object.fromEntries(rules));
    } catch {
      // Not known is safe: a label is then compared with what Git has.
    }
  } catch {
    // Not known is safe: the file then counts as changed by a person.
  }
}
