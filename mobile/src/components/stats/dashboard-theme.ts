// The Stats screen's own look: near-black cards with the logo's gold accent in the dark theme, and the
// same layout on white in the light one.
import { useUniwind } from 'uniwind';

const dark = {
  page: '#0b0b0f',
  card: '#16161c',
  /** Rows and chips raised on a card. */
  raised: '#1f1f27',
  line: '#2e2e38',
  ink: '#ffffff',
  muted: '#b6b9c0',
  accent: '#ffae00',
  /** The bottom of the bars, fading from the accent. */
  accentDeep: '#e98200',
  accentSoft: '#2b2114',
  /** Text on an accent button. */
  onAccent: '#1d1305',
  track: '#3a3c42',
  /** From no study to a lot. */
  heat: ['#2a2c30', '#4f3b1c', '#7d5620', '#b57a24', '#ffab26'],
};

export type DashboardColors = typeof dark;

const light: DashboardColors = {
  page: '#faf9f6',
  card: '#ffffff',
  raised: '#f2f0ea',
  line: '#e5e1d8',
  ink: '#16161c',
  muted: '#5e5b55',
  accent: '#ffae00',
  accentDeep: '#e98200',
  accentSoft: '#fff1cc',
  onAccent: '#1d1305',
  track: '#ebe8e1',
  heat: ['#e6e9ee', '#fde3c0', '#fbc986', '#f6a94a', '#e07c12'],
};

export function useDashboardColors(): DashboardColors {
  return useUniwind().theme === 'dark' ? dark : light;
}
