/**
 * Every rule in force with each test cited for it, and what is known of the
 * two together (CHECK-01, CHECK-02, CHECK-07). Worked out from the record in
 * the evidence and the files as they are now. No model is asked and nothing
 * is written.
 */
import { examplesFor, formatAddress, loadSpecSet } from "../documents/index.ts";
import { digestText, examplesDigest, loadEvidence } from "../evidence/index.ts";
import type { EvidenceFile, RuleEvidence, TestCheck, TestReference } from "../evidence/index.ts";
import { openRepository, readBlobs, runGit } from "../git/index.ts";
import type { Project } from "../project/index.ts";
import { readWorkingTree } from "../requirements/load.ts";
import { evidenceInForce } from "../requirements/status.ts";
import { addressedRules } from "../review/model.ts";
import { testBlock, testFinder } from "./block.ts";
import type { TestBlock } from "./block.ts";

/**
 * - `never-checked`: the two were never compared. Quiet: nothing is wrong and nothing is sent until someone asks.
 * - `needs-recheck`: the rule, its examples or the test is not what was last compared.
 * - `still-checks`: compared as they are now, and the test checks the rule.
 * - `no-longer`, `cannot-tell`: compared as they are now, and waiting for a person.
 * - `dismissed`: a person said that such a finding does not matter.
 * - `unreadable`: the test is not in its file, or the file is gone, excluded or ignored, so nothing can be compared.
 */
export const PAIR_STATES = ["never-checked", "needs-recheck", "still-checks", "no-longer", "cannot-tell", "dismissed", "unreadable"] as const;
export type PairState = (typeof PAIR_STATES)[number];

/** A rule and one of its tests, by name. */
export interface PairRef {
  readonly address: string;
  readonly path: string;
  readonly name: string;
}

export interface TestPair extends PairRef {
  readonly documentId: string;
  readonly ruleId: string;
  /** The spec file. */
  readonly specPath: string;
  readonly text: string;
  readonly examples: readonly string[];
  readonly state: PairState;
  /** For `needs-recheck`: what is not as it was. */
  readonly changed: readonly ("rule" | "examples" | "test")[];
  /** Digests of the three as they are now; `test` is null when it cannot be read. */
  readonly digests: { readonly rule: string; readonly examples: string; readonly test: string | null };
  /** The test as it is now; null when it cannot be read. */
  readonly block: TestBlock | null;
  /** The last comparison. Null when there was none. */
  readonly record: TestCheck | null;
}

const CHANGED: Record<TestPair["changed"][number], string> = { rule: "the rule", examples: "its examples", test: "the test" };

/** What a pair reads as beside a rule. Never a claim that the test passes (CHECK-05). */
export function pairPhrase(pair: Pick<TestPair, "state" | "changed" | "record">): string {
  const { state, changed, record } = pair;
  switch (state) {
    case "never-checked":
      return "never checked against this rule";
    case "needs-recheck": {
      const what = changed.map((c) => CHANGED[c]);
      return `needs a recheck: ${what.length > 1 ? `${what.slice(0, -1).join(", ")} and ${what.at(-1)}` : what[0]} changed since ${record!.day}`;
    }
    case "still-checks":
      return "test still checks this rule (not run)";
    case "no-longer":
      return "test no longer checks this rule (not run)";
    case "cannot-tell":
      return "could not tell whether the test still checks this rule (not run)";
    case "dismissed":
      return `finding dismissed by a person on ${record!.dismissed!.day}: ${record!.dismissed!.reason}`;
    case "unreadable":
      return "cannot be compared: the test was not found or may not be read";
  }
}

/** True for a finding that waits for a person (CHECK-04). */
export const isWaiting = (pair: Pick<TestPair, "state">): boolean => pair.state === "no-longer" || pair.state === "cannot-tell";
export const samePair = (a: PairRef, b: PairRef): boolean => a.address === b.address && a.path === b.path && a.name === b.name;

/**
 * The last comparison of a rule with a test. A rule that took the place of
 * another under a new ID has none of its own at first: what the old wording
 * was compared with then counts, so that citing the same test again shows it
 * as needing a recheck and not as never checked.
 */
