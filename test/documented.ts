/**
 * The fixture project at the moments the acceptance tests name, for tests of
 * whatever reads or decides on it (the review commands and the workspace).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { digestText, evidencePath, parseEvidence, serializeEvidence } from "../src/evidence/index.ts";
import type { EvidenceFile, RuleEvidence } from "../src/evidence/index.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { git, put, readText, repository } from "./temp.ts";

export const fixtureText = (path: string): string => readFileSync(join(PROJECT_ROOT, "fixtures", path), "utf8");
export const SPEC = "specs/combat/weapons.md";
export const EVIDENCE = evidencePath("combat.weapons");
export const LASER = "combat.weapons#LASER-01";
export const HIT = "combat.weapons#HIT-01";
export const AUTOCANNON = "combat.weapons#AUTOCANNON-01";
export const CODE = {
  "src/combat/weapons.ts": fixtureText("repo/src/combat/weapons.ts"),
  "src/combat/weapons.test.ts": fixtureText("repo/src/combat/weapons.test.ts"),
};
export const TIME = "2026-01-02T03:04:05.000Z";
export const PROJECT_TOML = 'schema = 1\nid = "game"\n';

/** The evidence `document` is to write for the recorded response (fixtures/document/response.json). */
export function fixtureEvidence(commit: string): EvidenceFile {
  const [doc] = JSON.parse(fixtureText("document/response.json")).documents;
  const rules: Record<string, RuleEvidence> = {};
  for (const r of doc.rules) {
    rules[`${r.prefix}-01`] = {
      origin: "document", commit, time: TIME, model: "replay", digest: digestText(r.text), sources: r.evidence, tests: r.tests,
      ...(r.confirm_hint === null ? {} : { confirm_hint: r.confirm_hint }),
    };
  }
  return { schema: 1, document: "combat.weapons", rules, rejected: [] };
}

/**
 * The fixture repository right after `document`: code committed, specs and
 * evidence written and not committed. `change` edits the evidence first;
 * `files` are added uncommitted.
 */
export function documented(options: { change?: (file: EvidenceFile) => void; content?: string; files?: Record<string, string>; code?: Record<string, string> } = {}): string {
  const dir = repository(options.code ?? CODE);
  const file = fixtureEvidence(git(dir, "rev-parse", "HEAD").trim());
  options.change?.(file);
  put(dir, { [SPEC]: options.content ?? fixtureText("document/expected.md"), [EVIDENCE]: serializeEvidence(file), ...options.files });
  return dir;
}

export function evidenceOf(dir: string): EvidenceFile {
  const parsed = parseEvidence(readText(dir, EVIDENCE), "combat.weapons");
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.file;
}

export const PROPOSED = JSON.parse(fixtureText("drift/response.json")).findings[0].proposed as { text: string; example: string };
export const HUNK = "@@ -13,3 +13,3 @@\n-  target.health -= LASER_DAMAGE;\n+  world.pending.push(1);\n";

/** The fixture after the drift, with the evidence `sync` is to record for the dispute. */
export function disputed(state: "open" | "regression" = "open"): string {
  return documented({
    change: (file) => {
      file.rules["LASER-01"]!.dispute = {
        status: state, kind: "changed", commit: "b".repeat(40), path: "src/combat/weapons.ts", hunk: HUNK,
        before: "Damage lands on the firing tick.", after: "Damage lands on the next tick.", sources: [], tests: [], proposed: PROPOSED, time: TIME,
      };
    },
    content: fixtureText("drift/expected-disputed.md"),
  });
}
