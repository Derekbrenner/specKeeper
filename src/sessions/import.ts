/**
 * Reading an export (CAP-01). An adapter turns one line of a tool's export
 * into normalized records; everything after that, validation included, is the
 * same for all of them. There is one adapter so far, for the normalized form.
 *
 * Problems name a line and a field and never quote it: an export holds chat text.
 */
import type { Redactor } from "../redact/index.ts";
import { SessionRecordSchema } from "./schema.ts";
import type { SessionEvent, StoredSession } from "./schema.ts";

export interface SessionAdapter {
  readonly name: string;
  /** Whether an export whose first line is this object is in this format. */
  readonly recognizes: (first: Readonly<Record<string, unknown>>) => boolean;
  /** The normalized records one line stands for; none for a line that is no event. Validated afterwards. */
  readonly normalize: (record: Readonly<Record<string, unknown>>) => readonly unknown[];
}

/** One event a line: session_id, event_id, sequence, actor, text and optional timestamp and revision. */
export const normalizedAdapter: SessionAdapter = { name: "normalized", recognizes: () => true, normalize: (record) => [record] };

/** The first that recognizes an export reads it, so the one that takes anything is last. */
export const ADAPTERS: readonly SessionAdapter[] = [normalizedAdapter];

export interface SessionDiagnostic {
  /** The export, as named by the caller. */
  readonly path: string;
  readonly line: number;
  readonly message: string;
}

export interface ParsedSession extends StoredSession {
  readonly format: string;
  /** Lines that repeat an event word for word. */
  readonly duplicates: number;
  /** Fields the format does not have, left out. */
  readonly ignoredFields: readonly string[];
}

export type SessionParse = { readonly ok: true; readonly session: ParsedSession } | { readonly ok: false; readonly diagnostics: readonly SessionDiagnostic[] };

export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Two copies of one event say the same. */
export const sameEvent = (a: SessionEvent, b: SessionEvent): boolean =>
  a.sequence === b.sequence && a.actor === b.actor && a.text === b.text && a.time === b.time && a.revision === b.revision;

/**
 * Reads an export of one session and redacts it. One bad line refuses the
 * whole export: the line left out could be the one that takes a decision back.
 */
export function parseSessionExport(bytes: Uint8Array, path: string, redactor: Redactor, adapters: readonly SessionAdapter[] = ADAPTERS): SessionParse {
  const diagnostics: SessionDiagnostic[] = [];
  const report = (line: number, message: string): void => void diagnostics.push({ path, line, message });
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, diagnostics: [{ path, line: 1, message: "the file is not UTF-8 text" }] };
  }

  let adapter: SessionAdapter | undefined;
  let session: { readonly id: string; readonly line: number } | null = null;
  let duplicates = 0;
  const ignored = new Set<string>();
  const events = new Map<string, { readonly event: SessionEvent; readonly line: number }>();
  const sequences = new Map<number, { readonly event: string; readonly line: number }>();
  for (const [i, raw] of content.split(/\r?\n/).entries()) {
    const line = i + 1;
    if (raw.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      report(line, "is not valid JSON");
      continue;
    }
    if (!isObject(value)) {
      report(line, "must be a JSON object");
      continue;
    }
    adapter ??= adapters.find((a) => a.recognizes(value));
    if (!adapter) return { ok: false, diagnostics: [{ path, line, message: "is in no export format known here" }] };
    for (const record of adapter.normalize(value)) {
      const parsed = SessionRecordSchema.safeParse(record);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          const field = String(issue.path[0] ?? "record");
          report(line, isObject(record) && !(field in record) ? `${field} is missing` : `${field}: ${issue.message}`);
        }
        continue;
      }
      const r = parsed.data;
      for (const key of Object.keys(record as object)) if (!(key in SessionRecordSchema.shape)) ignored.add(key);
      if (redactor.text(r.session_id) !== r.session_id || redactor.text(r.event_id) !== r.event_id) {
        report(line, "session_id or event_id holds a secret");
        continue;
      }
      if (session === null) session = { id: r.session_id, line };
      else if (session.id !== r.session_id) {
        report(line, `belongs to another session than line ${session.line}; export one session at a time`);
        continue;
      }
      // A lone surrogate has no UTF-8 form: store what its bytes will read back as.
      const { text, count } = redactor.redact(Buffer.from(r.text, "utf8").toString("utf8"));
      const event: SessionEvent = {
        event: r.event_id,
        sequence: r.sequence,
        actor: r.actor,
        text,
        redactions: count,
        time: r.timestamp ? new Date(r.timestamp).toISOString() : null,
        revision: r.revision?.toLowerCase() ?? null,
      };
      const before = events.get(event.event);
      if (before) {
        if (sameEvent(before.event, event)) duplicates += 1;
        else report(line, `event ${event.event} is on line ${before.line} with other content`);
        continue;
      }
      const taken = sequences.get(event.sequence);
      if (taken) {
        report(line, `sequence ${event.sequence} is taken by event ${taken.event} on line ${taken.line}, so their order is unknown`);
        continue;
      }
      events.set(event.event, { event, line });
      sequences.set(event.sequence, { event: event.event, line });
    }
  }
  if (diagnostics.length > 0) return { ok: false, diagnostics };
  if (session === null) return { ok: false, diagnostics: [{ path, line: 1, message: "the file holds no events" }] };
  return {
    ok: true,
    session: {
      schema: 1,
      session: session.id,
      events: [...events.values()].map((e) => e.event).sort((a, b) => a.sequence - b.sequence),
      format: adapter!.name,
      duplicates,
      ignoredFields: [...ignored].sort(),
    },
  };
}
