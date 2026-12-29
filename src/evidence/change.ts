import { createHash } from "node:crypto";

/**
 * What makes two findings "the same change" (GIT-06): the file, and the lines
 * the change removed and added there, in order. Line numbers, context lines,
 * trailing white space and the commit are left out, so the digest is the same
 * however the change arrived: as one commit, a merge, a squash, a rebase or a
 * fast-forward that leaves the same net diff, and wherever code above it
 * moved it. Another change to the same lines is another digest.
 *
 * `hunk` is unified diff text as `sync` records it in a dispute.
 */
export function changeDigest(path: string, hunk: string): string {
  const changed = hunk
    .split(/\r\n|\r|\n/)
    .filter((line) => (line.startsWith("+") || line.startsWith("-")) && !line.startsWith("+++ ") && !line.startsWith("--- "))
    .map((line) => line.trimEnd());
  return `sha256:${createHash("sha256").update([path, ...changed].join("\n"), "utf8").digest("hex")}`;
}
