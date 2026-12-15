// The Stats screen's own look: near-black cards with an orange accent in the dark theme, and the
// same layout on white in the light one.
import { useUniwind } from 'uniwind';

const dark = {
  page: '#0e0f11',
  card: '#191a1d',
  /** Rows and chips raised on a card. */
  raised: '#25272c',
  line: '#313338',
  ink: '#ffffff',
  muted: '#b6b9c0',
  accent: '#f9a62b',
  /** The bottom of the bars, fading from the accent. */
  accentDeep: '#b5701c',
  accentSoft: '#2b2114',
  /** Text on an accent button. */
  onAccent: '#1d1305',
  track: '#3a3c42',
  /** From no study to a lot. */
  heat: ['#2a2c30', '#4f3b1c', '#7d5620', '#b57a24', '#ffab26'],
};

export type DashboardColors = typeof dark;

const light: DashboardColors = {
  page: '#f9fafb',
  card: '#ffffff',
  raised: '#f1f3f6',
  line: '#e1e5eb',
  ink: '#1f2933',
  muted: '#5c6773',
  accent: '#f08a24',
  accentDeep: '#d6741a',
  accentSoft: '#fff2e2',
  onAccent: '#1d1305',
  track: '#e6e9ee',
  heat: ['#e6e9ee', '#fde3c0', '#fbc986', '#f6a94a', '#e07c12'],
};

export function useDashboardColors(): DashboardColors {
  return useUniwind().theme === 'dark' ? dark : light;
}
