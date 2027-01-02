/**
 * Plans in the workspace: what `speckeeper plans` prints, read by the same
 * functions, with links into the reader. Read from disk for each request and
 * never written. A plan is untrusted text like a spec file: it reaches the
 * page as rich-text nodes, never as HTML (PRV-05).
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { loadPlan, loadPlans } from "../plans/index.ts";
import { ConfigError } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { HttpError, read, scoped } from "./app.ts";
import { currentProject } from "./extras.ts";
import type { ProjectHost } from "./projects.ts";
import { toRich } from "./richtext.ts";
import type { RichOptions } from "./richtext.ts";
import { API } from "./shared/api.ts";
import { PlanDetailResponseSchema, PlanListResponseSchema } from "./shared/model.ts";
import type { PlanDetailResponse, PlanListResponse } from "./shared/model.ts";
import type { Snapshot } from "./snapshot.ts";

type Link = { docKey: string; ruleKey: string };

/** Finds rules, those in History included, by address. */
function rulesOf(snapshot: Snapshot): (address: string) => Link | null {
  const links = new Map<string, Link>();
  for (const d of snapshot.documents) for (const r of [...d.rules, ...d.history]) if (r.address !== null && !links.has(r.address)) links.set(r.address, { docKey: d.key, ruleKey: r.key });
  return (address) => links.get(address) ?? null;
}

/** Links the addresses and document IDs in a plan's text, as the reader does in a spec's. */
function linking(snapshot: Snapshot, linkOf: (address: string) => Link | null): RichOptions {
  return {
    linkAddress: (documentId, localId) => {
      const document = snapshot.byKey.get(documentId);
      if (!document) return null;
      if (localId === null) return { kind: "document", docKey: document.key, ruleKey: null, title: document.title };
      const link = linkOf(`${documentId}#${localId}`);
      return link ? { kind: "rule", ...link, title: document.title } : { kind: "missing-rule", docKey: document.key, ruleKey: null, title: `${document.title} has no rule ${localId}` };
    },
  };
}

export function registerPlans(app: FastifyInstance, host: ProjectHost): void {
  const open = async (request: FastifyRequest): Promise<{ project: Project; snapshot: Snapshot }> => {
    const { workspace } = await host.of(request);
    try {
      // The snapshot first: a file that changes meanwhile gives a newer revision, and the page asks again.
      const snapshot = await workspace.snapshot();
      return { snapshot, project: await currentProject(workspace.location) };
    } catch (e) {
      if (e instanceof ConfigError) throw new HttpError(409, "failed", e.message);
      throw e;
    }
  };

  read(app, scoped(API.plans), PlanListResponseSchema, async (request): Promise<PlanListResponse> => {
    const { project, snapshot } = await open(request);
    const { plans, notes } = await loadPlans(project);
    return { revision: snapshot.revision, plans: plans.map((p) => ({ ...p, problems: [...p.problems] })), notes: [...notes] };
  });

  read(app, scoped(API.planDetail), PlanDetailResponseSchema, async (request): Promise<PlanDetailResponse> => {
    const name = (request.query as { name?: unknown }).name;
    if (typeof name !== "string" || name === "" || name.length > 300) throw new HttpError(400, "invalid-request", "name is required");
    const { project, snapshot } = await open(request);
    const report = await loadPlan(project, name);
    if (report === null) throw new HttpError(404, "not-found", `no plan ${name}`);
    const { slices, text, problems, ...summary } = report.plan;
    const linkOf = rulesOf(snapshot);
    const options = linking(snapshot, linkOf);
    return {
      revision: snapshot.revision,
      plan: {
        ...summary,
        problems: [...problems],
        slices: slices.map((s) => ({
          number: s.number,
          title: s.title,
          rules: s.rules.map((r) => ({ ...r, link: linkOf(r.address), supersededByLink: r.supersededBy === null ? null : linkOf(r.supersededBy) })),
          implemented: s.implemented,
          total: s.total,
          answer: s.answer === null || s.answer === "unanswered" ? s.answer : { decisions: s.answer.decisions, domain: s.answer.domain, time: s.answer.time, note: s.answer.note ?? null },
          details: s.details.map((d) => ({ name: d.name, rich: toRich(d.text, options) })),
        })),
        rich: text === null ? null : toRich(text.replace(/^\uFEFF/, ""), options),
      },
      notes: [...report.notes],
    };
  });
}
