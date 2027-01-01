/**
 * The inbox (UI-02 to UI-04) and the decisions made in it. Thin on purpose:
 * the lists are `loadReview`'s, which `speckeeper status --json` prints, and
 * each action is the function its CLI command calls, through the same safe
 * write. What is added here is what only a page needs.
 */
import type { FastifyInstance } from "fastify";
import { agreedBlock, dismissCheck, isWaiting, loadTestPairs, pairPhrase } from "../checks/index.ts";
import type { TestBlock, TestPair } from "../checks/index.ts";
import { fileStates, openRepository } from "../git/index.ts";
import { ConfigError } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { confirmRules, editAndConfirmRule, rejectRule, resolveDispute, setReviewMode } from "../review/index.ts";
import type { ReviewModel, ReviewRule } from "../review/index.ts";
import { LockHeldError } from "../write/index.ts";
import type { WriteSummary } from "../write/index.ts";
import { HttpError, mutation, read, scoped } from "./app.ts";
import { MAX_EXCERPT_LINES, MAX_EXCERPT_LINE_LENGTH, currentProject } from "./extras.ts";
import { disputingRun, writingRun } from "./run-history.ts";
import { API } from "./shared/api.ts";
import {
  ConfirmRequestSchema,
  ConfirmResponseSchema,
  DismissTestCheckRequestSchema,
  DismissTestCheckResponseSchema,
  EditRequestSchema,
  EditResponseSchema,
  InboxResponseSchema,
  RejectRequestSchema,
  RejectResponseSchema,
  ResolveRequestSchema,
  ResolveResponseSchema,
  ReviewModeRequestSchema,
  ReviewModeResponseSchema,
  TestChecksResponseSchema,
} from "./shared/model.ts";
import type { Document, DomainEntryRef, InboxItem, InboxKind, InboxResponse, Review, Rule, TestCheck, TestExcerpt, TestFinding, TestChecksResponse, Undo } from "./shared/model.ts";
import type { Snapshot } from "./snapshot.ts";
import type { FastifyRequest } from "fastify";
import type { ProjectHost } from "./projects.ts";

// The browser's copy of the review model (shared/model.ts) and the one
// `status --json` prints (src/review/schema.ts) are the same type, or this
// file does not compile.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _sameReview: Same<ReviewModel, Review> = true;
void _sameReview;

/**
 * The items of the inbox in the order of REV-01: disputes, known regressions,
 * rules worth confirming, hand-edited rules, and in review mode `all` the
 * other observed rules. A rule on several lists is an item of the first.
 * Findings about tests come after the regressions, one item for each.
 */
export function inboxItems(review: ReviewModel, snapshot: Snapshot, pairs: readonly TestPair[] = [], findings: ReadonlyMap<TestPair, TestFinding> = new Map()): InboxItem[] {
  const checksOf = (address: string): TestCheck[] => pairs.filter((p) => p.address === address).map(wireCheck);
  const lists: readonly [InboxKind, readonly ReviewRule[]][] = [
    ["dispute", review.disputes],
    ["regression", review.regressions],
    ["worth-confirming", review.worthConfirming],
    ["hand-edited", review.handEdited],
    ["awaiting-review", review.awaitingReview],
  ];
  const candidates = new Map(review.worthConfirming.map((c) => [c.address, c]));
  const seen = new Set<string>();
  const items: InboxItem[] = [];
  const blockedBy = (document: Document | undefined): string | null => (document && !document.writable ? `${document.path} has problems that make it read-only; \`speckeeper check\` names them` : null);
  const addFindings = (): void => {
    for (const [pair, test] of findings) {
      const document = snapshot.byKey.get(pair.documentId);
      items.push({
        id: `test-check:${pair.address}:${pair.path}::${pair.name}`,
        kind: "test-check",
        address: pair.address,
        documentId: pair.documentId,
        docKey: document?.key ?? pair.documentId,
        docTitle: document?.title ?? pair.documentId,
        text: pair.text,
        reason: null,
        signals: [],
        rule: document?.rules.find((x) => x.address === pair.address) ?? null,
        runId: null,
        rewrite: null,
        // The rule itself is not decided on here. A finding is dismissed, or goes when the rule or the test changes.
        actions: { confirm: false, edit: false, reject: false, resolve: false },
        blocked: blockedBy(document),
        domain: null,
        test,
        testChecks: checksOf(pair.address),
      });
    }
  };
  for (const [kind, rules] of lists) {
    if (kind === "worth-confirming") addFindings();
    for (const r of rules) {
      if (seen.has(r.address)) continue;
      seen.add(r.address);
      // A document with a usable ID is keyed by it (snapshot.ts).
      const document = snapshot.byKey.get(r.documentId);
      const rule = document?.rules.find((x) => x.address === r.address) ?? null;
      const decided = kind === "dispute" || kind === "regression";
      const blocked = blockedBy(document);
      const open = !decided && blocked === null;
      const candidate = candidates.get(r.address);
      items.push({
        id: `${kind}:${r.address}`,
        kind,
        address: r.address,
        documentId: r.documentId,
        docKey: document?.key ?? r.documentId,
        docTitle: document?.title ?? r.documentId,
        text: r.text,
        reason: candidate?.reason ?? null,
        signals: candidate ? [...candidate.signals] : [],
        rule,
        // What put it here: the run that raised the dispute, or the one that wrote the rule.
        runId: decided ? disputingRun(rule?.runs) : writingRun(rule?.runs),
        rewrite: null,
        actions: { confirm: open, edit: open, reject: open, resolve: decided && blocked === null },
        blocked,
        // What the dispute puts at stake in the domain model (ONT-03). It is named, and nothing is asked about it.
        domain: decided ? affectedDomain(snapshot, rule) : null,
        test: null,
        testChecks: checksOf(r.address),
      });
    }
  }
  return items;
}

