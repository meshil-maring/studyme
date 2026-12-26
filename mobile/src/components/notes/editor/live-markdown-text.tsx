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

/** The note page's text size, which LINE_LOOK is for. */
const BODY_SIZE = 18;

/** Each kind of line's size. */
export const LINE_LOOK: Record<LiveLineKind, TextStyle> = {
  h1: { fontSize: 28, lineHeight: 36, fontWeight: '800' },
  h2: { fontSize: 24, lineHeight: 32, fontWeight: '700' },
  h3: { fontSize: 21, lineHeight: 29, fontWeight: '700' },
  h4: { fontSize: 19, lineHeight: 27, fontWeight: '600' },
  text: { fontSize: BODY_SIZE, lineHeight: 28 },
  syntax: { fontSize: BODY_SIZE, lineHeight: 28 },
  code: { fontSize: 16, lineHeight: 24, fontFamily: CODE_FONT },
};

/**
 * Another size for the text than the note page's: a text box on a handwritten page, whose size the
 * student picks and which grows with the zoom. Each line's height is `lineHeight` times its size.
 */
export type LiveSize = { fontSize: number; lineHeight: number };

function lineLooks(size: LiveSize | undefined): Record<LiveLineKind, TextStyle> {
  if (!size) return LINE_LOOK;
  const ratio = size.fontSize / BODY_SIZE;
  const looks = {} as Record<LiveLineKind, TextStyle>;
  for (const kind of Object.keys(LINE_LOOK) as LiveLineKind[]) {
    const fontSize = (LINE_LOOK[kind].fontSize ?? BODY_SIZE) * ratio;
    looks[kind] = { ...LINE_LOOK[kind], fontSize, lineHeight: fontSize * size.lineHeight };
  }
  return looks;
}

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

const LiveLineText = memo(function LiveLineText({
  line,
  inCode,
  last,
  look,
  looks,
  scaling,
}: {
  line: string;
  inCode: boolean;
  last: boolean;
  look: EditorLook;
  looks: Record<LiveLineKind, TextStyle>;
  scaling: boolean;
}) {
  const styled = useMemo(() => liveLine(line, inCode), [line, inCode]);
  return (
    <Text style={looks[styled.kind]} allowFontScaling={scaling}>
      {styled.pieces.map((piece, i) => (
        <Text key={i} style={pieceStyle(piece, look)} allowFontScaling={scaling}>
          {piece.text}
        </Text>
      ))}
      {last ? null : (
        <Text style={looks.text} allowFontScaling={scaling}>
          {'\n'}
        </Text>
      )}
    </Text>
  );
});

/**
 * The note's text styled as it is written, to put inside its TextInput (in place of `value`): the
 * same characters, so the cursor stays where it was. Null for a long note, whose TextInput then
 * shows `value` plain. With `size`, the text is that size and doesn't follow the phone's font size
 * setting (it is drawn on a page, at the page's zoom).
 */
export function useLiveMarkdown(text: string, look: EditorLook, size?: LiveSize) {
  const fontSize = size?.fontSize;
  const lineHeight = size?.lineHeight;
  const looks = useMemo(
    () => lineLooks(fontSize === undefined || lineHeight === undefined ? undefined : { fontSize, lineHeight }),
    [fontSize, lineHeight],
  );
  return useMemo(() => {
    if (text.length > LIVE_STYLE_MAX) return null;
    const lines = text.split('\n');
    const code = codeLines(lines);
    return lines.map((line, i) => (
      <LiveLineText key={i} line={line} inCode={code[i]} last={i === lines.length - 1} look={look} looks={looks} scaling={fontSize === undefined} />
    ));
  }, [text, look, looks, fontSize]);
}
