import { useUniwind } from 'uniwind';

import type { TileTone } from '@/lib/editor-commands';

// Colours of the note editor on Android and the web (its page, keyboard toolbar and command menus).
// The dark look is the design's charcoal and amber; the light one follows it for the app's light theme.

export type EditorLook = {
  page: string;
  toolbar: string;
  popup: string;
  border: string;
  /** Amber: the open menu's key, list markers. */
  accent: string;
  /** Behind the open menu's key, and what is written on it. */
  activeKey: string;
  activeInk: string;
  text: string;
  secondary: string;
  /** Formatting marks in the text ("**", "# "), shown faint. */
  syntax: string;
  highlight: string;
  code: string;
  link: string;
  /** Command tiles: background and the icon or letters on it. */
  tiles: Record<TileTone, { fill: string; ink: string }>;
};

export const DARK_LOOK: EditorLook = {
  page: '#0E0F11',
  toolbar: '#16181C',
  popup: '#1C1F24',
  border: '#262930',
  accent: '#F5B041',
  activeKey: '#8A5D17',
  activeInk: '#FFFFFF',
  text: '#F5F5F5',
  secondary: '#9298A3',
  syntax: '#5C626C',
  highlight: 'rgba(245,176,65,0.32)',
  code: '#23262C',
  link: '#7FB0FF',
  tiles: {
    amber: { fill: '#8A5D17', ink: '#FFFFFF' },
    neutral: { fill: '#2A2E35', ink: '#F5F5F5' },
    yellow: { fill: '#5C5913', ink: '#F4E842' },
    green: { fill: '#245C35', ink: '#B9F0C8' },
    blue: { fill: '#1E3F6B', ink: '#A9CBFF' },
    purple: { fill: '#3E2F6B', ink: '#CDBBFF' },
    red: { fill: '#6B2626', ink: '#FFB4B4' },
  },
};

export const LIGHT_LOOK: EditorLook = {
  page: '#FBFBFA',
  toolbar: '#FFFFFF',
  popup: '#FFFFFF',
  border: '#E4E6EA',
  accent: '#C47F0A',
  activeKey: '#F5B041',
  activeInk: '#1A1206',
  text: '#1F2933',
  secondary: '#5C6773',
  syntax: '#A7AFB9',
  highlight: 'rgba(245,176,65,0.35)',
  code: '#EEF1F5',
  link: '#2F6BD8',
  tiles: {
    amber: { fill: '#FCE7C2', ink: '#8A5300' },
    neutral: { fill: '#ECEEF1', ink: '#1F2933' },
    yellow: { fill: '#FBF3B0', ink: '#7A6A00' },
    green: { fill: '#D9F2E1', ink: '#1F7A3E' },
    blue: { fill: '#DCE8FC', ink: '#2456B8' },
    purple: { fill: '#E8E1FB', ink: '#5B3FC4' },
    red: { fill: '#FBE0E0', ink: '#B42828' },
  },
};

export function useEditorLook(): EditorLook {
  const { theme } = useUniwind();
  return theme === 'dark' ? DARK_LOOK : LIGHT_LOOK;
}
