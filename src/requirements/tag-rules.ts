/**
 * Tagging: what a person, or an agent acting for one, does to the tags of
 * rules and documents. Shaped like the other requirement actions. Tags are
 * planning metadata, so any rule in force can be tagged whatever its label,
 * and tagging changes neither its label nor its evidence.
 */
import { formatAddress, loadSpecSet, parseRuleReference, resolveRule, tagsFor } from "../documents/index.ts";
import type { SpecDocument, Tags } from "../documents/index.ts";
import { applyOperations } from "../edits/index.ts";
import type { EditOperation } from "../edits/index.ts";
import type { Project } from "../project/index.ts";
import { applyAsRun } from "../runs/index.ts";
import { writeFailed } from "../write/index.ts";
import type { WriteSummary } from "../write/index.ts";
import type { RequirementActionOptions } from "./actions.ts";
import { TagRulesSchema, describeInput } from "./schema.ts";
import type { TagRulesInput } from "./schema.ts";
import { dimensionNote, valueProblem } from "./tags.ts";

export interface TagResult {
  /** A rule's address, the one taken for what was given (ADDR-02), or a document's ID. */
  readonly target: string;
  /** For a dry run, what would happen. */
  readonly outcome: "tagged" | "unchanged" | "refused";
  /** Afterwards: a rule's effective tags, the document's included, or the document's own. Empty when refused. */
  readonly tags: Tags;
  /** Why it was refused; null when it was not. */
  readonly message: string | null;
}

export interface TagReport {
  readonly command: "tag";
  /** False when nothing was done because of `message`, or any target was refused. */
  readonly ok: boolean;
  /** One per target, in the order given, each once. */
  readonly results: readonly TagResult[];
  /** Why the whole request was refused, with nothing written; null otherwise. */
  readonly message: string | null;
  /** Worth knowing, such as a tag project.toml does not declare. */
  readonly notes: readonly string[];
  readonly write: WriteSummary;
}

/** `--tag key=value`, as the run record shows tags. */
export const tagArgs = (set: Readonly<Record<string, string | readonly string[]>> | undefined): string[] =>
  Object.entries(set ?? {}).flatMap(([key, values]) => (typeof values === "string" ? [values] : values).map((v) => `${key}=${v}`));

/**
 * Sets and removes tags on rules and documents, in one run. `set` replaces
 * the values in the dimensions it names; `remove` leaves a target with no
 * value, an inherited one included; `inherit` drops a rule's own say, so the
 * document's default applies again. Every other dimension stays.
 *
 * All or nothing before the write: when one target cannot be tagged, or a
 * value is not one project.toml lists for its dimension, nothing is written.
 * A target that already has the tags asked for is left alone, and a request
 * that changes nothing leaves no run record.
 */
