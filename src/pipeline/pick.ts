/**
 * `speckeeper document --pick` up to the choice, as a function (NEW-11): one
 * request that looks at the names of the project's folders and files and says
 * which folders to document. It reads no file and writes nothing but its run
 * record. The choice is a proposal: documenting is a run of its own, with its
 * own preview and approval.
 */
import { loadSpecSet } from "../documents/index.ts";
import { ModelError, openModel, sendInRun } from "../model/index.ts";
import { pickRequest } from "../model/pick.ts";
import { DEFAULT_EXCLUDE } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { withRun } from "../runs/index.ts";
import type { OutboundPreview, Run } from "../runs/index.ts";
import { isCancel } from "./document.ts";
import { planDocuments } from "./plan.ts";
import type { PlannedDocument } from "./plan.ts";
import { surveyFiles } from "./survey.ts";

/** Telling a product from what surrounds it by names alone takes judgment, and it is one small request: always the most careful model, whatever project.toml names. */
export const PICK_MODEL = "opus";

export interface PickOptions {
  readonly args?: readonly string[] | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

export interface PickHooks {
  /** Decides whether the names may be sent. Without it nothing is. */
  readonly approve?: (request: { readonly folders: number; readonly files: number; readonly preview: OutboundPreview }) => Promise<boolean>;
  readonly started?: (runId: string, notices: readonly string[]) => void;
}

export interface PickReport {
  readonly outcome: "picked" | "declined" | "not-analyzed" | "cancelled";
  /** Why there is no choice; null when there is one. */
  readonly reason: string | null;
  readonly runId: string;
  /** What the project is, in the model's words. Empty without a choice, as is `leftOut`. */
  readonly about: string;
  readonly leftOut: string;
  /** By the plan's keys, in its order. */
  readonly picks: readonly { readonly key: string; readonly reason: string }[];
  /** Everything there was to choose from. */
  readonly documents: readonly PlannedDocument[];
}

function nameOf(document: PlannedDocument): string {
  if (document.existing !== null) return document.paths.join(", ");
  const folder = document.paths[0]!.replace(/\/?\*{1,2}$/, "");
  return folder === "" ? "(top of the project)" : `${folder}/`;
}

/** Throws `LockHeldError` when another command is writing, and what went wrong unexpectedly after recording it. */
export async function pickFolders(project: Project, options: PickOptions = {}, hooks: PickHooks = {}): Promise<PickReport> {
  const model = openModel(project, { model: PICK_MODEL, env: options.env });
  let documents: readonly PlannedDocument[] = [];
  let started: Run | undefined;
  const without = (outcome: PickReport["outcome"], reason: string): PickReport => ({ outcome, reason, runId: started!.id, about: "", leftOut: "", picks: [], documents });

  try {
    return await withRun(project, { command: "document", args: options.args ?? ["--pick"], redact: model.redactor.text }, async (run) => {
      started = run;
      const stop = (): void => {
        if (!run.finished) run.cancel();
      };
      options.signal?.addEventListener("abort", stop, { once: true });
      try {
        if (options.signal?.aborted) stop();
        hooks.started?.(run.id, model.notices);
        const end = (outcome: "declined" | "not-analyzed", reason: string): PickReport => {
          run.finish(outcome, reason);
          return without(outcome, reason);
        };

        run.step("Listing folders");
        const source = { projectRoot: project.projectRoot, specRoot: project.specRoot, exclude: project.configured ? project.exclude : DEFAULT_EXCLUDE };
        const [survey, set] = await Promise.all([surveyFiles(source, []), loadSpecSet(project)]);
        documents = planDocuments(set, survey.files, survey.roots);
        const open = documents.filter((d) => d.blocked === null);
        if (open.length === 0) return end("not-analyzed", "there is no folder to choose from");

        const request = model.prepare(pickRequest, {
          folders: open.map((d, i) => ({
            number: i + 1,
            name: nameOf(d),
            // A document that exists may cover several folders; a new one is one folder, already named.
            files: d.existing === null ? d.files.map((f) => f.slice(f.lastIndexOf("/") + 1)) : d.files,
            documented: d.existing !== null,
          })),
        });
        const preview = model.preview([request]);
        run.preview(preview);
        const agreed = (await hooks.approve?.({ folders: open.length, files: survey.files.length, preview })) ?? false;
        run.preview({ ...preview, approval: agreed ? "approved" : "declined" });
        if (!agreed) return end("declined", "sending the names was not approved");

        run.step("Choosing folders to document");
        let answer;
        try {
          answer = (await sendInRun(run, model, request)).response;
        } catch (e) {
          if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
          run.notAnalyzed("the choice of folders", e.message);
          return end("not-analyzed", e.message);
        }
        // A number that was not in the list stands for nothing, and is dropped.
        const reasons = new Map(answer.analyze.map((a) => [a.folder, a.reason]));
        const picks = open.flatMap((d, i) => (reasons.has(i + 1) ? [{ key: d.key, reason: reasons.get(i + 1)! }] : []));
        run.finish("succeeded", `chose ${picks.length} of ${open.length} folders; nothing was written`);
        return { outcome: "picked", reason: null, runId: run.id, about: answer.about, leftOut: answer.leftOut, picks, documents };
      } finally {
        options.signal?.removeEventListener("abort", stop);
      }
    });
  } catch (e) {
    if (started && isCancel(started, e)) return without("cancelled", "stopped on request");
    throw e;
  }
}
