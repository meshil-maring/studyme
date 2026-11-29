import type { Href } from 'expo-router';

import type { IconName } from '@/components/ui';

// Features in the design that aren't built yet. Each opens a "Coming soon" screen.
export const COMING_SOON = {
  'ai-study': {
    title: 'AI Study',
    icon: 'chatbubble-ellipses-outline',
    text: 'Soon an AI tutor will quiz you and explain what you got wrong.',
  },
  'quick-flashcards': {
    title: 'Quick flashcards',
    icon: 'flash-outline',
    text: 'Soon you can create flashcards in just a few taps.',
  },
  'calendar-reminders': {
    title: 'Calendar reminders',
    icon: 'calendar-outline',
    text: 'Soon you can plan revision days and get reminded on them.',
  },
  quiz: {
    title: 'Quiz',
    icon: 'help-circle-outline',
    text: 'Soon you can test yourself with a quiz made from your cards.',
  },
  memories: {
    title: 'Memories',
    icon: 'repeat-outline',
    text: 'Soon cards will come back just before you would forget them (spaced repetition).',
  },
  'social-link': {
    title: 'Social Link',
    icon: 'link-outline',
    text: 'Soon you can connect with friends and share decks and notes.',
  },
  'ai-note-maker': {
    title: 'AI Note Maker',
    icon: 'color-wand-outline',
    text: 'Soon you can paste text and get study notes made from it.',
  },
  notifications: {
    title: 'Notifications',
    icon: 'notifications-outline',
    text: 'Soon you’ll get reminders when it’s time to revise.',
  },
  settings: {
    title: 'Settings',
    icon: 'settings-outline',
    text: 'Soon you can change reminders, study options and how the app looks.',
  },
} satisfies Record<string, { title: string; icon: IconName; text: string }>;

export type ComingSoonFeature = keyof typeof COMING_SOON;

export function comingSoonHref(feature: ComingSoonFeature): Href {
  return { pathname: '/coming-soon', params: { feature } };
}
