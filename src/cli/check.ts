import { adviseProject } from "../authoring/index.ts";
import type { Advice } from "../authoring/index.ts";
import { activeRules, archivedRules, isBarePrefix, loadSpecSet, staleTagIds } from "../documents/index.ts";
import type { Diagnostic, DiagnosticCode, SpecLocation, SpecSet } from "../documents/index.ts";
import { inspectEvidence, loadEvidence } from "../evidence/index.ts";
import type { EvidenceFinding, EvidenceFindingCode } from "../evidence/index.ts";
import type { Project } from "../project/index.ts";
import { formatRepairs, inspectTags, repairBeside } from "../requirements/index.ts";
import type { CarriedRepairs, TagFinding, TagFindingCode } from "../requirements/index.ts";
import { applyAsRun } from "../runs/index.ts";
import { formatWriteSummary, writeFailed } from "../write/index.ts";
import type { WriteOptions, WriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export interface CheckDiagnostic extends Pick<Diagnostic, "severity" | "message" | "path" | "line" | "column"> {
  readonly code: DiagnosticCode | EvidenceFindingCode | TagFindingCode;
}

/** The `--json` output of `speckeeper check`. */
export interface CheckReport extends Partial<CarriedRepairs> {
  readonly command: "check";
  /** False when any diagnostic is an error. */
  readonly ok: boolean;
  readonly specRoot: string;
  readonly counts: { readonly documents: number; readonly errors: number; readonly notes: number };
  readonly documents: readonly {
    readonly path: string;
    readonly id: string | null;
    readonly status: string | null;
    readonly writable: boolean;
    readonly rules: {
      readonly confirmed: number;
      readonly observed: number;
      readonly disputed: number;
      readonly archived: number;
    };
  }[];
  /** Problems in the documents, evidence that disagrees with them and tags project.toml does not list, by path and line. */
  readonly diagnostics: readonly CheckDiagnostic[];
  /** What is missing or could be closed, as `check_spec` gives it. Never an error: it changes neither `ok` nor the exit code. */
  readonly advice: readonly Advice[];
  /** Only with `--fix`, as `repaired`, `ambiguous` and `repairNote` are (CITE-03): what was written. The rest of the report describes the files afterwards. */
  readonly fix?: WriteSummary;
}

export function checkReport(set: SpecSet, specRoot: string, evidence: readonly EvidenceFinding[] = [], tags: readonly TagFinding[] = [], advice: readonly Advice[] = []): CheckReport {
  const diagnostics: CheckDiagnostic[] = [...set.diagnostics, ...evidence, ...tags].map(({ severity, code, message, path, line, column }) => ({
    severity,
    code,
    message,
    path,
    line,
    column,
  }));
  // Stable, so documents' own diagnostics keep their order.
  diagnostics.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line || a.column - b.column));
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  return {
    command: "check",
    ok: errors === 0,
    specRoot,
    counts: { documents: set.documents.length, errors, notes: diagnostics.length - errors },
    documents: set.documents.map((doc) => {
      const active = activeRules(doc);
      const count = (label: string): number => active.filter((r) => r.label === label).length;
      return {
        path: doc.path,
        id: doc.id,
        status: doc.status,
        writable: !set.readOnlyPaths.has(doc.path),
        rules: {
          confirmed: count("confirmed"),
          observed: count("observed"),
          disputed: count("disputed"),
          archived: archivedRules(doc).length,
        },
      };
    }),
    diagnostics,
    advice,
  };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function formatCheckReport(report: CheckReport): string {
  const lines = report.diagnostics.map(
    (d) => `${d.path}:${d.line}:${d.column}: ${d.severity}: ${d.message} [${d.code}]`,
  );
  lines.push(...report.advice.map((a) => printable(`advice: ${a.subject === null ? "" : `${a.subject}: `}${a.message} [${a.code}]`)));
  const { documents, errors, notes } = report.counts;
  lines.push(
    `${report.ok ? "OK" : "FAILED"}: ${plural(documents, "document")} under ${report.specRoot}/, ${plural(errors, "error")}, ${plural(notes, "note")}`,
  );
  return lines.join("\n") + "\n";
}

async function inspect(location: Project): Promise<CheckReport> {
  const set = await loadSpecSet(location);
  const evidence = await loadEvidence(location.projectRoot);
  return checkReport(set, location.specRoot, inspectEvidence(set, evidence), inspectTags(set, location.tagDimensions ?? []), await adviseProject(location, set, evidence));
}

/**
 * Allocates IDs for bare tags, takes out `rule_tags` entries that name no
 * rule, and repairs evidence from the Markdown (NEW-07, APP-06). The person just typed the tags, so the files it is for always
 * have uncommitted changes: those are no reason to skip them here. Recorded
 * as a run, unless there is neither a document nor evidence to look at.
 */
export async function fixProject(location: SpecLocation, options: Omit<WriteOptions, "command" | "actor" | "allowDirty" | "beforeWrite">): Promise<WriteSummary> {
  const set = await loadSpecSet(location);
  const documents = set.documents.flatMap((doc) => {
    const bare = doc.rules.some((r) => r.id !== null && isBarePrefix(r.id));
    // A malformed file is in the report already. One with tags to allocate is also named as skipped.
    if (set.readOnlyPaths.has(doc.path) && !bare) return [];
    // Tags left behind by a rule someone deleted go with it, as its evidence does.
    const steps = [...(bare ? [{ operation: { op: "allocate-ids" as const } }] : []), ...(staleTagIds(doc).length > 0 ? [{ operation: { op: "drop-stale-tags" as const } }] : [])];
    return [{ path: doc.path, steps, repairEvidence: true }];
  });
  const dropOrphanEvidence = (await loadEvidence(location.projectRoot)).size > 0;
  return applyAsRun(location, { documents, dropOrphanEvidence }, { ...options, command: "check", args: ["--fix"], actor: "person", allowDirty: true });
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, fix: { type: "boolean", default: false } },
    allowPositionals: false,
    strict: true,
  });
  if (!values.fix && (values["dry-run"] || values.yes || values["allow-dirty"])) {
    throw new UsageError("--dry-run, --yes and --allow-dirty apply only to check --fix");
  }

  const location = await resolveProject(io.cwd);
  if (!values.fix) {
    const report = await inspect(location);
    io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatCheckReport(report));
    return report.ok ? EXIT_OK : EXIT_FAILED;
  }
  const options = writeOptions(io, values);
  const fix = await fixProject(location, options);
  // Citations follow code that only moved, as a run of its own (CITE-03).
  const { repaired, ambiguous, repairNote } = await repairBeside(location, options);
  const checked = await inspect(location);
  const report: CheckReport = { ...checked, ok: checked.ok && !writeFailed(fix), fix, repaired, ambiguous, repairNote };
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatWriteSummary(fix) + printable(formatRepairs({ repaired, ambiguous, repairNote }, values["dry-run"]).map((l) => `${l}\n`).join("")) + formatCheckReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const checkCommand: Command = {
  name: "check",
  usage: "speckeeper check [--fix [--dry-run] [--yes]] [--json]",
  summary: "validate every document offline; --fix allocates IDs, repairs evidence and moves citations along with code that only moved",
  run,
};
