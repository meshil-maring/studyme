import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Text, View, type TextStyle } from 'react-native';

import type { EditorLook } from '@/components/notes/editor/look';
import type { EditorCommand } from '@/lib/editor-commands';

const GLYPH_LOOK: Record<NonNullable<NonNullable<EditorCommand['glyph']>['look']>, TextStyle> = {
  bold: { fontWeight: '800' },
  italic: { fontStyle: 'italic', fontFamily: 'serif', fontWeight: '600' },
  underline: { textDecorationLine: 'underline' },
  strike: { textDecorationLine: 'line-through' },
};

/** A command's square: its letters ("H1", "B") or icon, on its kind's colour. */
export function CommandTile({
  command,
  look,
  size = 30,
  soon = command.soon === true,
}: {
  command: EditorCommand;
  look: EditorLook;
  size?: number;
  /** Not available (yet): shown fainter. */
  soon?: boolean;
}) {
  const tone = look.tiles[command.tone];
  return (
    <View
      style={{ width: size, height: size, borderRadius: size * 0.27, backgroundColor: tone.fill, opacity: soon ? 0.55 : 1 }}
      className="items-center justify-center"
    >
      {command.glyph ? (
        <Text
          allowFontScaling={false}
          style={[{ color: tone.ink, fontSize: size * 0.52, fontWeight: '700' }, command.glyph.look ? GLYPH_LOOK[command.glyph.look] : null]}
        >
          {command.glyph.text}
        </Text>
      ) : (
        <MaterialCommunityIcons name={command.icon ?? 'help'} size={size * 0.62} color={tone.ink} />
      )}
    </View>
  );
}
