// What to change in a learning path, from the student's measured results (lib/path-mastery.ts).
// Every recommendation says which numbers it comes from, and is only a proposal: nothing changes
// until the student accepts it (data/path-adapt.ts), and completed work is never undone.
// A recommendation's key includes how much evidence there was, so one that was dismissed comes
// back only when there are new results.
import { addDays, dayKey } from './dates';
import { STRONG_SIGNALS, STUCK_ATTEMPTS, type TopicMastery } from './path-mastery';
import { isSkipped } from './path-skip';
import type { Decision, PathNode, PathSession } from './paths';

export type RecType =
  | 'explain_simpler' // make the lesson again, more simply
  | 'extra_practice' // new exercises aimed at the mistakes
  | 'schedule_revision' // add a revision session soon
  | 'reassess' // a new quiz after more practice
  | 'ease_next' // make the next topic's lesson start with a recap of this one
  | 'skip_ahead' // results are strong: finish the topic and drop its remaining practice sessions
  | 'go_deeper' // harder exercises
  | 'trim_revision' // mastered: drop extra revision sessions
  | 'take_quiz' // the work is done but there is no quiz result yet
  | 'try_exercises' // the work is done but no exercise has been tried
  | 'catch_up'; // many missed sessions: plan the calendar again

/** Done here on the device (no AI request). */
export const LOCAL_ACTIONS: readonly RecType[] = ['schedule_revision', 'skip_ahead', 'trim_revision', 'catch_up'];

export type Recommendation = {
  key: string;
  type: RecType;
  /** The topic it is about (for ease_next, the next topic); null for the whole path. */
  nodeId: string | null;
  title: string;
  /** Why, from the measured numbers. */
  reason: string;
  /** For extra_practice: what to aim the new exercises at. For ease_next: the topic to recap. */
  focus?: string;
};

/** Most recommendations shown at once, most important first. */
export const MAX_RECOMMENDATIONS = 5;
/** Missed sessions in the last 14 days that suggest planning again. */
export const CATCH_UP_MISSED = 3;

const ORDER: RecType[] = [
  'catch_up',
  'extra_practice',
  'explain_simpler',
  'schedule_revision',
  'reassess',
  'ease_next',
  'take_quiz',
  'try_exercises',
  'skip_ahead',
  'go_deeper',
  'trim_revision',
];

export type AdaptInput = {
  /** Topics and projects in roadmap order. */
  items: PathNode[];
  mastery: Map<string, TopicMastery>;
  sessions: PathSession[];
  decisions: Map<string, Decision>;
  /** Exercises per topic at the 'hard' difficulty already, so "go deeper" isn't offered twice. */
  hardExercises?: Map<string, number>;
  today: string;
};

/** How much evidence a topic has: part of a recommendation's key, so new results bring it back. */
const evidenceMark = (m: TopicMastery) => `${m.quiz.attempts}.${m.exercises.failedAttempts + m.exercises.solved}.${m.cards.reviews}`;

