import { TomlError, parse as parseToml } from "smol-toml";
import { z } from "zod";
import { DOCUMENT_ID_PATTERN, TagKeySchema, TagValueSchema } from "../documents/index.ts";

/** The one directory besides the spec root the tool writes to (APP-08). */
export const STATE_DIR = ".speckeeper";
export const CONFIG_PATH = `${STATE_DIR}/project.toml`;
export const EVIDENCE_DIR = `${STATE_DIR}/evidence`;
/** Never committed: lock, checkpoints, cache, imported sessions. */
export const LOCAL_DIR = `${STATE_DIR}/local`;

export const DEFAULT_SPEC_ROOT = "specs";

/** What `init` excludes: dependencies and files that usually hold secrets. .gitignore applies as well (PRV-01). */
export const DEFAULT_EXCLUDE: readonly string[] = [
  "**/node_modules/**",
  // Plans go out of date by design: they are never read as source (DRAFT-02).
  "plans/**",
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/*.key",
];

/** Why a string is not a plain path below the project root; null when it is one. */
export function relativePathProblem(path: string): string | null {
  if (path === "") return "must not be empty";
  if (/[\u0000-\u001f\u007f]/.test(path)) return "must not contain control characters";
  if (path.includes("\\")) return "must use forward slashes";
  if (path.startsWith("/") || path.startsWith("~") || /^[A-Za-z]:/.test(path)) return "must be relative to the project root";
  const segments = path.split("/");
  if (segments.includes("..")) return "must not contain ..";
  if (segments.includes(".") || segments.includes("")) return "must not contain empty or . segments";
  return null;
}

/** A normalized path relative to the project root, with forward slashes. Never absolute and never `..`. */
export const RelativePathSchema = z.string().superRefine((value, ctx) => {
  const problem = relativePathProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

const SpecRootSchema = z
  .string({ error: "must be a string" })
  .transform((s) => s.replace(/^\.\//, "").replace(/\/+$/, ""))
  .pipe(RelativePathSchema)
  .refine((s) => !s.split("/").some((part) => part.toLowerCase() === STATE_DIR || part.toLowerCase() === ".git"), {
    error: `must not be inside ${STATE_DIR}/ or .git/`,
  });

/** How much of the spec asks for attention: contradictions and a short list, or every observed rule (REV-08, REVIEW-01). */
export const REVIEW_MODES = ["exceptions", "all"] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];
export const DEFAULT_REVIEW_MODE: ReviewMode = "exceptions";

export const DEFAULT_MODEL = "opus";
export const DEFAULT_TIMEOUT_SECONDS = 600;

/** A model alias or full name, as `claude --model` takes it. Never starts with a dash, so it cannot pass for a flag. */
export const ModelNameSchema = z
  .string({ error: "must be a string" })
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/, { error: "must be a model alias or name, such as sonnet or claude-sonnet-5-6" });

/** A regular expression as written in project.toml; `(?i)` in front ignores case. Throws when it is not one. */
export function redactionPattern(source: string): RegExp {
  const bare = source.replace(/^\(\?i\)/, "");
  return new RegExp(bare, bare === source ? "gu" : "giu");
}

function redactionPatternProblem(source: string): string | null {
  try {
    return redactionPattern(source).test("") ? "must not match empty text" : null;
  } catch (e) {
    return `is not a regular expression: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** The `[model]` table. It names no credential and no executable: this file travels with the repository (PRV-01). */
const ModelTableSchema = z.strictObject({
  name: ModelNameSchema.default(DEFAULT_MODEL),
  /** How long one request may take. */
  timeout_seconds: z.int().min(10).max(3600).default(DEFAULT_TIMEOUT_SECONDS),
});

/**
 * The `[redact]` table (PRV-01). A literal secret is configured by the name of
 * the environment variable that holds it, because this file is committed.
 */
const RedactTableSchema = z.strictObject({
  env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, { error: "must be the name of an environment variable, not a secret itself" })).default([]),
  patterns: z
    .array(
      z.string().min(1).max(1000).superRefine((value, ctx) => {
        const problem = redactionPatternProblem(value);
        if (problem) ctx.addIssue({ code: "custom", message: problem });
      }),
    )
    .default([]),
});

/**
 * The `[tags.<name>]` tables: dimensions the project declares, such as
 * `[tags.feature]`. Optional, and in display order. Any tag works without one.
 */
const TagTableSchema = z.strictObject({
  description: z.string({ error: "must be a string" }).max(500).refine((s) => !/[\r\n]/.test(s), { error: "must be a single line" }).optional(),
  /** The values there may be, in display order. Left out, any value is fine. */
  values: z
    .array(TagValueSchema)
    .min(1, { error: "must list at least one value; leave it out to allow any" })
    .refine((v) => new Set(v).size === v.length, { error: "must not list a value twice" })
    .optional(),
});

/** `.speckeeper/project.toml`. Unknown keys are rejected so a misspelled setting never silently does nothing. */
export const ProjectConfigSchema = z.strictObject({
  schema: z.literal(1, { error: "must be 1" }),
  id: z.string({ error: "must be a string" }).regex(DOCUMENT_ID_PATTERN, { error: "must match ^[a-z][a-z0-9_.-]*$" }),
  spec_root: SpecRootSchema.default(DEFAULT_SPEC_ROOT),
  /** Globs, relative to the project root, in the same form as a document's `paths`. */
  exclude: z
    .array(z.string().refine((s) => relativePathProblem(s) === null, { error: "must be a glob relative to the project root" }))
    .default([]),
  review: z.enum(REVIEW_MODES, { error: `must be one of ${REVIEW_MODES.join(", ")}` }).default(DEFAULT_REVIEW_MODE),
  model: ModelTableSchema.optional(),
  redact: RedactTableSchema.optional(),
  tags: z.record(TagKeySchema, TagTableSchema, { error: "must be tables such as [tags.feature]" }).optional(),
});
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export class ConfigError extends Error {}

/** Parses and validates the text of project.toml. Throws `ConfigError` naming the file and the problem. */
export function parseProjectConfig(text: string): ProjectConfig {
  let raw: unknown;
  try {
    raw = parseToml(text);
  } catch (e) {
    if (e instanceof TomlError) throw new ConfigError(`${CONFIG_PATH}:${e.line}:${e.column}: ${e.message.split("\n")[0]}`);
    throw e;
  }
  const parsed = ProjectConfigSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map((i) => (i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message));
  throw new ConfigError(`${CONFIG_PATH}: ${problems.join("; ")}`);
}

/** The text `init` writes. JSON strings are valid TOML basic strings for these values. */
export function renderProjectConfig(config: ProjectConfig): string {
  const list = (items: readonly string[]): string => `[${items.map((i) => JSON.stringify(i)).join(", ")}]`;
  return [
    "# SpecKeeper project settings. Commit this file. Never put credentials in it.",
    `schema = ${config.schema}`,
    `id = ${JSON.stringify(config.id)}`,
    "",
    "# Where the specification lives.",
    `spec_root = ${JSON.stringify(config.spec_root)}`,
    "",
    "# Globs never read as source, in addition to .gitignore.",
    ...(config.exclude.length === 0
      ? ["exclude = []"]
      : ["exclude = [", ...config.exclude.map((g) => `  ${JSON.stringify(g)},`), "]"]),
    "",
    "# What waits for a decision: exceptions (disputes and a short list) or all (every observed rule).",
    `review = ${JSON.stringify(config.review)}`,
    "",
    // Tables come last: a key after one would belong to it.
    ...(config.model ? ["[model]", `name = ${JSON.stringify(config.model.name)}`, `timeout_seconds = ${config.model.timeout_seconds}`, ""] : []),
    ...(config.redact ? ["[redact]", `env = ${list(config.redact.env)}`, `patterns = ${list(config.redact.patterns)}`, ""] : []),
    ...Object.entries(config.tags ?? {}).flatMap(([key, t]) => [
      `[tags.${key}]`,
      ...(t.description === undefined ? [] : [`description = ${JSON.stringify(t.description)}`]),
      ...(t.values === undefined ? [] : [`values = ${list(t.values)}`]),
      "",
    ]),
  ].join("\n");
}
