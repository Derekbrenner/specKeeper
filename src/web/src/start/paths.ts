/** What the start page works out about a plan. Pure: no DOM. Erasable TypeScript so Node can test it. */
import type { PlannedFiles } from "../../../pipeline/paths.ts";

export { pathsFor } from "../../../pipeline/paths.ts";

/** How many documents and files make a first run small enough to read in one sitting. */
export const SMALL_RUN = { documents: 3, files: 30 } as const;

/** Whether a plan is small enough to send whole without being asked to choose. */
export function isSmall(documents: readonly PlannedFiles[]): boolean {
  return documents.length <= SMALL_RUN.documents && documents.reduce((n, d) => n + d.files.length, 0) <= SMALL_RUN.files;
}
