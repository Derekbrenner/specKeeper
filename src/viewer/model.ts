/**
 * The viewer's JSON model: everything the page shows, computed from a SpecSet.
 * Pure and read-only. The page renders this and nothing else, so a later phase
 * adds a feature by filling a field here and drawing it there.
 *
 * Where later phases plug in: `provenanceFor` (evidence, dispute and regression
 * per rule), `ProjectView.lastSyncedCommit`, and the null lists of
 * `AttentionView`. Each is null until its phase exists; the page already
 * leaves room for them.
 */
import { basename, posix } from "node:path";
import { examplesFor, formatAddress, isLocalId, sliceBytes } from "../documents/index.ts";
import type {
  Diagnostic,
  MarkerKind,
  RuleLabel,
  Severity,
  Span,
  SpecDocument,
  SpecItem,
  SpecLocation,
  SpecSet,
} from "../documents/index.ts";
import { renderInline, renderMarkdown } from "./markdown.ts";
import type { LinkTarget, RenderOptions } from "./markdown.ts";

export const VIEW_MODEL_VERSION = 1;

export const RULE_LABELS: readonly RuleLabel[] = ["confirmed", "observed", "disputed", "superseded", "retired", "unknown"];
export type LabelCounts = Record<RuleLabel, number>;

export interface DiagnosticView {
  readonly severity: Severity;
  readonly code: string;
  readonly message: string;
  readonly path: string;
  readonly line: number;
  readonly column: number;
  /** Key of the document the diagnostic belongs to; null for project-level ones. */
  readonly docKey: string | null;
  /** Key of the rule whose lines hold the diagnostic, when there is one. */
  readonly ruleKey: string | null;
  /** Where the viewer shows it: the rule, else the document, else null. */
  readonly href: string | null;
}

/** A reference between rules or documents found in text. */
export interface MentionView {
  readonly href: string;
  /** What to show: an address, or a document ID with the section name. */
  readonly text: string;
  readonly title: string;
}

export interface ExampleView {
  readonly text: string;
  readonly html: string;
  readonly line: number;
}

// --- Reserved for later phases. Shapes follow DOC-07 and REV-02 and may still change. ---

/** Provenance of one rule from `.speckeeper/evidence/<document id>.json` (DOC-07). */
export interface RuleEvidence {
  readonly origin: "document" | "sync" | "session" | "hand";
  readonly commit: string | null;
  readonly sources: readonly { readonly path: string; readonly startLine: number; readonly endLine: number }[];
  /** Pointers to tests, never a claim that they pass (REV-05). */
  readonly tests: readonly string[];
  readonly time: string | null;
  readonly model: string | null;
  /** True when the rule text no longer matches its recorded digest (DOC-08). */
  readonly handEdited: boolean;
}

/** Details of a dispute on a confirmed rule (REV-02). */
export interface RuleDispute {
  readonly before: string;
  readonly after: string;
  readonly commit: string | null;
  readonly path: string | null;
  readonly hunk: string | null;
  readonly proposedText: string | null;
}

/** A dispute resolved as a regression: the rule stands and the code is known to break it. */
export interface RuleRegression {
  readonly commit: string | null;
  readonly note: string | null;
}

export interface RuleProvenance {
  readonly evidence: RuleEvidence | null;
  readonly dispute: RuleDispute | null;
  readonly regression: RuleRegression | null;
}

/**
 * The one place rule provenance enters the model. Later phases read the
 * evidence file here; until then every rule has none.
 */
function provenanceFor(_doc: SpecDocument, _item: SpecItem): RuleProvenance {
  return { evidence: null, dispute: null, regression: null };
}

// ---------------------------------------------------------------------------

