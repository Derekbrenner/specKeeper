/**
 * Which commits a session belongs to (CAP-02). Three things have to agree: the
 * commit is on the checked-out branch, it was made in the session's time
 * window, and it changed a file the session is about. Fixed rules; no model.
 */
import { realpathSync } from "node:fs";
import { formatAddress, parseLocalId } from "../documents/index.ts";
import type { AddressedRule } from "../review/index.ts";
import { branchCommits, commitDiff, currentBranch, isAncestor, oneCommit, resolveCommit } from "../git/index.ts";
import type { BranchCommit, GitRepository } from "../git/index.ts";
import { blockedPaths } from "../model/index.ts";
import { STATE_DIR } from "../project/index.ts";
import type { SessionEvent } from "../sessions/index.ts";

/** People commit after the conversation ends. A starting point, to tune on real sessions. */
export const WINDOW_AFTER_MS = 24 * 60 * 60 * 1000;
/** Commits looked at, newest first. */
export const MAX_COMMITS = 1000;

export interface MatchedCommit {
  readonly id: string;
  readonly subject: string;
  /** When it was committed. */
  readonly time: string;
  /** The files it changed that may be read, without specs. */
  readonly files: readonly string[];
  /** Why it matches, one fact each. */
  readonly basis: readonly string[];
}

export interface SessionMatch {
  /** Null when HEAD is detached. */
  readonly branch: string | null;
  /** True when a person named the commit with `--commit`. */
  readonly explicit: boolean;
  /** Commits in it count; null when no event has a time. */
  readonly window: { readonly from: string; readonly to: string } | null;
  /** Newest first. */
  readonly commits: readonly MatchedCommit[];
}

export type MatchResult = { readonly match: SessionMatch } | { readonly match: null; readonly reason: string };

