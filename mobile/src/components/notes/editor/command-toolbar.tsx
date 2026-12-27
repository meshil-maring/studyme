import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

import { KEEPS_FOCUS } from '@/components/notes/editor/keep-focus';
import type { EditorLook } from '@/components/notes/editor/look';
import { MENUS, type MenuKey } from '@/lib/editor-commands';

/** The toolbar's height (without its margin), for placing the menus above it. */
export const TOOLBAR_HEIGHT = 52;
/** Space round the toolbar, inside the screen's edges. */
export const TOOLBAR_MARGIN = 8;

function Key({
  label,
  look,
  active = false,
  disabled = false,
  expanded,
  onPress,
  onCenter,
  children,
}: {
  label: string;
  look: EditorLook;
  active?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  onPress: () => void;
  /** Where the key's middle is across the toolbar, once laid out. */
  onCenter?: (x: number) => void;
  children: ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      onLayout={onCenter ? (e) => onCenter(e.nativeEvent.layout.x + e.nativeEvent.layout.width / 2) : undefined}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, ...(expanded === undefined ? {} : { expanded }) }}
      hitSlop={{ top: 4, bottom: 4 }}
      className="flex-1 items-center justify-center"
      style={{ height: 44, minWidth: 36 }}
    >
      {({ pressed }) => (
        <View
          className="items-center justify-center rounded-xl"
          style={{
            height: 38,
            width: '100%',
            maxWidth: 52,
            backgroundColor: active ? look.activeKey : pressed ? look.border : 'transparent',
            opacity: disabled ? 0.35 : 1,
          }}
        >
          {children}
        </View>
      )}
    </Pressable>
  );
}

/**
 * The bar on top of the keyboard while the note's text is being written (on the web, always at
 * the page's bottom): a key for each of the command menus ( /  \  <  >  @  + ), then undo and redo.
 */
export function CommandToolbar({
  look,
  open,
  onToggle,
  onKeyCenter,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
}: {
  look: EditorLook;
  /** The menu showing, if any: its key is lit. */
  open: MenuKey | null;
  onToggle: (menu: MenuKey) => void;
  /** Where each menu key's middle is across the screen, for pointing its menu at it. */
  onKeyCenter: (menu: MenuKey, x: number) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}) {
  return (
    <View
      testID="command-toolbar"
      {...KEEPS_FOCUS}
      className="flex-row items-center rounded-2xl px-1"
      style={{
        height: TOOLBAR_HEIGHT,
        marginHorizontal: TOOLBAR_MARGIN,
        marginBottom: TOOLBAR_MARGIN,
        backgroundColor: look.toolbar,
        borderWidth: 1,
        borderColor: look.border,
      }}
    >
      {MENUS.map((menu) => {
        const active = open === menu.key;
        const ink = active ? look.activeInk : look.text;
        return (
          <Key
            key={menu.key}
            label={menu.label}
            look={look}
            active={active}
            expanded={active}
            onPress={() => onToggle(menu.key)}
            // The key's place in the bar (padding included), plus the bar's margin and border, is its place on the screen.
            onCenter={(x) => onKeyCenter(menu.key, x + TOOLBAR_MARGIN + 1)}
          >
            {menu.key === 'attach' ? (
              <MaterialCommunityIcons name="plus-circle-outline" size={24} color={ink} />
            ) : (
              <Text allowFontScaling={false} style={{ color: ink, fontSize: 22, fontWeight: '500' }}>
                {menu.glyph}
              </Text>
            )}
          </Key>
        );
      })}
      <View style={{ width: 1, height: 24, backgroundColor: look.border, marginHorizontal: 2 }} />
      <Key label="Undo" look={look} disabled={!canUndo} onPress={onUndo}>
        <MaterialCommunityIcons name="undo-variant" size={24} color={look.text} />
      </Key>
      <Key label="Redo" look={look} disabled={!canRedo} onPress={onRedo}>
        <MaterialCommunityIcons name="redo-variant" size={24} color={look.text} />
      </Key>
    </View>
  );
}
