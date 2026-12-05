import { ALERT_LEAD, ALERT_PREFIX, MAX_ALERTS, sessionAlerts, sessionStart } from '@/lib/path-alerts';
import type { PathSession } from '@/lib/paths';

const session = (id: string, day: string, startMinute: number, extra: Partial<PathSession> = {}): PathSession => ({
  id,
  pathId: 'p1',
  nodeId: 'n1',
  kind: 'practice',
  day,
  startMinute,
  minutes: 30,
  status: 'planned',
  replacesId: null,
  edited: false,
  seconds: 0,
  doneAt: null,
  createdAt: '',
  updatedAt: '',
  ...extra,
});

const names = {
  pathTitle: () => 'Python',
  topicTitle: (id: string | null) => (id === 'n1' ? 'Loops' : null),
  notify: (id: string) => id === 'p1',
};
const NOW = new Date(2026, 11, 7, 17, 0);

describe('session alerts', () => {
  it('reads a session time as local time', () => {
    expect(sessionStart({ day: '2026-12-07', startMinute: 18 * 60 + 30 })).toEqual(new Date(2026, 11, 7, 18, 30));
  });

  it('alerts before each planned session to come, soonest first, naming the topic and path', () => {
    const alerts = sessionAlerts([session('b', '2026-12-09', 1080), session('a', '2026-12-07', 1080)], names, NOW);
    expect(alerts).toEqual([
      {
        id: `${ALERT_PREFIX}a`,
        at: new Date(2026, 11, 7, 18, 0 - ALERT_LEAD),
        title: `Practise: Loops in ${ALERT_LEAD} minutes`,
        body: 'Python · 30 minutes',
        url: '/paths/p1/topic/n1?sessionId=a',
      },
      expect.objectContaining({ id: `${ALERT_PREFIX}b` }),
    ]);
  });

  it('leaves out sessions done, too soon, too far ahead, or of paths that want no alerts', () => {
    const alerts = sessionAlerts(
      [
        session('done', '2026-12-08', 1080, { status: 'done' }),
        session('soon', '2026-12-07', 17 * 60 + 5),
        session('far', '2027-02-01', 1080),
        session('quiet', '2026-12-08', 1080, { pathId: 'p2' }),
        session('ok', '2026-12-08', 1080, { nodeId: null, kind: 'revision' }),
      ],
      names,
      NOW,
    );
    expect(alerts.map((a) => [a.id, a.title])).toEqual([[`${ALERT_PREFIX}ok`, `Revise in ${ALERT_LEAD} minutes`]]);
    // A session without a topic opens the path's schedule.
    expect(alerts[0].url).toBe('/paths/p1/schedule');
  });

  it('keeps to the most the phone allows', () => {
    const many = Array.from({ length: 100 }, (_, i) => session(`s${i}`, '2026-12-08', 600 + i));
    expect(sessionAlerts(many, names, NOW)).toHaveLength(MAX_ALERTS);
  });
});
