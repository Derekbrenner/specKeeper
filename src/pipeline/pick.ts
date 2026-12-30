/**
 * `speckeeper document --pick` up to the choice, as a function (NEW-11): one
 * request that looks at the names of the project's folders and files and at
 * the README's headings, and maps them into features. It writes nothing but
 * its run record. The map is a proposal: documenting is a run of its own, with
 * its own preview and approval.
 */
import { loadSpecSet } from "../documents/index.ts";
import { ModelError, openModel, outboundItem, readSources, sendInRun } from "../model/index.ts";
import type { OutboundItem } from "../model/index.ts";
import { pickRequest, readmeHeadings } from "../model/pick.ts";
import type { PickResponse } from "../model/pick.ts";
import { DEFAULT_EXCLUDE } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { REDACTED } from "../redact/index.ts";
import { withRun } from "../runs/index.ts";
import type { OutboundPreview, Run } from "../runs/index.ts";
import { isCancel } from "./document.ts";
import { notOwnBehavior, planDocuments } from "./plan.ts";
import type { MappedFeature, PlannedDocument } from "./plan.ts";
import { surveyFiles } from "./survey.ts";

/** Telling a product from what surrounds it by names alone takes judgment, and it is one small request: always the most careful model, whatever project.toml names. */
export const PICK_MODEL = "opus";

