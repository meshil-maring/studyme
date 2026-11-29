import { Image } from 'expo-image';

import { scaled } from '@/components/ui';

// The pictures for folders, notes, "Good to know" and decks: a yellow open folder, a lined
// page, a page with a bulb and a pink flashcard, like a phone's file manager. Drawn here as SVG, so they stay sharp.

const SHAPES = {
  folder: `
    <path fill="#edb000" d="M4 11a4 4 0 0 1 4-4h20l9 8h31a4 4 0 0 1 4 4v42a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/>
    <rect fill="#fff" stroke="#e6e8ea" stroke-width="2" x="12" y="20" width="58" height="34" rx="2"/>
    <path fill="#ffcf00" d="M15 34q1-4 5-4h28l11-7h17q5 0 4 5L69 61q-1 4-5 4H8q-5 0-4-5z"/>`,
  note: `
    <path fill="#e8eefa" stroke="#0b0b0b" stroke-width="3.5" stroke-linejoin="round" d="M17 6h31l15 15v45H17z"/>
    <path fill="#2aa3f5" stroke="#0b0b0b" stroke-width="3.5" stroke-linejoin="round" d="M48 6v15h15z"/>
    <path stroke="#0b0b0b" stroke-width="3.5" stroke-linecap="round" d="M27 30h26M27 38h26M27 46h26M27 54h26"/>`,
  tips: `
    <path fill="#fdf0d0" stroke="#0b0b0b" stroke-width="3.5" stroke-linejoin="round" d="M17 6h31l15 15v45H17z"/>
    <path fill="#f2a516" stroke="#0b0b0b" stroke-width="3.5" stroke-linejoin="round" d="M48 6v15h15z"/>
    <path fill="#ffcf00" stroke="#0b0b0b" stroke-width="3" stroke-linejoin="round" d="M35 48c0-5-7-7-7-15a12 12 0 0 1 24 0c0 8-7 10-7 15z"/>
    <path stroke="#0b0b0b" stroke-width="3" stroke-linecap="round" d="M35 54h10M37 60h6"/>`,
  deck: `
    <g fill="none" stroke="#ff4199" stroke-width="3" stroke-linecap="round">
      <rect x="16" y="6" width="40" height="60" rx="4"/>
      <rect x="22" y="12" width="28" height="36" rx="4"/>
      <path d="M23 57h26"/>
    </g>`,
};

export type FileKind = keyof typeof SHAPES;

const SOURCES = Object.fromEntries(
  Object.entries(SHAPES).map(([kind, shapes]) => [
    kind,
    {
      uri: `data:image/svg+xml;utf8,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72" width="216" height="216">${shapes}</svg>`,
      )}`,
    },
  ]),
) as Record<FileKind, { uri: string }>;

/** `size` is a design size, like the badges these replace (see SCALE). */
export function FileIcon({ kind, size = 48 }: { kind: FileKind; size?: number }) {
  return <Image source={SOURCES[kind]} contentFit="contain" style={{ width: scaled(size), height: scaled(size) }} />;
}
