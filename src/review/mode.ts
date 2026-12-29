import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { SpecLocation } from "../documents/index.ts";
import { CONFIG_PATH, ConfigError, parseProjectConfig } from "../project/index.ts";
import type { ReviewMode } from "../project/index.ts";
import { readIfExists, replaceFile, withProjectLock } from "../write/index.ts";

export interface ReviewModeReport {
  readonly command: "review";
  readonly ok: true;
  readonly mode: ReviewMode;
  /** The mode before; equal to `mode` when nothing changed. */
  readonly previous: ReviewMode;
  /** True when project.toml was written. For a dry run, whether it would be. */
  readonly changed: boolean;
}

const REVIEW_LINE = /^([ \t]*review[ \t]*=[ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*')/m;

/** project.toml with its review mode set, every other byte as it was. */
function withReviewMode(text: string, mode: ReviewMode): string {
  if (REVIEW_LINE.test(text)) return text.replace(REVIEW_LINE, (_, key: string) => `${key}"${mode}"`);
  // The file leaves it to the default. A new key goes above the first table, where it is still a top-level one.
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const line = `review = "${mode}"${eol}`;
  const table = /^[ \t]*\[/m.exec(text);
  if (table) return `${text.slice(0, table.index)}${line}${eol}${text.slice(table.index)}`;
  return `${text}${text === "" || text.endsWith("\n") ? "" : eol}${line}`;
}

/**
 * Sets how much waits for review (REV-08) in `.speckeeper/project.toml`. The
 * one line that says it is changed, or added when the file leaves it to the
 * default; comments and every other setting stay as they are. The result is
 * parsed before it is written and must differ from the old settings in the
 * review mode alone, so a file this cannot edit safely is left untouched.
 * Written under the project's lock, by rename, only if the file is still what
 * was read (APP-03, APP-05).
 *
 * Throws `ConfigError` when there is no project.toml (run `speckeeper init`),
 * when it is invalid, or when it cannot be changed safely.
 */
export async function setReviewMode(location: SpecLocation, mode: ReviewMode, options: { readonly dryRun?: boolean } = {}): Promise<ReviewModeReport> {
  const read = (): { base: Uint8Array; text: string } => {
    const base = readIfExists(join(location.projectRoot, CONFIG_PATH));
    if (base === null) throw new ConfigError(`there is no ${CONFIG_PATH}, so the review mode is the default; run \`speckeeper init\` first`);
    return { base, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(base) };
  };
  const plan = (): { base: Uint8Array; next: string | null; previous: ReviewMode } => {
    const { base, text } = read();
    const config = parseProjectConfig(text);
    if (config.review === mode) return { base, next: null, previous: config.review };
    const next = withReviewMode(text, mode);
    let after;
    try {
      after = parseProjectConfig(next);
    } catch {
      after = null;
    }
    if (!isDeepStrictEqual(after, { ...config, review: mode })) {
      throw new ConfigError(`${CONFIG_PATH} could not be changed safely; set review = "${mode}" in it by hand`);
    }
    return { base, next, previous: config.review };
  };

  const report = (previous: ReviewMode, changed: boolean): ReviewModeReport => ({ command: "review", ok: true, mode, previous, changed });
  const first = plan();
  if (first.next === null || options.dryRun) return report(first.previous, first.next !== null);
  return withProjectLock(location, "review", async () => {
    const { base, next, previous } = plan();
    if (next === null) return report(previous, false);
    if (replaceFile(location, CONFIG_PATH, "state", base, Buffer.from(next, "utf8")) === "changed") {
      throw new ConfigError(`${CONFIG_PATH} changed while it was being written; nothing was written, try again`);
    }
    return report(previous, true);
  });
}