export interface RuleView extends RuleProvenance {
  /** Unique within the document: the ID, or the ID with its line when it is duplicated or missing. */
  readonly key: string;
  readonly id: string | null;
  /** `doc#ID`; null when the document or the rule has no usable ID. */
  readonly address: string | null;
  /** Fragment URL that opens and highlights this rule. */
  readonly href: string;
  readonly label: RuleLabel;
  readonly marker: { readonly raw: string; readonly kind: MarkerKind; readonly target: string | null } | null;
  /** `history` for archived rules under History. */
  readonly section: "requirements" | "history";
  /** For `{superseded ID}`: the rule that replaced this one. `href` is null when it cannot be found. */
  readonly supersededBy: { readonly id: string; readonly href: string | null } | null;
  /** Archived rules this rule replaced. */
  readonly supersedes: readonly { readonly id: string; readonly href: string }[];
  /** The rule text as written, Markdown included. */
  readonly text: string;
  readonly html: string;
  readonly path: string;
  readonly line: number;
  readonly endLine: number;
  readonly examples: readonly ExampleView[];
  /** Rules and documents this rule's text or examples mention. */
  readonly mentions: readonly MentionView[];
  /** Backlinks: rules and sections elsewhere that mention this rule. */
  readonly mentionedBy: readonly MentionView[];
  readonly diagnostics: readonly DiagnosticView[];
}

/** A list item the viewer cannot attach to a rule, such as an orphan example. */
export interface LooseItemView {
  readonly id: string | null;
  readonly section: "examples" | "history";
  readonly text: string;
  readonly html: string;
  readonly line: number;
  readonly diagnostics: readonly DiagnosticView[];
}

export interface SectionView {
  readonly name: string;
  readonly html: string;
  readonly line: number;
}

export interface DocumentLinkView {
  readonly rel: string;
  /** The other document's ID. */
  readonly target: string;
  readonly title: string | null;
  /** Null when the target is not a document of this project. */
  readonly href: string | null;
}

export interface DocumentView {
  /** Unique in the model: the document ID when exactly one file has it, else `/file/<path>`. */
  readonly key: string;
  readonly href: string;
  readonly id: string | null;
  readonly path: string;
  readonly folder: string;
  readonly title: string;
  readonly kind: string | null;
  readonly status: string | null;
  /**
   * `ok`: front matter read. `invalid`: the file is shown as far as it could be
   * read. `unreadable`: only diagnostics exist for it.
   */
  readonly state: "ok" | "invalid" | "unreadable";
  /** False when a diagnostic makes the tool treat the file as read-only. */
  readonly writable: boolean;
  /** Globs of the code the document covers. */
  readonly paths: readonly string[];
  readonly links: readonly DocumentLinkView[];
  /** Backlinks: documents whose front matter links here. */
  readonly linkedFrom: readonly DocumentLinkView[];
  /** Backlinks: text elsewhere that mentions this document by ID. */
  readonly mentionedBy: readonly MentionView[];
  readonly counts: LabelCounts;
  readonly errors: number;
  readonly notes: number;
  /** Content between the front matter and the first section. */
  readonly preamble: SectionView | null;
  readonly intent: SectionView | null;
  /** Rules under Requirements, in file order. */
  readonly rules: readonly RuleView[];
  /** Archived rules under History, in file order. */
  readonly history: readonly RuleView[];
  readonly loose: readonly LooseItemView[];
  /** Custom sections such as Rationale, in file order. */
  readonly sections: readonly SectionView[];
  readonly diagnostics: readonly DiagnosticView[];
}

export interface ProjectView {
  readonly name: string;
  /** Absolute path of the project root. */
  readonly root: string;
  readonly specRoot: string;
  /** Later: the commit `speckeeper sync` last read. */
  readonly lastSyncedCommit: string | null;
}

export interface RulePointer {
  readonly docKey: string;
  readonly ruleKey: string;
}

export interface AttentionView {
  /** Disputed rules, in reading order. These come first wherever attention is shown. */
  readonly disputes: readonly RulePointer[];
  readonly errors: readonly DiagnosticView[];
  readonly notes: readonly DiagnosticView[];
  /** Later phases. Null means the list does not exist yet, not that it is empty. */
  readonly regressions: readonly RulePointer[] | null;
  readonly worthConfirming: readonly RulePointer[] | null;
  readonly handEdited: readonly RulePointer[] | null;
  readonly uncoveredPaths: readonly string[] | null;
}

export interface ViewModel {
  readonly modelVersion: typeof VIEW_MODEL_VERSION;
  /** Changes whenever the files behind the model change. */
  readonly revision: string;
  readonly project: ProjectView;
  readonly totals: {
    readonly documents: number;
    readonly rules: LabelCounts;
    readonly errors: number;
    readonly notes: number;
  };
  /** Documents by folder for navigation, product documents first within a folder. */
  readonly groups: readonly { readonly folder: string; readonly documents: readonly string[] }[];
  /** Reading order for the combined view: product intent first, then by path (DOC-10). */
  readonly order: readonly string[];
  readonly documents: readonly DocumentView[];
  readonly attention: AttentionView;
  /** Every diagnostic, sorted by path and line. */
  readonly diagnostics: readonly DiagnosticView[];
}

