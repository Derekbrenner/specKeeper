/** Small pieces that automatic sync's panel and upkeep's share. */
import type { ReactNode } from "react";

const short = (commit: string): string => (/^[0-9a-f]{40}$/.test(commit) ? commit.slice(0, 10) : commit);
export const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
export const Commit = ({ commit }: { commit: string }): ReactNode => <span className="font-mono text-[13px]" title={commit}>{short(commit)}</span>;

/** A sentence of the server's, with the commands in it set as code. */
export const Words = ({ text }: { text: string }): ReactNode => text.split("`").map((part, i) => (i % 2 === 1 ? <code key={i} className="code">{part}</code> : part));

/** How long until `iso`, in words; ticks with `now`. */
export function until(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((new Date(iso).getTime() - now) / 1000));
  return seconds <= 1 ? "now" : seconds < 90 ? `in ${seconds} s` : `in ${Math.round(seconds / 60)} min`;
}
