/**
 * A snapshot of the project as the workspace shows it: the wire model built
 * from one `SpecSet`. Pure and read-only; every route answers from a snapshot.
 *
 * What the spec files cannot say comes in through `Extras` (see extras.ts):
 * evidence and disputes per rule, the lists of `status`, and later the run
 * history. Nothing else in this file needs to change for them.
 */
import { basename, posix } from "node:path";
import { describeDomain } from "../authoring/index.ts";
import type { DomainListing } from "../authoring/index.ts";
import { addSizes, documentSize, emptySize, examplesFor, findMentions, formatAddress, isLocalId, sliceBytes } from "../documents/index.ts";
import type { Diagnostic as SpecDiagnostic, Span, SpecDocument, SpecItem, SpecLocation, SpecSet, VocabularyEntry } from "../documents/index.ts";
import { UNKNOWN_REVISION } from "../git/index.ts";
import { NO_EXTRAS, domainExcerptKey, statusInfo } from "./extras.ts";
import type { Extras } from "./extras.ts";
import type { ReviewModel } from "../review/index.ts";
import { toRich } from "./richtext.ts";
import type { RefTarget, RichOptions, TextMention } from "./richtext.ts";
import { MODEL_VERSION, RULE_LABELS } from "./shared/model.ts";
import type {
  Diagnostic,
  Document,
  DocumentLink,
  DocumentSummary,
  Domain,
  DomainEntryRef,
  DomainPointer,
  DomainSource,
  DomainTransition,
  LabelCounts,
  LooseItem,
  Mention,
  ProjectSummary,
  Rule,
  RuleLabel,
  RuleRef,
  Section,
  SourceExcerpt,
} from "./shared/model.ts";

export interface Snapshot {
  readonly revision: string;
  readonly summary: ProjectSummary;
  /** In reading order: product intent first, then by path. */
  readonly documents: readonly Document[];
  readonly byKey: ReadonlyMap<string, Document>;
  /** The domain model as the World view draws it (ONT-01). Without a domain document its lists are empty and `document` is null. */
  readonly domain: Domain;
  /** What `speckeeper status --json` prints, read with the snapshot. Null when it could not be read: `problem` says why. */
  readonly review: ReviewModel | null;
  /** Something beside the spec files that could not be read, in words for the page. */
  readonly problem: string | null;
}

export interface SnapshotOptions {
  /** Identifies the state of the files the set was read from. */
  readonly revision?: string;
  readonly extras?: Extras;
}

function emptyCounts(): LabelCounts {
  return { confirmed: 0, observed: 0, disputed: 0, superseded: 0, retired: 0, unknown: 0 };
}

const decoder = new TextDecoder("utf-8");

function sliceText(doc: SpecDocument, span: Span): string {
  return decoder.decode(sliceBytes(doc.bytes, span));
}

/** The text of a list item with the indentation of its continuation lines removed. */
function itemText(item: SpecItem): string {
  if (!/[\r\n]/.test(item.text)) return item.text;
  const width = item.indent.length + item.bullet.length + item.bulletGap.length;
  return item.text
    .split(/\r?\n/)
    .map((line, i) => {
      if (i === 0) return line;
      let strip = 0;
      while (strip < width && line[strip] === " ") strip += 1;
      return line.slice(strip);
    })
    .join("\n");
}

function endLine(doc: SpecDocument, item: SpecItem): number {
  if (!doc.source) return item.line;
  return Math.max(item.line, doc.source.positionOfByte(item.textSpan.end).line);
}

