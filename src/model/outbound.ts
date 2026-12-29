/**
 * Outbound control (PRV-01, PRV-02): what may be read, what is sent, and the
 * list of it shown before the first request.
 */
import { readInside } from "../evidence/index.ts";
import { UNKNOWN_REVISION, matchedByIgnore, openRepository, readBlobs, regularFilesAt } from "../git/index.ts";
import { isExcluded, relativePathProblem } from "../project/index.ts";
import type { Redactor } from "../redact/index.ts";
import type { OutboundPreview } from "../runs/index.ts";

/** A piece of the project in a request, as sent: redacted. */
export interface OutboundItem {
  readonly path: string;
  readonly kind: "file" | "hunk";
  /** The lines `text` holds, 1-based and inclusive; null for a whole file, and for a hunk that says so itself. */
  readonly lines: readonly [number, number] | null;
  readonly text: string;
  /** Size of `text` in UTF-8. */
  readonly bytes: number;
  readonly redactions: number;
}

/** Makes an item, redacting its text. The only way text from the project should get into a request. */
export function outboundItem(item: Pick<OutboundItem, "path" | "kind" | "text"> & { readonly lines?: OutboundItem["lines"] }, redactor: Redactor): OutboundItem {
  const { text, count } = redactor.redact(item.text);
  return { path: item.path, kind: item.kind, lines: item.lines ?? null, text, bytes: Buffer.byteLength(text), redactions: count };
}

export type UnreadableReason = "invalid-path" | "excluded" | "ignored" | "not-found" | "not-a-file" | "binary" | "too-large";

const REASONS: Readonly<Record<UnreadableReason, string>> = {
  "invalid-path": "it is not a path inside the project",
  excluded: "project.toml excludes it",
  ignored: ".gitignore matches it",
  "not-found": "it is not in the analyzed commit",
  "not-a-file": "it is a link or not a plain file",
  binary: "it is a binary file",
  "too-large": "it is too large",
};
export const explainUnreadable = (reason: UnreadableReason): string => REASONS[reason];

/** A file's text as it may be sent, or why it may not be read. */
export type SourceFile = { readonly ok: true; readonly item: OutboundItem } | { readonly ok: false; readonly reason: UnreadableReason };
export type SourceMap = ReadonlyMap<string, SourceFile>;

export const MAX_FILE_BYTES = 1024 * 1024;

export interface ReadableProject {
  readonly projectRoot: string;
  readonly exclude?: readonly string[];
}

/**
 * Why paths may not be read at all, decided before any is (PRV-01). Paths
 * that may be are not in the result. Use it on changed paths before asking
 * Git for a diff.
 */
export async function blockedPaths(project: ReadableProject, paths: readonly string[]): Promise<Map<string, "invalid-path" | "excluded" | "ignored">> {
  const blocked = new Map<string, "invalid-path" | "excluded" | "ignored">();
  for (const path of paths) {
    if (relativePathProblem(path) !== null) blocked.set(path, "invalid-path");
    else if (isExcluded(project, path)) blocked.set(path, "excluded");
  }
  const repository = await openRepository(project.projectRoot);
  if (repository) for (const path of await matchedByIgnore(repository, [...new Set(paths)].filter((p) => !blocked.has(p)))) blocked.set(path, "ignored");
  return blocked;
}

/**
 * Reads files as they are in a commit, redacted, in the order asked for. With
 * the commit "unknown" (no Git, or nothing committed) reads the working tree.
 * The same map serves the request and, afterwards, `verify...`.
 */