export interface PickOptions {
  /**
   * Also send the headings of the project's README. Off unless asked for: the
   * person who approves has to be told that they go, and only the caller knows
   * what it told them (PRV-02).
   */
  readonly readme?: boolean | undefined;
  readonly args?: readonly string[] | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

export interface PickHooks {
  /** Decides whether the names, and the README's headings as given here, may be sent. Without it nothing is. */
  readonly approve?: (request: { readonly folders: number; readonly files: number; readonly headings: readonly string[]; readonly preview: OutboundPreview }) => Promise<boolean>;
  readonly started?: (runId: string, notices: readonly string[]) => void;
}

/** A feature the pick proposes. As a `MappedFeature` it is what `documentCode` takes. */
export interface PickedFeature extends MappedFeature {
  /** Why it was chosen. */
  readonly reason: string;
  /** The planned folders that make it up, by the plan's keys, in its order. */
  readonly keys: readonly string[];
}

export interface PickReport {
  readonly outcome: "picked" | "declined" | "not-analyzed" | "cancelled";
  /** Why there is no choice; null when there is one. */
  readonly reason: string | null;
  readonly runId: string;
  /** What the project is, in the model's words. Empty without a choice, as is `leftOut`. */
  readonly about: string;
  readonly leftOut: string;
  /** The features, in the model's order. A folder is in one of them at most. */
  readonly features: readonly PickedFeature[];
  /** The folders of those features by the plan's keys, in its order, each with its feature's reason. */
  readonly picks: readonly { readonly key: string; readonly reason: string }[];
  /** Folders in no feature, by the plan's keys; the reason is null when only `leftOut` says why. */
  readonly omitted: readonly { readonly key: string; readonly reason: string | null }[];
  /** Everything there was to choose from. */
  readonly documents: readonly PlannedDocument[];
}

function nameOf(document: PlannedDocument): string {
  if (document.existing !== null) return document.paths.join(", ");
  const folder = document.paths[0]!.replace(/\/?\*{1,2}$/, "");
  return folder === "" ? "(top of the project)" : `${folder}/`;
}

/**
 * The model's answer as a map that holds: numbers that were not in the list
 * are dropped, a folder stays in the first feature that names it, two features
 * of one name are one, and a feature with no folder left is none. A folder
 * whose every file is plainly not the project's own behavior is taken out
 * whatever the model says (NEW-18). No folder gets lost on the way: every one
 * is in a feature or in `omitted`.
 */
export function featuresFrom(answer: Pick<PickResponse, "features">, folders: readonly PlannedDocument[]): Pick<PickReport, "features" | "picks" | "omitted"> {
  const foreign = (d: PlannedDocument): string | null => {
    const found = d.existing === null ? d.files.map(notOwnBehavior) : [null];
    return found.every((f) => f !== null) ? found[0]!.what : null;
  };
  const owner = new Map<number, string>();
  const merged = new Map<string, { name: string; scope: string; reason: string }>();
  for (const { name, scope, reason, folders: numbers } of answer.features) {
    const id = name.toLowerCase();
    for (const n of numbers) {
      const folder = folders[n - 1];
      if (folder && !owner.has(n) && foreign(folder) === null) owner.set(n, id);
    }
    if (!merged.has(id)) merged.set(id, { name, scope, reason });
  }
  const features = [...merged].flatMap(([id, feature]): PickedFeature[] => {
    const own = folders.filter((_, i) => owner.get(i + 1) === id);
    return own.length === 0 ? [] : [{ ...feature, keys: own.map((d) => d.key), paths: own.flatMap((d) => d.paths) }];
  });
  return {
    features,
    picks: folders.flatMap((d, i) => (owner.has(i + 1) ? [{ key: d.key, reason: merged.get(owner.get(i + 1)!)!.reason }] : [])),
    omitted: folders.flatMap((d, i) => (owner.has(i + 1) ? [] : [{ key: d.key, reason: foreign(d) }])),
  };
}

const README = /^readme(?:\.(?:md|markdown|mdown|txt))?$/i;

/** The headings of the README at the top of the project, read as every source is: after the exclusions, as committed and redacted. */
async function headingsOf(source: Parameters<typeof readSources>[0], revision: string, files: readonly string[], redactor: Parameters<typeof readSources>[3]): Promise<OutboundItem | null> {
  const path = files.find((f) => README.test(f));
  if (path === undefined) return null;
  const file = (await readSources(source, revision, [path], redactor)).get(path)!;
  if (!file.ok) return null;
  const headings = readmeHeadings(file.item.text);
  if (headings.length === 0) return null;
  const item = outboundItem({ path: `headings of ${path}`, kind: "hunk", text: headings.join("\n") }, redactor);
  // The secrets were taken out when the file was read, so what replaced them is counted.
  return { ...item, redactions: file.item.redactions === 0 ? 0 : item.text.split(REDACTED).length - 1 };
}

/** Throws `LockHeldError` when another command is writing, and what went wrong unexpectedly after recording it. */
export async function pickFolders(project: Project, options: PickOptions = {}, hooks: PickHooks = {}): Promise<PickReport> {
  const model = openModel(project, { model: PICK_MODEL, env: options.env });
  let documents: readonly PlannedDocument[] = [];
  let started: Run | undefined;
  const without = (outcome: PickReport["outcome"], reason: string): PickReport => ({ outcome, reason, runId: started!.id, about: "", leftOut: "", features: [], picks: [], omitted: [], documents });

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

        const readme = options.readme ? await headingsOf(source, run.record.revision, survey.files, model.redactor) : null;
        const request = model.prepare(pickRequest, {
          readme,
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
        const agreed = (await hooks.approve?.({ folders: open.length, files: survey.files.length, headings: readme === null ? [] : readme.text.split("\n"), preview })) ?? false;
        run.preview({ ...preview, approval: agreed ? "approved" : "declined" });
        if (!agreed) return end("declined", "sending the names was not approved");

        run.step("Mapping features");
        let answer;
        try {
          answer = (await sendInRun(run, model, request)).response;
        } catch (e) {
          if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
          run.notAnalyzed("the choice of features", e.message);
          return end("not-analyzed", e.message);
        }
        const map = featuresFrom(answer, open);
        run.finish("succeeded", `mapped ${map.features.length} ${map.features.length === 1 ? "feature" : "features"} from ${map.picks.length} of ${open.length} folders; nothing was written`);
        return { outcome: "picked", reason: null, runId: run.id, about: answer.about, leftOut: answer.leftOut, ...map, documents };
      } finally {
        options.signal?.removeEventListener("abort", stop);
      }
    });
  } catch (e) {
    if (started && isCancel(started, e)) return without("cancelled", "stopped on request");
    throw e;
  }
}
