/**
 * Redaction (PRV-01): replaces secrets in text before it is sent, logged or
 * cached. Every line of the input stays a line of the output, so line numbers
 * the model cites hold for the original file.
 */
import { ConfigError, redactionPattern } from "../project/index.ts";
import type { RedactSettings } from "../project/index.ts";

export const REDACTED = "[redacted]";
/** Shorter values would blank out ordinary text. */
export const MIN_SECRET_LENGTH = 6;

/** Credentials recognizable by their form, redacted in every project. */
const WELL_KNOWN: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/gu,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/gu,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/gu,
  /\bxox[abeoprs]-[A-Za-z0-9-]{20,}/gu,
  /\bAIza[A-Za-z0-9_-]{35}/gu,
];

export interface Redaction {
  readonly text: string;
  /** How many secrets were replaced. */
  readonly count: number;
}

export interface Redactor {
  readonly redact: (text: string) => Redaction;
  /** `redact` without the count: the `redact` of `withRun`. */
  readonly text: (text: string) => string;
  /** Variables project.toml names that are not set, so nothing was redacted for them. Worth a warning. */
  readonly unset: readonly string[];
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, (c) => (c === "-" ? "\\x2d" : `\\${c}`));

/** Throws `ConfigError` when a named variable holds too little to redact safely. Never says what it holds. */
export function createRedactor(settings: RedactSettings, env: NodeJS.ProcessEnv = process.env): Redactor {
  const unset: string[] = [];
  const literals = new Set<string>();
  for (const name of settings.env) {
    const value = (env[name] ?? "").trim();
    if (value === "") unset.push(name);
    else if (value.length < MIN_SECRET_LENGTH) throw new ConfigError(`redact.env: ${name} holds fewer than ${MIN_SECRET_LENGTH} characters, too few to redact safely`);
    else literals.add(value);
  }
  // The longest first, so a secret that contains another goes as a whole.
  const patterns = [
    ...[...literals].sort((a, b) => b.length - a.length).map((v) => new RegExp(v.split(/\r\n|\r|\n/).map(escape).join("(?:\\r\\n|\\r|\\n)"), "gu")),
    ...settings.patterns.map(redactionPattern),
    ...WELL_KNOWN,
  ];
  const redact = (text: string): Redaction => {
    let count = 0;
    let out = text;
    for (const pattern of patterns) {
      out = out.replace(pattern, (match) => {
        if (match === "" || REDACTED.includes(match)) return match;
        count += 1;
        return match.replace(/[^\r\n]+/g, REDACTED);
      });
    }
    return { text: out, count };
  };
  return { redact, text: (text) => redact(text).text, unset };
}
