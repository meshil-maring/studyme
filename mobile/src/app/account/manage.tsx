import { router } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { AccountScreen, ActionButton, Card, CardTitle, Field, Message, shortDateTime } from '@/components/account/account-ui';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { Icon } from '@/components/ui';
import { useSignOut } from '@/hooks/use-sign-out';
import { useAccount } from '@/providers/account';
import { authClient } from '@/services/auth-client';
import { cancelDeletion, requestDeletion, useProfile, useSecurity } from '@/services/account-api';

type Notice = { tone: 'error' | 'success' | 'info'; text: string } | null;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Please try again.');
const CONFIRM_WORD = 'DELETE';

/** URL: /account/manage — sign out of this device, or delete the account. */
export default function ManageAccountScreen() {
  const { signingOut, signOut } = useSignOut();
  return (
    <AccountScreen>
      <Card>
        <CardTitle title="Sign out" detail="Your work stays in your account and is removed from this device." />
        <ActionButton label={signingOut ? 'Signing out…' : 'Sign out of this device'} tone="plain" icon="log-out-outline" onPress={() => void signOut()} busy={signingOut} />
      </Card>
      <DeleteCard />
    </AccountScreen>
  );
}

function DeleteCard() {
  const colors = useDashboardColors();
  const { user, signOut } = useAccount();
  const profile = useProfile(user?.id ?? null);
  const security = useSecurity(user?.id ?? null);
  const [word, setWord] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const hasPassword = profile.data?.signIn.password ?? true;
  const pending = security.data?.pendingDeletion ?? null;

  async function request() {
    setNotice(null);
    if (word.trim() !== CONFIRM_WORD) return setNotice({ tone: 'error', text: `Type ${CONFIRM_WORD} to confirm.` });
    if (hasPassword && !password) return setNotice({ tone: 'error', text: 'Enter your password.' });
    setBusy(true);
    try {
      const { sentTo } = await requestDeletion(word.trim(), hasPassword ? password : undefined);
      setWord('');
      setPassword('');
      await security.refetch();
      setNotice({ tone: 'info', text: `We emailed a link to ${sentTo}. Open it within 1 hour to delete your account. Nothing is deleted until you do.` });
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await cancelDeletion();
      await security.refetch();
      setNotice({ tone: 'success', text: 'Deleting your account was cancelled. The link no longer works.' });
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  /** After the link was opened: the account is gone, so its data leaves this device too. */
  async function finished() {
    setBusy(true);
    try {
      const session = await authClient.getSession();
      if (session.data?.user) {
        setNotice({ tone: 'info', text: "Your account is still here. Open the link in the email to delete it." });
        return;
      }
      await signOut({ force: true });
      router.replace('/');
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle title="Delete account" detail="This can't be undone. Everything goes straight away:" />
      {(security.data?.deletionSummary ?? []).map((line) => (
        <View key={line} className="flex-row items-start gap-2">
          <Icon name="close-circle-outline" size={18} color="#ec5a5a" />
          <Text className="flex-1 text-sm" style={{ color: colors.ink }}>
            {line}
          </Text>
        </View>
      ))}
      {/* PLACEHOLDER (Gate 4, billing): once plans can be bought, say here that deleting the account
          doesn't cancel a Google Play subscription, with a link to cancel it (backend/docs/billing-design.md). */}
      {pending ? (
        <>
          <Message tone="info">{`A link to delete your account is waiting in your email until ${shortDateTime(pending.expiresAt)}.`}</Message>
          <ActionButton label="I've deleted it in the email" tone="plain" onPress={() => void finished()} busy={busy} />
          <ActionButton label="Keep my account" onPress={() => void cancel()} busy={busy} />
        </>
      ) : (
        <>
          <Field label={`Type ${CONFIRM_WORD} to confirm`} value={word} onChangeText={setWord} autoComplete="off" placeholder={CONFIRM_WORD} />
          {hasPassword ? (
            <Field label="Your password" value={password} onChangeText={setPassword} secure autoComplete="current-password" />
          ) : (
            <Text className="text-sm" style={{ color: colors.muted }}>
              For your security, this only works within a day of signing in.
            </Text>
          )}
          <ActionButton label="Email me a link to delete my account" tone="danger" icon="trash-outline" onPress={() => void request()} busy={busy} />
        </>
      )}
      {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}
    </Card>
  );
}