const byPath = (a: { path: string }, b: { path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The key of a file that has no document ID of its own to go by. */
export function fileKey(path: string): string {
  return `file:${path}`;
}

interface DocEntry {
  readonly doc: SpecDocument;
  readonly key: string;
  readonly title: string;
  readonly ruleKeys: Map<SpecItem, string>;
  /** First rule with each local ID: Requirements before History. */
  readonly ruleById: Map<string, SpecItem>;
}

interface PendingMention {
  readonly from: { readonly entry: DocEntry; readonly rule: SpecItem | null; readonly section: string | null };
  readonly to: { readonly entry: DocEntry; readonly rule: SpecItem | null };
}

interface Draft {
  readonly entry: DocEntry | null;
  readonly document: Document;
  readonly rules: Map<SpecItem, Rule>;
}

export function buildSnapshot(set: SpecSet, location: SpecLocation, options: SnapshotOptions = {}): Snapshot {
  const extras = options.extras ?? NO_EXTRAS;
  const revision = options.revision ?? "";

  // Pass 1: keys, so text can point at documents and rules.
  const entries: DocEntry[] = set.documents.map((doc) => {
    const unique = doc.id !== null && set.byId.get(doc.id)?.length === 1;
    const key = unique ? doc.id! : fileKey(doc.path);
    const rawTitle = (doc.frontMatter?.raw as { title?: unknown } | null | undefined)?.title;
    const title =
      doc.meta?.title ?? (typeof rawTitle === "string" && rawTitle.trim() !== "" ? rawTitle : basename(doc.path));
    const ruleKeys = new Map<SpecItem, string>();
    const ruleById = new Map<string, SpecItem>();
    const taken = new Set<string>();
    for (const item of [...doc.rules, ...doc.history.filter((i) => i.role === "rule")]) {
      let ruleKey = item.id !== null && item.id !== "" ? item.id : `@${item.line}`;
      if (taken.has(ruleKey)) ruleKey = `${ruleKey}@${item.line}`;
      taken.add(ruleKey);
      ruleKeys.set(item, ruleKey);
      if (item.id !== null && !ruleById.has(item.id)) ruleById.set(item.id, item);
    }
    return { doc, key, title, ruleKeys, ruleById };
  });
  const entryById = new Map<string, DocEntry>();
  const entryByPath = new Map<string, DocEntry>();
  for (const e of entries) {
    entryByPath.set(e.doc.path, e);
    if (e.key === e.doc.id) entryById.set(e.key, e);
  }
  const ruleAddress = (entry: DocEntry, item: SpecItem): string | null =>
    entry.doc.id !== null && item.id !== null && isLocalId(item.id) ? formatAddress(entry.doc.id, item.id) : null;

  // The domain model's vocabulary: a concept or actor a text names becomes a reference to its page (ONT-03).
  const model = set.domain;
  const modelEntry = model ? (entryByPath.get(model.document.path) ?? null) : null;
  const mentionsIn =
    model && modelEntry
      ? (text: string): TextMention[] =>
          findMentions(text, model.vocabulary).mentions.map((m) => ({
            start: m.start,
            end: m.end,
            text: m.text,
            target: { kind: m.entry.type, docKey: modelEntry.key, ruleKey: null, slug: m.entry.slug, title: `${m.entry.type === "concept" ? "Concept" : "Actor"}: ${m.entry.name}` },
          }))
      : null;
  /** The concepts and actors each rule names in its text or examples, in the order they first occur. */
  const namedBy = new Map<Rule, VocabularyEntry[]>();

  // Pass 2: rich text, collecting what it mentions.
  const pending: PendingMention[] = [];
  const renderer = (entry: DocEntry, rule: SpecItem | null, section: string | null): RichOptions => {
    const from = { entry, rule, section };
    const mention = (to: DocEntry, toRule: SpecItem | null): void => {
      if (to === entry && (toRule === rule || toRule === null)) return;
      pending.push({ from, to: { entry: to, rule: toRule } });
    };
    const ruleTarget = (to: DocEntry, item: SpecItem): RefTarget => {
      mention(to, item);
      return { kind: "rule", docKey: to.key, ruleKey: to.ruleKeys.get(item)!, title: to.title };
    };
    const documentTarget = (to: DocEntry): RefTarget => {
      mention(to, null);
      return { kind: "document", docKey: to.key, ruleKey: null, title: to.title };
    };
    return {
      linkAddress: (documentId, localId) => {
        const to = entryById.get(documentId);
        if (!to) return null;
        if (localId === null) return documentTarget(to);
        const item = to.ruleById.get(localId);
        if (!item) return { kind: "missing-rule", docKey: to.key, ruleKey: null, title: `${to.title} has no rule ${localId}` };
        return ruleTarget(to, item);
      },
      linkLocalId: (localId) => {
        const item = entry.ruleById.get(localId);
        if (!item || item === rule) return null;
        return ruleTarget(entry, item);
      },
      linkPath: (url) => {
        const [file = "", fragment] = url.split("#", 2);
        if (file === "" || /^[a-z][a-z0-9+.-]*:/i.test(file) || file.startsWith("/")) return null;
        let path: string;
        try {
          path = posix.normalize(posix.join(posix.dirname(entry.doc.path), decodeURIComponent(file)));
        } catch {
          return null;
        }
        const to = entryByPath.get(path);
        if (!to) return null;
        const item = fragment !== undefined ? to.ruleById.get(fragment) : undefined;
        return item ? ruleTarget(to, item) : documentTarget(to);
      },
      ...(mentionsIn ? { findMentions: mentionsIn } : {}),
    };
  };

  const toDiagnostic = (d: SpecDiagnostic): Diagnostic => {
    const entry = entryByPath.get(d.path) ?? null;
    // A Markdown file that could not be read has no document; it gets a stub below.
    const stub = !entry && d.path.toLowerCase().endsWith(".md");
    let ruleKey: string | null = null;
    if (entry) {
      for (const [item, key] of entry.ruleKeys) {
        if (d.line >= item.line && d.line <= endLine(entry.doc, item)) {
          ruleKey = key;
          break;
        }
      }
    }
    return {
      severity: d.severity,
      code: d.code,
      message: d.message,
      path: d.path,
      line: Math.max(1, d.line),
      column: Math.max(1, d.column),
      docKey: entry?.key ?? (stub ? fileKey(d.path) : null),
      ruleKey,
      blocksWrites: d.blocksWrites,
    };
  };
  const allDiagnostics = set.diagnostics.map(toDiagnostic);
  const diagnosticsByPath = new Map<string, Diagnostic[]>();
  for (const d of allDiagnostics) {
    const list = diagnosticsByPath.get(d.path);
    if (list) list.push(d);
    else diagnosticsByPath.set(d.path, [d]);
  }

  const drafts: Draft[] = entries.map((entry) => {
    const { doc } = entry;
    const diagnostics = diagnosticsByPath.get(doc.path) ?? [];
    const lineDiagnostics = (from: number, to: number): Diagnostic[] =>
      diagnostics.filter((d) => d.line >= from && d.line <= to);
    const rules = new Map<SpecItem, Rule>();
    const counts = emptyCounts();
    const archived = doc.history.filter((i) => i.role === "rule");

    // Examples sit under the first rule with their ID in the same part of the document.
    const attached = new Set<SpecItem>();
    const seen = new Set<string>();
    for (const item of [...doc.rules, ...archived]) {
      const slot = `${item.section === "history" ? "h" : "r"}:${item.id}`;
      if (item.id === null || seen.has(slot)) continue;
      seen.add(slot);
      attached.add(item);
    }

    const toRule = (item: SpecItem): Rule => {
      const label: RuleLabel = item.label ?? "unknown";
      counts[label] += 1;
      const text = itemText(item);
      const options = renderer(entry, item, null);
      const last = endLine(doc, item);
      const target = item.marker?.kind === "superseded" ? item.marker.target : null;
      const successor = target !== null ? entry.ruleById.get(target) : undefined;
      const rule: Rule = {
        key: entry.ruleKeys.get(item)!,
        id: item.id,
        address: ruleAddress(entry, item),
        label,
        marker: item.marker?.raw ?? null,
        section: item.section === "history" ? "history" : "requirements",
        subsection: item.section === "history" ? null : item.subsection,
        supersededBy:
          target !== null
            ? { id: target, ruleKey: successor && successor !== item ? entry.ruleKeys.get(successor)! : null }
            : null,
        supersedes: [],
        text,
        rich: toRich(text, options),
        path: doc.path,
        line: item.line,
        endLine: last,
        examples: (attached.has(item) ? examplesFor(doc, item) : []).map((e) => {
          const exampleText = itemText(e);
          return { text: exampleText, rich: toRich(exampleText, options), line: e.line };
        }),
        mentions: [],
        mentionedBy: [],
        diagnostics: lineDiagnostics(item.line, last),
        // Evidence, dispute details and (RESERVED) run history, through extras.ts.
        ...extras.ruleProvenance(doc, item),
        // Filled in below, once every rule has its address.
        domain: null,
      };
      if (model) {
        const found = findMentions([text, ...rule.examples.map((e) => e.text)].join("\n"), model.vocabulary).mentions.map((m) => m.entry);
        namedBy.set(rule, [...new Set(found)]);
      }
      rules.set(item, rule);
      return rule;
    };

    const ruleList = doc.rules.map(toRule);
    const historyList = archived.map(toRule);
    for (const [item, rule] of rules) {
      const target = item.marker?.kind === "superseded" ? item.marker.target : null;
      const successor = target !== null ? entry.ruleById.get(target) : undefined;
      if (successor && successor !== item && item.id !== null) {
        rules.get(successor)?.supersedes.push({ id: item.id, ruleKey: rule.key });
      }
    }

    // Examples with no rule to sit under: orphans, and examples of a duplicated ID's later rule.
    const requirementIds = new Set(doc.rules.map((r) => r.id));
    const historyIds = new Set(archived.map((r) => r.id));
    const loose: LooseItem[] = [...doc.examples, ...doc.history.filter((i) => i.role === "example")]
      .filter((e) => e.id === null || !(e.section === "history" ? historyIds : requirementIds).has(e.id))
      .map((e) => {
        const text = itemText(e);
        const section = e.section === "history" ? "history" : "examples";
        return {
          id: e.id,
          section,
          text,
          rich: toRich(text, renderer(entry, null, section === "history" ? "History" : "Examples")),
          line: e.line,
          diagnostics: lineDiagnostics(e.line, endLine(doc, e)),
        };
      });

    const toSection = (name: string, span: Span, line: number): Section => ({
      name,
      rich: toRich(sliceText(doc, span), renderer(entry, null, name)),
      line,
    });
    const intentSection = doc.sections.find((s) => s.role === "intent" && s.hasContent);
    const first = doc.sections[0];
    const bodyStart = doc.frontMatter?.span.end ?? 0;
    const preambleSpan = { start: bodyStart, end: first ? first.span.start : doc.bytes.length };
    const preambleText = doc.source ? sliceText(doc, preambleSpan) : "";
    const errors = diagnostics.filter((d) => d.severity === "error").length;
    const statusCounts: Record<string, number> = {};
    for (const r of ruleList) if (r.implementation) statusCounts[r.implementation.status] = (statusCounts[r.implementation.status] ?? 0) + 1;

    const document: Document = {
      key: entry.key,
      id: doc.id,
      path: doc.path,
      folder: posix.dirname(doc.path),
      title: entry.title,
      kind: doc.meta?.kind ?? null,
      status: doc.status,
      state: doc.meta !== null ? "ok" : "invalid",
      writable: !set.readOnlyPaths.has(doc.path),
      counts,
      statusCounts,
      size: documentSize(doc),
      errors,
      notes: diagnostics.length - errors,
      paths: doc.meta?.paths ?? [],
      links: doc.links.map((l) => {
        const to = entryById.get(l.target);
        return { rel: l.rel, target: l.target, title: to?.title ?? null, docKey: to?.key ?? null };
      }),
      linkedFrom: [],
      mentionedBy: [],
      preamble:
        preambleText.trim() !== ""
          ? {
              name: "",
              rich: toRich(preambleText, renderer(entry, null, "preamble")),
              line: doc.source ? doc.source.positionOfByte(bodyStart).line : 1,
            }
          : null,
      intent: intentSection ? toSection(intentSection.name, intentSection.bodySpan, intentSection.line) : null,
      rules: ruleList,
      history: historyList,
      loose,
      // The sub-sections of Requirements in file order, each with its prose and the rules under it (UI-18).
      subsections: doc.sections.flatMap((s) => s.subsections).map((sub) => {
        const ruleKeys = sub.items.flatMap((item) => rules.get(item)?.key ?? []);
        return { name: sub.name, line: sub.line, rules: ruleKeys.length, rich: sub.prose.trim() === "" ? null : toRich(sub.prose, renderer(entry, null, sub.name)), ruleKeys };
      }),
      sections: doc.sections
        .filter((s) => s.role === "other" && s.hasContent)
        .map((s) => toSection(s.name, s.bodySpan, s.line)),
      diagnostics,
    };
    return { entry, document, rules };
  });

  // Files that could not be read have diagnostics and no document. They are still listed.
  for (const [path, diagnostics] of diagnosticsByPath) {
    if (entryByPath.has(path) || !path.toLowerCase().endsWith(".md")) continue;
    const errors = diagnostics.filter((d) => d.severity === "error").length;
    drafts.push({
      entry: null,
      rules: new Map(),
      document: {
        key: fileKey(path),
        id: null,
        path,
        folder: posix.dirname(path),
        title: basename(path),
        kind: null,
        status: null,
        state: "unreadable",
        writable: false,
        counts: emptyCounts(),
        statusCounts: {},
        size: emptySize(),
        errors,
        notes: diagnostics.length - errors,
        paths: [],
        links: [],
        linkedFrom: [],
        mentionedBy: [],
        preamble: null,
        intent: null,
        rules: [],
        history: [],
        loose: [],
        subsections: [],
        sections: [],
        diagnostics,
      },
    });
  }

  // Pass 3: backlinks.
  const draftByEntry = new Map<DocEntry, Draft>();
  for (const d of drafts) if (d.entry) draftByEntry.set(d.entry, d);
  const push = (list: Mention[], m: Mention): void => {
    if (!list.some((x) => x.docKey === m.docKey && x.ruleKey === m.ruleKey && x.text === m.text)) list.push(m);
  };
  for (const { from, to } of pending) {
    const fromDraft = draftByEntry.get(from.entry)!;
    const toDraft = draftByEntry.get(to.entry)!;
    const fromRule = from.rule ? fromDraft.rules.get(from.rule) : undefined;
    const toRule = to.rule ? toDraft.rules.get(to.rule) : undefined;
    const outgoing: Mention = toRule
      ? { docKey: to.entry.key, ruleKey: toRule.key, text: toRule.address ?? `${to.entry.key}#${toRule.key}`, title: to.entry.title }
      : { docKey: to.entry.key, ruleKey: null, text: to.entry.doc.id ?? to.entry.doc.path, title: to.entry.title };
    const incoming: Mention = fromRule
      ? {
          docKey: from.entry.key,
          ruleKey: fromRule.key,
          text: fromRule.address ?? `${from.entry.key}#${fromRule.key}`,
          title: from.entry.title,
        }
      : {
          docKey: from.entry.key,
          ruleKey: null,
          text: `${from.entry.doc.id ?? from.entry.doc.path} · ${from.section ?? "text"}`,
          title: from.entry.title,
        };
    if (fromRule) push(fromRule.mentions, outgoing);
    if (toRule) push(toRule.mentionedBy, incoming);
    else if (to.entry !== from.entry) push(toDraft.document.mentionedBy, incoming);
  }
  for (const draft of drafts) {
    const id = draft.document.id;
    if (!draft.entry || draft.entry.key !== id) continue;
    for (const other of entries) {
      if (other === draft.entry) continue;
      for (const l of other.doc.links) {
        if (l.target !== id) continue;
        const link: DocumentLink = { rel: l.rel, target: other.doc.id ?? other.doc.path, title: other.title, docKey: other.key };
        draft.document.linkedFrom.push(link);
      }
    }
  }

  // Reading order and navigation groups: product intent first, then by path (DOC-10).
  const documents = drafts
    .map((d) => d.document)
    .sort((a, b) => {
      const pa = a.kind === "product" ? 0 : 1;
      const pb = b.kind === "product" ? 0 : 1;
      return pa !== pb ? pa - pb : byPath(a, b);
    });
  const summarize = (d: Document): DocumentSummary => ({
    key: d.key,
    id: d.id,
    path: d.path,
    folder: d.folder,
    subsections: d.subsections.map(({ name, line, rules }) => ({ name, line, rules })),
    title: d.title,
    kind: d.kind,
    status: d.status,
    state: d.state,
    writable: d.writable,
    counts: d.counts,
    statusCounts: d.statusCounts,
    size: d.size,
    errors: d.errors,
    notes: d.notes,
  });
  const groupMap = new Map<string, DocumentSummary[]>();
  for (const d of documents) {
    const list = groupMap.get(d.folder);
    if (list) list.push(summarize(d));
    else groupMap.set(d.folder, [summarize(d)]);
  }
  const groups = [...groupMap.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((folder) => ({ folder, documents: groupMap.get(folder)! }));

  const totalRules = emptyCounts();
  for (const d of documents) for (const label of RULE_LABELS) totalRules[label] += d.counts[label];
  const totalStatus: Record<string, number> = {};
  for (const d of documents) for (const [tag, n] of Object.entries(d.statusCounts)) totalStatus[tag] = (totalStatus[tag] ?? 0) + n;
  const errors = allDiagnostics.filter((d) => d.severity === "error");
  const notes = allDiagnostics.filter((d) => d.severity === "note");

  // The lists of REV-01 point at rules of this snapshot, by address.
  const byAddress = new Map<string, RuleRef>();
  for (const d of documents) {
    for (const r of [...d.rules, ...d.history]) if (r.address !== null && !byAddress.has(r.address)) byAddress.set(r.address, ruleRef(d, r));
  }
  const domain = buildDomain(extras.domain?.listing ?? describeDomain(set, new Map()), extras.domain?.excerpts ?? new Map(), documents, byAddress, namedBy);
  const attention = extras.attention((address) => byAddress.get(address) ?? null);
  const regressions = new Set((attention.regressions ?? []).map((r) => r.address ?? ""));

  const summary: ProjectSummary = {
    modelVersion: MODEL_VERSION,
    revision,
    project: { name: basename(location.projectRoot), root: location.projectRoot, specRoot: location.specRoot },
    totals: { documents: documents.length, rules: totalRules, status: totalStatus, size: addSizes(documents.map((d) => d.size)), errors: errors.length, notes: notes.length },
    statuses: statusInfo(Object.keys(totalStatus)),
    groups,
    order: documents.map((d) => d.key),
    attention: {
      disputes: documents.flatMap((d) =>
        [...d.rules, ...d.history].filter((r) => r.label === "disputed" && !regressions.has(r.address ?? "")).map((r) => ruleRef(d, r)),
      ),
      errors,
      notes,
      ...attention,
    },
    domain: {
      docKey: domain.document?.docKey ?? null,
      readable: domain.readable,
      entries: [...domain.concepts, ...domain.actors].map(({ type, slug, name }) => ({ type, slug, name })),
      transitions: domain.transitions.length,
    },
    ...extras.project(),
  };

  return { revision, summary, documents, byKey: new Map(documents.map((d) => [d.key, d])), domain, review: extras.review, problem: extras.problem };
}

/**
 * The domain model as the World view and a concept's page draw it (ONT-01,
 * ONT-02), and each rule's place in it (ONT-03). Everything comes from the
 * `Model` YAML as `describeDomain` read it: a lifecycle arrow is a transition
 * that names an axis its concept stores, a `from` and a `to`; a cell of the
 * matrix is an actor a transition names; a badge is a pointer under
 * `invariants` or `rules`. Only the Mentioning Rules come from rule text, by
 * `findMentions`. Nothing is inferred from prose, and no entry has a label
 * or waits for anybody. Sets `domain` on the rules of `documents`.
 */
function buildDomain(
  listing: DomainListing,
  excerpts: ReadonlyMap<string, SourceExcerpt>,
  documents: readonly Document[],
  byAddress: ReadonlyMap<string, RuleRef>,
  namedBy: ReadonlyMap<Rule, readonly VocabularyEntry[]>,
): Domain {
  const home = listing.path === null ? undefined : documents.find((d) => d.path === listing.path);
  const said = new Set(listing.diagnostics.map((d) => `${d.code}\n${d.line}\n${d.message}`));
  const base = {
    document: home ? { docKey: home.key, id: home.id, title: home.title, path: home.path } : null,
    readable: listing.readable,
    diagnostics: documents.filter((d) => d.kind === "domain").flatMap((d) => d.diagnostics.filter((x) => said.has(`${x.code}\n${x.line}\n${x.message}`))),
    notes: [...listing.notes],
  };
  if (!home || !listing.readable) {
    return { ...base, concepts: [], actors: [], transitions: [], invariants: [], matrix: { actors: [], transitions: [], cells: [] }, rules: {} };
  }

  // A pointer leads to the rule in force, in the document that owns it.
  const rules: Record<string, RuleRef> = {};
  const use = (address: string | null): string | null => {
    const ref = address === null ? undefined : byAddress.get(address);
    if (!ref || address === null) return null;
    rules[address] = ref;
    return address;
  };
  const pointed = new Map(listing.invariants.map((r) => [r.address, r]));
  const point = (address: string): DomainPointer => {
    const inForce = use(pointed.get(address)?.inForce ?? null);
    return { address, state: inForce === null ? "missing" : inForce === address ? "in-force" : "superseded", inForce };
  };
  const unique = <T,>(list: readonly T[]): T[] => [...new Set(list)];
  const conceptNames = new Map(listing.concepts.map((c) => [c.slug, c.name]));
  // Whoever a transition names under `actors`: an actor, or a concept that itself acts (ONT-07).
  const actorNames = new Map([...listing.concepts, ...listing.actors].map((a) => [a.slug, a.name]));
  const named = (names: ReadonlyMap<string, string>, slug: string): { slug: string; name: string } => ({ slug, name: names.get(slug) ?? slug });
  const sourcesOf = (kind: "concepts" | "transitions", entry: DomainListing["concepts"][number] | DomainListing["transitions"][number]): { sources: DomainSource[]; commit: string | null; stale: boolean } => ({
    sources: entry.sources.map((source, i) => ({
      path: source.path,
      startLine: source.lines[0],
      endLine: source.lines[1],
      quote: source.quote,
      excerpt: excerpts.get(domainExcerptKey(kind, entry.slug, i)) ?? null,
      state: source.state,
      now: source.now ? [source.now[0], source.now[1]] : null,
    })),
    commit: entry.commit === null || entry.commit === UNKNOWN_REVISION ? null : entry.commit,
    stale: entry.stale,
  });

  const transitions = listing.transitions.map((t): DomainTransition => {
    const pointers = t.rules.map(point);
    const axis = t.axis === null ? undefined : listing.concepts.find((c) => c.slug === t.concept)?.state[t.axis];
    return {
      slug: t.slug,
      concept: named(conceptNames, t.concept),
      axis: t.axis,
      from: [...t.from],
      to: t.to,
      actors: t.actors.map((a) => named(actorNames, a)),
      touches: t.touches.map((c) => named(conceptNames, c)),
      rules: pointers,
      check: t.check,
      summary: t.summary,
      line: t.line,
      ...sourcesOf("transitions", t),
      disputed: pointers.some((p) => p.inForce !== null && rules[p.inForce]?.label === "disputed"),
      // Drawn only between two values the axis declares; anything else is listed.
      drawn: axis !== undefined && t.to !== null && t.from.length > 0 && [...t.from, t.to].every((v) => axis.includes(v)),
    };
  });
  const governing = (list: readonly DomainTransition[]): string[] => unique(list.flatMap((t) => t.rules.flatMap((p) => p.inForce ?? [])));

  // The rules in force that name each entry, in reading order.
  const mentioning = new Map<string, string[]>();
  for (const d of documents) {
    for (const rule of d.rules) {
      if (rule.address === null || byAddress.get(rule.address)?.ruleKey !== rule.key) continue;
      for (const entry of namedBy.get(rule) ?? []) mentioning.set(entry.slug, [...(mentioning.get(entry.slug) ?? []), rule.address]);
    }
  }
  const others = (slug: string, listed: readonly string[]): string[] => (mentioning.get(slug) ?? []).filter((a) => !listed.includes(a)).flatMap((a) => use(a) ?? []);

  const concepts = listing.concepts.map((c): Domain["concepts"][number] => {
    const invariants = c.invariants.map(point);
    const own = transitions.filter((t) => t.concept.slug === c.slug);
    const touching = transitions.filter((t) => t.concept.slug !== c.slug && t.touches.some((x) => x.slug === c.slug));
    const transitionRules = governing([...own, ...touching]);
    return {
      type: "concept",
      slug: c.slug,
      name: c.name,
      kind: c.kind,
      aliases: [...c.aliases],
      identity: c.identity,
      summary: c.summary,
      line: c.line,
      state: Object.entries(c.state).map(([name, values]) => ({ name, values: [...values] })),
      derived: Object.entries(c.derived).map(([name, values]) => ({ name, values: [...values] })),
      relations: Object.entries(c.relations).map(([name, r]) => ({ name, to: named(conceptNames, r.to), cardinality: r.cardinality, summary: r.summary })),
      relatedFrom: listing.concepts.flatMap((o) => (o.slug === c.slug ? [] : Object.entries(o.relations).filter(([, r]) => r.to === c.slug).map(([relation]) => ({ slug: o.slug, name: o.name, relation })))),
      ...sourcesOf("concepts", c),
      invariants,
      lifecycles: Object.entries(c.state).map(([axis, values]) => ({
        axis,
        states: values.map((value, i) => ({ value, initial: i === 0 })),
        arrows: own.filter((t) => t.drawn && t.axis === axis).flatMap((t) => t.from.map((from) => ({ transition: t.slug, from, to: t.to!, disputed: t.disputed }))),
      })),
      transitions: own.map((t) => t.slug),
      listed: own.filter((t) => !t.drawn).map((t) => t.slug),
      touchedBy: touching.map((t) => t.slug),
      transitionRules,
      mentionedIn: others(c.slug, [...invariants.flatMap((p) => p.inForce ?? []), ...transitionRules]),
    };
  });
  const actors = listing.actors.map((a): Domain["actors"][number] => {
    const caused = transitions.filter((t) => t.actors.some((x) => x.slug === a.slug));
    const transitionRules = governing(caused);
    return { type: "actor", slug: a.slug, name: a.name, aliases: [...a.aliases], summary: a.summary, line: a.line, transitions: caused.map((t) => t.slug), transitionRules, mentionedIn: others(a.slug, transitionRules) };
  });

  // The columns of the matrix: every actor, then every concept a transition names under `actors`.
  const caused = new Set(transitions.flatMap((t) => t.actors.map((x) => x.slug)));
  const acting = [...actors.map((a) => a.slug), ...concepts.filter((c) => caused.has(c.slug)).map((c) => c.slug)];

  // Every invariant the concepts name, once, with who names it.
  const naming = new Map<string, { slug: string; name: string }[]>();
  for (const c of concepts) for (const p of c.invariants) naming.set(p.address, [...(naming.get(p.address) ?? []), { slug: c.slug, name: c.name }]);

  // Each rule's place in the model: the badges of ONT-03 and what its words name.
  const entryRef = (e: { readonly type: "concept" | "actor"; readonly slug: string; readonly name: string }): DomainEntryRef => ({ type: e.type, slug: e.slug, name: e.name });
  for (const d of documents) {
    for (const rule of [...d.rules, ...d.history]) {
      const inForce = rule.section === "requirements" && rule.address !== null && byAddress.get(rule.address)?.ruleKey === rule.key && byAddress.get(rule.address)?.docKey === d.key;
      rule.domain = {
        invariantOf: inForce ? concepts.filter((c) => c.invariants.some((p) => p.inForce === rule.address)).map(entryRef) : [],
        transitionOf: inForce ? transitions.filter((t) => t.rules.some((p) => p.inForce === rule.address)).map((t) => ({ slug: t.slug, concept: { type: "concept" as const, ...t.concept } })) : [],
        mentions: (namedBy.get(rule) ?? []).map(entryRef),
      };
    }
  }

  return {
    ...base,
    concepts,
    actors,
    transitions,
    invariants: [...naming].map(([address, by]) => ({ ...point(address), concepts: by })),
    matrix: {
      actors: acting,
      transitions: transitions.map((t) => t.slug),
      cells: transitions.map((t) => acting.map((slug) => t.actors.some((x) => x.slug === slug))),
    },
    rules,
  };
}

/** A rule as it is shown outside its document. */
export function ruleRef(document: Document, rule: Rule): RuleRef {
  return {
    docKey: document.key,
    docTitle: document.title,
    ruleKey: rule.key,
    id: rule.id,
    address: rule.address,
    label: rule.label,
    section: rule.section,
    text: rule.text,
    rich: rule.rich,
    path: rule.path,
    line: rule.line,
  };
}
