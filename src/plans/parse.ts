/**
 * One plan file as text, read into its parts. Pure and tolerant: a plan is
 * written by hand or by an agent, so whatever is missing or not as the
 * template has it becomes a problem in words, and the rest is still read
 * (VIEW-04). The template is in the planning skill (.claude/skills/spec-plan).
 */
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes, RootContent } from "mdast";
import { DOCUMENT_ID_PATTERN, LOCAL_ID_PATTERN } from "../documents/index.ts";

export const PLAN_STATUSES = ["draft", "approved", "done"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** A line of a slice other than its rules, such as `Files:`. `name` is null for text that names nothing. */
export interface PlanDetail {
  readonly name: string | null;
  /** Markdown, as written. */
  readonly text: string;
}

export interface ParsedSlice {
  /** The number in its heading; null when it has none. */
  readonly number: number | null;
  readonly title: string;
  /** The addresses its `Rules:` line names, each once, in order. */
  readonly addresses: readonly string[];
  readonly details: readonly PlanDetail[];
}

export interface ParsedPlan {
  readonly title: string;
  readonly status: PlanStatus | null;
  /** `YYYY-MM-DD`, from the `Written:` line, or else from the file's name. */
  readonly written: string | null;
  /** When it was finished: the date beside `Status: done`, or a `Finished:` line. */
  readonly finished: string | null;
  readonly slices: readonly ParsedSlice[];
  /** What is not as a plan has it, in words. */
  readonly problems: readonly string[];
}

const DATE = /\d{4}-\d{2}-\d{2}/;
// The look-behind also keeps a long word from being tried again at each of its letters.
const ADDRESS = new RegExp(`(?<![A-Za-z0-9_.-])${inner(DOCUMENT_ID_PATTERN)}#${inner(LOCAL_ID_PATTERN)}`, "g");
const HEADER = /^[\s>*_-]*(status|written|finished|done|completed|closed)[*_]*\s*:[\s*_]*(.*?)[\s*_]*$/i;
const FIELD = /^[*_]*([A-Za-z][A-Za-z ]{0,30}?)[*_]*:[*_]*(?:\s+|$)([\s\S]*)$/;

function inner(pattern: RegExp): string {
  return pattern.source.replace(/^\^|\$$/g, "");
}

/** The first real calendar date in a text. */
function dateIn(text: string): string | null {
  const found = DATE.exec(text)?.[0];
  if (found === undefined) return null;
  const date = new Date(`${found}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(found) ? found : null;
}

const quoted = (text: string): string => JSON.stringify(text.length > 80 ? `${text.slice(0, 79)}…` : text);

function plain(node: Nodes): string {
  if ("value" in node) return node.value;
  return "children" in node ? (node.children as Nodes[]).map(plain).join("") : "";
}

/** The source of nodes, from the start of the first to the end of the last. */
function sourceOf(text: string, nodes: readonly Nodes[]): string {
  const from = nodes[0]?.position?.start.offset;
  const to = nodes.at(-1)?.position?.end.offset;
  return from === undefined || to === undefined ? "" : text.slice(from, to);
}

/** The addresses in a `Rules:` line, and what else is in it that is none. */
function addressesIn(value: string): { addresses: string[]; other: string[] } {
  const addresses = [...new Set(value.match(ADDRESS) ?? [])];
  const other = value
    .replace(ADDRESS, ",")
    .split(/[,;`\n]/)
    .map((part) => part.trim())
    .filter((part) => part !== "" && !/^(?:and|none|nothing|-)?\.?$/i.test(part));
  return { addresses, other };
}

