import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiUsageLine, AiWorking, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { ExternalAiReminders, ReminderExamples } from '@/components/ai/external-ai-reminders';
import { Button, Icon, type IconName, plural, useColors } from '@/components/ui';
import { addCalendarReminder, listReminderTargets, planRevisionDays } from '@/data/calendar-reminders';
import { AI_AUTHOR } from '@/lib/ai';
import { plannedDraft, plannedRevision, revisionWords, type PlannedReminder } from '@/lib/calendar-plan';
import { alertWords, draftProblem, isDayKey, LINKS, nextOccurrence, openLabel, repeatWords, whenWords } from '@/lib/calendar-reminders';
import { dayKey } from '@/lib/dates';
import { AiRequestError, runAi } from '@/services/ai-api';
import { refreshReminderAlerts } from '@/services/notifications';

type Plan = PlannedReminder & { key: string; include: boolean };

let counter = 0;
const newKey = () => `planned-${(counter += 1)}`;

/**
 * Plans the Calendar with AI: the student says in their own words what to be reminded of (study
 * times, an exam and revising for it, due flashcards…) and StudyMe AI turns it into reminders to
 * check and add; or a tab builds the same request for ChatGPT or Claude, which add them through the
 * StudyMeAI connector. /calendar/plan[?day=YYYY-MM-DD (the day open on the Calendar)][&via=external]
 */
