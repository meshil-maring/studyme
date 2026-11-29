import { Image } from 'expo-image';

import { scaled, useColors } from '@/components/ui';

// The pictures for folders, notes, "Good to know" and decks: a folder, a lined page and a
// page with a bulb, all in the same thin outline over a soft fill, and a pink flashcard.
// Drawn here as SVG, so they stay sharp.

const PAGE = 'M21 8h21l15 15v36a5 5 0 0 1-5 5H21a5 5 0 0 1-5-5V13a5 5 0 0 1 5-5z';
const CORNER = 'M42 8v11a4 4 0 0 0 4 4h11';

const outline = (ink: string, shapes: string) =>
  `<g fill="none" stroke="${ink}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${shapes}</g>`;

const tinted = (ink: string, path: string) => `<path fill="${ink}" fill-opacity="0.12" d="${path}"/>`;

/** Each takes the line colour of folders and notes, which follows the theme. */
const SHAPES = {
  folder: (ink: string) =>
    outline(
      ink,
      `${tinted(ink, 'M8 19a5 5 0 0 1 5-5h14l7 7h25a5 5 0 0 1 5 5v28a5 5 0 0 1-5 5H13a5 5 0 0 1-5-5z')}
      <path d="M8 30h56"/>`,
    ),
  note: (ink: string) => outline(ink, `${tinted(ink, PAGE)}<path d="${CORNER}M26 36h20M26 45h20M26 54h12"/>`),
  tips: () =>
    outline(
      '#e09600',
      `${tinted('#ffc400', PAGE)}<path d="${CORNER}"/>
      <path fill="#ffd633" d="M31.5 46c-1-4-5.500-5.500-5.500-11a10 10 0 0 1 20 0c0 5.500-4.500 7-5.500 11z"/>
      <path d="M32 51.500h8M33.500 56.500h5"/>`,
    ),
  deck: () => `
    <g fill="none" stroke="#ff4199" stroke-width="3" stroke-linecap="round">
      <rect x="16" y="6" width="40" height="60" rx="4"/>
      <rect x="22" y="12" width="28" height="36" rx="4"/>
      <path d="M23 57h26"/>
    </g>`,
};

export type FileKind = keyof typeof SHAPES;

/** `size` is a design size, like the badges these replace (see SCALE). */
export function FileIcon({ kind, size = 48 }: { kind: FileKind; size?: number }) {
  const colors = useColors();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72" width="216" height="216">${SHAPES[kind](colors.muted)}</svg>`;
  return (
    <Image
      source={{ uri: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` }}
      contentFit="contain"
      style={{ width: scaled(size), height: scaled(size) }}
    />
  );
}
