import { router, type Href } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Switch, Text, TextInput, View, type TextStyle } from 'react-native';

import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { Icon, type IconName } from '@/components/ui';
import { useAccount } from '@/providers/account';

// The Account settings screens' look: the near-black cards and orange accent of the Stats dashboard in
// the dark theme, white cards in the light one (components/stats/dashboard-theme.ts).

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

/** A settings screen: scrolls, centred on wide screens. Guests are asked to sign in. */
export function AccountScreen({ children, signedIn = true }: { children: ReactNode; signedIn?: boolean }) {
  const colors = useDashboardColors();
  const { user, isPending } = useAccount();
  const body = isPending ? (
    <ActivityIndicator className="mt-16" color={colors.accent} accessibilityLabel="Loading" />
  ) : signedIn && !user ? (
    <Card>
      <Text className="text-lg font-bold" style={{ color: colors.ink }}>
        Sign in to manage your account
      </Text>
      <ActionButton label="Sign in" onPress={() => router.replace('/account')} />
    </Card>
  ) : (
    children
  );
  return (
    <ScrollView
      className="flex-1"
      style={{ backgroundColor: colors.page }}
      contentContainerClassName="w-full max-w-xl self-center p-5 gap-5"
      keyboardShouldPersistTaps="handled"
    >
      {body}
    </ScrollView>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  const colors = useDashboardColors();
  return (
    <View className={`gap-3 rounded-3xl p-5 ${className}`} style={{ backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line }}>
      {children}
    </View>
  );
}

export function SectionTitle({ children }: { children: string }) {
  const colors = useDashboardColors();
  return (
    <Text accessibilityRole="header" className="px-1 text-xs font-bold uppercase tracking-wider" style={{ color: colors.muted }}>
      {children}
    </Text>
  );
}

export function CardTitle({ title, detail }: { title: string; detail?: string }) {
  const colors = useDashboardColors();
  return (
    <View className="gap-0.5">
      <Text accessibilityRole="header" className="text-lg font-bold" style={{ color: colors.ink }}>
        {title}
      </Text>
      {detail ? (
        <Text className="text-sm" style={{ color: colors.muted }}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

/** A row that opens another screen. */
export function LinkRow({
  icon,
  title,
  detail,
  href,
  first,
  badge,
}: {
  icon: IconName;
  title: string;
  detail: string;
  href: Href;
  first?: boolean;
  /** Something waiting there, e.g. "Email pending". */
  badge?: string;
}) {
  const colors = useDashboardColors();
  return (
    <Pressable
      onPress={() => router.push(href)}
      accessibilityRole="button"
      accessibilityLabel={badge ? `${title}, ${badge}` : title}
      accessibilityHint={detail}
      className="flex-row items-center gap-3 py-3 active:opacity-70"
      style={first ? undefined : { borderTopWidth: 1, borderTopColor: colors.line }}
    >
      <View className="h-10 w-10 items-center justify-center rounded-xl" style={{ backgroundColor: colors.accentSoft }}>
        <Icon name={icon} size={20} color={colors.accent} />
      </View>
      <View className="flex-1">
        <Text className="text-base font-semibold" style={{ color: colors.ink }}>
          {title}
        </Text>
        <Text className="text-sm" style={{ color: colors.muted }} numberOfLines={2}>
          {detail}
        </Text>
      </View>
      {badge ? (
        <View className="rounded-full px-2.5 py-1" style={{ backgroundColor: colors.accentSoft }}>
          <Text className="text-xs font-bold" style={{ color: colors.accent }}>
            {badge}
          </Text>
        </View>
      ) : null}
      <Icon name="chevron-forward" size={18} color={colors.muted} />
    </Pressable>
  );
}

/** A label and its value, read-only. */
export function InfoRow({ label, value }: { label: string; value: string }) {
  const colors = useDashboardColors();
  return (
    <View className="flex-row items-center justify-between gap-3">
      <Text className="text-sm" style={{ color: colors.muted }}>
        {label}
      </Text>
      <Text className="flex-1 text-right text-base font-semibold" style={{ color: colors.ink }} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

export function Field({
  label,
  value,
  onChangeText,
  secure,
  hint,
  autoComplete,
  keyboard,
  maxLength,
  placeholder,
  onSubmitEditing,
  capitalize,
}: {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  /** A password: hidden, with a Show/Hide button. */
  secure?: boolean;
  hint?: string;
  autoComplete?: 'email' | 'current-password' | 'new-password' | 'name' | 'off';
  keyboard?: 'email-address' | 'default';
  maxLength?: number;
  placeholder?: string;
  onSubmitEditing?: () => void;
  /** What the keyboard puts in capitals; by default the start of each word, or nothing in a password or email. */
  capitalize?: 'none' | 'words' | 'characters';
}) {
  const colors = useDashboardColors();
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(false);
  return (
    <View className="gap-1.5">
      <Text className="text-sm font-semibold" style={{ color: colors.ink }}>
        {label}
      </Text>
      <View className="justify-center">
        <TextInput
          accessibilityLabel={label}
          accessibilityHint={hint}
          value={value}
          onChangeText={onChangeText}
          secureTextEntry={secure && !shown}
          autoComplete={autoComplete}
          keyboardType={keyboard}
          autoCapitalize={capitalize ?? (secure || keyboard === 'email-address' ? 'none' : 'words')}
          autoCorrect={false}
          maxLength={maxLength}
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          onSubmitEditing={onSubmitEditing}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className={`rounded-xl px-4 py-3 text-base ${secure ? 'pr-14' : ''}`}
          style={{
            ...NO_WEB_FOCUS_RING,
            color: colors.ink,
            borderWidth: 1.5,
            borderColor: focused ? colors.accent : colors.line,
            backgroundColor: colors.raised,
          }}
        />
        {secure ? (
          <Pressable
            onPress={() => setShown((s) => !s)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
            className="absolute right-2 h-10 w-10 items-center justify-center rounded-full"
          >
            <Icon name={shown ? 'eye-off-outline' : 'eye-outline'} size={22} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>
      {hint ? (
        <Text className="text-xs" style={{ color: colors.muted }}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

/** accent = the main action; danger = deleting or signing out; plain = the rest. */
export function ActionButton({
  label,
  onPress,
  icon,
  tone = 'accent',
  disabled,
  busy,
}: {
  label: string;
  onPress: () => void;
  icon?: IconName;
  tone?: 'accent' | 'plain' | 'danger';
  disabled?: boolean;
  busy?: boolean;
}) {
  const colors = useDashboardColors();
  const off = disabled || busy;
  const background = off ? colors.track : tone === 'accent' ? colors.accent : tone === 'danger' ? '#dc3b3b' : colors.raised;
  const text = off ? colors.muted : tone === 'accent' ? colors.onAccent : tone === 'danger' ? '#ffffff' : colors.ink;
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy }}
      accessibilityLabel={label}
      className="flex-row items-center justify-center gap-2 rounded-2xl px-5 py-3.5 active:opacity-80"
      style={{ backgroundColor: background, borderWidth: tone === 'plain' ? 1 : 0, borderColor: colors.line }}
    >
      {busy ? <ActivityIndicator size="small" color={text} /> : icon ? <Icon name={icon} size={18} color={text} /> : null}
      <Text className="text-base font-semibold" style={{ color: text }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A message under a form: what went wrong, what happened, or something to know. */
export function Message({ tone, children }: { tone: 'error' | 'success' | 'info'; children: string }) {
  const colors = useDashboardColors();
  const color = tone === 'error' ? '#ec5a5a' : tone === 'success' ? '#2fae9e' : colors.ink;
  const icon: IconName = tone === 'error' ? 'alert-circle-outline' : tone === 'success' ? 'checkmark-circle-outline' : 'information-circle-outline';
  return (
    <View
      accessibilityRole={tone === 'error' ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      className="flex-row items-start gap-2 rounded-xl px-3 py-2.5"
      style={{ backgroundColor: colors.raised }}
    >
      <Icon name={icon} size={18} color={tone === 'info' ? colors.accent : color} />
      <Text className="flex-1 text-sm" style={{ color }}>
        {children}
      </Text>
    </View>
  );
}

export function SwitchRow({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const colors = useDashboardColors();
  return (
    <View className="flex-row items-center gap-3">
      <View className="flex-1">
        <Text className="text-base font-semibold" style={{ color: colors.ink }}>
          {label}
        </Text>
        {hint ? (
          <Text className="text-sm" style={{ color: colors.muted }}>
            {hint}
          </Text>
        ) : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        accessibilityLabel={label}
        trackColor={{ true: colors.accent, false: colors.track }}
        thumbColor="#ffffff"
      />
    </View>
  );
}

/** "8 December 2026". */
export function longDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** "8 Dec, 14:05". */
export function shortDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
