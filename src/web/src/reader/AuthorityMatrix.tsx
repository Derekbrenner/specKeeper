import type { ReactNode } from "react";
import type { Domain } from "../../../server/shared/model.ts";
import { Icon } from "../components/Icons.tsx";
import { conceptRoute, formatRoute } from "../router.ts";

/** A transition's states as the model gives them: `axis: from → to`, or what there is of it. */
export function transitionStates(t: Domain["transitions"][number]): string {
  if (t.axis === null) return "no state axis";
  const from = t.from.length > 0 ? t.from.join(", ") : "(new)";
  return `${t.axis}: ${from} → ${t.to ?? "(unchanged)"}`;
}

/**
 * Who can cause what (ONT-01): one row for each transition of the `Model`
 * YAML, one column for each actor and for each concept that itself acts, and
 * a mark where the transition names it under `actors`. Nothing else decides a cell. A mark is an icon with
 * words for a screen reader, an empty cell a dash: no cell says anything by
 * colour alone.
 */
export function AuthorityMatrix({ domain }: { domain: Domain }): ReactNode {
  const { matrix } = domain;
  // A column is an actor, or a concept that itself acts: one a transition names under `actors`.
  const actors = matrix.actors.flatMap((slug) => domain.actors.find((a) => a.slug === slug) ?? domain.concepts.find((c) => c.slug === slug) ?? []);
  const transitions = matrix.transitions.flatMap((slug) => domain.transitions.find((t) => t.slug === slug) ?? []);
  if (transitions.length === 0) return <p className="text-sm text-muted">The model names no transitions.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface" data-authority-matrix="">
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">Actors by transition: which actor can cause which transition</caption>
        <thead>
          <tr>
            <th scope="col" className="border-b border-line-strong px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-faint">Transition</th>
            {actors.map((a) => (
              <th key={a.slug} scope="col" className="border-b border-line-strong px-3 py-2 text-center font-semibold">
                <a className="ref" href={formatRoute(conceptRoute(a.slug))} title={a.summary ?? `${a.type === "concept" ? "Concept" : "Actor"}: ${a.name}`}>{a.name}</a>
              </th>
            ))}
            {actors.length === 0 ? <th scope="col" className="border-b border-line-strong px-3 py-2 font-normal text-muted">The model names no actors.</th> : null}
          </tr>
        </thead>
        <tbody>
          {transitions.map((t, row) => (
            <tr key={t.slug} data-transition={t.slug}>
              <th scope="row" className="border-b border-line px-3 py-2 align-top font-normal">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-mono text-[13px] font-semibold">{t.slug}</span>
                  <a className="ref" href={formatRoute(conceptRoute(t.concept.slug))}>{t.concept.name}</a>
                  {t.disputed ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-disputed" title="A rule this transition names is disputed">
                      <Icon name="alert" className="size-3.5" />
                      disputed rule
                    </span>
                  ) : null}
                </span>
                <span className="block font-mono text-xs text-muted">{transitionStates(t)}</span>
                {t.actors.length === 0 ? <span className="block text-xs text-muted">No actor named.</span> : null}
              </th>
              {actors.map((a, column) => {
                const can = matrix.cells[row]?.[column] === true;
                return (
                  <td key={a.slug} data-can={can ? "" : undefined} className="border-b border-line px-3 py-2 text-center align-top">
                    {can ? (
                      <>
                        <Icon name="check" className="inline size-4 text-ink" />
                        <span className="sr-only">{a.name} can cause {t.slug}</span>
                      </>
                    ) : (
                      <>
                        <span aria-hidden="true" className="text-faint">–</span>
                        <span className="sr-only">no</span>
                      </>
                    )}
                  </td>
                );
              })}
              {actors.length === 0 ? <td className="border-b border-line" /> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
