/**
 * Whether the tests cited for a rule still say what the rule says (CHECK-01
 * to CHECK-07). `loadTestPairs` works out what is known of every pair without
 * a model, `pairsAffectedSince` which of them a range changed, `recheckTests` asks one, and `dismissCheck` records a
 * person's word. The record is in the evidence (`checks`). No test is run
 * anywhere here, and nothing here says that one passes.
 */
export { testBlock, testFinder } from "./block.ts";
export type { LineRange, TestBlock } from "./block.ts";
export { PAIR_STATES, agreedBlock, isWaiting, loadTestPairs, pairPhrase, samePair } from "./pairs.ts";
export type { PairRef, PairState, TestPair } from "./pairs.ts";
export { pairsAffectedSince } from "./range.ts";
export type { RangePairs } from "./range.ts";
export { RECHECK_MODEL, recheckTests, withChecks } from "./recheck.ts";
export type { RecheckHooks, RecheckOptions, RecheckOutcome, RecheckPlan, RecheckReport, RecheckResult, RecheckResultKind } from "./recheck.ts";
export { dismissCheck } from "./dismiss.ts";
export type { DismissCheckInput, DismissCheckReport } from "./dismiss.ts";
