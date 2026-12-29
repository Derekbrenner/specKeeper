/** Imported sessions on this machine: one file each under `.speckeeper/local/sessions/`, which `purge` deletes (PRV-04). */
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { SpecLocation } from "../documents/index.ts";
import type { SessionCitation } from "../evidence/index.ts";
import { LOCAL_DIR } from "../project/index.ts";
import type { Redactor } from "../redact/index.ts";
import { readIfExists, replaceFile } from "../write/index.ts";
import { sameEvent } from "./import.ts";
import { StoredSessionSchema } from "./schema.ts";
import type { SessionEvent, StoredSession } from "./schema.ts";

export const SESSIONS_DIR = `${LOCAL_DIR}/sessions`;

/** Where a session is stored, relative to the project root. Hashed: IDs that differ in case only are two files everywhere. */
export const sessionPath = (session: string): string => `${SESSIONS_DIR}/${createHash("sha256").update(session, "utf8").digest("hex").slice(0, 32)}.json`;

function parseStored(bytes: Uint8Array, session: string): StoredSession | null {
  try {
    const stored = StoredSessionSchema.parse(JSON.parse(Buffer.from(bytes).toString("utf8")));
    return stored.session === session ? stored : null;
  } catch {
    return null;
  }
}

/** The stored session; null when it is not here. Throws when its file cannot be read as this version writes it. */
export function readSession(location: SpecLocation, session: string): StoredSession | null {
  const bytes = readIfExists(join(location.projectRoot, sessionPath(session)));
  if (bytes === null) return null;
  const stored = parseStored(bytes, session);
  if (stored === null) throw new Error(`${sessionPath(session)} cannot be read; delete it and import the session again`);
  return stored;
}

export type SessionMerge =
  | { readonly ok: true; readonly session: StoredSession; readonly added: number; readonly known: number }
  /** Events stored before with other content, or whose place in the order is taken. */
  | { readonly ok: false; readonly conflicts: readonly { readonly event: string; readonly message: string }[] };

/**
 * Adds an import to what is stored, by session and event ID (CAP-01). Pure.
 * An event stored before stays as it is, because evidence cites its bytes.
 * The one exception: text that holds what project.toml has since called a
 * secret is redacted again (PRV-01).
 */
export function mergeSession(stored: StoredSession | null, imported: StoredSession, redactor: Redactor): SessionMerge {
  const events = new Map<string, SessionEvent>();
  for (const e of stored?.events ?? []) {
    const { text, count } = redactor.redact(e.text);
    events.set(e.event, text === e.text ? e : { ...e, text, redactions: e.redactions + count });
  }
  const at = new Map([...events.values()].map((e) => [e.sequence, e.event]));
  const conflicts: { event: string; message: string }[] = [];
  let added = 0;
  for (const e of imported.events) {
    const had = events.get(e.event);
    if (had) {
      if (!sameEvent(had, e)) conflicts.push({ event: e.event, message: `event ${e.event} was imported before with other content` });
    } else if (at.has(e.sequence)) conflicts.push({ event: e.event, message: `sequence ${e.sequence} of event ${e.event} is taken by event ${at.get(e.sequence)}, imported before` });
    else {
      events.set(e.event, e);
      at.set(e.sequence, e.event);
      added += 1;
    }
  }
  if (conflicts.length > 0) return { ok: false, conflicts };
  return { ok: true, session: { schema: 1, session: imported.session, events: [...events.values()].sort((a, b) => a.sequence - b.sequence) }, added, known: imported.events.length - added };
}

/** Stores a session whole. Call it inside a run, which holds the project's lock and keeps local files out of Git. */
export function writeSession(location: SpecLocation, session: StoredSession): void {
  const path = sessionPath(session.session);
  const base = readIfExists(join(location.projectRoot, path));
  const next = Buffer.from(JSON.stringify(StoredSessionSchema.parse(session), null, 2) + "\n", "utf8");
  if (base !== null && Buffer.compare(base, next) === 0) return;
  if (replaceFile(location, path, "state", base, next) === "changed") throw new Error(`${path} was changed by something else`);
}

/** The text at half-open UTF-8 byte offsets; null when they are not a range of whole characters inside the text. */
export function sliceBytes(text: string, [from, to]: readonly [number, number]): string | null {
  const bytes = Buffer.from(text, "utf8");
  const splits = (at: number): boolean => at < bytes.length && (bytes[at]! & 0xc0) === 0x80;
  if (from < 0 || from >= to || to > bytes.length || splits(from) || splits(to)) return null;
  return bytes.toString("utf8", from, to);
}

/** A session citation of a rule and whether its text can be looked up here. Never the text: agents read these lists too. */
export interface CitedSession extends SessionCitation {
  /** `unchecked`: nobody looked; this is the record alone. */
  readonly state: "available" | "unavailable" | "unchecked";
  /** Why it is unavailable; null otherwise. */
  readonly reason: string | null;
}
export type SessionReader = (citation: SessionCitation) => CitedSession;

export const uncheckedSession: SessionReader = (c) => ({ ...c, state: "unchecked", reason: null });

/** Looks citations up in the sessions stored on this machine. Reads each session once, when first asked for. */
export function sessionReader(location: Pick<SpecLocation, "projectRoot">): SessionReader {
  const read = new Map<string, StoredSession | null>();
  return (citation) => {
    const { session } = citation;
    if (!read.has(session)) {
      let bytes: Uint8Array | null = null;
      try {
        bytes = readIfExists(join(location.projectRoot, sessionPath(session)));
      } catch {
        // As good as not there.
      }
      read.set(session, bytes === null ? null : parseStored(bytes, session));
    }
    const gone = (reason: string): CitedSession => ({ ...citation, state: "unavailable", reason });
    const stored = read.get(session);
    if (!stored) return gone("the session is not stored on this machine; sessions are local and are deleted by `speckeeper purge`");
    const event = stored.events.find((e) => e.event === citation.event);
    if (!event) return gone("the stored session has no such event");
    if (event.actor !== "user" || sliceBytes(event.text, citation.bytes) === null) return gone("the stored event does not hold the cited text");
    return { ...citation, state: "available", reason: null };
  };
}

const USES = { confirmation: "confirmed by", rationale: "reason given in", context: "contradicted in" } as const;
/** `confirmed by session weapons, event e3, bytes 22-74`, and why it cannot be looked up. */
export const describeCitation = (c: CitedSession): string =>
  `${USES[c.use]} session ${c.session}, event ${c.event}, bytes ${c.bytes[0]}-${c.bytes[1]}${c.state === "unavailable" ? ` (unavailable: ${c.reason})` : ""}`;
