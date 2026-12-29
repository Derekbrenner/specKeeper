import { formatAddress, loadSpecSet } from "../documents/index.ts";
import { loadEvidence, readCitedLines } from "../evidence/index.ts";
import type { Project } from "../project/index.ts";
import { addressedRules, buildReview } from "./model.ts";
import type { AddressedRule } from "./model.ts";
import type { ReviewModel } from "./schema.ts";
import { loadSyncState } from "./sync-state.ts";

/** Reads the project and builds its review model. Only reads, and calls no model (REV-01, PRV-02). */
export async function loadReview(project: Project): Promise<ReviewModel> {
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const sync = await loadSyncState(project, set);
  const observed = addressedRules(set, evidence).filter((r) => r.rule.label === "observed");
  return buildReview({
    projectId: project.id,
    specRoot: project.specRoot,
    reviewMode: project.reviewMode,
    set,
    evidence,
    publicInterfaces: await publicInterfaces(project, observed),
    sync,
  });
}

/** How common languages mark a declaration others can use, at the start of a line. */
const PUBLIC = /^[ \t]*(?:export\b|pub[ \t]|public\b|module\.exports\b|exports\.\w|func[ \t]+(?:\([^)\n]*\)[ \t]*)?[A-Z])/m;

async function publicInterfaces(project: Project, rules: readonly AddressedRule[]): Promise<Set<string>> {
  const references = rules.flatMap(({ documentId, ruleId, entry }) =>
    (entry?.sources ?? []).map((s) => ({ address: formatAddress(documentId, ruleId), commit: entry!.commit, ...s })),
  );
  const cited = await readCitedLines(project, references);
  return new Set(references.filter((r, i) => PUBLIC.test(cited[i]?.text ?? r.quote ?? "")).map((r) => r.address));
}
