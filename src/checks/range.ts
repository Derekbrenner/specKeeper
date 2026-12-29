/**
 * Which rules and tests a range of commits pulled apart (CHECK-06, CHECK-07):
 * worked out from Git, the spec and the evidence, without a model.
 */
import { buildSpecSet, examplesFor, formatAddress, parseDocument } from "../documents/index.ts";
import { digestText, examplesDigest } from "../evidence/index.ts";
import { GitError, matchedByIgnore, openRepository, readBlobs, runGit } from "../git/index.ts";
import type { GitRepository } from "../git/index.ts";
import { CONFIG_PATH, isExcluded, parseProjectConfig } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { addressedRules } from "../review/model.ts";
import { testBlock } from "./block.ts";
import { loadTestPairs } from "./pairs.ts";
import type { TestPair } from "./pairs.ts";

interface Wording {
  readonly rule: string;
  readonly examples: string;
}
const wordingKey = (w: Wording): string => `${w.rule} ${w.examples}`;

/** The rules in force at a commit, by address. */
async function wordingsAt(repo: GitRepository, project: Project, commit: string): Promise<Map<string, Wording>> {
  const [config] = await readBlobs(repo, [{ commit, path: CONFIG_PATH }]);
  const specRoot = (config ? parseProjectConfig(config.toString("utf8")).spec_root : project.specRoot).replace(/\/+$/, "");
  const listed = await runGit(repo.root, ["ls-tree", "-r", "-z", "--name-only", commit, "--", specRoot]);
  if (listed === null || listed.code !== 0) throw new GitError(`the specs at ${commit.slice(0, 12)} cannot be listed`);
  const paths = listed.stdout.split("\0").filter((p) => p.toLowerCase().endsWith(".md") && !/[\r\n]/.test(p) && !p.slice(specRoot.length).includes("/."));
  const blobs = await readBlobs(repo, paths.map((path) => ({ commit, path })));
  const set = buildSpecSet(blobs.flatMap((bytes, i) => (bytes === null ? [] : [parseDocument(bytes, paths[i]!)])), []);
  return new Map(addressedRules(set, new Map()).map(({ document, documentId, ruleId, rule }) => [formatAddress(documentId, ruleId), { rule: digestText(rule.text), examples: examplesDigest(examplesFor(document, rule).map((e) => e.text)) }]));
}

export interface RangePairs {
  /** Pairs to compare: the rule, its examples or the test is not what it was at the commit, and the two were not compared since. */
  readonly affected: readonly TestPair[];
  /** Pairs whose test was there at the commit and cannot be found any more, so nothing can be compared. */
  readonly gone: readonly TestPair[];
}

/**
 * The pairs of the project, as its files are now, that what came after
 * `commit` affected. One that was never compared is among them only when its
 * own rule or test changed. A rule that only moved to another address did
 * not change.
 */
export async function pairsAffectedSince(project: Project, commit: string): Promise<RangePairs> {
  const open = (await loadTestPairs(project)).filter((p) => p.state === "never-checked" || p.state === "needs-recheck" || p.state === "unreadable");
  const repo = open.length === 0 ? null : await openRepository(project.projectRoot);
  if (repo === null) return { affected: [], gone: [] };
  const before = await wordingsAt(repo, project, commit);
  const anywhere = new Set([...before.values()].map(wordingKey));
  // A file that may not be read now is not read from an earlier commit either (PRV-06).
  const cited = [...new Set(open.map((p) => p.path))].filter((p) => !isExcluded(project, p) && !/[\r\n]/.test(p));
  const ignored = await matchedByIgnore(repo, cited);
  const paths = cited.filter((p) => !ignored.has(p));
  const blobs = await readBlobs(repo, paths.map((path) => ({ commit, path })));
  const texts = new Map(paths.map((p, i) => [p, blobs[i]?.toString("utf8") ?? null]));
  const testThen = ({ path, name }: TestPair): string | null => {
    const text = texts.get(path) ?? null;
    const block = text === null ? null : testBlock(text, name);
    return block === null ? null : digestText(block.text);
  };
  const ruleChanged = ({ address, digests }: TestPair): boolean => {
    const then = before.get(address);
    return then === undefined ? !anywhere.has(wordingKey(digests)) : wordingKey(then) !== wordingKey(digests);
  };
  return {
    affected: open.filter((p) => p.state !== "unreadable" && (ruleChanged(p) || testThen(p) !== p.digests.test)),
    gone: open.filter((p) => p.state === "unreadable" && testThen(p) !== null),
  };
}
