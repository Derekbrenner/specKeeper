/**
 * The two questions an import of mapped features asks (NEW-15). First what
 * the code of a feature shows, a part of its files at a time: findings, which
 * cite the code. Then, with everything that was found in view, what of it is
 * a product decision (NEW-20): rules, which name the findings they rest on
 * and get their citations from them (NEW-21).
 */
import type { OutboundItem } from "./outbound.ts";
import { DATA_RULES, DECISION_GUIDE, KIND_GUIDE, LEVEL_GUIDE, citing, featureList, numbered, part, ruleText, tagger } from "./prompts.ts";
import type { FeatureLine, KnownRule } from "./prompts.ts";
import type { RequestType } from "./provider.ts";
import { MIN_RULES_FOR_SUBSECTIONS, ReadingResponseSchema, WritingResponseSchema } from "./schema.ts";
import type { ReadingResponse, WritingResponse } from "./schema.ts";
import type { CheckedFinding } from "./verify.ts";

export interface ReadingInput {
  /** The feature the files belong to. */
  readonly feature: FeatureLine;
  /** Every feature of the project, that one included (NEW-13). */
  readonly features: readonly FeatureLine[];
  readonly files: readonly OutboundItem[];
  /** Which of several requests about the feature this is. Left out when there is one. */
  readonly part?: { readonly number: number; readonly of: number } | undefined;
}

export interface WritingInput {
  /** The feature to write about; null for the project's implementation document. */
  readonly feature: FeatureLine | null;
  readonly features: readonly FeatureLine[];
  /** All of them, in the order `composeRules` numbers them. */
  readonly findings: readonly CheckedFinding[];
  /** Rules the document has already (NEW-05). */
  readonly own: readonly KnownRule[];
  /** Rules of the other documents of this import. */
  readonly others: readonly KnownRule[];
  /** Only when the developer set a limit. */
  readonly maxRules?: number | undefined;
  /** The names of the sub-sections the feature's document has already (NEW-27). */
  readonly subsections?: readonly string[] | undefined;
}

const READER = `You read source code for SpecKeeper, a tool that keeps a written specification true to a project's code. You answer once, with structured output only. You have no other tools and need none.

${DATA_RULES}

You give findings. A finding is a short statement of something the code does. It is not a rule of the specification: another step sees the findings from all files of the feature together and decides what is written.

${DECISION_GUIDE}
Give findings about product decisions, and about the exact values somebody needs to run, configure or connect to the product. You see a part of the feature only: when you cannot tell whether something is a product decision or a design detail, give it, and the step that sees everything decides. Do not collect other engineering decisions.

Write findings like this:
- One finding is one sentence of plain prose on a single line, in the words of the domain.
- Say what somebody could observe from outside the code. Do not narrate the implementation, and do not name private functions, variables or data structures.
- Do not say why something is so, or that it is intended, unless the code or a test says it in words.
- State a number or a limit as the code has it, in the unit a person would use.

${citing("finding")}`;

const WRITER = `You write one document of a specification for SpecKeeper, a tool that keeps a written specification true to a project's code. Others have read the code and listed what they found. You decide what of it is a requirement and write that down. You answer once, with structured output only. You have no other tools and need none.

${DATA_RULES}

${LEVEL_GUIDE}`;

const kinds = Object.entries(KIND_GUIDE).map(([kind, meaning]) => `  ${kind}: ${meaning}.`);

const aboutFeature = (feature: FeatureLine, features: readonly FeatureLine[], tag: ReturnType<typeof tagger>): string[] => [
  "The feature:",
  tag("feature", {}, featureList([feature])),
  "All features of the project. Each has or gets a document of its own:",
  tag("features", {}, featureList(features)),
];
const END = ["", "End of the material. Answer the task stated before it."];

