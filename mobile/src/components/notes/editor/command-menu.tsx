import { Fragment, useEffect, useState } from 'react';
import { Animated, Pressable, ScrollView, Text, View } from 'react-native';

import { CommandTile } from '@/components/notes/editor/command-tile';
import type { EditorLook } from '@/components/notes/editor/look';
import { commandById, MENUS, menuSections, type EditorCommand, type MenuKey } from '@/lib/editor-commands';

/** How wide a menu is, at most (narrower on a small screen). */
const MENU_WIDTH = 248;
/** The little point under the menu, at its key. */
const POINTER = 12;
/** Space kept between a menu and the screen's sides. */
const EDGE = 12;

function SectionTitle({ title, look }: { title: string; look: EditorLook }) {
  return (
    <Text accessibilityRole="header" className="mb-1.5 mt-1 text-sm font-medium" style={{ color: look.secondary }}>
      {title}
    </Text>
  );
}

const Divider = ({ look }: { look: EditorLook }) => <View className="my-2.5" style={{ height: 1, backgroundColor: look.border }} />;

/**
 * The menu of one of the toolbar's keys, floating above the toolbar with a point at its key: the
 * commands used last (as icons only), then the menu's own, under their headings. It is part of the
 * page, not a window over it, so the keyboard stays up and the cursor stays where it was.
 */
export function CommandMenu({
  menu,
  look,
  recent,
  anchorX,
  screenWidth,
  maxHeight,
  unavailable,
  onRun,
}: {
  menu: MenuKey;
  look: EditorLook;
  /** Ids of the commands used last, newest first. */
  recent: readonly string[];
  /** Where the menu's key is across the screen. */
  anchorX: number;
  screenWidth: number;
  /** The room above the toolbar. */
  maxHeight: number;
  /** Ids of commands that can't be used here: shown as coming soon, and left out of the recent ones. */
  unavailable?: ReadonlySet<string>;
  onRun: (command: EditorCommand) => void;
}) {
  const width = Math.min(MENU_WIDTH, screenWidth - EDGE * 2);
  // Starts a little left of its key, kept on the screen.
  const left = Math.max(EDGE, Math.min(anchorX - 36, screenWidth - width - EDGE));
  const pointerLeft = Math.max(16, Math.min(anchorX - left - POINTER / 2, width - 16 - POINTER));
  const recentCommands = recent.map(commandById).filter((c): c is EditorCommand => c !== undefined && !unavailable?.has(c.id));
  const soon = (command: EditorCommand) => command.soon === true || unavailable?.has(command.id) === true;
  const label = MENUS.find((m) => m.key === menu)?.label ?? 'Commands';

  // Fades and rises in when it opens (and when another key's menu takes its place).
  const [shown] = useState(() => new Animated.Value(0));
  useEffect(() => {
    shown.setValue(0);
    Animated.timing(shown, { toValue: 1, duration: 140, useNativeDriver: true }).start();
  }, [menu, shown]);

  return (
    <Animated.View
      testID="command-menu"
      accessibilityLabel={`${label} menu`}
      style={{
        position: 'absolute',
        left,
        bottom: 0,
        width,
        opacity: shown,
        transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
      }}
    >
      <View className="rounded-2xl" style={{ backgroundColor: look.popup, borderWidth: 1, borderColor: look.border, maxHeight: Math.max(160, maxHeight - POINTER) }}>
        <ScrollView keyboardShouldPersistTaps="always" bounces={false} contentContainerStyle={{ paddingHorizontal: 18, paddingVertical: 14 }}>
          {recentCommands.length > 0 ? (
            <>
              <SectionTitle title="Recently used" look={look} />
              <View className="flex-row items-center" accessibilityRole="toolbar" accessibilityLabel="Recently used">
                {recentCommands.map((command, i) => (
                  <Fragment key={command.id}>
                    {i > 0 ? <View style={{ width: 1, height: 22, backgroundColor: look.border, marginHorizontal: 8 }} /> : null}
                    <Pressable
                      onPress={() => onRun(command)}
                      accessibilityRole="button"
                      accessibilityLabel={command.label}
                      hitSlop={6}
                      className="active:opacity-60"
                    >
                      <CommandTile command={command} look={look} size={32} />
                    </Pressable>
                  </Fragment>
                ))}
              </View>
              <Divider look={look} />
            </>
          ) : null}
          {menuSections(menu).map((section, s) => (
            <View key={section.title}>
              {s > 0 ? <Divider look={look} /> : null}
              <SectionTitle title={section.title} look={look} />
              {section.commands.map((command) => (
                <Pressable
                  key={command.id}
                  onPress={() => onRun(command)}
                  accessibilityRole="button"
                  accessibilityLabel={soon(command) ? `${command.label}, coming soon` : command.label}
                  className="flex-row items-center gap-3.5 rounded-lg"
                  style={({ pressed }) => ({ minHeight: 44, backgroundColor: pressed ? look.border : 'transparent' })}
                >
                  <CommandTile command={command} look={look} soon={soon(command)} />
                  <Text className="flex-1 text-base" style={{ color: soon(command) ? look.secondary : look.text }} numberOfLines={1}>
                    {command.label}
                  </Text>
                  {soon(command) ? (
                    <Text className="rounded-full px-2 py-0.5 text-xs font-semibold" style={{ color: look.secondary, backgroundColor: look.border }}>
                      Soon
                    </Text>
                  ) : null}
                </Pressable>
              ))}
            </View>
          ))}
        </ScrollView>
      </View>
      {/* The point, at the menu's key. */}
      <View
        style={{
          width: POINTER,
          height: POINTER,
          marginLeft: pointerLeft,
          marginTop: -POINTER / 2 - 1,
          backgroundColor: look.popup,
          borderRightWidth: 1,
          borderBottomWidth: 1,
          borderColor: look.border,
          transform: [{ rotate: '45deg' }],
        }}
      />
    </Animated.View>
  );
}