/**
 * The concepts and actors a disputed rule is tied to, straight from the
 * `Model` YAML and the rule's own words, and the other invariant rules of
 * those concepts: what has to go on holding however the dispute is settled.
 * Null without a readable model.
 */
export function affectedDomain(snapshot: Snapshot, rule: Rule | null): InboxItem["domain"] {
  const { domain } = snapshot;
  if (!rule?.domain || domain.document === null || !domain.readable) return null;
  type Via = NonNullable<InboxItem["domain"]>["entries"][number]["via"][number];
  const entries = new Map<string, DomainEntryRef & { via: Via[] }>();
  const tie = (entry: DomainEntryRef, how: Via): void => {
    const known = entries.get(entry.slug);
    if (!known) entries.set(entry.slug, { ...entry, via: [how] });
    else if (!known.via.includes(how)) known.via.push(how);
  };
  for (const entry of rule.domain.invariantOf) tie(entry, "invariant");
  for (const transition of rule.domain.transitionOf) tie(transition.concept, "transition");
  for (const entry of rule.domain.mentions) tie(entry, "mention");

  const invariants = new Map<string, NonNullable<InboxItem["domain"]>["invariants"][number]>();
  for (const concept of domain.concepts) {
    if (!entries.has(concept.slug)) continue;
    for (const pointer of concept.invariants) {
      const ref = pointer.inForce === null || pointer.inForce === rule.address ? undefined : domain.rules[pointer.inForce];
      if (!ref || ref.address === null) continue;
      const known = invariants.get(ref.address);
      if (known) known.concepts.push(concept.name);
      else invariants.set(ref.address, { address: ref.address, docKey: ref.docKey, ruleKey: ref.ruleKey, label: ref.label, concepts: [concept.name] });
    }
  }
  return { entries: [...entries.values()], invariants: [...invariants.values()] };
}

function wireCheck(pair: TestPair): TestCheck {
  return { path: pair.path, name: pair.name, state: pair.state, phrase: pairPhrase(pair), checkedOn: pair.record?.day ?? null, wholeFile: pair.block?.wholeFile ?? false };
}

/** A test as the page shows it. Of one that stands in several places only the first is shown, and said to be shortened. */
function excerpt(block: TestBlock, commit: string | null): TestExcerpt {
  const [from, to] = block.ranges[0]!;
  const all = block.text.split("\n").slice(0, to - from + 1);
  const lines = all.slice(0, MAX_EXCERPT_LINES).map((l) => l.slice(0, MAX_EXCERPT_LINE_LENGTH));
  return { startLine: from, lines, commit, truncated: block.ranges.length > 1 || all.length > MAX_EXCERPT_LINES || all.some((l) => l.length > MAX_EXCERPT_LINE_LENGTH) };
}

