import { UNKNOWN_REVISION } from "../git/index.ts";

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Text from a file, without control characters that would act on the terminal. Tabs and line breaks stay. */
export const printable = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "\ufffd");

export const indented = (text: string, by: string): string =>
  text.replace(/\n$/, "").split("\n").map((l) => by + l).join("\n");

/** A commit as people read it. Null is no record of one. */
export function commitName(commit: string | null): string {
  if (commit === null) return "an unrecorded commit";
  return commit === UNKNOWN_REVISION ? "an unknown commit" : `commit ${commit.slice(0, 12)}`;
}
