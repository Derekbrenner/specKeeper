import { MAX_DAILY_LIMIT_USD, MIN_DAILY_LIMIT_USD, changeUpkeep, describeUpkeep, runUpkeep, turnOffUpkeep, turnOnUpkeep, upkeepStatus } from "../upkeep/index.ts";
import type { LocalCopy, UpkeepReport, UpkeepStatus, UpkeepTerms } from "../upkeep/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { commitName, plural, printable } from "./text.ts";
import { parseFlags } from "./write.ts";

/** What turning it on means, shown before anybody can agree to it. */
function formatTerms(terms: UpkeepTerms): string {
  return printable(
    [
      `Upkeep of ${terms.branch} on ${terms.remote}, for this project, on this computer:`,
      `  Sends: ${terms.sends}`,
      `  Commits: ${terms.commits}`,
      `  Pushes: ${terms.pushes}`,
      `  Daily limit: $${terms.dailyLimitUsd.toFixed(2)}, which --limit <usd> changes. ${terms.spends}`,
      `  Runs: ${terms.runs}`,
      `  Starts: after ${commitName(terms.start)}. What is on ${terms.branch} already is not audited.`,
      "",
    ].join("\n"),
  );
}

function formatDue(due: UpkeepReport["due"]): string[] {
  return [...(due.commits > 0 ? [plural(due.commits, "commit")] : []), ...(due.renewal ? ["stale citations still to renew"] : []), ...(due.rechecks ? ["tests still to compare with their rules"] : [])];
}

function formatLocal(branch: string, local: LocalCopy | null): string[] {
  if (local?.kind === "moved") return [`Your ${branch} was moved forward to ${commitName(local.to)}.`];
  if (local?.kind === "left") return [`Your ${branch} was left alone: ${local.reason}.`, `  To catch up: ${local.suggest}`];
  return [];
}

const TITLES: Partial<Record<UpkeepReport["outcome"], string>> = {
  paused: "Paused",
  cancelled: "Stopped",
  "not-analyzed": "Not analyzed",
  refused: "Not pushed",
  gap: "Gap",
  failed: "Failed",
};

export function formatUpkeepReport(report: UpkeepReport): string {
  const sentence = (text: string | null): string => (text === null ? "" : `${text[0]!.toUpperCase()}${text.slice(1)}.`);
  const branch = report.branch ?? "";
  const lines: string[] = [];
  if (report.outcome === "off" || report.outcome === "busy") lines.push(sentence(report.reason));
  else if (report.outcome === "nothing-due") lines.push(`Nothing due: ${report.reason}. Nothing was sent to a model.`);
  else if (report.outcome === "pushed") lines.push(`Pushed ${commitName(report.commit)} to ${branch} on ${report.remote}.`);
  else if (report.ok) lines.push(sentence(report.reason));
  else lines.push(`${TITLES[report.outcome]}: ${report.reason}.`);
  if (report.range !== null) lines.push(`Range: ${commitName(report.range.from)} to ${commitName(report.range.to)}`);
  const list = (title: string, items: readonly string[]): void => {
    if (items.length > 0) lines.push(`${title}:`, ...items.map((i) => `  ${i}`));
  };
  list(report.outcome === "pushed" ? "Files changed" : "Files changed, not on the branch yet", report.files);
  list("Disputed, to settle in the inbox", report.disputes);
  list("Citations renewed", report.renewed);
  list("Tests that no longer check their rule, or where it cannot be told, to look at in the inbox", report.rechecked.filter((c) => c.result !== "still-checks").map((c) => `${c.address}, ${c.path} "${c.name}": ${c.reason}`));
  list("Not looked at", report.notAnalyzed.map((n) => `${n.what}: ${n.reason}`));
  const due = formatDue(report.due);
  if (due.length > 0) lines.push(`Still due: ${due.join(", ")}.`);
  lines.push(...formatLocal(branch, report.local));
  for (const run of report.runs) lines.push(`Run: ${run}`);
  if (report.runs.length > 0) lines.push(`Cost: ${report.spent.unknown ? "about " : ""}$${report.spent.usd.toFixed(4)}${report.spent.unknown ? "; some request did not say what it cost and counts as its estimate" : ""}`);
  return printable(lines.join("\n") + "\n");
}

export function formatUpkeepStatus(status: UpkeepStatus): string {
  if (!status.enabled) return "Upkeep is off. `speckeeper upkeep --on <branch>` shows what it does and turns it on.\n";
  const { lastAttempt: last, standing, spentToday } = status;
  const due = formatDue(status.due);
  const failed = last !== null && last.outcome in TITLES;
  const nothing = standing === "paused" ? `Nothing was due at the last fetch, ${commitName(status.tip)}; nobody looks while it is paused.` : `Nothing due as of the last fetch, ${commitName(status.tip)}.`;
  const lines = [
    `Upkeep is on for ${status.branch} on ${status.remote}${standing === "paused" ? ", and paused. `speckeeper upkeep --resume` goes on" : ""}.`,
    `Audited up to ${commitName(status.audited)}, ${status.auditedAt}.`,
    due.length > 0 ? `Due: ${due.join(", ")}.` : failed ? "What is due is not known: the last run did not finish." : nothing,
    ...(last?.left != null && !failed ? [`Left by the last run: ${last.left}`] : []),
    ...(standing === "limit" ? ["Stopped by the daily limit. The first run tomorrow goes on, or one after `speckeeper upkeep --limit <usd>`."] : []),
    `Spent today: ${spentToday.unknown ? "about " : ""}$${spentToday.usd.toFixed(2)} of $${status.dailyLimitUsd!.toFixed(2)}${spentToday.unknown ? "; some request did not say what it cost and counts as its estimate" : ""}.`,
    ...(last === null ? ["It has not run yet."] : [`Last run: ${last.at}, ${last.outcome}${last.reason === null ? "" : `: ${last.reason}`}`]),
    ...formatLocal(status.branch ?? "", status.localBehind),
  ];
  return printable(lines.join("\n") + "\n");
}

