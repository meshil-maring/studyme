// How long an admin page took on the server, as a Server-Timing header: the browser's developer tools
// (Network, then a request's Timing) show where the time went. The signed-in check, this month's AI spend
// for the bar at the top, the page's own database queries, and the rest: building the page. Only a
// signed-in admin's pages carry it (pages.ts), so it tells nobody else anything.

/** The parts measured, as the developer tools name them. */
const PARTS = {
  session: 'Signed-in check',
  ceiling: 'AI spend this month',
  data: "The page's database queries",
} as const;

export type TimingPart = keyof typeof PARTS;

/** The time each part of one request took, from when it started. */
export class ServerTiming {
  private readonly started = performance.now();
  private readonly spent = new Map<TimingPart, number>();

  /** Runs `work`, adding how long it took to `part` (a part can be measured more than once). */
  async measure<T>(part: TimingPart, work: () => Promise<T>): Promise<T> {
    const at = performance.now();
    try {
      return await work();
    } finally {
      this.spent.set(part, (this.spent.get(part) ?? 0) + performance.now() - at);
    }
  }

  /** The header: each part measured, then the rest (building the page) and the total, in milliseconds. */
  header(): string {
    const total = performance.now() - this.started;
    const measured = [...this.spent.values()].reduce((sum, ms) => sum + ms, 0);
    const entry = (name: string, ms: number, desc: string) => `${name};dur=${ms.toFixed(1)};desc="${desc}"`;
    return [
      ...[...this.spent].map(([part, ms]) => entry(part, ms, PARTS[part])),
      entry('page', Math.max(0, total - measured), 'Building the page'),
      entry('total', total, 'On the server, in all'),
    ].join(', ');
  }
}
