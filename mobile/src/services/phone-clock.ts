import { requireOptionalNativeModule } from 'expo';

type Localization = { getCalendars?: () => { uses24hourClock?: boolean | null }[] };

/**
 * Whether the phone shows times as 17:30. The phone's own switch is read through expo-localization's
 * native part, which app builds from before 2026-12-28 don't have (they still get updates over the
 * air, so it's looked up here instead of imported). Those, and browsers, go by the language and region.
 */
export function phoneUses24Hour(): boolean {
  try {
    const own = requireOptionalNativeModule<Localization>('ExpoLocalization')?.getCalendars?.()?.[0]?.uses24hourClock;
    if (typeof own === 'boolean') return own;
  } catch {
    // Go by the region.
  }
  try {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 === false;
  } catch {
    return false;
  }
}