/** The findings that wait for a person, each with the test when it last checked the rule, from Git, and as it is now (CHECK-04). */
async function waitingFindings(project: Project, pairs: readonly TestPair[]): Promise<Map<TestPair, TestFinding>> {
  const found = new Map<TestPair, TestFinding>();
  for (const pair of pairs.filter(isWaiting)) {
    const record = pair.record!;
    const before = await agreedBlock(project, pair);
    found.set(pair, {
      path: pair.path,
      name: pair.name,
      result: record.result === "no-longer" ? "no-longer" : "cannot-tell",
      phrase: pairPhrase(pair),
      reason: record.reason ?? "",
      day: record.day,
      model: record.model,
      quotedLines: [...new Set((record.quotes ?? []).flatMap((q) => Array.from({ length: q.lines[1] - q.lines[0] + 1 }, (_, i) => q.lines[0] + i)))],
      wholeFile: pair.block!.wholeFile,
      before: before === null ? null : excerpt(before.block, before.commit),
      beforeMissing: before !== null ? null : record.agreed === undefined ? "first-comparison" : "not-in-git",
      testUnchanged: record.agreed === record.test,
      now: excerpt(pair.block!, null),
      digests: { rule: record.rule, examples: record.examples, test: record.test },
    });
  }
  return found;
}

/** Which of the files an action wrote Git can bring back. */
async function undoFor(project: Project, summary: WriteSummary): Promise<Undo> {
  const files = summary.outcome === "written" ? [...summary.filesWritten] : [];
  const repository = await openRepository(project.projectRoot);
  if (!repository) return { git: false, restorable: [], unrestorable: files };
  const states = await fileStates(repository, files);
  // A file the write removed has no state: it was tracked or it is simply gone.
  const untracked = (path: string): boolean => states.get(path) === "untracked";
  return { git: true, restorable: files.filter((f) => !untracked(f)), unrestorable: files.filter(untracked) };
}