export async function tagRules(project: Project, input: TagRulesInput, options: RequirementActionOptions = {}): Promise<TagReport> {
  const acting = options.acting ?? { via: "cli", tool: "tag" };
  const notes: string[] = [];
  const refuse = async (message: string, results: readonly TagResult[] = []): Promise<TagReport> => ({
    command: "tag", ok: false, results, message, notes, write: await applyAsRun(project, { documents: [] }, { command: acting.tool, dryRun: true }),
  });
  const parsed = TagRulesSchema.safeParse(input);
  if (!parsed.success) return refuse(describeInput(parsed.error));
  const { set, remove, inherit } = parsed.data;
  const declared = project.tagDimensions ?? [];
  for (const [key, values] of Object.entries(set ?? {})) {
    const problem = values.map((v) => valueProblem(declared, key, v)).find((p) => p !== null);
    if (problem) return refuse(problem);
    const note = dimensionNote(declared, key);
    if (note !== null) notes.push(note);
  }

  const specs = await loadSpecSet(project);
  const targets = new Map<string, { target: string; localId: string | null; document: SpecDocument | null; problem: string | null }>();
  for (const given of parsed.data.targets) {
    const rule = parseRuleReference(given) === null ? null : resolveRule(specs, given);
    const holders = rule === null ? (specs.byId.get(given) ?? []) : [];
    const document = rule === null ? (holders.length === 1 ? holders[0]! : null) : rule.ok ? rule.document : null;
    const target = rule?.ok ? rule.address : given;
    if (targets.has(target)) continue;
    if (rule?.ok && rule.taken !== null) notes.push(rule.taken);
    const problem =
      document !== null ? (specs.readOnlyPaths.has(document.path) ? `${document.path} has errors and cannot be written; run \`speckeeper check\`` : null)
      : rule?.ok === false ? rule.message
      : holders.length === 0 ? `no document has the ID ${given}`
      : `several files use the document ID ${given}; run \`speckeeper check\``;
    targets.set(target, { target, localId: rule?.ok ? rule.rule.id : null, document, problem });
  }

  // The edits are made in memory first: that finds every refusal before anything is written, and says what each target ends up with.
  const operation = (id: string | null): EditOperation => ({
    op: "tag",
    ...(id === null ? {} : { id }),
    ...(set === undefined ? {} : { set }),
    ...(remove === undefined ? {} : { remove }),
    ...(inherit === undefined ? {} : { inherit }),
  });
  const after = new Map<string, SpecDocument>();
  const steps = new Map<string, { operation: EditOperation }[]>();
  const results = [...targets.values()].map(({ target, localId, document, problem }): TagResult => {
    const refused = (message: string): TagResult => ({ target, outcome: "refused", tags: {}, message });
    if (document === null || problem !== null) return refused(problem!);
    const op = operation(localId);
    const edited = applyOperations((after.get(document.path) ?? document).bytes, [op], { path: document.path });
    if (!edited.ok) return refused(edited.error.message);
    after.set(document.path, edited.document);
    if (edited.changed) steps.set(document.path, [...(steps.get(document.path) ?? []), { operation: op }]);
    return { target, outcome: edited.changed ? "tagged" : "unchanged", tags: {}, message: null };
  });
  const bad = results.filter((r) => r.outcome === "refused");
  if (bad.length > 0) return refuse(`nothing was tagged: ${bad.map((r) => r.message).join("; ")}`, bad);

  const summary = await applyAsRun(
    project,
    { documents: [...steps].map(([path, s]) => ({ path, steps: s })) },
    {
      dryRun: options.dryRun,
      yes: options.yes,
      confirm: options.confirm,
      lock: options.lock,
      now: options.now,
      observe: options.observe,
      command: acting.tool,
      args: [...targets.keys(), ...tagArgs(set), ...(remove ?? []).flatMap((k) => ["--remove", k]), ...(inherit ?? []).flatMap((k) => ["--inherit", k])],
      actor: "person",
      allowDirty: options.allowDirty ?? true,
      ...(options.ownWritesAreClean ? { ownWritesAreClean: true } : {}),
      review: (written, run) => {
        for (const s of written.rules.skipped) run.error(s.message, formatAddress(s.documentId, s.ruleId));
      },
    },
  );
  const final = [...targets.values()].map(({ target, localId, document }, i): TagResult => {
    const result = results[i]!;
    const { path } = document!;
    const file = result.outcome === "tagged" ? summary.filesSkipped.find((f) => f.path === path) : undefined;
    const rule = summary.rules.skipped.find((s) => formatAddress(s.documentId, s.ruleId) === target);
    const why = file ? `${file.path}: ${file.message}` : rule ? rule.message : summary.outcome === "declined" && result.outcome === "tagged" ? "the change was not confirmed: this folder is not in a Git repository, so it needs --yes" : null;
    if (why !== null) return { target, outcome: "refused", tags: {}, message: why };
    return { ...result, tags: tagsFor(after.get(path)!, localId) };
  });
  return { command: "tag", ok: !writeFailed(summary) && final.every((r) => r.outcome !== "refused"), results: final, message: null, notes, write: summary };
}
