/**
 * Sessions: optional supporting evidence (CAP-01, CAP-04, PRV-04). Reading an
 * export, keeping it locally and looking up what evidence cites from it. What
 * a session does to a rule is decided in src/pipeline/ (`importSession`).
 */
export * from "./schema.ts";
export { ADAPTERS, MAX_EXPORT_BYTES, normalizedAdapter, parseSessionExport } from "./import.ts";
export type { ParsedSession, SessionAdapter, SessionDiagnostic, SessionParse } from "./import.ts";
export { SESSIONS_DIR, describeCitation, mergeSession, readSession, sessionPath, sessionReader, sliceBytes, uncheckedSession, writeSession } from "./store.ts";
export type { CitedSession, SessionMerge, SessionReader } from "./store.ts";
