/**
 * Coding sessions as SpecKeeper keeps them (CAP-01): events in order, with
 * redacted text, in `.speckeeper/local/` and nowhere else (PRV-04).
 */
import { z } from "zod";

export const ACTORS = ["user", "assistant", "tool"] as const;
export type Actor = (typeof ACTORS)[number];

/**
 * A session or event ID. It ends up in committed evidence, so it has to be an
 * identifier: nothing that could hold a sentence or a path (PRV-04).
 */
export const SessionIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/, {
  error: "must be an identifier of at most 200 letters, digits and _ . : -, because it is written to committed files",
});

const fields = {
  sequence: z.int({ error: "must be a nonnegative integer" }).min(0, { error: "must be a nonnegative integer" }),
  actor: z.enum(ACTORS, { error: `must be one of ${ACTORS.join(", ")}` }),
};

/** One line of a normalized export. Fields it does not name are ignored and reported. */
export const SessionRecordSchema = z.object({
  session_id: SessionIdSchema,
  event_id: SessionIdSchema,
  ...fields,
  text: z.string({ error: "must be a string" }),
  timestamp: z.iso.datetime({ offset: true, error: "must be a time such as 2026-01-31T12:00:00Z" }).nullish(),
  /** HEAD while the event happened. */
  revision: z.string().regex(/^[0-9a-f]{7,64}$/i, { error: "must be a commit ID" }).nullish(),
});

export const SessionEventSchema = z.strictObject({
  event: SessionIdSchema,
  ...fields,
  /** Redacted. Citations are byte offsets into exactly this. */
  text: z.string(),
  redactions: z.int().min(0),
  /** UTC. */
  time: z.iso.datetime().nullable(),
  revision: z.string().nullable(),
});
export type SessionEvent = z.infer<typeof SessionEventSchema>;

export const StoredSessionSchema = z.strictObject({
  schema: z.literal(1),
  session: SessionIdSchema,
  /** By sequence. */
  events: z.array(SessionEventSchema),
});
export type StoredSession = z.infer<typeof StoredSessionSchema>;
