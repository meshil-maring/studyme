// A table's rows and cells as they are drawn. A row is drawn again only when it changed, so typing
// in one cell of a long table leaves the others alone.
import { Fragment, memo, type ReactNode } from 'react';
import { Platform, Pressable, Text, View, type TextStyle } from 'react-native';

import type { EditorLook } from '@/components/notes/editor/look';
import type { CellMetrics } from '@/components/notes/table/metrics';
import { liveInline, type LivePiece } from '@/lib/live-markdown';
import type { CellAlign, TableColumn, TableRow } from '@/lib/table';

const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, Menlo, Consolas, monospace' });
/** A second click on a cell would select a word of it. */
const NOT_SELECTABLE = { userSelect: 'none' } as TextStyle;

function pieceStyle(piece: LivePiece, look: EditorLook): TextStyle {
  const under = piece.underline || piece.link;
  return {
    ...(piece.bold ? { fontWeight: '700' } : {}),
    ...(piece.italic ? { fontStyle: 'italic' } : {}),
    ...(under || piece.strike ? { textDecorationLine: under && piece.strike ? 'underline line-through' : under ? 'underline' : 'line-through' } : {}),
    ...(piece.highlight ? { backgroundColor: look.highlight } : {}),
    ...(piece.code ? { fontFamily: MONO, backgroundColor: look.code } : {}),
    ...(piece.link ? { color: look.link } : {}),
  };
}

/** A cell's words with their styles on and the marks for them ("**") left out, as its input shows them. */
function CellWords({ text, header, align, look, metrics }: { text: string; header: boolean; align: CellAlign; look: EditorLook; metrics: CellMetrics }) {
  return (
    <Text
      style={[
        NOT_SELECTABLE,
        { color: look.text, fontSize: metrics.fontSize, lineHeight: metrics.lineHeight, textAlign: align, fontWeight: header ? '700' : '400' },
      ]}
    >
      {text.split('\n').map((line, k) => (
        <Fragment key={k}>
          {k > 0 ? '\n' : null}
          {liveInline(line).map((piece, p) =>
            piece.syntax ? null : (
              <Text key={p} style={pieceStyle(piece, look)}>
                {/* A link shows its own words ("[[Title|words]]"). */}
                {piece.link ? piece.text.slice(piece.text.indexOf('|') + 1) : piece.text}
              </Text>
            ),
          )}
        </Fragment>
      ))}
    </Text>
  );
}

/** What a cell is called: "Column 2 heading", "Row 3, column 2". Rows are counted under the header. */
export const cellName = (row: number, column: number, header: boolean) =>
  header && row === 0 ? `Column ${column + 1} heading` : `Row ${header ? row : row + 1}, column ${column + 1}`;

type RowProps = {
  row: TableRow;
  /** Which row of the table it is. */
  index: number;
  columns: TableColumn[];
  widths: number[];
  /** Whether the table has a header (this row is it when it is the first). */
  header: boolean;
  look: EditorLook;
  metrics: CellMetrics;
  /** Its height at least (px). */
  minHeight: number;
  /** The first and last of the row's selected cells; -1 for none. */
  from: number;
  to: number;
  /** They aren't the only selected cell of the table. */
  several: boolean;
  /** The selected cell's text box, while it is typed in. */
  input: ReactNode;
  onPressCell: (row: string, column: string) => void;
  /** Held down: the selection goes on to it. */
  onHoldCell: (row: string, column: string) => void;
  onHeight: (row: string, top: number, height: number) => void;
};

export const Row = memo(function Row({ row, index, columns, widths, header, look, metrics, minHeight, from, to, several, input, onPressCell, onHoldCell, onHeight }: RowProps) {
  const heading = header && index === 0;
  return (
    <View
      onLayout={(e) => onHeight(row.id, e.nativeEvent.layout.y, e.nativeEvent.layout.height)}
      style={{ flexDirection: 'row', minHeight, backgroundColor: heading ? look.tiles.neutral.fill : undefined }}
    >
      {row.cells.map((cell, c) => {
        const column = columns[c];
        const align = cell.align ?? column.align ?? 'left';
        const isSelected = c >= from && c <= to;
        const box = {
          width: widths[c],
          borderLeftWidth: 1,
          borderTopWidth: 1,
          borderColor: look.syntax,
          paddingHorizontal: metrics.padX,
          paddingVertical: metrics.padY,
        } as const;
        const name = cellName(index, c, header);
        const mark = isSelected ? (
          <View
            pointerEvents="none"
            testID="table-selected"
            style={[
              { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
              // Several have one outline round them all (SelectionOutline), and the accent, see-through.
              several ? { backgroundColor: `${look.accent}2E` } : { borderWidth: 2, borderColor: look.accent, borderRadius: 2 },
            ]}
          />
        ) : null;
        if (isSelected && input) {
          return (
            <View key={column.id} style={box}>
              {input}
              {mark}
            </View>
          );
        }
        return (
          <Pressable
            key={column.id}
            onPress={() => onPressCell(row.id, column.id)}
            onLongPress={() => onHoldCell(row.id, column.id)}
            tabIndex={-1}
            accessibilityRole="button"
            accessibilityLabel={cell.text ? `${name}: ${cell.text}` : `${name}, empty`}
            accessibilityHint={isSelected && !several ? 'Writes in the cell' : 'Selects the cell'}
            accessibilityState={{ selected: isSelected }}
            style={box}
          >
            <CellWords text={cell.text} header={heading} align={align} look={look} metrics={metrics} />
            {mark}
          </Pressable>
        );
      })}
    </View>
  );
});
