// Gives the statistics pages the Stats screen's colours (dashboard-theme.ts) without changing
// what they are made of: the usual classes (bg-surface, text-ink, bg-primary…) and
// useColors() take these values inside <StatsLook>. The rest of the app is unaffected.
import { useMemo, type ReactNode } from 'react';
import { ScopedVariables } from 'uniwind';

import { useDashboardColors, type DashboardColors } from '@/components/stats/dashboard-theme';
import { ColorsContext, useColors, type Colors } from '@/components/ui/theme';

/** The app's colour names, with the Stats screen's values. */
export function statsColors(base: Colors, d: DashboardColors): Colors {
  return {
    ...base,
    page: d.page,
    surface: d.card,
    card: d.raised,
    line: d.line,
    ink: d.ink,
    muted: d.muted,
    faint: d.muted,
    primary: d.accent,
    primarySoft: d.accentSoft,
    calm: d.accentDeep,
    calmSoft: d.accentSoft,
    cta: d.accent,
    // Text and icons on the orange are dark, which reads better than white.
    white: d.onAccent,
    heat: d.heat,
  };
}

export function StatsLook({ children }: { children: ReactNode }) {
  const base = useColors();
  const dashboard = useDashboardColors();
  const colors = useMemo(() => statsColors(base, dashboard), [base, dashboard]);
  const variables = useMemo(
    () => ({
      '--color-page': colors.page,
      '--color-surface': colors.surface,
      '--color-card': colors.card,
      '--color-line': colors.line,
      '--color-ink': colors.ink,
      '--color-muted': colors.muted,
      '--color-primary': colors.primary,
      '--color-primary-dark': colors.calm,
      '--color-primary-soft': colors.primarySoft,
      '--color-calm': colors.calm,
      '--color-calm-soft': colors.calmSoft,
      '--color-cta': colors.cta,
      '--color-white': colors.white,
    }),
    [colors],
  );
  return (
    <ScopedVariables variables={variables}>
      <ColorsContext.Provider value={colors}>{children}</ColorsContext.Provider>
    </ScopedVariables>
  );
}