function recordOf(file: EvidenceFile | null, entry: RuleEvidence, test: TestReference): TestCheck | null {
  const seen = new Set<RuleEvidence>();
  for (let at: RuleEvidence | undefined = entry; at !== undefined && !seen.has(at); at = at.replaces ? file?.rules[at.replaces.id] : undefined) {
    seen.add(at);
    const found = at.checks?.find((c) => c.path === test.path && c.name === test.name);
    if (found) return found;
  }
  return null;
}

function stateOf(record: TestCheck | null, now: TestPair["digests"]): Pick<TestPair, "state" | "changed"> {
  if (now.test === null) return { state: "unreadable", changed: [] };
  if (record === null) return { state: "never-checked", changed: [] };
  const changed = (["rule", "examples", "test"] as const).filter((k) => record[k] !== now[k]);
  if (changed.length > 0) return { state: "needs-recheck", changed };
  return { state: record.result !== "still-checks" && record.dismissed ? "dismissed" : record.result, changed: [] };
}

/** The pairs of a project, in path and file order. A test named twice for a rule is one pair. */
export async function loadTestPairs(project: Project): Promise<TestPair[]> {
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const cited = addressedRules(set, evidence).flatMap((item) => {
    // Only citations that count for the rule as it reads now (PLAN-02).
    const entry = evidenceInForce(item.rule, item.entry);
    const tests = (entry?.tests ?? []).filter((t, i, all) => all.findIndex((o) => o.path === t.path && o.name === t.name) === i);
    return entry === null ? [] : tests.map((test) => ({ item, entry, test }));
  });
  if (cited.length === 0) return [];
  const read = await readWorkingTree(project, cited.map((c) => c.test.path));
  const finders = new Map<string, ReturnType<typeof testFinder> | null>();
  const blockOf = ({ path, name }: TestReference): TestBlock | null => {
    if (!finders.has(path)) {
      const file = read(path);
      finders.set(path, file.ok ? testFinder(file.text) : null);
    }
    return finders.get(path)?.(name) ?? null;
  };
  return cited.map(({ item, entry, test }): TestPair => {
    const { rule, document, documentId, ruleId } = item;
    const examples = examplesFor(document, rule).map((e) => e.text);
    const block = blockOf(test);
    const digests = { rule: digestText(rule.text), examples: examplesDigest(examples), test: block === null ? null : digestText(block.text) };
    const record = recordOf(item.file, entry, test);
    return { address: formatAddress(documentId, ruleId), path: test.path, name: test.name, documentId, ruleId, specPath: document.path, text: rule.text, examples, digests, block, record, ...stateOf(record, digests) };
  });
}

/** How far back the earlier text of a test is looked for. */
const MAX_VERSIONS = 200;

/**
 * The test as it was when it last checked the rule, when Git has it: the
 * newest committed version of the file whose test has the digest recorded
 * then. No commit is recorded for it, because the comparison may have been of
 * text that was not committed yet, and a rebase changes commits. Null when
 * the test never checked the rule or no version matches.
 */
export async function agreedBlock(project: Pick<Project, "projectRoot">, pair: Pick<TestPair, "path" | "name" | "record" | "block" | "digests">): Promise<{ readonly block: TestBlock; readonly commit: string | null } | null> {
  const wanted = pair.record?.agreed;
  if (wanted === undefined) return null;
  if (pair.block !== null && pair.digests.test === wanted) return { block: pair.block, commit: null };
  const repository = await openRepository(project.projectRoot);
  if (repository === null) return null;
  const log = await runGit(repository.root, ["log", "--no-show-signature", "--format=%H", `--max-count=${MAX_VERSIONS}`, "HEAD", "--", pair.path]);
  if (log === null || log.code !== 0) return null;
  const commits = log.stdout.split("\n").filter((l) => l !== "");
  const blobs = await readBlobs(repository, commits.map((commit) => ({ commit, path: pair.path })));
  for (const [i, blob] of blobs.entries()) {
    const block = blob === null ? null : testBlock(blob.toString("utf8"), pair.name);
    if (block !== null && digestText(block.text) === wanted) return { block, commit: commits[i]! };
  }
  return null;
}
