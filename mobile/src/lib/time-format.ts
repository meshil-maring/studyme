// How times of day are shown: "5:30 pm" or "17:30". Settings → Time format picks one, or follows the
// phone (providers/time-format.tsx keeps this up to date). Kept outside React so that plain functions
// (lib/path-view.ts showTime, a notification's words) can use it.

let hour24 = false;

export const uses24Hour = () => hour24;

/** Sets it; returns whether that changed anything. */
export function setUses24Hour(on: boolean): boolean {
  const changed = on !== hour24;
  hour24 = on;
  return changed;
}
