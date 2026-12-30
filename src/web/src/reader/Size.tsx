import type { ReactNode } from "react";
import { number, sizeLine, sizeRows } from "./sizes.ts";
import type { SpecSize } from "./sizes.ts";

/** A size part by part: how many, characters and estimated tokens, with the total last (UI-19). */
export function SizeTable({ size }: { size: SpecSize }): ReactNode {
  return (
    <table className="mt-2 w-full max-w-md text-sm tabular-nums" data-size-table="">
      <thead>
        <tr className="text-left text-xs text-muted">
          <th className="py-1 pr-4 font-medium">Part</th>
          <th className="py-1 pr-4 text-right font-medium">Count</th>
          <th className="py-1 pr-4 text-right font-medium">Characters</th>
          <th className="py-1 text-right font-medium" title="Characters divided by four. An estimate for comparing, not a measurement.">Tokens, estimated</th>
        </tr>
      </thead>
      <tbody>
        {sizeRows(size).map((row) => (
          <tr key={row.part} data-size-part={row.part} className={`border-t border-line ${row.part === "total" ? "font-semibold" : ""}`}>
            <td className="py-1 pr-4">{row.name}</td>
            <td className="py-1 pr-4 text-right">{row.count === null ? "" : number(row.count)}</td>
            <td className="py-1 pr-4 text-right">{number(row.characters)}</td>
            <td className="py-1 text-right">about {number(row.estimatedTokens)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A document's own size: one line, which opens to the parts. */
export function SizeLine({ size }: { size: SpecSize }): ReactNode {
  return (
    <details className="mt-3 text-xs text-muted" data-size-line="">
      <summary className="cursor-pointer hover:text-ink">Size: {sizeLine(size)}</summary>
      <SizeTable size={size} />
    </details>
  );
}