export async function readSources(project: ReadableProject, commit: string, paths: readonly string[], redactor: Redactor): Promise<SourceMap> {
  const unique = [...new Set(paths)];
  const blocked = await blockedPaths(project, unique);
  const allowed = unique.filter((p) => !blocked.has(p));
  const content = new Map<string, Buffer | UnreadableReason>();
  if (commit === UNKNOWN_REVISION) {
    for (const path of allowed) content.set(path, (await readInside(project.projectRoot, path)) ?? "not-found");
  } else {
    const repository = await openRepository(project.projectRoot);
    if (repository === null) throw new Error(`cannot read commit ${commit}: there is no repository`);
    const files = await regularFilesAt(repository, commit, allowed);
    const blobs = await readBlobs(repository, allowed.map((path) => ({ commit, path })));
    allowed.forEach((path, i) => content.set(path, blobs[i] === null ? "not-found" : files.has(path) ? blobs[i]! : "not-a-file"));
  }
  return new Map(
    unique.map((path): [string, SourceFile] => {
      const found = blocked.get(path) ?? content.get(path)!;
      if (typeof found === "string") return [path, { ok: false, reason: found }];
      if (found.length > MAX_FILE_BYTES) return [path, { ok: false, reason: "too-large" }];
      const text = found.toString("utf8");
      if (text.includes("\0") || !Buffer.from(text, "utf8").equals(found)) return [path, { ok: false, reason: "binary" }];
      return [path, { ok: true, item: outboundItem({ path, kind: "file", text }, redactor) }];
    }),
  );
}

/** The items of files that could be read, and the paths and reasons of the rest, for `run.notAnalyzed`. */
export function splitSources(sources: SourceMap): { readonly items: OutboundItem[]; readonly skipped: { readonly path: string; readonly reason: UnreadableReason; readonly message: string }[] } {
  const items: OutboundItem[] = [];
  const skipped: { path: string; reason: UnreadableReason; message: string }[] = [];
  for (const [path, file] of sources) {
    if (file.ok) items.push(file.item);
    else skipped.push({ path, reason: file.reason, message: explainUnreadable(file.reason) });
  }
  return { items, skipped };
}

/** List price in USD per million tokens, from platform.claude.com/docs/en/about-claude/pricing on 2026-12-28. An alias is its latest model. */
const PRICES: readonly (readonly [RegExp, { readonly input: number; readonly output: number }])[] = [
  [/^(?:fable|claude-fable-5-2)$/, { input: 8, output: 40 }],
  [/^(?:opus|claude-opus-5-[56])$/, { input: 4, output: 20 }],
  [/^(?:sonnet|claude-sonnet-5(?:-[56])?)$/, { input: 2, output: 10 }],
];
/** Fitted to two small live requests on Sonnet 5.6, which were mostly instructions and schema. */
const BYTES_PER_TOKEN = 2.25;
const OVERHEAD_TOKENS = 700;
/** Allowance per request for the answer, thinking included. A guess to tune on real runs. */
const OUTPUT_TOKENS = 5000;
/** Claude Code writes the whole prompt to the one-hour cache, which costs twice the input price. */
const INPUT_FACTOR = 2;

export interface Estimate {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** At list price. Null when the model's price is not known here. */
  readonly costUsd: number | null;
}

/** What requests of these sizes in bytes, instructions and schema included, will use, roughly. */
export function estimate(requestBytes: readonly number[], model: string): Estimate {
  const inputTokens = requestBytes.reduce((sum, b) => sum + Math.ceil(b / BYTES_PER_TOKEN) + OVERHEAD_TOKENS, 0);
  const outputTokens = requestBytes.length * OUTPUT_TOKENS;
  const price = PRICES.find(([pattern]) => pattern.test(model.replace(/\[1m\]$/, "")))?.[1];
  return { inputTokens, outputTokens, costUsd: price ? (inputTokens * price.input * INPUT_FACTOR + outputTokens * price.output) / 1e6 : null };
}

/** The preview as text for a terminal. A subscription does not bill the cost shown, hence the wording. */
export function formatPreview(preview: OutboundPreview): string {
  const lines = preview.items.map((i) => {
    const where = i.lines === null ? "" : `:${i.lines[0]}-${i.lines[1]}`;
    const secrets = i.redactions === 0 ? "" : `, ${i.redactions} redacted`;
    return `  ${i.path}${where} (${i.kind}, ${i.bytes ?? "unknown"} bytes${secrets})`;
  });
  const cost = preview.estimatedCostUsd === null ? "cost unknown" : `$${preview.estimatedCostUsd.toFixed(2)} at list price`;
  return [`To be sent to the model (${preview.items.length}):`, ...lines, `Estimate: ${preview.estimatedTokens ?? "unknown"} input tokens, ${cost}.`, ""].join("\n");
}
