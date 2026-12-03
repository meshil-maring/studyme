import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiInlineGate, AiUsageLine, AiWorking } from '@/components/ai/ai-parts';
import { Card, CardTitle, MasteryBadge, StateIcon } from '@/components/paths/parts';
import { Button, EmptyState, Icon, Pill, useColors } from '@/components/ui';
import { completeRecommendation } from '@/data/path-adapt';
import { planCalendar } from '@/data/path-calendar';
import { saveLesson } from '@/data/path-lessons';
import { pathDeck, recordPathStudy, topicCards } from '@/data/path-integration';
import { getSession, setNodeState } from '@/data/paths';
import { loadQuizData } from '@/data/quizzes';
import { useAiTask, usePath } from '@/hooks/use-path';
import { formatDuration, useStudyTimer } from '@/hooks/use-study-timer';
import { blockedBy } from '@/lib/path-plan';
import { lessonRequest, type LessonDepth } from '@/lib/path-practice';
import { duration, NODE_STATES, SESSION_KINDS } from '@/lib/path-view';
import type { PathSession } from '@/lib/paths';
import { runAi } from '@/services/ai-api';
import { refreshSessionAlerts } from '@/services/path-alerts';

/**
 * One topic or project of a learning path: what it is, how the student is doing on it (measured,
 * never from opening it), its lesson, practice and quiz, and the study session when one is on.
 * URL: /paths/[id]/topic/[nodeId][?sessionId=…][&run=simpler|recap&recap=<topic>&rec=<key>]
 */
