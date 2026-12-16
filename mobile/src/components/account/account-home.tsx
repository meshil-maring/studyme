import { router, type Href } from 'expo-router';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { Card, longDate } from '@/components/account/account-ui';
import { MyAvatar } from '@/components/account/avatar';
import { Glyph } from '@/components/stats/dashboard-parts';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { hours, useProgressSummary } from '@/components/stats/profile-summary';
import { Icon, type IconName } from '@/components/ui';
import type { Profile } from '@/services/account-api';
import { isAddedUserEmail } from '@/lib/added-user';

// The parts of the signed-in Account screen (app/account.tsx), in the Account settings look.

const SUCCESS = '#2fae9e';
const DANGER = '#ec5a5a';

const PROVIDER_NAMES: Record<string, string> = { google: 'Google', microsoft: 'Microsoft', facebook: 'Facebook' };
const providerName = (id: string) => PROVIDER_NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

/** "Email & password", "Google", "Email & Google"… how the student signs in. */
export function signInSummary(signIn: Profile['signIn']): string {
  const providers = signIn.providers.map(providerName);
  if (signIn.password) return providers.length ? `Email & ${providers.join(', ')}` : 'Email & password';
  return providers.length ? providers.join(', ') : 'Email';
}

/** "March 2026". */
function monthYear(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function Chip({ icon, label }: { icon: IconName; label: string }) {
  const colors = useDashboardColors();
  return (
    <View className="flex-row items-center gap-1.5 rounded-full px-3 py-1.5" style={{ backgroundColor: colors.raised }}>
      <Icon name={icon} size={14} color={colors.muted} />
      <Text className="text-xs font-semibold" style={{ color: colors.ink }} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export type SyncState = { status: string; failed: boolean; syncing: boolean; onSync: () => void };

/** Who is signed in: photo (tap to change it), name, email, how they sign in, and the backup. */
export function ProfileHeader({ profile, name, email, sync }: { profile: Profile | undefined; name: string; email: string; sync: SyncState }) {
  const colors = useDashboardColors();
  const shownName = profile?.name ?? name;
  const shownEmail = profile?.email ?? email;
  // A user the main account added to its plan has no email (a stand-in) and no sign-in of its own.
  const addedBy = profile?.addedBy ?? null;
  const added = addedBy !== null || isAddedUserEmail(shownEmail);
  return (
    <Card className="items-center gap-4 pt-7">
      <Pressable
        onPress={() => router.push('/account/profile')}
        accessibilityRole="button"
        accessibilityLabel="Change your profile photo"
        className="active:opacity-80"
      >
        <View className="rounded-full p-1" style={{ borderWidth: 2, borderColor: colors.accent }}>
          <MyAvatar size={92} large />
        </View>
        <View
          className="absolute bottom-0 right-0 h-9 w-9 items-center justify-center rounded-full"
          style={{ backgroundColor: colors.accent, borderWidth: 3, borderColor: colors.card }}
        >
          <Icon name="camera" size={16} color={colors.onAccent} />
        </View>
      </Pressable>

      <View className="w-full items-center gap-1">
        <Text accessibilityRole="header" className="text-center text-2xl font-extrabold" style={{ color: colors.ink }} numberOfLines={2}>
          {shownName || (added ? '' : shownEmail)}
        </Text>
        <View className="max-w-full flex-row items-center gap-1.5">
          <Text className="shrink text-sm" style={{ color: colors.muted }} numberOfLines={1}>
            {added ? (addedBy ? `On ${addedBy.name}'s plan` : 'On a shared plan') : shownEmail}
          </Text>
          {profile?.emailVerified && !added ? (
            <View accessible accessibilityLabel="Verified email">
              <Icon name="checkmark-circle" size={16} color={SUCCESS} />
            </View>
          ) : null}
        </View>
      </View>

      {profile ? (
        <View className="flex-row flex-wrap justify-center gap-2">
          <Chip icon="calendar-outline" label={`Member since ${monthYear(profile.createdAt)}`} />
          {added ? null : <Chip icon="key-outline" label={signInSummary(profile.signIn)} />}
        </View>
      ) : null}

      <SyncPill {...sync} />
    </Card>
  );
}

/** Something waiting on the student: shown only while it is. */
function Notice({ icon, title, detail, href }: { icon: IconName; title: string; detail: string; href: Href }) {
  const colors = useDashboardColors();
  return (
    <Pressable
      onPress={() => router.push(href)}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={detail}
      className="flex-row items-center gap-3 rounded-2xl p-4 active:opacity-80"
      style={{ backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: colors.accent }}
    >
      <Icon name={icon} size={22} color={colors.accent} />
      <View className="flex-1">
        <Text className="text-sm font-bold" style={{ color: colors.ink }}>
          {title}
        </Text>
        <Text className="text-sm" style={{ color: colors.muted }}>
          {detail}
        </Text>
      </View>
      <Icon name="chevron-forward" size={18} color={colors.muted} />
    </Pressable>
  );
}

/** A new email waiting to be confirmed, a photo waiting for review. */
export function AccountNotices({ profile }: { profile: Profile | undefined }) {
  if (!profile?.pendingEmail && !profile?.avatarReview) return null;
  return (
    <View className="gap-2" accessibilityLiveRegion="polite">
      {profile.pendingEmail ? (
        <Notice
          icon="mail-unread-outline"
          title="Confirm your new email"
          detail={`Open the link we sent to ${profile.pendingEmail.email}. Until then you sign in with your current email.`}
          href="/account/security"
        />
      ) : null}
      {profile.avatarReview ? (
        <Notice
          icon="hourglass-outline"
          title="Your new photo is being reviewed"
          detail="Others will see it once it's approved. You can choose another one meanwhile."
          href="/account/profile"
        />
      ) : null}
    </View>
  );
}

/** Level, XP and four headline numbers; opens the achievements. */
export function ProgressCard() {
  const colors = useDashboardColors();
  const summary = useProgressSummary();
  if (!summary) return null;
  const { level, totals, earned } = summary;
  const percent = Math.min(100, Math.max(0, ((level.points - level.from) / (level.next - level.from)) * 100));
  const stats: [icon: Parameters<typeof Glyph>[0]['name'], value: string, label: string][] = [
    ['clock-outline', hours(totals.studySeconds), 'studied'],
    ['fire', totals.currentStreak.toLocaleString(), 'day streak'],
    ['layers-outline', totals.cards.toLocaleString(), 'cards'],
    ['medal-outline', earned.length.toLocaleString(), earned.length === 1 ? 'badge' : 'badges'],
  ];
  return (
    <Pressable
      onPress={() => router.push('/progress/achievements')}
      accessibilityRole="button"
      accessibilityLabel={`Level ${level.level}, ${level.points} XP, ${level.next - level.points} XP to the next level. See all achievements`}
      className="gap-4 rounded-3xl p-5 active:opacity-90"
      style={{ backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line }}
    >
      <View className="flex-row items-center gap-3">
        <View className="h-12 w-12 items-center justify-center rounded-2xl" style={{ backgroundColor: colors.accent }}>
          <Text className="text-xl font-extrabold" style={{ color: colors.onAccent }}>
            {level.level}
          </Text>
        </View>
        <View className="flex-1 gap-1.5">
          <View className="flex-row items-baseline justify-between gap-2">
            <Text className="text-base font-extrabold" style={{ color: colors.ink }}>
              Level {level.level}
            </Text>
            <Text className="text-xs" style={{ color: colors.muted }}>
              {(level.next - level.points).toLocaleString()} XP to level {level.level + 1}
            </Text>
          </View>
          <View className="h-2 overflow-hidden rounded-full" style={{ backgroundColor: colors.track }}>
            <View className="h-2 rounded-full" style={{ width: `${percent}%`, backgroundColor: colors.accent }} />
          </View>
        </View>
        <Icon name="chevron-forward" size={18} color={colors.muted} />
      </View>
      <View className="flex-row gap-2">
        {stats.map(([icon, value, label]) => (
          <View
            key={label}
            accessible
            accessibilityLabel={`${value} ${label}`}
            className="flex-1 items-center gap-0.5 rounded-2xl px-1 py-3"
            style={{ backgroundColor: colors.raised }}
          >
            <Glyph name={icon} size={20} color={colors.accent} />
            <Text className="text-base font-extrabold" style={{ color: colors.ink }} numberOfLines={1}>
              {value}
            </Text>
            <Text className="text-xs" style={{ color: colors.muted }} numberOfLines={1}>
              {label}
            </Text>
          </View>
        ))}
      </View>
    </Pressable>
  );
}

/** Whether the work is backed up; tap to sync now. */
function SyncPill({ status, failed, syncing, onSync }: SyncState) {
  const colors = useDashboardColors();
  const tone = failed ? DANGER : SUCCESS;
  return (
    <View className="max-w-full items-center gap-1.5">
      <Pressable
        onPress={onSync}
        disabled={syncing}
        accessibilityRole="button"
        accessibilityLabel={`${status}. ${failed ? 'Try again' : 'Sync now'}`}
        accessibilityState={{ disabled: syncing, busy: syncing }}
        className="max-w-full flex-row items-center gap-2 rounded-full py-2 pl-3 pr-2 active:opacity-80"
        style={{ backgroundColor: colors.raised, borderWidth: 1, borderColor: failed ? DANGER : colors.line }}
      >
        {syncing ? (
          <ActivityIndicator size="small" color={colors.accent} />
        ) : (
          <Icon name={failed ? 'cloud-offline-outline' : 'cloud-done-outline'} size={18} color={tone} />
        )}
        <Text
          accessibilityLiveRegion="polite"
          className="shrink text-sm font-semibold"
          style={{ color: failed ? DANGER : colors.ink }}
          numberOfLines={2}
        >
          {status}
        </Text>
        <View className="h-7 w-7 items-center justify-center rounded-full" style={{ backgroundColor: colors.card }}>
          <Icon name="sync-outline" size={15} color={colors.muted} />
        </View>
      </Pressable>
      {failed ? (
        <Text className="text-center text-xs" style={{ color: colors.muted }}>
          Your changes are safe on this device. Tap to try again.
        </Text>
      ) : null}
    </View>
  );
}

/** Signing out of this device; the work stays in the account. */
export function SignOutButton({ signingOut, onPress }: { signingOut: boolean; onPress: () => void }) {
  const colors = useDashboardColors();
  return (
    <View className="items-center gap-2">
      <Pressable
        onPress={onPress}
        disabled={signingOut}
        accessibilityRole="button"
        accessibilityState={{ disabled: signingOut, busy: signingOut }}
        className="w-full flex-row items-center justify-center gap-2 rounded-2xl py-3.5 active:opacity-80"
        style={{ borderWidth: 1.5, borderColor: DANGER }}
      >
        {signingOut ? <ActivityIndicator size="small" color={DANGER} /> : <Icon name="log-out-outline" size={20} color={DANGER} />}
        <Text className="text-base font-semibold" style={{ color: DANGER }}>
          {signingOut ? 'Signing out…' : 'Sign out'}
        </Text>
      </Pressable>
      <Text className="text-xs" style={{ color: colors.muted }}>
        Your work stays in your account.
      </Text>
    </View>
  );
}

/** For the Security row: "Password changed 3 March 2026", or how they sign in without one. */
export function securityDetail(profile: Profile | undefined): string {
  if (!profile) return 'Password, email and signed-in devices';
  if (!profile.signIn.password) return `Signs in with ${signInSummary(profile.signIn)} · no password`;
  return profile.signIn.lastPasswordChange ? `Password changed ${longDate(profile.signIn.lastPasswordChange)}` : 'Password, email and devices';
}