export function recommendations(input: AdaptInput): Recommendation[] {
  const { items, mastery, sessions, decisions, today } = input;
  const recs: Recommendation[] = [];
  const add = (r: Omit<Recommendation, 'key'>, mark: string) => {
    const key = `${r.type}:${r.nodeId ?? 'path'}:${mark}`;
    if (!decisions.has(key)) recs.push({ ...r, key });
  };
  const planned = (nodeId: string) => sessions.filter((s) => s.nodeId === nodeId && s.status === 'planned');
  const soon = dayKey(addDays(new Date(`${today}T12:00:00`), 3));

  for (const node of items) {
    if (node.state === 'skipped') continue;
    const m = mastery.get(node.id);
    if (!m) continue;
    const mark = evidenceMark(m);
    const quizText = m.quiz.best !== null ? `best quiz score ${m.quiz.best}% (target ${node.criteria.quizPercent}%)` : null;

    if (m.level === 'struggling') {
      const why: string[] = [];
      if (quizText) why.push(quizText);
      if (m.signals.includes('no_improvement')) why.push(`no better after ${m.quiz.attempts} quizzes`);
      if (m.signals.includes('hard_cards')) why.push(`${m.cards.hard} of ${m.cards.reviews} card reviews rated Hard`);
      if (m.signals.includes('slow')) why.push(`${m.minutes} minutes so far against ${node.estMinutes} planned`);

      if (m.mistakes.length > 0 || m.stuck.length > 0 || m.signals.includes('needed_solution')) {
        const focus = [
          ...m.mistakes.map((x) => `Answered wrong ${x.times} times: "${x.question}"`),
          ...m.stuck.map((t) => `Could not solve the exercise "${t}"`),
        ].join('\n');
        const reason = [
          m.mistakes.length ? `${m.mistakes.length} quiz question${m.mistakes.length > 1 ? 's' : ''} answered wrong more than once` : '',
          m.stuck.length ? `${m.stuck.length} exercise${m.stuck.length > 1 ? 's' : ''} failed ${STUCK_ATTEMPTS}+ times` : '',
          m.signals.includes('needed_solution') ? 'a solution was needed to finish an exercise' : '',
        ]
          .filter(Boolean)
          .join('; ');
        add({ type: 'extra_practice', nodeId: node.id, title: `More practice on ${node.title}`, reason: cap(reason), focus: focus || undefined }, mark);
      }
      if (node.noteId && why.length > 0) {
        add({ type: 'explain_simpler', nodeId: node.id, title: `Explain ${node.title} more simply`, reason: cap(why.join('; ')) }, mark);
      }
      if (!planned(node.id).some((s) => s.kind === 'revision' && s.day <= soon)) {
        add({ type: 'schedule_revision', nodeId: node.id, title: `Revise ${node.title} soon`, reason: cap(why.join('; ') || 'Results show it needs more time') }, mark);
      }
      // A topic that needs this one, not started yet: start its lesson with a recap.
      const next = items.find((n) => n.prereqIds.includes(node.id) && n.state === 'not_started' && !n.noteId);
      if (next) {
        add(
          { type: 'ease_next', nodeId: next.id, title: `Start ${next.title} with a recap`, reason: `It builds on ${node.title}, which isn't secure yet`, focus: node.title },
          mark,
        );
      }
    }

    // More practice since the last quiz, and the quiz not passed yet: check again (unless it was skipped).
    if ((m.level === 'struggling' || m.level === 'learning') && !isSkipped(node, 'quiz')) {
      if (m.quiz.attempts > 0 && m.quiz.passedAt === null && m.exercises.solved > 0) {
        add({ type: 'reassess', nodeId: node.id, title: `Take a new quiz on ${node.title}`, reason: cap(`${quizText}; ${m.exercises.solved} exercise${m.exercises.solved > 1 ? 's' : ''} solved since`) }, mark);
      }
    }

    // The work is done but there is no evidence yet. Steps skipped on purpose aren't asked for.
    const workDone = node.state === 'completed' || (sessions.some((s) => s.nodeId === node.id) && planned(node.id).filter((s) => s.kind !== 'revision').length === 0);
    if (workDone && node.kind === 'topic' && m.quiz.attempts === 0 && !isSkipped(node, 'quiz')) {
      add({ type: 'take_quiz', nodeId: node.id, title: `Quiz yourself on ${node.title}`, reason: 'Its sessions are done, but there is no quiz result to show it is learned' }, mark);
    }
    if (workDone && m.exercises.attempted === 0 && !isSkipped(node, 'practise')) {
      add({ type: 'try_exercises', nodeId: node.id, title: `Practise ${node.title}`, reason: 'Its sessions are done, but no exercise has been tried' }, mark);
    }

    // Strong results.
    if ((m.level === 'passed' || m.level === 'mastered') && m.signals.some((s) => STRONG_SIGNALS.includes(s))) {
      const strong = [
        m.signals.includes('strong_quiz') ? `${m.quiz.first}% on the first quiz` : '',
        m.signals.includes('first_try') ? `all ${m.exercises.required} exercises solved at the first try` : '',
      ]
        .filter(Boolean)
        .join('; ');
      const left = planned(node.id).filter((s) => s.kind !== 'revision');
      if (node.state !== 'completed' && left.length > 0) {
        add({ type: 'skip_ahead', nodeId: node.id, title: `Move on from ${node.title}`, reason: cap(`${strong}; ${left.length} practice session${left.length > 1 ? 's' : ''} left could go`) }, mark);
      }
      if ((input.hardExercises?.get(node.id) ?? 0) === 0) {
        add({ type: 'go_deeper', nodeId: node.id, title: `Harder exercises on ${node.title}`, reason: cap(strong) }, mark);
      }
    }
    if (m.level === 'mastered') {
      const revisions = planned(node.id).filter((s) => s.kind === 'revision');
      if (revisions.length >= 2) {
        add({ type: 'trim_revision', nodeId: node.id, title: `Fewer revisions of ${node.title}`, reason: `Mastered and still known at the revision check; ${revisions.length} more revisions are planned` }, mark);
      }
    }
  }

  // The whole path: many sessions missed lately.
  const since = dayKey(addDays(new Date(`${today}T12:00:00`), -14));
  const missed = sessions.filter((s) => s.status === 'missed' && s.day >= since && s.day < today);
  if (missed.length >= CATCH_UP_MISSED) {
    add({ type: 'catch_up', nodeId: null, title: 'Plan the calendar again', reason: `${missed.length} sessions missed in the last 2 weeks` }, String(missed.length));
  }

  return recs.sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type)).slice(0, MAX_RECOMMENDATIONS);
}

const cap = (text: string) => (text ? text[0].toUpperCase() + text.slice(1) : text);
