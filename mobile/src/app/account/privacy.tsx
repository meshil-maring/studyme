import { router } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { AccountScreen, ActionButton, Card, CardTitle, Message, SwitchRow } from '@/components/account/account-ui';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { Icon, type IconName } from '@/components/ui';
import { useAccount } from '@/providers/account';
import { updatePrivacy, useAccountRefresh, useProfile } from '@/services/account-api';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Please try again.');

/** What can and can't be seen by others, as it really is in StudyMeAI. */
const VISIBILITY: { icon: IconName; text: string }[] = [
  { icon: 'lock-closed-outline', text: 'StudyMeAI has no public profiles. Other students never see your name, photo or email.' },
  { icon: 'link-outline', text: "Notes you share by link show only the note: not your name, photo or email." },
  { icon: 'sparkles-outline', text: 'AI apps you connect (ChatGPT, Claude) can see your name and email. You can disconnect them any time.' },
];

/** URL: /account/privacy — who sees what, and security notifications. */
export default function PrivacyScreen() {
  const { user } = useAccount();
  const colors = useDashboardColors();
  const profile = useProfile(user?.id ?? null);
  const refresh = useAccountRefresh(user?.id ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function setAlerts(on: boolean) {
    setSaving(true);
    setError(null);
    try {
      await refresh(await updatePrivacy({ signInAlerts: on }));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AccountScreen>
      <Card>
        <CardTitle title="Profile visibility" />
        {VISIBILITY.map((item) => (
          <View key={item.icon} className="flex-row items-start gap-3">
            <Icon name={item.icon} size={20} color={colors.accent} />
            <Text className="flex-1 text-sm" style={{ color: colors.ink }}>
              {item.text}
            </Text>
          </View>
        ))}
        <ActionButton label="Connected AI apps" tone="plain" icon="sparkles-outline" onPress={() => router.push('/connect-ai')} />
      </Card>

      <Card>
        <CardTitle title="Security notifications" />
        <SwitchRow
          label="Sign-in alerts"
          hint="Email me each time my account is signed in to on a device."
          value={profile.data?.privacy.signInAlerts ?? false}
          onChange={(on) => void setAlerts(on)}
          disabled={!profile.data || saving}
        />
        <View className="flex-row items-start gap-3">
          <Icon name="mail-outline" size={20} color={colors.muted} />
          <Text className="flex-1 text-sm" style={{ color: colors.muted }}>
            {"Emails when your password or email changes, or your account is deleted, are always sent: they're how you'd find out if someone else got in."}
          </Text>
        </View>
        {error ? <Message tone="error">{error}</Message> : null}
      </Card>
    </AccountScreen>
  );
}
