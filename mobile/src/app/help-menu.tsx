import { ScrollView } from 'react-native';

import { MenuList, type MenuItem } from '@/components/ui/menu-list';

const ITEMS: MenuItem[] = [
  {
    icon: 'book-outline',
    title: 'Help & guide',
    subtitle: 'Read how every feature works',
    href: '/help',
  },
  {
    icon: 'compass-outline',
    title: 'App tour',
    subtitle: 'A quick walk through how StudyMeAI works',
    href: '/welcome',
  },
  {
    icon: 'sparkles-outline',
    title: 'Connect AI',
    subtitle: 'Let ChatGPT or Claude make notes and flashcards for you',
    href: '/connect-ai',
  },
];

/** URL: /help-menu — More → Help. */
export default function HelpMenuScreen() {
  return (
    <ScrollView className="flex-1 bg-page" contentContainerClassName="w-full max-w-3xl self-center px-5 pb-8 pt-3">
      <MenuList items={ITEMS} />
    </ScrollView>
  );
}