/** What a part of a feature's files shows (NEW-15). */
export const readingRequest: RequestType<ReadingInput, ReadingResponse> = {
  name: "read",
  schema: ReadingResponseSchema,
  items: (input) => [...input.files, part("list of features", featureList(input.features))],
  render: (input, nonce) => {
    const tag = tagger(nonce);
    return {
      system: READER,
      prompt: [
        `MARK is ${nonce}.`,
        "",
        "Task: list what the source files below show of one feature of the project.",
        "",
        ...aboutFeature(input.feature, input.features, tag),
        "- Leave behavior that belongs to another feature to that feature, also when these files show it. Say at most how this feature uses it.",
        "- The specification has these kinds of document. The findings are for the feature's behavior document, for the implementation document and for the domain document:",
        ...kinds,
        "- Look for the main behavior first: what a person can do with the feature or what it does for them, how it is controlled, on which conditions, with which limits and exceptions. Prefer what tests cover or what is public.",
        "- Give what belongs together as one finding with its conditions, not as one finding per line of code. No finding is a valid answer.",
        "- level behavior: something a person using the product would notice. Keys, buttons and gestures are behavior.",
        "- level implementation: an exact value somebody needs to run, configure or connect to the product, such as a port, a setting name or a file location. When the same code shows behavior too, give that as a finding of its own, without the value. A setting that only tunes how the product works inside is neither.",
        "- level domain: a kind of thing the product keeps or passes around, as the code defines it: what it is and what tells one from another, the states it stores and the values each can hold, what it only works out from other data, who or what acts on it, and each change from one state to another. One finding for each, citing the type, schema or table that defines it, or the code that makes the change. These are for the domain document, which holds the project's vocabulary; give the behavior as a finding of its own. A helper type or a parameter object is none.",
        "- confirm_hint: when this looks like a decision someone made that the code alone cannot justify, one sentence saying why a person should confirm it. Otherwise null.",
        "- Give no findings about code the project did not write, licenses, asset metadata or test fixtures, and list such files in left_out, unless the feature itself is such code.",
        ...(input.part ? [`- The feature's files are read over ${input.part.of} requests and this is number ${input.part.number}. Report on what is below; the other files are read in the other requests.`] : []),
        ...(input.files.some((f) => f.lines !== null) ? ["- A file with a lines attribute is given in part. Its line numbers are those of the whole file."] : []),
        "",
        ...input.files.map((f) => tag("file", { path: f.path, ...(f.lines === null ? {} : { lines: `${f.lines[0]}-${f.lines[1]}` }) }, numbered(f))),
        ...END,
      ].join("\n"),
    };
  },
};

/** A quote is there for its words and numbers; a long one adds nothing to the statement. */
const MAX_QUOTE = 300;
const findingText = (f: CheckedFinding): string =>
  [
    f.statement,
    ...f.sources.flatMap((s) => (s.quote === undefined ? [] : [`Code: ${s.quote.replace(/\s+/g, " ").slice(0, MAX_QUOTE)}`])),
    ...f.tests.map((t) => `Test: ${t.name}`),
    ...(f.confirm_hint === null ? [] : [`Looks like a decision: ${f.confirm_hint}`]),
  ].join("\n");

/** In words: a number of rules in digits reads as one to aim for (NEW-03). */
const IN_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const FEW = IN_WORDS[MIN_RULES_FOR_SUBSECTIONS] ?? "a handful of";

/** How a feature's rules are divided into sub-sections (NEW-27). What comes back is checked by `groupRules`. */
const grouping = (subsections: readonly string[]): string[] => [
  `- groups: do this last, and change no rule for it. When the rules you wrote fall into distinct parts of the feature, name each part under groups, as a heading of a few plain words such as "Placing bombs", and give each rule the name of its part as group. A rule that belongs to no part has group null; such rules are written first. When there are fewer than ${FEW} rules, or they are all about one thing, give no groups and leave every group null: a flat list is a good answer.`,
  "- A group's description is one or two sentences on what its rules have in common: what the part is, in the words of the domain. It states no requirement of its own. Whatever must hold is said by a rule, so a description has no must, never, always, at most or at least, and no number that the findings of its rules do not have. Do not move detail out of a rule into a description, and do not write a rule to fill a group.",
  "- A program checks the groups. One that no rule names is dropped. One that a single rule names, that would be the only one, or whose description is longer than two sentences or breaks the above, is not written, and its rules are written without a heading.",
  ...(subsections.length > 0 ? [`- The document is divided into these sub-sections already: ${subsections.map((n) => JSON.stringify(n)).join(", ")}. Give a rule that belongs in one of them its name as group, exactly as written here. Such a group is not listed under groups: its description stays as it is.`] : []),
];

