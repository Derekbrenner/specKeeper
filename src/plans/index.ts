/**
 * Plans: the dated files in plans/ that say how and in what order rules are
 * built. They are read to be shown, never served as rules and never written.
 * A plan names rules by address; their wording and status, and so the plan's
 * progress, come from the requirements model at the moment of reading.
 *
 * Behind `speckeeper plans`, the MCP tool `list_plans` and the workspace's
 * Plans pages.
 */
export { MAX_PLANS, MAX_PLAN_BYTES, PLANS_DIR, loadPlan, loadPlans, progressOf } from "./load.ts";
export type { Plan, PlanList, PlanProgress, PlanReport, PlanRule, PlanSlice, PlanSummary } from "./load.ts";
export { PLAN_STATUSES, parsePlan } from "./parse.ts";
export type { ParsedPlan, ParsedSlice, PlanDetail, PlanStatus } from "./parse.ts";