export default function TopicScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id: string; nodeId: string; sessionId?: string; run?: string; recap?: string; rec?: string }>();
  const { data, reload } = usePath(params.id);
  const { run, working, error } = useAiTask();
  const [session, setSession] = useState<PathSession | null>(null);
  const [quizId, setQuizId] = useState<string | null | undefined>(undefined);
  const [cards, setCards] = useState<{ id: string; deckId: string }[]>([]);
  const autoRun = useRef(false);

  useEffect(() => {
    if (params.sessionId) void getSession(db, params.sessionId).then(setSession);
  }, [db, params.sessionId]);
  useEffect(() => {
    void loadQuizData(db).then(({ quizzes }) =>
      setQuizId(quizzes.filter((q) => q.source?.kind === 'path_topic' && q.source.nodeId === params.nodeId).at(-1)?.id ?? null),
    );
    void topicCards(db, params.nodeId).then(setCards);
  }, [db, params.nodeId, data]);

  const studying = session?.status === 'planned';
  const timer = useStudyTimer(studying);

  const node = data?.nodes.find((n) => n.id === params.nodeId);

  async function makeLesson(depth: LessonDepth, instructions?: string) {
    if (!data || !node) return;
    const request = { ...lessonRequest(data.path, node, data.nodes, depth), ...(instructions ? { instructions } : {}) };
    const result = await run(depth === 'simpler' ? 'Explaining it more simply…' : depth === 'deeper' ? 'Going deeper…' : 'Writing your lesson…', () =>
      runAi('path_lesson', request, { fresh: depth !== 'standard' || Boolean(instructions) }),
    );
    if (!result) return;
    await saveLesson(db, node.id, result);
    if (params.rec) await completeRecommendation(db, data.path.id, params.rec);
    await reload();
  }

  // Sent here by a recommendation: do it once.
  useEffect(() => {
    if (!data || !node || autoRun.current || !params.run) return;
    autoRun.current = true;
    if (params.run === 'simpler') void makeLesson('simpler');
    if (params.run === 'recap') void makeLesson('standard', `Start with a short recap of "${params.recap ?? 'the topic before'}", which the student found hard.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, node]);

  if (data === undefined) return <View className="flex-1 bg-page" />;
  if (data === null || !node) return <EmptyState icon="map-outline" title="This topic isn't here" text="It may have been removed from the path." />;

  const { path, nodes } = data;
  const mastery = data.progress.mastery.topics.get(node.id);
  const before = blockedBy(node, nodes);
  const exercises = mastery?.exercises;

  async function finish() {
    if (!session) return;
    // Marked done, and the time counts in the streak and statistics too.
    await recordPathStudy(db, session, timer.seconds);
    setSession({ ...session, status: 'done', seconds: session.seconds + timer.seconds });
    await reload();
  }

  async function setState(state: 'completed' | 'skipped' | 'in_progress') {
    await setNodeState(db, node!.id, state);
    if (path.status === 'active') await planCalendar(db, path.id);
    await reload();
    void refreshSessionAlerts(db).catch(() => undefined);
  }

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: node.title }} />
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        {session ? (
          <Card className={studying ? 'border-primary' : ''}>
            <View className="flex-row items-center gap-3">
              <Icon name={SESSION_KINDS[session.kind].icon} size={22} color={colors.primary} />
              <View className="flex-1">
                <Text className="text-base font-bold text-ink">
                  {SESSION_KINDS[session.kind].label} · {session.minutes} min
                </Text>
                <Text className="text-sm text-muted">{studying ? `Studying: ${formatDuration(timer.seconds)}` : `Done · ${Math.round(session.seconds / 60)} min`}</Text>
              </View>
            </View>
            {studying ? <Button label="Finish session" icon="checkmark" variant="cta" onPress={() => void finish()} /> : null}
          </Card>
        ) : null}

        <Card>
          <View className="flex-row flex-wrap items-center gap-1.5">
            <StateIcon state={node.state} size={18} />
            <Text className="text-sm text-muted">{NODE_STATES[node.state].label}</Text>
            <Pill label={node.kind === 'project' ? 'Project' : 'Topic'} />
            <Pill label={node.difficulty} />
            <Pill icon="time-outline" label={duration(node.estMinutes)} />
          </View>
          {node.description ? <Text className="text-sm leading-5 text-ink">{node.description}</Text> : null}
          {node.objectives.length > 0 ? (
            <View className="gap-1">
              <Text className="text-sm font-bold text-ink">You’ll be able to</Text>
              {node.objectives.map((o) => (
                <Text key={o} className="text-sm text-ink">
                  • {o}
                </Text>
              ))}
            </View>
          ) : null}
          {before.length > 0 ? (
            <Text className="text-sm text-muted">Usually comes after: {before.map((n) => n.title).join(', ')}. You can still start it.</Text>
          ) : null}
        </Card>

        {mastery ? (
          <Card>
            <CardTitle right={<MasteryBadge level={mastery.level} />}>How you’re doing</CardTitle>
            <View className="flex-row flex-wrap gap-1.5">
              <Pill icon="help-circle-outline" label={mastery.quiz.best !== null ? `Best quiz ${mastery.quiz.best}%` : 'No quiz yet'} />
              {exercises && (exercises.required > 0 || exercises.attempted > 0) ? <Pill icon="barbell-outline" label={`${exercises.solved}/${exercises.required || exercises.attempted} exercises`} /> : null}
              {mastery.cards.reviews > 0 ? <Pill icon="albums-outline" label={`Cards ${mastery.cards.accuracy}%`} /> : null}
              {mastery.minutes > 0 ? <Pill icon="time-outline" label={`${mastery.minutes} min studied`} /> : null}
            </View>
            {mastery.missing.length > 0 ? (
              <View className="gap-1">
                <Text className="text-xs font-bold uppercase text-muted">To master it</Text>
                {mastery.missing.map((m) => (
                  <Text key={m} className="text-sm text-ink">
                    • {m}
                  </Text>
                ))}
              </View>
            ) : (
              <Text className="text-sm text-calm">Mastered: you passed it and still knew it at the revision check.</Text>
            )}
          </Card>
        ) : null}

        <Card>
          <CardTitle>{node.kind === 'project' ? 'Brief' : 'Lesson'}</CardTitle>
          {working ? (
            <AiWorking label={working} />
          ) : node.noteId ? (
            <>
              <Button label="Open the lesson" icon="book-outline" onPress={() => router.push({ pathname: '/note/[id]', params: { id: node.noteId! } })} />
              <AiInlineGate>
                <View className="flex-row gap-2">
                  <Button label="More simply" icon="bulb-outline" variant="secondary" className="flex-1 px-2" onPress={() => void makeLesson('simpler')} />
                  <Button label="Go deeper" icon="trending-up-outline" variant="secondary" className="flex-1 px-2" onPress={() => void makeLesson('deeper')} />
                </View>
              </AiInlineGate>
            </>
          ) : (
            <AiInlineGate>
              <Text className="text-sm text-muted">AI writes a lesson for this topic and saves it in your notes, under Learning paths.</Text>
              <Button label="Make the lesson" icon="sparkles" onPress={() => void makeLesson('standard')} />
            </AiInlineGate>
          )}
          {error ? <AiErrorBox message={error} /> : null}
          <AiUsageLine />
        </Card>

        <Card>
          <CardTitle>Practice and test</CardTitle>
          <Button
            label={node.kind === 'project' ? 'Work on the project' : 'Practise'}
            icon={node.kind === 'project' ? 'construct-outline' : 'barbell-outline'}
            variant="cta"
            onPress={() => router.push({ pathname: '/paths/[id]/practice/[nodeId]', params: { id: path.id, nodeId: node.id } })}
          />
          {node.kind === 'topic' ? (
            <Button
              label={quizId ? 'Take the topic quiz' : 'Make a topic quiz'}
              icon="help-circle-outline"
              variant="secondary"
              onPress={() => (quizId ? router.push({ pathname: '/quiz/[id]', params: { id: quizId } }) : router.push({ pathname: '/quiz-new', params: { pathNodeId: node.id } }))}
            />
          ) : null}
        </Card>

        <Card>
          <CardTitle>Revise and ask</CardTitle>
          <Button
            label="Ask the assistant about this topic"
            icon="chatbubbles-outline"
            variant="secondary"
            onPress={() => router.push({ pathname: '/assistant/[id]', params: { id: 'new', pathId: path.id, nodeId: node.id } })}
          />
          {node.noteId ? (
            <Button
              label="Make flashcards from the lesson"
              icon="albums-outline"
              variant="secondary"
              onPress={() =>
                void pathDeck(db, path.id).then((deckId) => router.push({ pathname: '/note-cards', params: { noteId: node.noteId!, ai: '1', deckId } }))
              }
            />
          ) : null}
          {cards.length > 0 ? (
            <Button
              label={`Review this topic's cards (${cards.length})`}
              icon="repeat-outline"
              variant="secondary"
              onPress={() => {
                const deckId = cards[0].deckId;
                const ids = cards.filter((c) => c.deckId === deckId).map((c) => c.id);
                router.push({ pathname: '/study/[id]', params: { id: deckId, cards: ids.join(',') } });
              }}
            />
          ) : null}
          <Text className="text-xs text-muted">Your card reviews count towards this topic’s revision check.</Text>
        </Card>

        <View className="gap-2">
          {node.state !== 'completed' ? <Button label="Mark as completed" icon="checkmark-circle-outline" variant="secondary" onPress={() => void setState('completed')} /> : null}
          {node.state === 'completed' || node.state === 'skipped' ? (
            <Button label="Revisit this topic" icon="refresh" variant="secondary" onPress={() => void setState('in_progress')} />
          ) : (
            <Button label="Skip this topic" icon="play-skip-forward-outline" variant="secondary" onPress={() => void setState('skipped')} />
          )}
          <Text className="px-1 text-xs text-muted">
            Completed means you did the work; mastered is measured from your quizzes, exercises and revision. Skipped topics stay on the roadmap and can be revisited.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}
