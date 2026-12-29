/**
 * What follows from a session's verified statements (CAP-03 to CAP-05). Fixed
 * rules over the statements, the rules' labels and their evidence. Pure.
 *
 * | Statement | Rule                                  | Follows                               |
 * |-----------|---------------------------------------|---------------------------------------|
 * | decision  | observed, the tool's words            | confirmed, citing the statement       |
 * | decision  | anything else                         | nothing                               |
 * | conflict  | disputed, open                        | cited as context beside the dispute   |
 * | conflict  | anything else                         | nothing                               |
 * | reason    | one whose cited lines the commit wrote| a rationale line proposed, and cited  |
 *
 * Before that, a statement the user took back is dropped, and of a user's
 * statements for and against one rule only the last counts. When a later
 * change of mind was reported but cannot be cited exactly, the earlier
 * statement is held back: doubt never confirms.
 */
import { examplesFor, formatAddress } from "../documents/index.ts";
import { ruleProvenance } from "../evidence/index.ts";
import type { RuleEvidence, SessionCitation } from "../evidence/index.ts";
import { isAfter } from "../model/index.ts";
import type { RejectedStatement, VerifiedCitation, VerifiedStatement } from "../model/index.ts";
import type { AddressedRule } from "../review/index.ts";
import { confirmedEvidence } from "../review/actions.ts";
import type { ChangeStep, DocumentChange, EvidenceDraft, EvidenceUpdate } from "../write/index.ts";

/** One use of the session: the rule, and the user's words by event and byte offsets. */
export interface SessionUse {
  readonly address: string;
  readonly event: string;
  readonly bytes: readonly [number, number];
  /** The cited words. For the person's own screen: never recorded (PRV-04). */
  readonly quote: string;
}
export interface ProposedRationale extends SessionUse {
  readonly line: string;
}
export interface UnusedStatement extends SessionUse {
  readonly kind: VerifiedStatement["kind"];
  readonly reason: string;
}

export interface SessionDecisions {
  readonly changes: DocumentChange[];
  readonly confirmed: SessionUse[];
  readonly rationale: ProposedRationale[];
  readonly context: SessionUse[];
  /** Statements the user took back or replaced later in the session. */
  readonly cancelled: UnusedStatement[];
  /** Statements that change nothing, each with why. */
  readonly ignored: UnusedStatement[];
}

export interface DecisionContext {
  readonly session: string;
  readonly time: string;
  /** Whether a matched commit wrote lines the rule cites. */
  readonly changedByCommit: (address: string) => boolean;
}

const words = new Intl.Segmenter("en", { granularity: "word" });
const FILLER = new Set("the and that this these those its for with from not are was were has have had will would should can must when then than but you your our all any does did yes okay sure right keep make like want only into onto over after before".split(" "));
function contentWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const { segment, isWordLike } of words.segment(text.normalize("NFC").toLowerCase().replace(/[_-]/g, " "))) {
    // Short words mean something in scripts that are not Latin.
    if (isWordLike && (segment.length >= 3 || /[^\p{Script=Latin}\p{N}]/u.test(segment)) && !FILLER.has(segment)) out.add(segment.replace(/(?<=[a-z]{3})s$/, ""));
  }
  return out;
}

