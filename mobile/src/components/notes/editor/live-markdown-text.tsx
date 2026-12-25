import { memo, useMemo } from 'react';
import { Platform, Text, type TextStyle } from 'react-native';

import type { EditorLook } from '@/components/notes/editor/look';
import { codeLines, liveLine, type LiveLineKind, type LivePiece } from '@/lib/live-markdown';

/**
 * Past this many characters the text is shown plain while it is written: styling every line on
 * each key press would slow typing down on a long note.
 */
export const LIVE_STYLE_MAX = 20000;

const CODE_FONT = Platform.select({ ios: 'Menlo', default: 'monospace' });

/** Each kind of line's size. */
export const LINE_LOOK: Record<LiveLineKind, TextStyle> = {
  h1: { fontSize: 28, lineHeight: 36, fontWeight: '800' },
  h2: { fontSize: 24, lineHeight: 32, fontWeight: '700' },
  h3: { fontSize: 21, lineHeight: 29, fontWeight: '700' },
  h4: { fontSize: 19, lineHeight: 27, fontWeight: '600' },
  text: { fontSize: 18, lineHeight: 28 },
  syntax: { fontSize: 18, lineHeight: 28 },
  code: { fontSize: 16, lineHeight: 24, fontFamily: CODE_FONT },
};

function pieceStyle(piece: LivePiece, look: EditorLook): TextStyle {
  const under = piece.underline || piece.link;
  const through = piece.strike || piece.done;
  const color = piece.syntax ? look.syntax : piece.marker ? look.accent : piece.link ? look.link : piece.done ? look.secondary : undefined;
  return {
    ...(under || through ? { textDecorationLine: under && through ? 'underline line-through' : under ? 'underline' : 'line-through' } : {}),
    ...(piece.bold ? { fontWeight: '700' } : piece.marker ? { fontWeight: '600' } : {}),
    ...(piece.italic ? { fontStyle: 'italic' } : {}),
    ...(piece.highlight ? { backgroundColor: look.highlight } : {}),
    ...(piece.code ? { fontFamily: CODE_FONT, backgroundColor: look.code } : {}),
    ...(color ? { color } : {}),
  };
}

const LiveLineText = memo(function LiveLineText({ line, inCode, last, look }: { line: string; inCode: boolean; last: boolean; look: EditorLook }) {
  const styled = useMemo(() => liveLine(line, inCode), [line, inCode]);
  return (
    <Text style={LINE_LOOK[styled.kind]}>
      {styled.pieces.map((piece, i) => (
        <Text key={i} style={pieceStyle(piece, look)}>
          {piece.text}
        </Text>
      ))}
      {last ? null : <Text style={LINE_LOOK.text}>{'\n'}</Text>}
    </Text>
  );
});

/**
 * The note's text styled as it is written, to put inside its TextInput (in place of `value`): the
 * same characters, so the cursor stays where it was. Null for a long note, whose TextInput then
 * shows `value` plain.
 */
export function useLiveMarkdown(text: string, look: EditorLook) {
  return useMemo(() => {
    if (text.length > LIVE_STYLE_MAX) return null;
    const lines = text.split('\n');
    const code = codeLines(lines);
    return lines.map((line, i) => <LiveLineText key={i} line={line} inCode={code[i]} last={i === lines.length - 1} look={look} />);
  }, [text, look]);
}
