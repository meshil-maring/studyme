import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { Icon } from '@/components/ui';
import { clockText, dayText, endsText, percentUsed, usedText } from '@/lib/plans';
import type { MyPlan } from '@/services/plans-api';

const FULL = '#ec5a5a';

/** What the plan says about itself, under its name: where it comes from and when it ends, or nothing for Free. */
export function planStatus(mine: MyPlan, now = new Date()): string | null {
  const ends = mine.endsAt ? endsText(mine.endsAt, now) : null;
  // A user the main account added: it is the main account's plan, which only the main account changes.
  if (mine.sharedBy) {
    const shared = `${mine.sharedBy.name}'s plan, shared with you.`;
    return ends && !(mine.source === 'play' && mine.renews) ? `${shared} It ends ${ends}.` : shared;
  }
  if (mine.source === 'trial') {
    return ends ? `Free trial. It ends ${ends}, then you're on Free. Nothing is deleted.` : 'Free trial.';
  }
  if (mine.source === 'grant') return ends ? `Given to you by StudyMeAI. It ends ${ends}, then you're on Free.` : 'Given to you by StudyMeAI.';
  if (mine.source === 'offer') return ends ? `From an offer. It ends ${ends}, then you're on Free.` : 'From an offer.';
  if (mine.source === 'play') {
    const paid = `Paid${mine.period ? ` ${mine.period}` : ''} through Google Play.`;
    if (!ends) return paid;
    return mine.renews ? `${paid} It renews ${ends}.` : `${paid} It ends ${ends}, then you're on Free.`;
  }
  return null;
}

/**
 * The Account tab's "Your plan": the plan, its trial, and today's use of it (AI credits, file storage,
 * changes from ChatGPT or Claude), each as used of the limit. Tap it for every plan (app/plans.tsx).
 */
export function PlanCard({ mine, now = new Date() }: { mine: MyPlan; now?: Date }) {
  const colors = useDashboardColors();
  const { plan, usage } = mine;
  const status = planStatus(mine, now);
  const ai = usage.ai;
  // Credits from rewarded ads add to today's (Free).
  const aiToday = ai.limit + (ai.bonus ?? 0);
  const aiUsed = Math.max(0, aiToday - ai.left);
  const fromAds = ai.bonus ? `${ai.bonus.toLocaleString()} from ${ai.bonus === 1 ? 'an ad' : 'ads'} today.` : undefined;
  const resets = ai.resetsAt ? `New credits at ${clockText(new Date(ai.resetsAt))}.` : undefined;
  const carried = ai.rollover === null || ai.rollover === undefined ? undefined : `${ai.rollover.toLocaleString()} carried over (up to ${plan.rolloverCap.toLocaleString()}).`;
  const { usedBytes, limitBytes, keptUntil } = usage.storage;
  const storage = `${usedText(usedBytes)} of ${usedText(limitBytes)}`;
  const kept = keptUntil && `Everything is kept until ${dayText(keptUntil)}. After that, your oldest files are deleted until the rest fit in ${usedText(limitBytes)}.`;
  const mcp = usage.mcp.limit === null ? `${usage.mcp.writesToday} today, no daily limit` : `${usage.mcp.writesToday} of ${usage.mcp.limit}`;

  const rows: { label: string; value: string; percent: number | null; hint?: string }[] = [
    { label: 'AI credits used today', value: `${aiUsed} of ${aiToday}`, percent: percentUsed(aiUsed, aiToday), hint: [fromAds, carried, resets].filter(Boolean).join(' ') || undefined },
    { label: 'File storage', value: storage, percent: percentUsed(usedBytes, limitBytes), hint: kept },
    { label: 'Changes by ChatGPT or Claude today', value: mcp, percent: usage.mcp.limit === null ? null : percentUsed(usage.mcp.writesToday, usage.mcp.limit) },
  ];

  return (
    <Pressable
      onPress={() => router.push('/plans')}
      accessibilityRole="button"
      accessibilityLabel={`${plan.name} plan. ${status ?? ''} ${rows.map((r) => `${r.label}: ${r.value}.`).join(' ')} ${kept ? `${kept} ` : ''}See all plans`}
      className="gap-4 rounded-3xl p-5 active:opacity-90"
      style={{ backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line }}
    >
      <View className="flex-row items-center gap-3">
        <View className="h-12 w-12 items-center justify-center rounded-2xl" style={{ backgroundColor: colors.accentSoft }}>
          <Icon name="ribbon-outline" size={24} color={colors.accent} />
        </View>
        <View className="flex-1 gap-0.5">
          <Text className="text-base font-extrabold" style={{ color: colors.ink }}>
            {plan.name}
          </Text>
          {status ? (
            <Text className="text-sm" style={{ color: colors.muted }}>
              {status}
            </Text>
          ) : null}
        </View>
        <Text className="text-sm font-semibold" style={{ color: colors.accent }}>
          Plans
        </Text>
        <Icon name="chevron-forward" size={18} color={colors.muted} />
      </View>

      {rows.map((row) => (
        <View key={row.label} className="gap-1.5">
          <View className="flex-row items-baseline justify-between gap-2">
            <Text className="shrink text-sm" style={{ color: colors.ink }}>
              {row.label}
            </Text>
            <Text className="text-sm font-semibold" style={{ color: row.percent === 100 ? FULL : colors.ink }}>
              {row.value}
            </Text>
          </View>
          {row.percent === null ? null : (
            <View className="h-2 overflow-hidden rounded-full" style={{ backgroundColor: colors.track }}>
              <View className="h-2 rounded-full" style={{ width: `${row.percent}%`, backgroundColor: row.percent === 100 ? FULL : colors.accent }} />
            </View>
          )}
          {row.hint ? (
            <Text className="text-xs" style={{ color: colors.muted }}>
              {row.hint}
            </Text>
          ) : null}
        </View>
      ))}
    </Pressable>
  );
}
