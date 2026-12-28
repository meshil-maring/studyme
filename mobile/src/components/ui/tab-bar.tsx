import { router } from 'expo-router';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { useState } from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, scaled, type IconName, useColors } from '@/components/ui';
import { NavCreateButton, NavItem } from '@/components/ui/nav';

// Tabs without the bottom bar; each has its own back button to Home.
const FULL_SCREEN_TABS = ['notes', 'flashcards'];

// Icons per tab route (outline when inactive, filled when active).
const TAB_ICONS: Record<string, { icon: IconName; activeIcon: IconName }> = {
  index: { icon: 'home-outline', activeIcon: 'home' },
  notes: { icon: 'document-text-outline', activeIcon: 'document-text' },
  flashcards: { icon: 'layers-outline', activeIcon: 'layers' },
  more: { icon: 'grid-outline', activeIcon: 'grid' },
};

/** The bottom bar: Home, Notes, [+], Flashcards, More. Hidden on Notes and Flashcards, which fill the screen. */
export function TabBar({ state, descriptors, emitter, navigateToTab }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const [menuOpen, setMenuOpen] = useState(false);

  if (FULL_SCREEN_TABS.includes(state.routes[state.index].name)) return null;

  return (
    <>
      <View
        className="flex-row items-center border-t border-line bg-card px-2 pt-1.5"
        style={{ paddingBottom: Math.max(insets.bottom, scaled(10)) }}
      >
        {state.routes.map((route, index) => {
          if (route.name === 'create') {
            return <NavCreateButton key={route.key} onPress={() => setMenuOpen(true)} />;
          }

          const focused = state.index === index;
          const label = descriptors[route.key].options.title ?? route.name;
          const icons = TAB_ICONS[route.name];

          function onPress() {
            const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!focused && !event.defaultPrevented) navigateToTab(route.key);
          }

          return (
            <NavItem
              key={route.key}
              role="tab"
              icon={focused ? icons.activeIcon : icons.icon}
              label={label}
              selected={focused}
              onPress={onPress}
            />
          );
        })}
      </View>

      <CreateMenu visible={menuOpen} onClose={() => setMenuOpen(false)} />
    </>
  );
}

type MenuItem = { icon: IconName; title: string; subtitle: string; onPress: () => void };

/** The sheet that slides up from the + button. */
function CreateMenu({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const items: MenuItem[] = [
    {
      icon: 'layers-outline',
      title: 'New deck',
      subtitle: 'A set of flashcards for a subject',
      onPress: () => router.navigate({ pathname: '/flashcards', params: { new: 'deck' } }),
    },
    {
      icon: 'download-outline',
      title: 'Import from AnkiDroid',
      subtitle: 'Bring decks and cards you already have',
      onPress: () => router.push('/anki-import'),
    },
    {
      icon: 'git-merge-outline',
      title: 'Create revision',
      subtitle: 'Mix several decks into one session',
      onPress: () => router.push('/new-revision'),
    },
    {
      icon: 'document-text-outline',
      title: 'New note',
      subtitle: 'Write study notes',
      onPress: () => router.push('/note-editor'),
    },
    {
      icon: 'sparkles-outline',
      title: 'Make a note with AI',
      subtitle: 'On any topic, or from text you paste',
      onPress: () => router.push('/ai-note'),
    },
    {
      icon: 'camera-outline',
      title: 'Import handwritten notes',
      subtitle: 'Photos or PDFs of your pages, typed into a note',
      onPress: () => router.push('/handwriting-import'),
    },
    {
      icon: 'link-outline',
      title: 'Connect ChatGPT or Claude',
      subtitle: 'Let your AI app make notes and flashcards',
      onPress: () => router.push('/connect-ai'),
    },
  ];

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable className="flex-1 bg-black/40" onPress={onClose} accessibilityLabel="Close menu" />
      <View className="rounded-t-3xl bg-page px-5 pt-3" style={{ paddingBottom: insets.bottom + scaled(16) }}>
        <View className="mb-4 h-1.5 w-12 self-center rounded-full bg-line" />
        <Text className="mb-3 text-xl font-bold text-ink">Create</Text>
        <View className="gap-2">
          {items.map((item) => (
            <Pressable
              key={item.title}
              onPress={() => {
                onClose();
                item.onPress();
              }}
              accessibilityRole="button"
              className="flex-row items-center gap-4 rounded-2xl bg-surface p-4 active:bg-line"
            >
              <View className="h-11 w-11 items-center justify-center rounded-xl bg-primary">
                <Icon name={item.icon} size={22} color={colors.white} />
              </View>
              <View className="flex-1">
                <Text className="text-base font-bold text-ink">{item.title}</Text>
                <Text className="text-sm text-muted">{item.subtitle}</Text>
              </View>
              <Icon name="chevron-forward" size={18} color={colors.muted} />
            </Pressable>
          ))}
        </View>
      </View>
    </Modal>
  );
}
