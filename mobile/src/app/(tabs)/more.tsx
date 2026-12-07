import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, scaled, useColors } from '@/components/ui';
import { ActionTiles, type ActionTile } from '@/components/ui/action-tiles';
import { MenuList, type MenuItem } from '@/components/ui/menu-list';
import { comingSoonHref } from '@/lib/coming-soon';

// The More tab. New study tools go under Actions, or in more-tools.tsx (the "More" tile).
const ACTIONS: ActionTile[] = [
  {
    icon: 'creation',
    tint: '#4f46e5',
    title: 'AI Tools',
    subtitle: 'Assistant, summaries, quizzes',
    href: '/ai',
  },
  {
    icon: 'map-marker-path',
    tint: '#23988a',
    title: 'Learning Paths',
    subtitle: 'A roadmap and schedule for any goal',
    href: '/paths',
  },
  {
    icon: 'cards-outline',
    tint: '#2f6bd8',
    title: 'Quick Flashcards',
    subtitle: 'Create cards quickly',
    href: comingSoonHref('quick-flashcards'),
  },
  {
    icon: 'clipboard-check-outline',
    tint: '#7c3aed',
    title: 'Quiz',
    subtitle: 'Test your knowledge',
    href: '/quizzes',
  },
  {
    icon: 'brain',
    tint: '#db2777',
    title: 'Memories',
    subtitle: 'Questions that come back in time',
    href: '/memories',
  },
  {
    icon: 'link-variant',
    tint: '#16a34a',
    title: 'Social Link',
    subtitle: 'Connect and share',
    href: comingSoonHref('social-link'),
  },
  {
    icon: 'auto-fix',
    tint: '#f08a24',
    title: 'AI Note Maker',
    subtitle: 'Turn text into study notes',
    href: comingSoonHref('ai-note-maker'),
  },
  {
    icon: 'calendar-clock-outline',
    tint: '#0d9488',
    title: 'Calendar Reminder',
    subtitle: 'Plan your revision days',
    href: '/calendar',
  },
  {
    icon: 'book-clock-outline',
    tint: '#23988a',
    title: 'Study Sessions',
    subtitle: 'Plan when to study each subject',
    href: '/study-sessions',
  },
  {
    icon: 'view-grid-outline',
    tint: '#6b7280',
    title: 'More',
    subtitle: 'Explore more tools',
    href: '/more-tools',
  },
];

const ITEMS: MenuItem[] = [
  {
    icon: 'person-outline',
    title: 'Account',
    subtitle: 'Sign in, back up and sync your decks and notes',
    href: '/account',
  },
  {
    icon: 'help-circle-outline',
    title: 'Help',
    subtitle: 'Help & guide, app tour and Connect AI',
    href: '/help-menu',
  },
  {
    icon: 'settings-outline',
    title: 'Settings',
    subtitle: 'Theme, text size and reading font',
    href: '/settings',
  },
];

export default function MoreScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      className="flex-1 bg-page"
      contentContainerClassName="w-full max-w-3xl self-center px-5 pb-8"
      contentContainerStyle={{ paddingTop: insets.top + scaled(16) }}
    >
      <Text className="mb-6 text-3xl font-extrabold text-ink">More</Text>

      <View className="mb-4 flex-row items-center gap-3">
        <View className="h-14 w-14 items-center justify-center rounded-xl bg-primary-soft">
          <Icon name="flash" size={28} color={colors.primary} />
        </View>
        <View className="flex-1">
          <Text className="text-xl font-bold text-ink">Actions</Text>
          <Text className="text-sm text-muted">Tools to create, study and grow</Text>
        </View>
      </View>
      <ActionTiles tiles={ACTIONS} />

      <View className="my-6 h-px bg-line" />
      <MenuList items={ITEMS} />
    </ScrollView>
  );
}
