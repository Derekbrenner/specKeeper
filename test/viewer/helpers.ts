import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { loadSpecSet } from "../../src/documents/index.ts";
import type { SpecLocation } from "../../src/documents/index.ts";
import { buildViewModel } from "../../src/viewer/model.ts";
import type { DocumentView, RuleView, ViewModel } from "../../src/viewer/model.ts";

export const PROJECT_ROOT = join(import.meta.dirname, "..", "..");
/**
 * A copy of this project's own spec as it was on 2026-12-29, with the deferred
 * jobs document under specs/later/. Tests about a real, sizeable spec read
 * this and not the live `specs/`, which is edited while the tool is built.
 */
export const OWN_SPEC = join(PROJECT_ROOT, "test", "data", "own-spec");

const temps: string[] = [];
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** A temporary project. Values are file contents; `{ copy }` copies a file of this repository. */
export function project(files: Record<string, string | Uint8Array | { copy: string }>): SpecLocation {
  const dir = mkdtempSync(join(tmpdir(), "speckeeper-view-"));
  temps.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    if (typeof content === "object" && "copy" in content) cpSync(join(PROJECT_ROOT, content.copy), join(dir, path));
    else writeFileSync(join(dir, path), content);
  }
  return { projectRoot: dir, specRoot: "specs" };
}

export async function model(location: SpecLocation): Promise<ViewModel> {
  return buildViewModel(await loadSpecSet(location), location);
}

export function doc(m: ViewModel, key: string): DocumentView {
  const found = m.documents.find((d) => d.key === key);
  if (!found) throw new Error(`no document ${key}; have ${m.documents.map((d) => d.key).join(", ")}`);
  return found;
}

export function rule(d: DocumentView, id: string): RuleView {
  const found = [...d.rules, ...d.history].find((r) => r.id === id);
  if (!found) throw new Error(`no rule ${id} in ${d.key}`);
  return found;
}

/** Every `html` string in the model, with the path to it. */
export function htmlFields(value: unknown, path = "$"): { path: string; html: string }[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => htmlFields(v, `${path}[${i}]`));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) =>
    k === "html" && typeof v === "string" ? [{ path: `${path}.html`, html: v }] : htmlFields(v, `${path}.${k}`),
  );
}