/** Which findings of a document are requirements, as its rules (NEW-20). */
export const writingRequest: RequestType<WritingInput, WritingResponse> = {
  name: "write",
  schema: WritingResponseSchema,
  items: (input) => [
    part(`findings about ${input.feature?.name ?? "exact values"}`, input.findings.map(findingText).join("\n")),
    ...(input.own.length > 0 ? [part(`rules of ${input.own[0]!.doc}`, input.own.map(ruleText).join("\n"))] : []),
    ...(input.others.length > 0 ? [part("rules of the other documents", input.others.map((r) => r.text).join("\n"))] : []),
    ...(input.feature === null ? [] : [part("list of features", featureList(input.features))]),
  ],
  render: (input, nonce) => {
    const tag = tagger(nonce);
    const { feature } = input;
    return {
      system: WRITER,
      prompt: [
        `MARK is ${nonce}.`,
        "",
        ...(feature === null
          ? [
              "Task: write the rules of the project's implementation document from the findings below, which were made in the code of all features.",
              "",
              "- This document is the one place for exact values somebody needs to run, configure or connect to the product: ports, setting names, file locations. Those are captured here although whoever built it picked them. Ask of each: would a person who runs it, or another program that connects to it, have to know this? If not, it is an engineering decision and left out: internal limits, sizes, timings and tuning values above all.",
              "- Here one rule is one topic, such as the ports of all services or the settings of the server. It gives all exact values of its topic as the findings state them.",
              "- Controls and other behavior belong to the documents of the features. Do not repeat them here.",
              "- When nothing in the findings is of this kind, answer without rules. That is a good answer.",
            ]
          : [
              "Task: write the rules of the specification document about one feature, from the findings below. They were made in all of the feature's files.",
              "",
              ...aboutFeature(feature, input.features, tag),
              "- Leave behavior that belongs to another feature to that feature, also when findings show it. Say at most how this feature uses it.",
              "- The specification has these kinds of document. This one is behavior:",
              ...kinds,
              "- State the behavior without ports, setting names and file locations. The implementation document gives those that somebody needs. Controls stay here.",
            ]),
        "- The findings are raw material, not a list to convert. They hold everything the code does, and most of that was never asked for.",
        ...(feature === null
          ? [
              "- asked_for: do this first. Set the findings aside and list what a person who runs, configures or connects to the product has to know, each in a few words. Weigh each one: core when they cannot do so without it, extra otherwise.",
              "- Then write one rule for each topic of core values, and name every finding that belongs to it. When nothing is core, answer without rules.",
            ]
          : [
              "- asked_for: do this first. Set the findings aside and list what the person who wanted this might have asked for, each in a few words. Then weigh each one.",
              "  core: they would have said it when they first described this to the builder, and without it this would not be what they asked for. It is what the feature is and the few mechanics that make it what it is. Three things are always core, however small: a limit the user runs into and has to act on, such as how many of something there can be; a guarantee about safety, privacy or permission, such as what is never done without the user's yes; and a promise about the user's work, such as that it is reported as saved only once it is.",
              "  extra: it makes the product more complete, fair, clear or pleasant, and without it or done differently this would still be what they asked for. What they would have added only when the builder asked about a case is extra, and so is what was settled while building and trying it out. Most of what careful code does is extra.",
              "- Then write one rule for each core wish and none for an extra one, and name every finding that belongs to the rule. A finding that says how it works inside, how it looks or what happens in an unusual situation gets no rule of its own, and its content stays out of the rule's sentence. Such findings may go unnamed. When nothing is core, answer without rules.",
            ]),
        ...(input.maxRules === undefined ? [] : [`- At most ${input.maxRules} rules, the ones that matter most: the developer set this limit.`]),
        "- findings: the numbers of all findings a rule rests on. Their citations become the rule's. A program throws a rule away that names none, and one whose text states a number, in digits or in words, that none of its findings has. The example is not held to that.",
        "- Write nothing the findings do not show. Do not say why something is so, or that it is intended, unless a finding says it.",
        "- Order the rules as a reader would want to learn them.",
        "- prefix: a short tag for the behavior. Rules about the same thing share one.",
        "- example: one concrete case, from what a finding's test shows when there is one.",
        "- confirm_hint: when the rule looks like a decision someone made that the code alone cannot justify, one sentence saying why a person should confirm it. Otherwise null.",
        "- intent: what this is for, in one sentence, without invented reasons.",
        ...(feature === null ? [] : grouping(input.subsections ?? [])),
        ...(input.own.length > 0 ? ["- The document has the rules given as existing-rule already. Do not repeat them in any wording. Give only requirements they do not cover."] : []),
        ...(input.others.length > 0 ? ["- Other documents have the rules given as other-rule. What they state is not stated again here."] : []),
        "",
        ...input.own.map((r) => tag("existing-rule", { doc: r.doc, id: r.id }, ruleText(r))),
        ...input.others.map((r) => tag("other-rule", { doc: r.doc, id: r.id }, r.text)),
        ...input.findings.map((f, i) => tag("finding", { number: String(i + 1), files: [...new Set(f.sources.map((s) => s.path))].join(" ") }, findingText(f))),
        ...END,
      ].join("\n"),
    };
  },
};
