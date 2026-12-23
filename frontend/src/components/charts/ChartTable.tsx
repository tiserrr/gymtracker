// The table view a chart has (spec §6): the same numbers as rows, in the order given, so a screen
// reader, a keyboard or a printout gets every exact value.

import type { ReactNode } from "react";

export interface ChartTableProps {
  title: string;
  /** The headings; the first column names its row. One may be for screen readers only. */
  columns: ReactNode[];
  /** Mostly words and numbers; "Personal best" comes with its colour. */
  rows: ReactNode[][];
}

export function ChartTable({ title, columns, rows }: ChartTableProps) {
  return (
    // Scrolls when long, so it takes focus: the keyboard can scroll it too (WCAG 2.1.1, axe
    // scrollable-region-focusable). A named region is how a focusable scroll box is announced.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className="chart-table" role="region" aria-label={title} tabIndex={0}>
      <table>
        <caption className="visually-hidden">{title}</caption>
        <thead>
          <tr>
            {columns.map((column, i) => (
              <th key={i} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, row) => (
            <tr key={row}>
              {cells.map((cell, i) =>
                i === 0 ? (
                  <th key={i} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={i}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
