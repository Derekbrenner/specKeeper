/**
 * Hand-made run records, for tests of whatever reads them (the `runs` command
 * and the workspace's activity view) without running the command.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RUNS_DIR, RunRecordSchema, emptyWrite } from "../src/runs/index.ts";
import type { RunRecord } from "../src/runs/index.ts";
import { unifiedDiff } from "../src/write/index.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { put } from "./temp.ts";

const SPEC = "specs/combat/weapons.md";
const RULES = ["HIT-01", "LASER-01", "AUTOCANNON-01"].map((id) => `combat.weapons#${id}`);

/**
 * The run `document src/combat` leaves after replaying response-fabricated.json:
 * three rules added, one proposal dropped, cost unknown. Its document is
 * fixtures/document/expected.md. Give other fields to make other runs of it;
 * a later `id` sorts it first.
 */
export function documentRun(changes: Partial<RunRecord> = {}): RunRecord {
  const expected = readFileSync(join(PROJECT_ROOT, "fixtures/document/expected.md"));
  const write = emptyWrite();
  return RunRecordSchema.parse({
    schema: 1,
    id: "20260102T030405000Z-0a1b2c",
    command: "document",
    args: ["src/combat", "--yes"],
    trigger: "manual",
    outcome: "succeeded",
    outcomeReason: null,
    startedAt: "2026-01-02T03:04:05.000Z",
    endedAt: "2026-01-02T03:04:17.500Z",
    process: { pid: 4242, lock: "00000000-0000-4000-8000-000000000000" },
    revision: "a".repeat(40),
    commitRange: null,
    provider: "replay",
    model: "replay",
    usage: { requests: 0, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costUsd: null, costAtLeastUsd: null, costBasis: null },
    preview: {
      items: ["src/combat/weapons.ts", "src/combat/weapons.test.ts"].map((path) => ({ path, kind: "file", lines: null, bytes: 900, redactions: 0 })),
      estimatedTokens: 1200,
      estimatedCostUsd: null,
      approval: "approved",
    },
    progress: { step: "Documenting", detail: "combat.weapons", done: 1, total: 1 },
    cancelRequestedAt: null,
    documents: [{ path: SPEC, id: "combat.weapons", state: "written", message: null }],
    write: {
      ...write,
      filesWritten: [SPEC],
      rules: { ...write.rules, added: RULES },
      evidenceRejected: [{ rule: "A beam pierces every target in its path.", reason: "the quote is not in src/combat/weapons.ts" }],
    },
    touched: RULES.map((address) => ({ address, change: "added", other: null })),
    notAnalyzed: [],
    errors: [],
    diff: unifiedDiff(SPEC, null, expected),
    pendingWrite: null,
    ...changes,
  } satisfies { [K in keyof RunRecord]: unknown });
}

/** Saves records in a test project as the runs would have. */
export function putRuns(dir: string, ...records: readonly RunRecord[]): void {
  put(dir, Object.fromEntries(records.map((r) => [`${RUNS_DIR}/${r.id}.json`, JSON.stringify(r)])));
}
