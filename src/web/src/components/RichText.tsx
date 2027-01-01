/**
 * Draws rich-text nodes from the wire model as elements. Text from a spec
 * file reaches the page only as React text children, never as HTML, so markup
 * written in a spec cannot run (PRV-05). Links go to rules and documents of
 * this project, to the page of a concept or actor the text names (ONT-03), or
 * to http, https and mailto addresses in a new tab.
 */
import { createContext, useContext } from "react";
import type { ReactNode } from "react";
import type { Rich, RichBlock, RichInline } from "../../../server/shared/model.ts";
import { conceptRoute, formatRoute, targetRoute } from "../router.ts";

/** Where references open and which words to highlight. */
export interface RichContext {
  /** True inside the combined view, so references stay in it. */
  readonly combined: boolean;
  /** Lower-cased search words to mark. */
  readonly terms: readonly string[];
  /** True where the text sits inside a link already: references are drawn as text. */
  readonly plain?: boolean;
}

const Context = createContext<RichContext>({ combined: false, terms: [] });
export const RichProvider = Context.Provider;

function marked(text: string, terms: readonly string[]): ReactNode {
  if (terms.length === 0 || text === "") return text;
  const lower = text.toLowerCase();
  const out: ReactNode[] = [];
  let at = 0;
  while (at < text.length) {
    let next = -1;
    let length = 0;
    for (const term of terms) {
      if (term === "") continue;
      const i = lower.indexOf(term, at);
      if (i >= 0 && (next < 0 || i < next || (i === next && term.length > length))) {
        next = i;
        length = term.length;
      }
    }
    if (next < 0) break;
    if (next > at) out.push(text.slice(at, next));
    out.push(<mark key={next}>{text.slice(next, next + length)}</mark>);
    at = next + length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function Inline({ node }: { node: RichInline }): ReactNode {
  const { combined, terms, plain } = useContext(Context);
  switch (node.t) {
    case "text":
      return marked(node.v, terms);
    case "ref":
      if (node.kind === "missing-rule") {
        return (
          <span className="ref-missing" title={node.title}>
            {marked(node.text, terms)}
          </span>
        );
      }
      if (plain) return <span className="font-medium">{marked(node.text, terms)}</span>;
      if (node.kind === "concept" || node.kind === "actor") {
        // A name of the domain model: a chip that opens the entry's page. Its shape, not its colour, tells it from a rule link.
        return (
          <a
            data-mention={node.kind}
            className="rounded-[4px] border border-line-strong bg-surface px-1 py-px text-ink no-underline decoration-dotted underline-offset-2 hover:border-accent hover:text-accent hover:underline outline-none focus-visible:ring-2 focus-visible:ring-accent"
            href={formatRoute(conceptRoute(node.slug ?? node.text))}
            title={node.title}
          >
            {marked(node.text, terms)}
          </a>
        );
      }
      return (
        <a className="ref" href={formatRoute(targetRoute(combined, node.docKey, node.ruleKey))} title={node.title}>
          {marked(node.text, terms)}
        </a>
      );
    case "code":
      return (
        <code className="code">
          {node.c.map((c, i) => (
            <Inline key={i} node={c} />
          ))}
        </code>
      );
    case "em":
      return <em><Inlines nodes={node.c} /></em>;
    case "strong":
      return <strong className="font-semibold"><Inlines nodes={node.c} /></strong>;
    case "del":
      return <del><Inlines nodes={node.c} /></del>;
    case "link":
      if (plain) return <Inlines nodes={node.c} />;
      return (
        <a className="ref" href={node.url} title={node.title ?? node.url} target="_blank" rel="noopener noreferrer">
          <Inlines nodes={node.c} />
        </a>
      );
    case "dead":
      return (
        <span className="underline decoration-dotted decoration-faint" title={`Not a link the reader follows: ${node.url}`}>
          <Inlines nodes={node.c} />
        </span>
      );
    case "raw":
      return <code className="code code-raw" title="Markup in the source file, shown as text">{node.v}</code>;
    case "break":
      return <br />;
  }
}

function Inlines({ nodes }: { nodes: readonly RichInline[] }): ReactNode {
  return nodes.map((n, i) => <Inline key={i} node={n} />);
}

function Block({ node }: { node: RichBlock }): ReactNode {
  switch (node.t) {
    case "p":
      return <p><Inlines nodes={node.c} /></p>;
    case "heading":
      // Headings inside a section sit below the page's own headings.
      return (
        <p role="heading" aria-level={Math.min(6, node.depth + 2)} className="pt-1 font-semibold text-ink">
          <Inlines nodes={node.c} />
        </p>
      );
    case "pre":
      return (
        <pre className="overflow-x-auto rounded-md border border-line bg-sunken p-3 font-mono text-[13px] leading-relaxed">
          <code>{node.v}</code>
        </pre>
      );
    case "quote":
      return (
        <blockquote className="space-y-2 border-l-2 border-line-strong pl-3 text-muted">
          <Blocks nodes={node.c} />
        </blockquote>
      );
    case "list": {
      const items = node.items.map((item, i) => (
        <li key={i} className="space-y-1.5 pl-1">
          <Blocks nodes={item} />
        </li>
      ));
      return node.ordered ? (
        <ol className="list-decimal space-y-1 pl-6" start={node.start ?? undefined}>{items}</ol>
      ) : (
        <ul className="list-disc space-y-1 pl-6 marker:text-faint">{items}</ul>
      );
    }
    case "table":
      return (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr>
                {node.head.map((cell, i) => (
                  <th key={i} className="border-b border-line-strong px-2 py-1.5 font-semibold"><Inlines nodes={cell} /></th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, i) => (
                    <td key={i} className="border-b border-line px-2 py-1.5 align-top"><Inlines nodes={cell} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "hr":
      return <hr className="border-line" />;
  }
}

function Blocks({ nodes }: { nodes: readonly RichBlock[] }): ReactNode {
  return nodes.map((n, i) => <Block key={i} node={n} />);
}

/** Draws its children's references as text, for text that sits inside a link. */
export function PlainRich({ children }: { children: ReactNode }): ReactNode {
  const context = useContext(Context);
  return <Context.Provider value={{ ...context, plain: true }}>{children}</Context.Provider>;
}

/** A section body: Intent, Rationale, a preamble. */
export function RichBody({ rich, className = "" }: { rich: Rich; className?: string }): ReactNode {
  return (
    <div className={`space-y-3 leading-relaxed [overflow-wrap:anywhere] ${className}`}>
      <Blocks nodes={rich} />
    </div>
  );
}

/** A rule's or example's text: one paragraph sits inline, anything more keeps its blocks. */
export function RichLine({ rich }: { rich: Rich }): ReactNode {
  const only = rich[0];
  if (rich.length === 1 && only && only.t === "p") return <Inlines nodes={only.c} />;
  return (
    <div className="space-y-2">
      <Blocks nodes={rich} />
    </div>
  );
}
