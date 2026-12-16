import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { Card, LinkRow } from '@/components/account/account-ui';
import { Avatar } from '@/components/account/avatar';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { useSwitchUser } from '@/hooks/use-switch-user';
import type { PlanUser, PlanUsers } from '@/services/members-api';

// Users on one plan (services/members-api.ts) on the Account screen: everyone on the plan, to switch to
// with a tap, and the way to the Users screen (app/account/users.tsx).

/** Whether there is anything to show: a plan for more than one person, or users added before it changed. */
export const showsPlanUsers = (data: PlanUsers | undefined): data is PlanUsers => !!data && (data.plan.maxUsers > 1 || data.users.length > 1);

/** "1 person", "5 people". */
export const peopleText = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

/**
 * The plan's places, for the main account: "2 of 5 places used"; or, with more people on it than it is for now
 * (it got smaller, or ended, and everyone stays), "3 people; Free is for 1 person".
 */
export function placesText({ users, plan }: PlanUsers): string {
  if (users.length > plan.maxUsers) return `${peopleText(users.length)}; ${plan.name} is for ${peopleText(plan.maxUsers)}`;
  return `${users.length} of ${plan.maxUsers} ${plan.maxUsers === 1 ? 'place' : 'places'} used`;
}

/** "Main account", "You", both or neither. */
export function userLabel(user: PlanUser): string {
  return [user.main ? 'Main account' : null, user.you ? 'You' : null].filter(Boolean).join(' · ');
}

/** One person on the plan: their photo and name; a tap switches to them. */
export function UserButton({ user, busy, disabled, onPress }: { user: PlanUser; busy: boolean; disabled: boolean; onPress: () => void }) {
  const colors = useDashboardColors();
  const label = userLabel(user);
  return (
    <Pressable
      onPress={onPress}
      disabled={user.you || disabled}
      accessibilityRole="button"
      accessibilityLabel={user.you ? `${user.name}, using the app now` : `Switch to ${user.name}`}
      accessibilityState={{ disabled: user.you || disabled, busy, selected: user.you }}
      className="w-20 items-center gap-1 active:opacity-70"
    >
      <View className="rounded-full p-0.5" style={{ borderWidth: 2, borderColor: user.you ? colors.accent : 'transparent' }}>
        <Avatar uri={user.avatarUrl} name={user.name} size={52} />
        {busy ? (
          <View className="absolute inset-0 items-center justify-center rounded-full" style={{ backgroundColor: 'rgba(0,0,0,0.45)' }}>
            <ActivityIndicator color="#ffffff" />
          </View>
        ) : null}
      </View>
      <Text className="text-center text-sm font-semibold" style={{ color: colors.ink }} numberOfLines={1}>
        {user.name}
      </Text>
      {label ? (
        <Text className="text-center text-xs" style={{ color: user.you ? colors.accent : colors.muted }} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** The Account screen's "Users on this plan". */
export function PlanUsersCard({ data }: { data: PlanUsers }) {
  const colors = useDashboardColors();
  const { switchingTo, switchUser } = useSwitchUser();
  const main = data.users.find((u) => u.main);
  const alone = data.users.length === 1;
  return (
    <Card className="gap-4">
      <View className="flex-row flex-wrap gap-3">
        {data.users.map((user) => (
          <UserButton key={user.id} user={user} busy={switchingTo === user.id} disabled={switchingTo !== null} onPress={() => void switchUser(user)} />
        ))}
      </View>
      <Text className="text-sm" style={{ color: colors.muted }}>
        {alone
          ? `${data.plan.name} is for up to ${data.plan.maxUsers} people. Everyone you add has their own notes, decks and study history, and shares the plan's AI credits and storage.`
          : "Tap someone to switch to them on this device. Each has their own notes and decks; the plan's AI credits and storage are shared."}
      </Text>
      <LinkRow
        icon="people-outline"
        title={data.manage ? 'Manage users' : 'Users'}
        detail={
          data.manage ? placesText(data) : `Only ${main?.name ?? 'the main account'} can add or remove users`
        }
        href="/account/users"
      />
    </Card>
  );
}