export function registerInbox(app: FastifyInstance, host: ProjectHost): void {
  type After = (project: Project, summary: WriteSummary) => Promise<{ filesWritten: string[]; undo: Undo; revision: string }>;
  /** Runs an action on the request's project as it is on disk now, and tells every page that has it open afterwards. */
  const act = async <T>(request: FastifyRequest, work: (project: Project, after: After, revision: () => Promise<string>) => Promise<T>): Promise<T> => {
    const { workspace } = await host.of(request);
    const revision = async (): Promise<string> => (await workspace.snapshot()).revision;
    const after: After = async (project, summary) => ({
      filesWritten: summary.outcome === "written" ? [...summary.filesWritten] : [],
      undo: await undoFor(project, summary),
      revision: await revision(),
    });
    try {
      return await work(await currentProject(workspace.location), after, revision);
    } catch (e) {
      // Another command is writing, or project.toml is not usable: the person can do something about both.
      if (e instanceof LockHeldError) throw new HttpError(409, "failed", e.message);
      if (e instanceof ConfigError) throw new HttpError(409, "failed", e.message);
      throw e;
    } finally {
      workspace.refresh();
    }
  };

  read(app, scoped(API.inbox), InboxResponseSchema, async (request): Promise<InboxResponse> => {
    const { workspace } = await host.of(request);
    const snapshot = await workspace.snapshot();
    if (!snapshot.review) throw new HttpError(409, "failed", snapshot.problem ?? "the review lists could not be read");
    const project = await currentProject(workspace.location).catch(() => null);
    // Without valid settings the exclusions are unknown, so no test is read (PRV-01).
    const pairs = project === null ? [] : await loadTestPairs(project);
    const findings = project === null ? new Map<TestPair, TestFinding>() : await waitingFindings(project, pairs);
    return {
      revision: snapshot.revision,
      review: snapshot.review,
      items: inboxItems(snapshot.review, snapshot, pairs, findings),
      git: (await openRepository(workspace.location.projectRoot)) !== null,
      configured: project?.configured ?? false,
    };
  });

  read(app, scoped(API.testChecks), TestChecksResponseSchema, async (request): Promise<TestChecksResponse> => {
    const { workspace } = await host.of(request);
    const { address } = request.query as { address?: unknown };
    if (typeof address !== "string" || address === "") throw new HttpError(400, "invalid-request", "name the rule with ?address=");
    const project = await currentProject(workspace.location).catch(() => null);
    return { address, checks: project === null ? [] : (await loadTestPairs(project)).filter((p) => p.address === address).map(wireCheck) };
  });

  // `yes` only stands in for the question the CLI asks when there is no Git
  // to undo with; the page asks it first and says so with `acceptNoUndo`.
  mutation(app, scoped(API.confirm), { body: ConfirmRequestSchema, response: ConfirmResponseSchema }, (body, request) =>
    act(request, async (project, after) => {
      const targets = body.targets.map((t) => (t.expectText === undefined ? { address: t.address } : { address: t.address, expectText: t.expectText }));
      const report = await confirmRules(project, targets, { yes: body.acceptNoUndo === true });
      return { ok: report.ok, results: [...report.results], ...(await after(project, report.write)) };
    }),
  );

  mutation(app, scoped(API.edit), { body: EditRequestSchema, response: EditResponseSchema }, (body, request) =>
    act(request, async (project, after) => {
      const report = await editAndConfirmRule(project, { address: body.address, text: body.text, expectText: body.expectText }, { yes: body.acceptNoUndo === true });
      return { ok: report.ok, address: report.address, outcome: report.outcome, message: report.message, reworded: report.reworded !== null, ...(await after(project, report.write)) };
    }),
  );

  mutation(app, scoped(API.reject), { body: RejectRequestSchema, response: RejectResponseSchema }, (body, request) =>
    act(request, async (project, after) => {
      const reason = body.reason?.trim();
      if (reason !== undefined && /[\r\n]/.test(reason)) throw new HttpError(400, "invalid-request", "the reason must be one line of text");
      const report = await rejectRule(
        project,
        { address: body.address, ...(body.expectText === undefined ? {} : { expectText: body.expectText }), ...(reason ? { reason } : {}) },
        { yes: body.acceptNoUndo === true },
      );
      return {
        ok: report.ok,
        address: report.address,
        rejected: report.rejected,
        message: report.message,
        removed: report.removed && { text: report.removed.text, examples: [...report.removed.examples] },
        unreadSources: [...report.unreadSources],
        ...(await after(project, report.write)),
      };
    }),
  );

  // `speckeeper resolve` (GIT-06). It calls no model (PRV-02) and, like the other decisions, writes to a spec file
  // with uncommitted changes: a dispute was raised by a sync that has just written there.
  mutation(app, scoped(API.resolve), { body: ResolveRequestSchema, response: ResolveResponseSchema }, (body, request) =>
    act(request, async (project, after) => {
      const { resolution } = body;
      const oneLine = (text: string | undefined, what: string): string | undefined => {
        if (text !== undefined && (/[\r\n\u2028\u2029]/.test(text) || text.trim() === "")) throw new HttpError(400, "invalid-request", `${what} must be one line of text`);
        return text?.trim();
      };
      const report = await resolveDispute(
        project,
        {
          address: body.address,
          expectText: body.expectText,
          resolution:
            resolution.kind === "regression"
              ? { kind: "regression" }
              : resolution.kind === "dismiss"
                ? { kind: "dismiss", reason: oneLine(resolution.reason, "the reason")! }
                : { kind: "intended", text: oneLine(resolution.text, "the new text"), example: oneLine(resolution.example, "the example") },
        },
        { yes: body.acceptNoUndo === true },
      );
      return {
        ok: report.ok,
        address: report.address,
        resolution: report.resolution,
        resolved: report.resolved,
        message: report.message,
        replacement: report.replacement,
        retired: report.retired,
        ...(await after(project, report.write)),
      };
    }),
  );

  // `speckeeper recheck <address> --dismiss` (CHECK-04). Like the other decisions here it asks no model.
  mutation(app, scoped(API.dismissTestCheck), { body: DismissTestCheckRequestSchema, response: DismissTestCheckResponseSchema }, (body, request) =>
    act(request, async (project, after) => {
      const { address, path, name, reason, expect } = body;
      const report = await dismissCheck(project, { address, test: { path, name }, reason, expect }, { yes: body.acceptNoUndo === true });
      return { ok: report.ok, address, dismissed: report.dismissed, message: report.message, ...(await after(project, report.write)) };
    }),
  );

  mutation(app, scoped(API.reviewMode), { body: ReviewModeRequestSchema, response: ReviewModeResponseSchema }, (body, request) =>
    act(request, async (project, _after, revision) => {
      const report = await setReviewMode(project, body.mode);
      return { ok: true as const, mode: report.mode, changed: report.changed, revision: await revision() };
    }),
  );
}
