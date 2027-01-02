/**
 * Plans: the dated files in plans/ that say how and in what order rules are
 * built. They are read to be shown, never served as rules and never written.
 * A plan names rules by address; their wording and status, and so the plan's
 * progress, come from the requirements model at the moment of reading.
 *
 * What is answered at the end of a slice is kept beside the evidence, not in
 * the plan (answers.ts).
 *
 * Behind `speckeeper plans`, the MCP tools `list_plans` and `answer_slice`
 * and the workspace's Plans pages.
 */
export { ANSWERS_PATH, ANSWER_VALUES, MAX_ANSWER_NOTE_CHARS, NO_SLICES, answerSlice, formatSlices, slicesBeside } from "./answers.ts";
export type { AnswerSliceInput, AnswerSliceOptions, AnswerSliceReport, AnswerValue, CarriedSlices, SliceAnswer, SliceComplete } from "./answers.ts";
export { MAX_PLANS, MAX_PLAN_BYTES, PLANS_DIR, loadPlan, loadPlans, openPlans, progressOf } from "./load.ts";
export type { Plan, PlanList, PlanProgress, PlanReport, PlanRule, PlanSlice, PlanSummary } from "./load.ts";
export { PLAN_STATUSES, parsePlan } from "./parse.ts";
export type { ParsedPlan, ParsedSlice, PlanDetail, PlanStatus } from "./parse.ts";
