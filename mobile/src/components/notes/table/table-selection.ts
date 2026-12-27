// Which cells of a table are selected: one, or all of those from it to another one.
import type { CellRange, Table } from '@/lib/table';

/** A cell by the numbers of its row and column. */
export type Spot = { row: number; column: number };
/** The selection takes in all of its rows or columns, or the whole table. */
export type Whole = 'rows' | 'columns' | 'all';

/**
 * The selected cell, by its row's and column's ids, and whether it is being written in. With `to`,
 * the cells from it to that one are selected (and none is written in).
 */
export type SelectedCell = { row: string; column: string; editing: boolean; to?: { row: string; column: string; whole?: Whole } };

/** A selection by numbers: where it starts, where it goes on to, and the cells that makes. */
export type TableSelection = { from: Spot; to: Spot; whole?: Whole; range: CellRange };

/** The selection of a table; null when there is none, or its cells are gone. */
export function readSelection(table: Table, selected: SelectedCell | null): TableSelection | null {
  if (!selected) return null;
  const spot = (at: { row: string; column: string }): Spot | null => {
    const row = table.rows.findIndex((r) => r.id === at.row);
    const column = table.columns.findIndex((c) => c.id === at.column);
    return row < 0 || column < 0 ? null : { row, column };
  };
  const from = spot(selected);
  const to = selected.to ? spot(selected.to) : from;
  if (!from || !to) return null;
  const whole = selected.to?.whole;
  const allRows = whole === 'columns' || whole === 'all';
  const allColumns = whole === 'rows' || whole === 'all';
  return {
    from,
    to,
    whole,
    range: {
      top: allRows ? 0 : Math.min(from.row, to.row),
      bottom: allRows ? table.rows.length - 1 : Math.max(from.row, to.row),
      left: allColumns ? 0 : Math.min(from.column, to.column),
      right: allColumns ? table.columns.length - 1 : Math.max(from.column, to.column),
    },
  };
}

/** The cells from one to another, as they are kept selected while the table changes. */
export function selectSpots(table: Table, from: Spot, to: Spot, whole?: Whole): SelectedCell {
  const ids = (at: Spot) => ({ row: table.rows[at.row].id, column: table.columns[at.column].id });
  const several = whole !== undefined || from.row !== to.row || from.column !== to.column;
  return { ...ids(from), editing: false, to: several ? { ...ids(to), whole } : undefined };
}

/** The cells of a range, as they are kept selected. */
export function selectRange(table: Table, { top, left, bottom, right }: CellRange): SelectedCell {
  const from = { row: top, column: left };
  const rows = left === 0 && right === table.columns.length - 1;
  const columns = top === 0 && bottom === table.rows.length - 1;
  return rows && columns ? selectSpots(table, from, from, 'all') : selectSpots(table, from, { row: bottom, column: right }, rows ? 'rows' : columns ? 'columns' : undefined);
}

export const sameRange = (a: CellRange, b: CellRange) => a.top === b.top && a.left === b.left && a.bottom === b.bottom && a.right === b.right;