// ---------------------------------------------------------------------------

function emptyCounts(): LabelCounts {
  return { confirmed: 0, observed: 0, disputed: 0, superseded: 0, retired: 0, unknown: 0 };
}

const decoder = new TextDecoder("utf-8");

function sliceText(doc: SpecDocument, span: Span): string {
  return decoder.decode(sliceBytes(doc.bytes, span));
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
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

interface DocEntry {
  readonly doc: SpecDocument;
  readonly key: string;
  readonly href: string;
  readonly title: string;
  /** Rule key by item. */
  readonly ruleKeys: Map<SpecItem, string>;
  /** First rule with each local ID: Requirements before History. */
  readonly ruleById: Map<string, SpecItem>;
}

interface PendingMention {
  readonly from: { readonly entry: DocEntry; readonly rule: SpecItem | null; readonly section: string | null };
  readonly to: { readonly entry: DocEntry; readonly rule: SpecItem | null };
}

/** A rule while backlinks are still being collected. */
type RuleDraft = Omit<RuleView, "supersedes" | "mentions" | "mentionedBy"> & {
  supersedes: { id: string; href: string }[];
  mentions: MentionView[];
  mentionedBy: MentionView[];
};

export interface BuildOptions {
  /** Identifies the state of the files the set was read from. */
  readonly revision?: string;
}

export function buildViewModel(set: SpecSet, location: SpecLocation, options: BuildOptions = {}): ViewModel {
  // Pass 1: keys and hrefs, so text can link to documents and rules.
  const entries: DocEntry[] = set.documents.map((doc) => {
    const unique = doc.id !== null && set.byId.get(doc.id)?.length === 1;
    const key = unique ? doc.id! : `/file/${doc.path}`;
    const href = unique ? `#${doc.id!}` : `#/file/${encodePath(doc.path)}`;
    const rawTitle = (doc.frontMatter?.raw as { title?: unknown } | null | undefined)?.title;
    const title =
      doc.meta?.title ?? (typeof rawTitle === "string" && rawTitle.trim() !== "" ? rawTitle : basename(doc.path));
    const ruleKeys = new Map<SpecItem, string>();
    const ruleById = new Map<string, SpecItem>();
    const taken = new Set<string>();
    for (const item of [...doc.rules, ...doc.history.filter((i) => i.role === "rule")]) {
      let key = item.id !== null && item.id !== "" ? item.id : `@${item.line}`;
      if (taken.has(key)) key = `${key}@${item.line}`;
      taken.add(key);
      ruleKeys.set(item, key);
      if (item.id !== null && !ruleById.has(item.id)) ruleById.set(item.id, item);
    }
    return { doc, key, href, title, ruleKeys, ruleById };
  });
  const entryById = new Map<string, DocEntry>();
  const entryByPath = new Map<string, DocEntry>();
  for (const e of entries) {
    entryByPath.set(e.doc.path, e);
    if (e.key === e.doc.id) entryById.set(e.key, e);
  }
  const ruleHref = (entry: DocEntry, item: SpecItem): string => `${entry.href}#${encodeURIComponent(entry.ruleKeys.get(item)!)}`;
  const ruleAddress = (entry: DocEntry, item: SpecItem): string | null =>
    entry.doc.id !== null && item.id !== null && isLocalId(item.id) ? formatAddress(entry.doc.id, item.id) : null;

  // Pass 2: render text, collecting what it mentions.
  const pending: PendingMention[] = [];
  const renderer = (entry: DocEntry, rule: SpecItem | null, section: string | null): RenderOptions => {
    const from = { entry, rule, section };
    const mention = (to: DocEntry, toRule: SpecItem | null): void => {
      if (to === entry && toRule === rule) return;
      if (to === entry && toRule === null) return;
      pending.push({ from, to: { entry: to, rule: toRule } });
    };
    return {
      linkAddress: (documentId, localId): LinkTarget | null => {
        const to = entryById.get(documentId);
        if (!to) return null;
        if (localId === null) {
          mention(to, null);
          return { href: to.href, kind: "document", title: to.title };
        }
        const item = to.ruleById.get(localId);
        if (!item) return { href: to.href, kind: "missing-rule", title: `${to.title} has no rule ${localId}` };
        mention(to, item);
        return { href: ruleHref(to, item), kind: "rule", title: to.title };
      },
      linkLocalId: (localId): LinkTarget | null => {
        const item = entry.ruleById.get(localId);
        if (!item || item === rule) return null;
        mention(entry, item);
        return { href: ruleHref(entry, item), kind: "rule" };
      },
      linkPath: (url): LinkTarget | null => {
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
        if (item) {
          mention(to, item);
          return { href: ruleHref(to, item), kind: "rule", title: to.title };
        }
        mention(to, null);
        return { href: to.href, kind: "document", title: to.title };
      },
    };
  };

  const toView = (d: Diagnostic): DiagnosticView => {
    const entry = entryByPath.get(d.path) ?? null;
    let ruleKey: string | null = null;
    // A Markdown file that could not be read has no document; it gets a stub below.
    const stub = !entry && d.path.toLowerCase().endsWith(".md");
    let href: string | null = entry?.href ?? (stub ? `#/file/${encodePath(d.path)}` : null);
    if (entry) {
      for (const [item, key] of entry.ruleKeys) {
        if (d.line >= item.line && d.line <= endLine(entry.doc, item)) {
          ruleKey = key;
          href = ruleHref(entry, item);
          break;
        }
      }
    }
    return {
      severity: d.severity,
      code: d.code,
      message: d.message,
      path: d.path,
      line: d.line,
      column: d.column,
      docKey: entry?.key ?? (stub ? `/file/${d.path}` : null),
      ruleKey,
      href,
    };
  };
  const allDiagnostics = set.diagnostics.map(toView);
  const diagnosticsByPath = new Map<string, DiagnosticView[]>();
  for (const d of allDiagnostics) {
    const list = diagnosticsByPath.get(d.path);
    if (list) list.push(d);
    else diagnosticsByPath.set(d.path, [d]);
  }

  interface Draft {
    view: Omit<DocumentView, "linkedFrom" | "mentionedBy">;
    entry: DocEntry | null;
    rules: Map<SpecItem, RuleDraft>;
  }

  const drafts: Draft[] = entries.map((entry) => {
    const { doc } = entry;
    const diagnostics = diagnosticsByPath.get(doc.path) ?? [];
    const lineDiagnostics = (from: number, to: number): DiagnosticView[] =>
      diagnostics.filter((d) => d.line >= from && d.line <= to);
    const rules = new Map<SpecItem, RuleDraft>();
    const counts = emptyCounts();

    const ruleView = (item: SpecItem): RuleDraft => {
      const label: RuleLabel = item.label ?? "unknown";
      counts[label] += 1;
      const text = itemText(item);
      const options = renderer(entry, item, null);
      const last = endLine(doc, item);
      const target = item.marker?.kind === "superseded" ? item.marker.target : null;
      const successor = target !== null ? entry.ruleById.get(target) : undefined;
      const view: RuleDraft = {
        key: entry.ruleKeys.get(item)!,
        id: item.id,
        address: ruleAddress(entry, item),
        href: ruleHref(entry, item),
        label,
        marker: item.marker ? { raw: item.marker.raw, kind: item.marker.kind, target: item.marker.target } : null,
        section: item.section === "history" ? ("history" as const) : ("requirements" as const),
        supersededBy:
          target !== null ? { id: target, href: successor && successor !== item ? ruleHref(entry, successor) : null } : null,
        supersedes: [] as { id: string; href: string }[],
        text,
        html: renderInline(text, options),
        path: doc.path,
        line: item.line,
        endLine: last,
        examples: (attached.has(item) ? examplesFor(doc, item) : []).map((e) => {
          const exampleText = itemText(e);
          return { text: exampleText, html: renderInline(exampleText, options), line: e.line };
        }),
        mentions: [] as MentionView[],
        mentionedBy: [] as MentionView[],
        diagnostics: lineDiagnostics(item.line, last),
        ...provenanceFor(doc, item),
      };
      rules.set(item, view);
      return view;
    };

    // Examples sit under the first rule with their ID in the same part of the document.
    const attached = new Set<SpecItem>();
    const seen = new Set<string>();
    for (const item of [...doc.rules, ...doc.history.filter((i) => i.role === "rule")]) {
      const slot = `${item.section === "history" ? "h" : "r"}:${item.id}`;
      if (item.id === null || seen.has(slot)) continue;
      seen.add(slot);
      attached.add(item);
    }
    const ruleViews = doc.rules.map(ruleView);
    const historyViews = doc.history.filter((i) => i.role === "rule").map(ruleView);
    for (const [item, view] of rules) {
      const target = item.marker?.kind === "superseded" ? item.marker.target : null;
      const successor = target !== null ? entry.ruleById.get(target) : undefined;
      if (successor && successor !== item && item.id !== null) {
        rules.get(successor)?.supersedes.push({ id: item.id, href: view.href });
      }
    }

    // Examples with no rule to sit under: orphans, and examples of a duplicated ID's later rule.
    const requirementIds = new Set(doc.rules.map((r) => r.id));
    const historyIds = new Set(doc.history.filter((i) => i.role === "rule").map((r) => r.id));
    const loose: LooseItemView[] = [...doc.examples, ...doc.history.filter((i) => i.role === "example")]
      .filter((e) => e.id === null || !(e.section === "history" ? historyIds : requirementIds).has(e.id))
      .map((e) => {
        const text = itemText(e);
        return {
          id: e.id,
          section: e.section === "history" ? ("history" as const) : ("examples" as const),
          text,
          html: renderInline(text, renderer(entry, null, e.section === "history" ? "History" : "Examples")),
          line: e.line,
          diagnostics: lineDiagnostics(e.line, endLine(doc, e)),
        };
      });

    const sectionView = (name: string, span: Span, line: number): SectionView => ({
      name,
      html: renderMarkdown(sliceText(doc, span), renderer(entry, null, name)),
      line,
    });
    const intentSection = doc.sections.find((s) => s.role === "intent" && s.hasContent);
    const first = doc.sections[0];
    const bodyStart = doc.frontMatter?.span.end ?? 0;
    const preambleSpan = { start: bodyStart, end: first ? first.span.start : doc.bytes.length };
    const preambleText = doc.source ? sliceText(doc, preambleSpan) : "";
    const preambleLine = doc.source ? doc.source.positionOfByte(bodyStart).line : 1;
    const errors = diagnostics.filter((d) => d.severity === "error").length;

    return {
      entry,
      rules,
      view: {
        key: entry.key,
        href: entry.href,
        id: doc.id,
        path: doc.path,
        folder: posix.dirname(doc.path),
        title: entry.title,
        kind: doc.meta?.kind ?? null,
        status: doc.status,
        state: doc.meta !== null ? "ok" : "invalid",
        writable: !set.readOnlyPaths.has(doc.path),
        paths: doc.meta?.paths ?? [],
        links: doc.links.map((l) => {
          const to = entryById.get(l.target);
          return { rel: l.rel, target: l.target, title: to?.title ?? null, href: to?.href ?? null };
        }),
        counts,
        errors,
        notes: diagnostics.length - errors,
        preamble:
          preambleText.trim() !== ""
            ? { name: "", html: renderMarkdown(preambleText, renderer(entry, null, "preamble")), line: preambleLine }
            : null,
        intent: intentSection ? sectionView(intentSection.name, intentSection.bodySpan, intentSection.line) : null,
        rules: ruleViews,
        history: historyViews,
        loose,
        sections: doc.sections
          .filter((s) => s.role === "other" && s.hasContent)
          .map((s) => sectionView(s.name, s.bodySpan, s.line)),
        diagnostics,
      },
    };
  });

  // Files that could not be read have diagnostics and no document. They still appear.
  for (const [path, diagnostics] of diagnosticsByPath) {
    if (entryByPath.has(path) || !path.toLowerCase().endsWith(".md")) continue;
    const errors = diagnostics.filter((d) => d.severity === "error").length;
    const key = `/file/${path}`;
    drafts.push({
      entry: null,
      rules: new Map(),
      view: {
        key,
        href: `#/file/${encodePath(path)}`,
        id: null,
        path,
        folder: posix.dirname(path),
        title: basename(path),
        kind: null,
        status: null,
        state: "unreadable",
        writable: false,
        paths: [],
        links: [],
        counts: emptyCounts(),
        errors,
        notes: diagnostics.length - errors,
        preamble: null,
        intent: null,
        rules: [],
        history: [],
        loose: [],
        sections: [],
        diagnostics,
      },
    });
  }
  drafts.sort((a, b) => (a.view.path < b.view.path ? -1 : a.view.path > b.view.path ? 1 : 0));

  // Pass 3: backlinks.
  const draftByEntry = new Map<DocEntry, Draft>();
  for (const d of drafts) if (d.entry) draftByEntry.set(d.entry, d);
  const documentMentions = new Map<DocEntry, MentionView[]>();
  const push = (list: MentionView[], m: MentionView): void => {
    if (!list.some((x) => x.href === m.href && x.text === m.text)) list.push(m);
  };
  for (const { from, to } of pending) {
    const fromDraft = draftByEntry.get(from.entry)!;
    const toDraft = draftByEntry.get(to.entry)!;
    const fromRule = from.rule ? fromDraft.rules.get(from.rule) : undefined;
    const toRule = to.rule ? toDraft.rules.get(to.rule) : undefined;
    const outgoing: MentionView = toRule
      ? { href: toRule.href, text: toRule.address ?? `${to.entry.key}#${toRule.key}`, title: to.entry.title }
      : { href: to.entry.href, text: to.entry.doc.id ?? to.entry.doc.path, title: to.entry.title };
    const incoming: MentionView = fromRule
      ? { href: fromRule.href, text: fromRule.address ?? `${from.entry.key}#${fromRule.key}`, title: from.entry.title }
      : {
          href: from.entry.href,
          text: `${from.entry.doc.id ?? from.entry.doc.path} · ${from.section ?? "text"}`,
          title: from.entry.title,
        };
    if (fromRule) push(fromRule.mentions, outgoing);
    if (toRule) {
      push(toRule.mentionedBy, incoming);
    } else if (to.entry !== from.entry) {
      let list = documentMentions.get(to.entry);
      if (!list) documentMentions.set(to.entry, (list = []));
      push(list, incoming);
    }
  }

  const documents: DocumentView[] = drafts.map((draft) => {
    const id = draft.view.id;
    const linkedFrom: DocumentLinkView[] = [];
    if (draft.entry && draft.entry.key === id) {
      for (const other of entries) {
        if (other === draft.entry) continue;
        for (const l of other.doc.links) {
          if (l.target === id) {
            linkedFrom.push({ rel: l.rel, target: other.doc.id ?? other.doc.path, title: other.title, href: other.href });
          }
        }
      }
    }
    return {
      ...draft.view,
      linkedFrom,
      mentionedBy: draft.entry ? (documentMentions.get(draft.entry) ?? []) : [],
    };
  });

  // Reading order and navigation groups.
  const productFirst = (a: DocumentView, b: DocumentView): number => {
    const pa = a.kind === "product" ? 0 : 1;
    const pb = b.kind === "product" ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  };
  const ordered = [...documents].sort(productFirst);
  const groupMap = new Map<string, string[]>();
  for (const d of ordered) {
    const list = groupMap.get(d.folder);
    if (list) list.push(d.key);
    else groupMap.set(d.folder, [d.key]);
  }
  const groups = [...groupMap.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((folder) => ({ folder, documents: groupMap.get(folder)! }));

  const totalRules = emptyCounts();
  for (const d of documents) for (const label of RULE_LABELS) totalRules[label] += d.counts[label];
  const errors = allDiagnostics.filter((d) => d.severity === "error");
  const notes = allDiagnostics.filter((d) => d.severity === "note");

  return {
    modelVersion: VIEW_MODEL_VERSION,
    revision: options.revision ?? "",
    project: {
      name: basename(location.projectRoot),
      root: location.projectRoot,
      specRoot: location.specRoot,
      lastSyncedCommit: null,
    },
    totals: { documents: documents.length, rules: totalRules, errors: errors.length, notes: notes.length },
    groups,
    order: ordered.map((d) => d.key),
    documents,
    attention: {
      disputes: ordered.flatMap((d) =>
        [...d.rules, ...d.history].filter((r) => r.label === "disputed").map((r) => ({ docKey: d.key, ruleKey: r.key })),
      ),
      errors,
      notes,
      regressions: null,
      worthConfirming: null,
      handEdited: null,
      uncoveredPaths: null,
    },
    diagnostics: allDiagnostics,
  };
}