function parseSlice(text: string, heading: string, body: readonly RootContent[], problems: string[]): ParsedSlice {
  const m = /^(\d{1,6})[.)]?\s+(\S[\s\S]*)$/.exec(heading);
  const number = m ? Number(m[1]) : null;
  const title = m ? m[2]! : heading;
  const name = number === null ? quoted(title) : `Slice ${number}`;
  if (number === null) problems.push(`The slice ${name} has no number in its heading.`);
  const addresses = new Set<string>();
  const details: PlanDetail[] = [];
  let named = false;
  for (const node of body) {
    if (node.type !== "list") {
      details.push({ name: null, text: sourceOf(text, [node]) });
      continue;
    }
    for (const item of node.children) {
      const source = sourceOf(text, item.children);
      const field = FIELD.exec(source);
      if (field?.[1]!.toLowerCase() !== "rules") {
        details.push(field ? { name: field[1]!, text: field[2]!.trim() } : { name: null, text: source });
        continue;
      }
      named = true;
      const found = addressesIn(field![2]!);
      for (const address of found.addresses) addresses.add(address);
      for (const other of found.other) problems.push(`${name} names ${quoted(other)}, which is not a rule's address.`);
    }
  }
  if (!named) problems.push(`${name} has no \`Rules:\` line.`);
  return { number, title, addresses: [...addresses], details };
}

/** Reads a plan. `name` is the file's name without its extension. Never throws for what a file holds. */
export function parsePlan(source: string, name: string): ParsedPlan {
  const text = source.replace(/^\uFEFF/, "");
  const nodes = fromMarkdown(text).children;
  const problems: string[] = [];

  const heading = nodes.find((n) => n.type === "heading" && n.depth === 1);
  const title = heading ? plain(heading).trim() : "";
  if (title === "") problems.push("It has no title: a first line such as `# What this delivers`.");

  // The header lines stand above the first section. Code is an example of a plan, not one.
  const firstSection = nodes.findIndex((n) => n.type === "heading" && n.depth === 2);
  const header = new Map<string, string>();
  for (const node of firstSection < 0 ? nodes : nodes.slice(0, firstSection)) {
    if (node.type !== "paragraph" && node.type !== "list") continue;
    for (const line of sourceOf(text, [node]).split(/\r\n?|\n/)) {
      const m = HEADER.exec(line.slice(0, 300));
      if (m && !header.has(m[1]!.toLowerCase())) header.set(m[1]!.toLowerCase(), m[2]!);
    }
  }

  const given = header.get("status") ?? "";
  const word = /^[a-z]+/i.exec(given)?.[0].toLowerCase();
  const status = PLAN_STATUSES.find((s) => s === word) ?? null;
  if (given === "") problems.push("It has no status: a line such as `Status: draft`, `Status: approved` or `Status: done`.");
  else if (status === null) problems.push(`Its status is ${quoted(given)}, which is not draft, approved or done.`);

  const writtenLine = header.get("written");
  const written = dateIn(writtenLine ?? "") ?? dateIn(/^\d{4}-\d{2}-\d{2}/.exec(name)?.[0] ?? "");
  if (written === null) problems.push("It has no date: a line such as `Written: 2026-01-31`, or the date at the start of the file's name.");
  else if (writtenLine !== undefined && dateIn(writtenLine) === null) problems.push(`Its \`Written:\` line holds no date, so the one in the file's name is shown.`);

  const finishedLine = ["finished", "done", "completed", "closed"].map((k) => header.get(k)).find((v) => v !== undefined);
  const finished = status === "done" ? (dateIn(finishedLine ?? "") ?? dateIn(given)) : null;

  const slices: ParsedSlice[] = [];
  const start = nodes.findIndex((n) => n.type === "heading" && n.depth === 2 && plain(n).trim().toLowerCase() === "slices");
  if (start < 0) problems.push("It has no `## Slices` section, so no rules are known.");
  else {
    const after = nodes.slice(start + 1);
    const end = after.findIndex((n) => n.type === "heading" && n.depth <= 2);
    const section = end < 0 ? after : after.slice(0, end);
    const heads = section.flatMap((n, i) => (n.type === "heading" && n.depth === 3 ? [i] : []));
    if (heads.length === 0) problems.push("Its `## Slices` section has no slice: a heading such as `### 1. Name`.");
    heads.forEach((at, i) => slices.push(parseSlice(text, plain(section[at]!).trim(), section.slice(at + 1, heads[i + 1]), problems)));
  }

  return { title: title === "" ? name : title, status, written, finished, slices, problems };
}