/** Why words cannot be a decision on this rule, whatever the model makes of them; null when they can. */
export function notExplicit(quote: string, rule: { readonly id: string; readonly text: string }): string | null {
  if (/[?\uff1f\u061f][\s"'”’)]*$/u.test(quote)) return "it is a question, not a decision";
  const said = contentWords(quote);
  const about = contentWords(`${rule.id} ${rule.text}`);
  return [...said].some((w) => about.has(w)) ? null : "it does not say what the rule says: it shares no word with it";
}

const place = (c: VerifiedCitation): string => `event ${c.event} bytes ${c.bytes[0]}-${c.bytes[1]}`;
const overlap = (a: VerifiedCitation, b: VerifiedCitation): boolean => a.event === b.event && a.bytes[0] < b.bytes[1] && b.bytes[0] < a.bytes[1];

/** Decides what the statements change. `rules` are those the model was asked about. */
export function decideSession(statements: readonly VerifiedStatement[], rejected: readonly RejectedStatement[], rules: readonly AddressedRule[], context: DecisionContext): SessionDecisions {
  const out: SessionDecisions = { changes: [], confirmed: [], rationale: [], context: [], cancelled: [], ignored: [] };
  const withdrawals = statements.filter((s) => s.withdraws !== null);
  const about = new Map<string, VerifiedStatement[]>();
  const unused = (s: VerifiedStatement, reason: string): UnusedStatement => ({ kind: s.kind, address: s.address!, event: s.cites.event, bytes: s.cites.bytes, quote: s.cites.quote, reason });

  for (const s of statements) {
    if (s.address === null) continue;
    const by = withdrawals.find((w) => overlap(w.withdraws!, s.cites) && isAfter(w.cites, s.cites));
    const doubt = rejected.some((r) => r.sequence !== null && r.sequence >= s.cites.sequence && (r.kind === "withdrawal" ? r.withdraws === s.cites.event : s.kind === "decision" && r.kind === "conflict" && r.address === s.address));
    if (by) out.cancelled.push(unused(s, `taken back in ${place(by.cites)}`));
    else if (doubt) out.ignored.push(unused(s, "the model reports that the user changed their mind later, in words it did not cite exactly"));
    else about.set(s.address, [...(about.get(s.address) ?? []), s]);
  }

  const byDocument = new Map<string, { steps: ChangeStep[]; evidence: Record<string, EvidenceUpdate> }>();
  for (const item of rules) {
    const { document, ruleId, rule, entry } = item;
    const address = formatAddress(item.documentId, ruleId);
    const said = (about.get(address) ?? []).sort((a, b) => a.cites.sequence - b.cites.sequence || a.cites.bytes[0] - b.cites.bytes[0]);
    const change = byDocument.get(document.path) ?? { steps: [], evidence: {} };
    byDocument.set(document.path, change);
    const use = (s: VerifiedStatement): SessionUse => ({ address, event: s.cites.event, bytes: s.cites.bytes, quote: s.cites.quote });
    const cite = (s: VerifiedStatement, as: SessionCitation["use"]): SessionCitation => ({ session: context.session, event: s.cites.event, bytes: [...s.cites.bytes], use: as });
    const more: SessionCitation[] = [];

    // For or against the rule: the last word counts.
    const stances = said.filter((s) => {
      const vague = s.kind === "decision" ? notExplicit(s.cites.quote, { id: ruleId, text: rule.text }) : null;
      if (vague !== null) out.ignored.push(unused(s, vague));
      return vague === null && (s.kind === "decision" || s.kind === "conflict");
    });
    const last = stances.at(-1);
    for (const s of stances.slice(0, -1)) if (s.kind !== last!.kind) out.cancelled.push(unused(s, `replaced in ${place(last!.cites)}`));
    const torn = last && stances.some((s) => s.kind !== last.kind && !isAfter(last.cites, s.cites));
    if (last && torn) out.ignored.push(unused(last, "the model reads the same words both for and against the rule"));
    else if (last?.kind === "decision") {
      if (rule.label === "confirmed") out.ignored.push(unused(last, "the rule is confirmed already"));
      else if (rule.label === "disputed") out.ignored.push(unused(last, `the rule is disputed; settle it with \`speckeeper resolve ${address}\``));
      else if (ruleProvenance(rule, entry) !== "recorded") out.ignored.push(unused(last, `a person worded this rule, so only they confirm it, with \`speckeeper confirm ${address}\``));
      else if (document.status === "accepted" && examplesFor(document, rule).length === 0) out.ignored.push(unused(last, "the document is accepted, so a confirmed rule needs an example; add one first"));
      else {
        const citation = cite(last, "confirmation");
        const confirmed = confirmedEvidence(context.time);
        change.steps.push({
          operation: { op: "set-marker", id: ruleId, label: "confirmed", expectLabel: "observed" },
          evidence: (current, now) => {
            const next = typeof confirmed === "function" ? (confirmed(current, now) as EvidenceDraft | null) : null;
            return next && withCitations(next, [citation]);
          },
          expectText: rule.text,
        });
        out.confirmed.push(use(last));
      }
    } else if (last?.kind === "conflict") {
      if (rule.label === "disputed" && entry?.dispute?.status === "open") {
        more.push(cite(last, "context"));
        out.context.push(use(last));
      } else if (rule.label === "observed") out.ignored.push(unused(last, "the rule is observed: it follows the code, not the conversation"));
      else out.ignored.push(unused(last, `the rule has no open dispute, and a session raises none`));
    }

    const reason = said.filter((s) => s.kind === "reason").at(-1);
    if (reason) {
      if (!context.changedByCommit(address)) out.ignored.push(unused(reason, "the matched commit wrote none of the lines the rule cites"));
      else {
        more.push(cite(reason, "rationale"));
        out.rationale.push({ ...use(reason), line: reason.rationale! });
      }
    }
    if (more.length > 0) change.evidence[ruleId] = (current) => current && withCitations(current, more);
  }
  for (const [path, { steps, evidence }] of byDocument) if (steps.length > 0 || Object.keys(evidence).length > 0) out.changes.push({ path, steps, evidence });
  return out;
}

/** Adds citations an entry does not have yet, so that a second import changes nothing. */
function withCitations<T extends EvidenceDraft | RuleEvidence>(entry: T, more: readonly SessionCitation[]): T {
  const key = (c: SessionCitation): string => JSON.stringify([c.session, c.event, c.bytes[0], c.bytes[1], c.use]);
  const had = new Set((entry.sessions ?? []).map(key));
  const fresh = more.filter((c) => !had.has(key(c)));
  return fresh.length === 0 ? entry : { ...entry, sessions: [...(entry.sessions ?? []), ...fresh] };
}