export interface MatchInput {
  readonly project: { readonly projectRoot: string; readonly specRoot: string; readonly exclude: readonly string[] };
  readonly repository: GitRepository;
  readonly head: string;
  readonly events: readonly SessionEvent[];
  readonly rules: readonly AddressedRule[];
  /** A commit ID a person gave. */
  readonly commit: string | null;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether text names a file of this project: by its path from the root, or by that behind this project's own root. */
export function namesPath(text: string, path: string, ...roots: readonly string[]): boolean {
  for (const { index } of text.matchAll(new RegExp(`${escape(path)}(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}])`, "gu"))) {
    const before = text.slice(0, index);
    if (before.endsWith("/") ? roots.some((r) => before.endsWith(`${r}/`)) || /(?:^|[^\p{L}\p{N}_./-])\.\/$/u.test(before) : !/[\p{L}\p{N}_.\\-]$/u.test(before)) return true;
  }
  return false;
}

/** Whether text names a rule: its address, its ID, or its tag as a word, so `laser` names LASER-01. */
export function namesRule(text: string, address: string, ruleId: string): boolean {
  const word = (w: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}])${w}(?![\\p{L}\\p{N}])`, "iu").test(text);
  if (text.includes(address) || word(escape(ruleId))) return true;
  const { prefix } = parseLocalId(ruleId);
  const parts = prefix.split(/[_-]+/).filter((p) => p !== "");
  return parts.join("").length >= 3 && word(`${parts.map(escape).join("[\\s_-]?")}s?`);
}

/** Whether a diff wrote a line this quote is on, or part of it. Lines without a word, such as a brace, say nothing. */
export function wroteQuote(diff: string, quote: string): boolean {
  const added = diff.split("\n").filter((l) => l.startsWith("+")).map((l) => l.slice(1));
  return quote.split(/\r\n|\r|\n/).map((l) => l.trim()).some((l) => /[\p{L}\p{N}_]{3}/u.test(l) && added.some((a) => a.includes(l)));
}

/** The files a rule cites, for its behavior and for what disputes it. */
export const rulePaths = (rule: AddressedRule): string[] => [...new Set([...(rule.entry?.sources ?? []), ...(rule.entry?.dispute?.sources ?? [])].map((s) => s.path).concat(rule.entry?.dispute?.path ?? []))];

export async function matchSession(input: MatchInput): Promise<MatchResult> {
  const { project, repository, head, events, rules } = input;
  const branch = await currentBranch(repository);
  const usable = async (commits: readonly BranchCommit[]): Promise<Set<string>> => {
    const files = [...new Set(commits.flatMap((c) => c.files))].filter((f) => !f.startsWith(`${project.specRoot}/`) && !f.startsWith(`${STATE_DIR}/`));
    const blocked = await blockedPaths(project, files);
    return new Set(files.filter((f) => !blocked.has(f)));
  };
  const matched = (c: BranchCommit, files: ReadonlySet<string>, basis: string[]): MatchedCommit => ({ id: c.id, subject: c.subject, time: c.committed, files: c.files.filter((f) => files.has(f)), basis });
  const times = events.flatMap((e) => (e.time === null ? [] : [Date.parse(e.time)])).sort((a, b) => a - b);
  // Git keeps whole seconds.
  const window = times.length === 0 ? null : { from: Math.floor(times[0]! / 1000) * 1000, to: times.at(-1)! + WINDOW_AFTER_MS };
  const shown = window && { from: new Date(window.from).toISOString(), to: new Date(window.to).toISOString() };

  if (input.commit !== null) {
    const commit = await oneCommit(repository, input.commit);
    const there = await isAncestor(repository, commit.id, head);
    return { match: { branch, explicit: true, window: shown, commits: [matched(commit, await usable([commit]), ["named with --commit", ...(there ? [] : ["not on the checked-out branch"])])] } };
  }

  // Where the session started from, when it says so: what it led to comes after that.
  const revisions = [...new Set(events.flatMap((e) => (e.revision === null ? [] : [e.revision])))];
  let from: string | undefined;
  for (const r of revisions) if ((from = (await resolveCommit(repository, r)) ?? undefined) !== undefined) break;
  if (revisions.length > 0 && from === undefined) return { match: null, reason: "the session names revisions, and none of them is a commit of this repository" };

  const where = branch === null ? "the detached HEAD" : `branch ${branch}`;
  const all = await branchCommits(repository, head, { from, limit: MAX_COMMITS });
  const inWindow = window === null ? all : all.filter((c) => [c.authored, c.committed].some((t) => Date.parse(t) >= window.from && Date.parse(t) <= window.to));
  if (inWindow.length === 0) {
    const when = window === null ? `after ${from!.slice(0, 12)}, the revision the session started from` : `between ${shown!.from} and ${shown!.to}, the time of the session and a day after it`;
    return { match: null, reason: `${where} has no commit made ${when}` };
  }

  // The files it is about: named in it, or cited by a rule the user names.
  const files = await usable(inWindow);
  const said = events.filter((e) => e.actor === "user").map((e) => e.text);
  const named = new Set([...files].filter((f) => events.some((e) => namesPath(e.text, f, project.projectRoot, realpathSync(project.projectRoot)))));
  const cited = new Map<string, AddressedRule[]>();
  for (const rule of rules) {
    if (!said.some((t) => namesRule(t, formatAddress(rule.documentId, rule.ruleId), rule.ruleId))) continue;
    for (const path of rulePaths(rule)) if (files.has(path)) cited.set(path, [...(cited.get(path) ?? []), rule]);
  }

  const basis = new Map<string, string[]>();
  const add = (id: string, fact: string): void => void basis.set(id, [...(basis.get(id) ?? []), fact]);
  const names = (list: readonly AddressedRule[]): string => list.map((r) => formatAddress(r.documentId, r.ruleId)).join(", ");
  const byRule = (path: string): string => `changed ${path}, cited by ${names(cited.get(path)!)}, which the user names`;
  const byPath = (path: string): string => `changed ${path}, which the session names`;
  if (window !== null || from !== undefined) {
    for (const c of inWindow) for (const f of c.files) {
      if (named.has(f)) add(c.id, byPath(f));
      else if (cited.has(f)) add(c.id, byRule(f));
    }
  } else {
    // Without a time every commit to a file would do: take the newest, for a rule the newest that wrote what it cites.
    for (const f of new Set([...named, ...cited.keys()])) {
      const touching = inWindow.filter((c) => c.files.includes(f));
      const quotes = (cited.get(f) ?? []).flatMap((r) => (r.entry?.sources ?? []).filter((s) => s.path === f && s.quote !== undefined).map((s) => s.quote!));
      const writers: BranchCommit[] = [];
      for (const quote of new Set(quotes)) {
        for (const c of touching) {
          if (!wroteQuote(await commitDiff(repository, c.id, f), quote)) continue;
          writers.push(c);
          break;
        }
      }
      for (const c of new Set(writers)) add(c.id, `${byRule(f)}; the newest commit that wrote cited lines, as the session has no times`);
      if (named.has(f) || writers.length === 0) add(touching[0]!.id, `${named.has(f) ? byPath(f) : byRule(f)}; the newest commit to do so, as the session has no times`);
    }
  }
  const commits = inWindow.filter((c) => basis.has(c.id));
  if (commits.length === 0) return { match: null, reason: `the session names no file, and the user no rule that cites one, changed by the ${inWindow.length === 1 ? "commit" : `${inWindow.length} commits`} looked at on ${where}` };
  const first = [`on ${where}`, ...(shown === null ? [] : ["made during the session or within a day after it"]), ...(from === undefined ? [] : [`after ${from.slice(0, 12)}, the revision the session started from`])];
  return { match: { branch, explicit: false, window: shown, commits: commits.map((c) => matched(c, files, [...first, ...basis.get(c.id)!])) } };
}