function parseLimit(text: string): number {
  const limit = Number(text.replace(/^\$/, ""));
  if (!/^\$?\d+(\.\d+)?$/.test(text) || limit < MIN_DAILY_LIMIT_USD || limit > MAX_DAILY_LIMIT_USD) throw new UsageError(`--limit takes dollars a day, from ${MIN_DAILY_LIMIT_USD} to ${MAX_DAILY_LIMIT_USD}, not ${JSON.stringify(text)}`);
  return limit;
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: {
      on: { type: "string" },
      off: { type: "boolean", default: false },
      status: { type: "boolean", default: false },
      pause: { type: "boolean", default: false },
      resume: { type: "boolean", default: false },
      limit: { type: "string" },
      remote: { type: "string" },
      yes: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    allowPositionals: false,
    strict: true,
  });
  if ([values.on !== undefined, values.off, values.status, values.pause, values.resume].filter(Boolean).length > 1) throw new UsageError("give one of --on, --off, --status, --pause and --resume");
  if (values.limit !== undefined && (values.off || values.status || values.pause || values.resume)) throw new UsageError("--limit goes with --on, or alone to change the limit");
  const limit = values.limit === undefined ? undefined : parseLimit(values.limit);
  if (values.on === undefined && (values.remote !== undefined || values.yes)) throw new UsageError("--remote and --yes go with --on");
  const project = await resolveProject(io.cwd);
  const env = io.env;
  const print = (value: object, text: string): void => io.stdout(values.json ? JSON.stringify(value, null, 2) + "\n" : text);

  if (values.status) {
    const status = await upkeepStatus(project, { env });
    print(status, formatUpkeepStatus(status));
    return EXIT_OK;
  }
  if (values.off) {
    const was = await turnOffUpkeep(project, { env });
    print({ command: "upkeep", ok: true, enabled: false, changed: was }, was ? "Upkeep is off. Nothing more is audited or pushed.\n" : "Upkeep was off already.\n");
    return EXIT_OK;
  }
  if (values.on === undefined && (values.pause || values.resume || limit !== undefined)) {
    changeUpkeep(project, limit !== undefined ? { dailyLimitUsd: limit } : { paused: values.pause }, { env });
    const said = limit !== undefined ? `The daily limit of upkeep is $${limit.toFixed(2)} now. What was audited stays known.\n` : values.pause ? "Upkeep is paused. Nothing more is fetched, sent or pushed until `speckeeper upkeep --resume`; commits stay due.\n" : "Upkeep goes on. The next run takes up what is due.\n";
    print({ command: "upkeep", ok: true, enabled: true, ...(limit !== undefined ? { dailyLimitUsd: limit } : { paused: values.pause }) }, said);
    return EXIT_OK;
  }
  if (values.on !== undefined) {
    const terms = await describeUpkeep(project, values.on, { remote: values.remote, dailyLimitUsd: limit, env });
    io.stderr(formatTerms(terms));
    const agreed = values.yes || (io.ask !== undefined && (await io.ask("Turn upkeep on?")));
    if (!agreed) {
      if (io.ask === undefined) io.stderr("Upkeep was not turned on. Pass --yes to agree to this.\n");
      print({ command: "upkeep", ok: false, enabled: false, terms }, "Nothing was turned on.\n");
      return EXIT_FAILED;
    }
    const result = await turnOnUpkeep(project, terms, { env });
    const name = `${terms.branch} on ${terms.remote}`;
    print({ command: "upkeep", ok: true, enabled: true, changed: result === "on", terms }, result === "on" ? `Upkeep is on for ${name}. \`speckeeper upkeep\` does the audit that is due.\n` : `Upkeep was on for ${name} already. Its daily limit is $${terms.dailyLimitUsd.toFixed(2)}.\n`);
    return EXIT_OK;
  }

  // Stopped by a person or a scheduler, it still removes its worktree.
  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const words = { fetch: "Fetching", audit: "Auditing", recheck: "Comparing tests with their rules", renew: "Renewing stale citations", push: "Pushing", "fast-forward": null };
    const report = await runUpkeep(project, {
      signal: stop.signal,
      env,
      progress: ({ step, attempt }) => {
        const text = words[step];
        if (text !== null && !values.json) io.stderr(`${text}${attempt > 1 ? ` (attempt ${attempt}, the branch moved)` : ""}\n`);
      },
    });
    print(report, formatUpkeepReport(report));
    return report.ok ? EXIT_OK : EXIT_FAILED;
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}

export const upkeepCommand: Command = {
  name: "upkeep",
  usage: "speckeeper upkeep [--on <branch> [--remote <name>] [--limit <usd>] [--yes] | --limit <usd> | --pause | --resume | --off | --status] [--json]",
  summary: "audit what reached the followed branch on the Git remote and push the spec updates to it; off until turned on",
  run,
};
