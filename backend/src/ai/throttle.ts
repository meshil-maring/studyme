// A per-minute cap on each user's AI requests (AI_PER_MINUTE), on top of the daily limit, so a
// stuck button or a script can't use up a day's requests (and money) in seconds. Kept in this
// server's memory: with one server (as deployed) that is exact; with several, each counts its own.

export type Throttle = {
  /** True if the user may make a request now (and counts it); false if they must wait. */
  take: (userId: string, now?: number) => boolean;
  /** Seconds until the user may ask again (0 if now). */
  waitSeconds: (userId: string, now?: number) => number;
};

const WINDOW_MS = 60_000;

/** `perMinute` requests per `windowMs` (a minute unless given: account changes count per hour). */
export function createThrottle(perMinute: number, windowMs = WINDOW_MS): Throttle {
  const recent = new Map<string, number[]>();
  const fresh = (userId: string, now: number) => {
    const times = (recent.get(userId) ?? []).filter((t) => now - t < windowMs);
    if (times.length > 0) recent.set(userId, times);
    else recent.delete(userId);
    return times;
  };
  return {
    take(userId, now = Date.now()) {
      if (perMinute <= 0) return true;
      const times = fresh(userId, now);
      if (times.length >= perMinute) return false;
      recent.set(userId, [...times, now]);
      return true;
    },
    waitSeconds(userId, now = Date.now()) {
      const times = fresh(userId, now);
      if (perMinute <= 0 || times.length < perMinute) return 0;
      return Math.max(1, Math.ceil((times[0] + windowMs - now) / 1000));
    },
  };
}
