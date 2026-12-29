/**
 * Search over a snapshot: rule text, IDs, addresses and examples. Pure.
 * Every word of the query must match somewhere in a rule; matching ignores
 * case. An exact ID or address comes first, then ID and address matches, then
 * text, then examples, each in reading order.
 */
import { ruleRef } from "./snapshot.ts";
import type { Snapshot } from "./snapshot.ts";
import type { DocumentSummary, RuleLabel, SearchHit, SearchResponse } from "./shared/model.ts";

export interface SearchQuery {
  readonly q: string;
  /** Empty means every label. */
  readonly labels: readonly RuleLabel[];
  /** Restrict to one document. */
  readonly docKey?: string | null;
  readonly limit?: number;
}

export const DEFAULT_SEARCH_LIMIT = 200;

export function search(snapshot: Snapshot, query: SearchQuery): SearchResponse {
  const q = query.q.trim();
  const terms = q.toLowerCase().split(/\s+/).filter((t) => t !== "");
  const labels = new Set(query.labels);
  const limit = Math.max(1, query.limit ?? DEFAULT_SEARCH_LIMIT);
  const whole = q.toLowerCase();

  const scored: { hit: SearchHit; score: number; order: number }[] = [];
  let order = 0;
  // With neither words nor labels there is nothing to look for.
  if (terms.length > 0 || labels.size > 0) {
    for (const document of snapshot.documents) {
      if (query.docKey && document.key !== query.docKey) continue;
      for (const rule of [...document.rules, ...document.history]) {
        order += 1;
        if (labels.size > 0 && !labels.has(rule.label)) continue;
        const id = (rule.id ?? "").toLowerCase();
        const address = (rule.address ?? `${document.key}#${rule.key}`).toLowerCase();
        const text = rule.text.toLowerCase();
        const examples = rule.examples.map((e) => e.text.toLowerCase());
        const matched = new Set<SearchHit["matched"][number]>();
        let all = true;
        let example: string | null = null;
        for (const term of terms) {
          let found = false;
          if (id !== "" && id.includes(term)) (matched.add("id"), (found = true));
          if (address.includes(term)) (matched.add("address"), (found = true));
          if (text.includes(term)) (matched.add("text"), (found = true));
          const i = examples.findIndex((e) => e.includes(term));
          if (i >= 0) {
            matched.add("example");
            found = true;
            if (!text.includes(term) && example === null) example = rule.examples[i]!.text;
          }
          if (!found) {
            all = false;
            break;
          }
        }
        if (!all) continue;
        let score = 0;
        if (terms.length > 0) {
          if (id === whole || address === whole) score = 100;
          else if (matched.has("id")) score = id.startsWith(terms[0]!) ? 60 : 50;
          else if (matched.has("address")) score = 40;
          else if (matched.has("text")) score = 20;
          else score = 10;
        }
        const rank = (["address", "id", "text", "example"] as const).filter((m) => matched.has(m));
        scored.push({ hit: { ...ruleRef(document, rule), matched: rank, example }, score, order });
      }
    }
  }
  scored.sort((a, b) => b.score - a.score || a.order - b.order);

  const documents: DocumentSummary[] =
    terms.length === 0
      ? []
      : snapshot.summary.groups
          .flatMap((g) => g.documents)
          .filter((d) => {
            const hay = `${d.id ?? ""}\n${d.title}\n${d.path}`.toLowerCase();
            return terms.every((t) => hay.includes(t));
          });

  return {
    revision: snapshot.revision,
    query: q,
    terms,
    labels: [...labels],
    total: scored.length,
    hits: scored.slice(0, limit).map((s) => s.hit),
    documents,
  };
}
