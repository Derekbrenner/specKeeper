/**
 * What upkeep may spend in a day (UPKEEP-09). Today's spend is added up from
 * the run records of upkeep alone, by local time: automatic sync has a limit
 * and a consent of its own. A list-price estimate counts like a bill, so
 * under a subscription the limit is a cap on work, not on money.
 */
import type { SpecLocation } from "../documents/index.ts";
import { listRuns } from "../runs/index.ts";

/** The limit until a person sets another, and that of upkeep turned on before there was one, which had none. */
export const DEFAULT_DAILY_LIMIT_USD = 5;
export const MIN_DAILY_LIMIT_USD = 0.01;
export const MAX_DAILY_LIMIT_USD = 10_000;

export interface Spend {
  readonly usd: number;
  /** Some request did not say what it cost; it is in `usd` with what was estimated for it. */
  readonly unknown: boolean;
}

export const usd = (n: number): string => `$${n.toFixed(2)}`;
export const sameDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export async function upkeepSpentToday(location: SpecLocation, now: Date): Promise<Spend> {
  let total = 0;
  let unknown = false;
  let before: string | undefined;
  for (;;) {
    const page = await listRuns(location, { command: "upkeep", limit: 200, before });
    for (const { startedAt, usage, preview, outcome } of page.runs) {
      const started = new Date(startedAt);
      // Newest first. A run stamped in the future is today's.
      if (!sameDay(started, now) && started < now) return { usd: total, unknown };
      if (usage?.costUsd != null) total += usage.costUsd;
      // One that was killed may have sent what it was allowed to and not lived to write down the cost.
      else if (usage !== null ? usage.requests > 0 : outcome === "interrupted" && preview?.approval === "approved") {
        total += Math.max(usage?.costAtLeastUsd ?? 0, preview?.estimatedCostUsd ?? 0);
        unknown = true;
      }
    }
    if (page.next === null) return { usd: total, unknown };
    before = page.next;
  }
}