export default function PlanRemindersScreen() {
  const colors = useColors();
  const { day, via } = useLocalSearchParams<{ day?: string; via?: string }>();
  const [tab, setTab] = useState<'studyme' | 'external'>(via === 'external' ? 'external' : 'studyme');

  const tabs = [
    { id: 'studyme', label: 'StudyMe AI', icon: 'sparkles' },
    { id: 'external', label: 'ChatGPT or Claude', icon: 'chatbubble-ellipses-outline' },
  ] as const;
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Plan with AI' }} />
      <View className="w-full max-w-2xl self-center px-4 pb-2 pt-2">
        <View className="flex-row rounded-full bg-surface p-1" accessibilityRole="tablist">
          {tabs.map((t) => {
            const on = tab === t.id;
            return (
              <Pressable
                key={t.id}
                onPress={() => setTab(t.id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                className={`h-10 flex-1 flex-row items-center justify-center gap-1.5 rounded-full ${on ? 'bg-primary' : 'active:bg-line'}`}
              >
                <Icon name={t.icon} size={16} color={on ? colors.white : colors.muted} />
                <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-muted'}`} numberOfLines={1}>
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {tab === 'external' ? (
        <ExternalAiReminders />
      ) : (
        <AiGate>
          <PlanWithStudyMe day={isDayKey(day) ? day : undefined} />
        </AiGate>
      )}
    </View>
  );
}

function PlanWithStudyMe({ day }: { day?: string }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const updateUsage = useUpdateAiUsage();
  const [now] = useState(() => new Date());
  const [request, setRequest] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [message, setMessage] = useState('');
  const [dropped, setDropped] = useState(0);
  const [saving, setSaving] = useState(false);

  const today = dayKey(now);

  async function plan() {
    if (working || !request.trim()) return;
    setWorking(true);
    setError(null);
    try {
      const at = new Date();
      const result = await runAi('plan_reminders', {
        request: request.trim(),
        today: dayKey(at),
        now: at.getHours() * 60 + at.getMinutes(),
        day: day && day > dayKey(at) ? day : undefined,
        things: await listReminderTargets(db),
      });
      updateUsage(result.usage);
      setPlans(result.reminders.map((r) => ({ ...r, key: newKey(), include: true })));
      setMessage(result.message);
      setDropped(result.dropped);
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  const chosen = (plans ?? []).filter((p) => p.include && draftProblem(plannedDraft(p)) === null);

  async function add() {
    if (saving || chosen.length === 0) return;
    setSaving(true);
    try {
      const day0 = dayKey(new Date());
      let first: string | null = null;
      for (const p of chosen) {
        const saved = await addCalendarReminder(db, plannedDraft(p), { createdBy: AI_AUTHOR });
        const revision = plannedRevision(p, day0);
        if (revision.days.length > 0) await planRevisionDays(db, saved, revision.days, { minute: revision.minute, alertMinutes: 0 });
        const next = nextOccurrence(saved, day0) ?? saved.day;
        if (first === null || next < first) first = next;
      }
      void refreshReminderAlerts(db, { ask: chosen.some((p) => p.alertMinutes !== null) }).catch(() => undefined);
      router.dismissTo({ pathname: '/calendar', params: first ? { day: first } : {} });
    } catch {
      setSaving(false);
      setError('Could not add them to the calendar. Please try again.');
    }
  }

  const toggle = (key: string) => setPlans((list) => (list ?? []).map((p) => (p.key === key ? { ...p, include: !p.include } : p)));

  const startOver = () => {
    setPlans(null);
    setMessage('');
    setError(null);
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-3 px-4 pb-8 pt-2" keyboardShouldPersistTaps="handled">
        {working ? (
          <AiWorking label="Planning your reminders…" action="plan_reminders" />
        ) : plans ? (
          <>
            {message ? (
              <View className="flex-row items-start gap-3 rounded-2xl bg-primary-soft p-4">
                <Icon name="sparkles" size={20} color={colors.primary} />
                <Text className="flex-1 text-sm leading-5 text-ink">{message}</Text>
              </View>
            ) : null}
            {plans.length > 0 ? (
              <>
                <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
                  <Icon name="eye-outline" size={22} color={colors.calm} />
                  <Text className="flex-1 text-sm leading-5 text-ink">
                    Check the days and times, and untick any you don’t want. You can change each one on the Calendar after. AI can make mistakes.
                    {dropped > 0 ? ` ${plural(dropped, 'reminder')} on days that have passed ${dropped === 1 ? 'was' : 'were'} left out.` : ''}
                  </Text>
                </View>
                {plans.map((p) => (
                  <PlanCard key={p.key} plan={p} now={now} today={today} onToggle={() => toggle(p.key)} />
                ))}
              </>
            ) : (
              <Text className="px-1 text-center text-sm leading-5 text-muted">
                Nothing to add yet. Say what to be reminded of and when, then try again.
              </Text>
            )}
            <AiField label="What should go on your calendar?" value={request} onChange={setRequest} multiline maxLength={1000} />
          </>
        ) : (
          <>
            <View className="flex-row items-start gap-3 rounded-2xl bg-primary-soft p-4">
              <Icon name="calendar-outline" size={22} color={colors.primary} />
              <Text className="flex-1 text-sm leading-5 text-ink">
                Say what to be reminded of, and when. StudyMe AI plans the reminders, links them to your decks, notes and paths, and shows them to you before they go on the Calendar.
              </Text>
            </View>
            <AiField
              label="What should go on your calendar?"
              value={request}
              onChange={setRequest}
              placeholder="e.g. My history exam is on 12 March at 10:00. Plan revision before it."
              multiline
              maxLength={1000}
            />
            {!request.trim() ? <ReminderExamples onPick={setRequest} /> : null}
          </>
        )}
        {error ? <AiErrorBox message={error} /> : null}
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl gap-2 self-center">
          {plans && !working ? (
            <>
              {plans.length > 0 ? (
                <Button
                  label={saving ? 'Adding…' : `Add ${plural(chosen.length, 'reminder')} to the calendar`}
                  icon="calendar"
                  variant="cta"
                  disabled={chosen.length === 0 || saving}
                  onPress={() => void add()}
                />
              ) : null}
              <View className="flex-row gap-2">
                <Button label="Plan again" icon="refresh" variant="secondary" disabled={saving || !request.trim()} onPress={() => void plan()} className="flex-1" />
                <Button label="Start over" icon="create-outline" variant="secondary" disabled={saving} onPress={startOver} className="flex-1" />
              </View>
            </>
          ) : (
            <Button label={working ? 'Working…' : 'Plan it'} icon="sparkles" variant="cta" disabled={working || !request.trim()} onPress={() => void plan()} />
          )}
          <AiUsageLine />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

/** One planned reminder to check: when, how it repeats and reminds, what it opens, an exam's revision days. */
function PlanCard({ plan, now, today, onToggle }: { plan: Plan; now: Date; today: string; onToggle: () => void }) {
  const colors = useColors();
  const exam = plan.kind === 'exam';
  const revision = plannedRevision(plan, today);
  const lines: { icon: IconName; text: string }[] = [
    { icon: 'time-outline', text: [whenWords(plan, plan.day, now), repeatWords(plan)].filter(Boolean).join(' · ') },
    { icon: 'alarm-outline', text: plan.alertMinutes === null ? 'No reminder' : `Reminds ${alertWords(plan).toLowerCase()}` },
    ...(plan.link ? [{ icon: LINKS[plan.link.kind].icon, text: openLabel(plan.link) }] : []),
    ...(revision.days.length > 0 ? [{ icon: 'school-outline' as IconName, text: revisionWords(revision.days, revision.minute) }] : []),
  ];
  return (
    <View className={`gap-2 rounded-2xl border p-3 ${plan.include ? 'border-line bg-card' : 'border-line bg-surface opacity-60'}`}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: plan.include }}
        accessibilityLabel={`Add ${plan.title}`}
        className="flex-row items-center gap-2"
      >
        <Icon name={plan.include ? 'checkbox' : 'square-outline'} size={22} color={plan.include ? colors.primary : colors.faint} />
        <Text className="flex-1 text-base font-semibold text-ink" numberOfLines={2}>
          {plan.title}
        </Text>
        {exam ? (
          <View className="rounded-full bg-cta/15 px-2 py-0.5">
            <Text className="text-xs font-bold text-cta">Exam</Text>
          </View>
        ) : null}
      </Pressable>
      {lines.map((line) => (
        <View key={line.icon + line.text} className="flex-row items-start gap-2 pl-1">
          <Icon name={line.icon} size={16} color={colors.muted} />
          <Text className="flex-1 text-sm text-muted">{line.text}</Text>
        </View>
      ))}
      {plan.details ? <Text className="pl-7 text-sm text-ink">{plan.details}</Text> : null}
    </View>
  );
}
