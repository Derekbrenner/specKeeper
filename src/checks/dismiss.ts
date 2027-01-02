/**
 * A person's word that a finding about a test does not matter (CHECK-04):
 * `speckeeper recheck <address> --dismiss <reason>` and the inbox. The reason
 * is kept with the comparison, and holds until the rule or the test changes.
 * No model is asked.
 */
import { loadSpecSet, resolveRule } from "../documents/index.ts";
import type { TestCheck } from "../evidence/index.ts";
import type { Project } from "../project/index.ts";
import type { ActionOptions } from "../review/actions.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { WriteSummary } from "../write/index.ts";
import { isWaiting, loadTestPairs } from "./pairs.ts";
import type { PairRef } from "./pairs.ts";
import { withChecks } from "./recheck.ts";

export interface DismissCheckInput {
  readonly address: string;
  /** Which test. Needed only when several findings of the rule wait. */
  readonly test?: { readonly path: string; readonly name: string } | undefined;
  readonly reason: string;
  /** Digests of the rule, its examples and the test the person saw. When the finding is about others by now, nothing is dismissed. */
  readonly expect?: Pick<TestCheck, "rule" | "examples" | "test"> | undefined;
}

export interface DismissCheckReport {
  readonly command: "recheck";
  readonly ok: boolean;
  /** The rule that was taken. */
  readonly address: string;
  /** A sentence naming the address, when it is not the one given (ADDR-02); null when it is. */
  readonly taken: string | null;
  readonly dismissed: boolean;
  /** The finding that was dismissed; null when none was. */
  readonly pair: PairRef | null;
  /** Why nothing was dismissed; null when it was. */
  readonly message: string | null;
  readonly write: WriteSummary;
}

export async function dismissCheck(project: Project, input: DismissCheckInput, options: ActionOptions = {}): Promise<DismissCheckReport> {
  const { test, expect } = input;
  const found = resolveRule(await loadSpecSet(project), input.address);
  const { address, taken } = found.ok ? found : { address: input.address, taken: null };
  const refuse = async (message: string): Promise<DismissCheckReport> => ({ command: "recheck", ok: false, address, taken, dismissed: false, pair: null, message, write: await applyAsRun(project, { documents: [] }, { command: "recheck", dryRun: true }) });
  const reason = input.reason.trim();
  if (reason === "" || /[\r\n\u2028\u2029]/.test(reason)) return refuse("give the reason as one line of text");
  if (!found.ok && found.candidates.length > 0) return refuse(found.message);
  const mine = (await loadTestPairs(project)).filter((p) => p.address === address && isWaiting(p) && (test === undefined || (p.path === test.path && p.name === test.name)));
  if (mine.length === 0) return refuse("no finding about a test of this rule waits for a decision: it was settled, or the rule or the test changed since");
  if (mine.length > 1) return refuse(`several findings about this rule wait; name one of its tests: ${mine.map((p) => `${p.path}::${p.name}`).join(", ")}`);
  const pair = mine[0]!;
  const seen = pair.record!;
  const same = (a: Pick<TestCheck, "rule" | "examples" | "test">, b: Pick<TestCheck, "rule" | "examples" | "test">): boolean => a.rule === b.rule && a.examples === b.examples && a.test === b.test;
  if (expect !== undefined && !same(expect, seen)) return refuse("the rule or the test changed since you read this finding; look at it again");

  const day = (options.now?.() ?? new Date()).toISOString().slice(0, 10);
  let overtaken = false;
  const summary = await applyAsRun(
    project,
    {
      documents: [
        {
          path: pair.specPath,
          evidence: {
            [pair.ruleId]: (current) => {
              const now = current?.checks?.find((c) => c.path === pair.path && c.name === pair.name);
              overtaken = current === null || now === undefined || now.result !== seen.result || !same(now, seen);
              return overtaken ? current : withChecks(current!, [{ ...now!, dismissed: { reason, day } }]);
            },
          },
        },
      ],
    },
    { command: "recheck", args: [address, "--test", `${pair.path}::${pair.name}`, "--dismiss", reason], dryRun: options.dryRun, yes: options.yes, confirm: options.confirm, lock: options.lock, now: options.now, actor: "person", allowDirty: true },
  );
  const message = overtaken
    ? "the finding was settled or replaced meanwhile; look at it again"
    : (summary.filesSkipped[0]?.message ?? (summary.outcome === "declined" ? "the change was not confirmed: this folder is not in a Git repository, so it needs --yes" : null));
  if (message !== null) return { command: "recheck", ok: false, address, taken, dismissed: false, pair: null, message, write: summary };
  return { command: "recheck", ok: !writeFailed(summary), address, taken, dismissed: true, pair: { address, path: pair.path, name: pair.name }, message: null, write: summary };
}
