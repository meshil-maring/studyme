// The bar over a selected table: a menu of what can be done with the selected cells, their rows and
// columns, selecting every cell, where the selected cells' words are, deleting the table, and Done.
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useRef, useState, type ComponentProps, type ComponentRef, type ReactNode } from 'react';
import { Modal, Platform, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';

import { KEEPS_FOCUS } from '@/components/notes/editor/keep-focus';
import type { EditorLook } from '@/components/notes/editor/look';
import { TOOLBAR_HEIGHT, whereOnScreen } from '@/components/notes/table/metrics';
import type { CellAlign } from '@/lib/table';

const WEB = Platform.OS === 'web';

type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

export type TableAction =
  | 'select-row'
  | 'select-column'
  | 'copy'
  | 'clear'
  | 'column-left'
  | 'column-right'
  | 'row-above'
  | 'row-below'
  | 'delete-column'
  | 'delete-row'
  | 'delete-table';
export type TextStyleKey = 'bold' | 'italic' | 'underline';

/** The menu, for a selection of so many rows and columns. */
const menuFor = (rows: number, columns: number): { action: TableAction; label: string; icon: IconName }[][] => [
  [
    { action: 'copy', label: 'Copy text', icon: 'content-copy' },
    { action: 'clear', label: 'Clear text', icon: 'eraser' },
  ],
  [
    { action: 'select-row', label: rows > 1 ? `Select ${rows} rows` : 'Select row', icon: 'table-row' },
    { action: 'select-column', label: columns > 1 ? `Select ${columns} columns` : 'Select column', icon: 'table-column' },
  ],
  [
    { action: 'column-left', label: 'Add column left', icon: 'table-column-plus-before' },
    { action: 'column-right', label: 'Add column right', icon: 'table-column-plus-after' },
  ],
  [
    { action: 'row-above', label: 'Add row above', icon: 'table-row-plus-before' },
    { action: 'row-below', label: 'Add row below', icon: 'table-row-plus-after' },
  ],
  [
    { action: 'delete-column', label: columns > 1 ? `Delete ${columns} columns` : 'Delete column', icon: 'table-column-remove' },
    { action: 'delete-row', label: rows > 1 ? `Delete ${rows} rows` : 'Delete row', icon: 'table-row-remove' },
  ],
  [{ action: 'delete-table', label: 'Delete table', icon: 'trash-can-outline' }],
];
const MENU_WIDTH = 232;
const ITEM_HEIGHT = 44;
/** Space kept between the menu and the screen's sides. */
const SCREEN_EDGE = 12;

const ALIGNS: { align: CellAlign; label: string; icon: IconName }[] = [
  { align: 'left', label: 'Align left', icon: 'format-align-left' },
  { align: 'center', label: 'Align center', icon: 'format-align-center' },
  { align: 'right', label: 'Align right', icon: 'format-align-right' },
];

const STYLES: { key: TextStyleKey; label: string; icon: IconName }[] = [
  { key: 'bold', label: 'Bold', icon: 'format-bold' },
  { key: 'italic', label: 'Italic', icon: 'format-italic' },
  { key: 'underline', label: 'Underline', icon: 'format-underline' },
];

function BarButton({ label, look, lit, expanded, onPress, wide = false, fill, children }: { label: string; look: EditorLook; lit?: boolean; expanded?: boolean; onPress: () => void; wide?: boolean; fill?: string; children: ReactNode }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ ...(lit === undefined ? {} : { selected: lit }), ...(expanded === undefined ? {} : { expanded }) }}
      hitSlop={{ top: 4, bottom: 4 }}
      style={({ pressed }) => ({
        height: 38,
        width: wide ? 60 : 44,
        // On a narrow phone they are all a little narrower.
        flexShrink: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 10,
        // The accent, see-through.
        backgroundColor: fill ?? (lit ? `${look.accent}40` : pressed || expanded ? look.border : 'transparent'),
        opacity: fill && pressed ? 0.7 : 1,
      })}
    >
      {children}
    </Pressable>
  );
}

