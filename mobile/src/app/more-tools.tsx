import { ScrollView } from 'react-native';

import { MenuList, type MenuItem } from '@/components/ui/menu-list';
import { comingSoonHref } from '@/lib/coming-soon';

// Tools that don't have a tile on the More tab. When one is built, point it at its screen and drop `soon`.
const ITEMS: MenuItem[] = [
  {
    icon: 'notifications-outline',
    title: 'Notifications',
    subtitle: 'Reminders to keep your streak',
    href: comingSoonHref('notifications'),
    soon: true,
  },
];

/** URL: /more-tools — the "More" tile on the More tab. */
export default function MoreToolsScreen() {
  return (
    <ScrollView className="flex-1 bg-page" contentContainerClassName="w-full max-w-3xl self-center px-5 pb-8 pt-3">
      <MenuList items={ITEMS} />
    </ScrollView>
  );
}