export function TableToolbar({
  look,
  rows,
  columns,
  all,
  align,
  onAll,
  onAlign,
  onStyle,
  onAction,
  onMenu,
  onDone,
}: {
  look: EditorLook;
  /** How many rows and columns the selected cells are in, and whether they are all of the table's. */
  rows: number;
  columns: number;
  all: boolean;
  /** Where the selected cells' words are; null when not all at one side. */
  align: CellAlign | null;
  /** Selects every cell, or only one again. */
  onAll: () => void;
  onAlign: (align: CellAlign) => void;
  /** Makes the selected cells' words bold, italic or underlined, where the text has those. */
  onStyle?: (key: TextStyleKey) => void;
  onAction: (action: TableAction) => void;
  /** The menu opened or closed. */
  onMenu: (open: boolean) => void;
  /** Finished with the table. */
  onDone: () => void;
}) {
  const bar = useRef<ComponentRef<typeof View>>(null);
  const screen = useWindowDimensions();
  /** Where the menu opens on the screen; null while it is closed. */
  const [menuAt, setMenuAt] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const menu = menuFor(rows, columns);
  // Its items, the lines between its groups, and its own edges.
  const menuHeight = (menu.flat().length + (onStyle ? 1 : 0)) * ITEM_HEIGHT + (menu.length - 1) * 13 + 14;

  function openMenu() {
    whereOnScreen(bar.current, (x, y, height) => {
      const below = y + height + 6;
      const room = screen.height - below - SCREEN_EDGE;
      // Under the bar; higher up when the screen ends before the menu does.
      const top = room >= menuHeight ? below : Math.max(SCREEN_EDGE, screen.height - SCREEN_EDGE - menuHeight);
      setMenuAt({
        left: Math.max(SCREEN_EDGE, Math.min(x, screen.width - MENU_WIDTH - SCREEN_EDGE)),
        top,
        maxHeight: screen.height - top - SCREEN_EDGE,
      });
      onMenu(true);
    });
  }

  function closeMenu() {
    setMenuAt(null);
    // A browser's menu keeps the cursor until it is gone (onDismiss).
    if (!WEB) onMenu(false);
  }

  const divider = <View style={{ width: 1, height: 24, marginHorizontal: 5, backgroundColor: look.border }} />;
  return (
    <View
      ref={bar}
      {...KEEPS_FOCUS}
      collapsable={false}
      accessibilityRole="toolbar"
      accessibilityLabel="Table"
      testID="table-toolbar"
      style={{
        height: TOOLBAR_HEIGHT,
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        maxWidth: '100%',
        paddingHorizontal: 5,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: look.border,
        backgroundColor: look.toolbar,
      }}
    >
      <BarButton label="Table options" look={look} expanded={menuAt !== null} onPress={openMenu} wide>
        <MaterialCommunityIcons name="table" size={23} color={look.text} />
        <MaterialCommunityIcons name="chevron-down" size={18} color={look.text} />
      </BarButton>
      {divider}
      <BarButton label="Select all cells" look={look} lit={all} onPress={onAll}>
        <MaterialCommunityIcons name="select-all" size={22} color={all ? look.accent : look.text} />
      </BarButton>
      {ALIGNS.map((option) => (
        <BarButton key={option.align} label={option.label} look={look} lit={align === option.align} onPress={() => onAlign(option.align)}>
          <MaterialCommunityIcons name={option.icon} size={22} color={align === option.align ? look.accent : look.text} />
        </BarButton>
      ))}
      {divider}
      <BarButton label="Delete table" look={look} onPress={() => onAction('delete-table')}>
        <MaterialCommunityIcons name="trash-can-outline" size={22} color={look.text} />
      </BarButton>
      <BarButton label="Done" look={look} onPress={onDone} fill={look.activeKey}>
        <MaterialCommunityIcons name="check-bold" size={22} color={look.activeInk} />
      </BarButton>

      <Modal visible={menuAt !== null} transparent animationType={WEB ? 'none' : 'fade'} onRequestClose={closeMenu} onDismiss={WEB ? () => onMenu(false) : undefined} statusBarTranslucent navigationBarTranslucent>
        <Pressable style={{ flex: 1 }} onPress={closeMenu} accessibilityLabel="Close the menu" />
        {menuAt ? (
          <View
            accessibilityRole="menu"
            accessibilityLabel="Table options"
            style={{
              position: 'absolute',
              left: menuAt.left,
              top: menuAt.top,
              width: MENU_WIDTH,
              maxHeight: menuAt.maxHeight,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: look.border,
              backgroundColor: look.popup,
            }}
          >
            <ScrollView bounces={false} contentContainerStyle={{ paddingVertical: 6, paddingHorizontal: 6 }}>
              {onStyle ? (
                <View style={{ flexDirection: 'row', height: ITEM_HEIGHT }}>
                  {STYLES.map((style) => (
                    <Pressable
                      key={style.key}
                      accessibilityRole="menuitem"
                      accessibilityLabel={style.label}
                      onPress={() => {
                        closeMenu();
                        onStyle(style.key);
                      }}
                      style={({ pressed }) => ({ flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: pressed ? look.border : 'transparent' })}
                    >
                      <MaterialCommunityIcons name={style.icon} size={23} color={look.text} />
                    </Pressable>
                  ))}
                </View>
              ) : null}
              {menu.map((group, g) => (
                <View key={g}>
                  {g > 0 ? <View style={{ height: 1, marginVertical: 6, marginHorizontal: 8, backgroundColor: look.border }} /> : null}
                  {group.map((item) => {
                    const ink = item.action === 'delete-table' ? look.tiles.red.ink : look.text;
                    return (
                      <Pressable
                        key={item.action}
                        accessibilityRole="menuitem"
                        accessibilityLabel={item.label}
                        onPress={() => {
                          closeMenu();
                          onAction(item.action);
                        }}
                        style={({ pressed }) => ({
                          height: ITEM_HEIGHT,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 14,
                          paddingHorizontal: 10,
                          borderRadius: 10,
                          backgroundColor: pressed ? look.border : 'transparent',
                        })}
                      >
                        <MaterialCommunityIcons name={item.icon} size={22} color={ink} />
                        <Text style={{ flex: 1, fontSize: 16, color: ink }} numberOfLines={1}>
                          {item.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </ScrollView>
          </View>
        ) : null}
      </Modal>
    </View>
  );
}
