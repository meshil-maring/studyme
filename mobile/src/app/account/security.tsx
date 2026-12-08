import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { AccountScreen, ActionButton, Card, CardTitle, Field, InfoRow, longDate, Message, shortDateTime, SwitchRow } from '@/components/account/account-ui';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { Icon } from '@/components/ui';
import { confirm } from '@/lib/confirm';
import { useAccount } from '@/providers/account';
import {
  cancelEmailChange,
  changePassword,
  requestEmailChange,
  sendPasswordLink,
  signOutDevice,
  signOutOtherDevices,
  useAccountRefresh,
  useProfile,
  useSecurity,
  type DeviceSession,
  type Profile,
} from '@/services/account-api';

type Notice = { tone: 'error' | 'success' | 'info'; text: string } | null;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Please try again.');

const PROVIDER_NAMES: Record<string, string> = { google: 'Google', microsoft: 'Microsoft', facebook: 'Facebook' };

/** URL: /account/security — password, email, and the devices signed in to the account. */
export default function SecurityScreen() {
  const { user } = useAccount();
  const profile = useProfile(user?.id ?? null);
  const colors = useDashboardColors();
  return (
    <AccountScreen>
      {profile.isError ? (
        <Card>
          <Message tone="error">{messageOf(profile.error)}</Message>
          <ActionButton label="Try again" onPress={() => void profile.refetch()} />
        </Card>
      ) : !profile.data ? (
        <Text style={{ color: colors.muted }}>Loading…</Text>
      ) : (
        <>
          <PasswordCard profile={profile.data} />
          <EmailCard profile={profile.data} />
          <DevicesCard userId={profile.data.id} />
          <Card>
            <CardTitle title="Security notifications" detail="We always email you when your password or email changes, or your account is deleted." />
            <ActionButton label="Sign-in alerts" tone="plain" icon="notifications-outline" onPress={() => router.push('/account/privacy')} />
          </Card>
        </>
      )}
    </AccountScreen>
  );
}

// --- password -----------------------------------------------------------------------------------

function PasswordCard({ profile }: { profile: Profile }) {
  const colors = useDashboardColors();
  const refresh = useAccountRefresh(profile.id);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [signOutOthers, setSignOutOthers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const min = profile.limits.passwordMinLength;
  const providers = profile.signIn.providers.map((p) => PROVIDER_NAMES[p] ?? p).join(' and ');

  async function sendLink() {
    setBusy(true);
    setNotice(null);
    try {
      const { sentTo } = await sendPasswordLink();
      setNotice({ tone: 'success', text: `We emailed a link to ${sentTo}. It works once, for 1 hour.` });
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  if (!profile.signIn.password) {
    return (
      <Card>
        <CardTitle title="Password" detail={`You sign in with ${providers || 'another service'}. Add a password to sign in with your email too.`} />
        {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}
        <ActionButton label="Set a password" icon="key-outline" onPress={() => void sendLink()} busy={busy} />
      </Card>
    );
  }

  async function save() {
    setNotice(null);
    if (!current) return setNotice({ tone: 'error', text: 'Enter your current password.' });
    if ([...next].length < min) return setNotice({ tone: 'error', text: `Use at least ${min} characters for your new password.` });
    if (next !== again) return setNotice({ tone: 'error', text: "The new passwords don't match." });
    setBusy(true);
    try {
      const result = await changePassword({ currentPassword: current, newPassword: next, confirmPassword: again, signOutOtherDevices: signOutOthers });
      setCurrent('');
      setNext('');
      setAgain('');
      await refresh();
      setNotice({
        tone: 'success',
        text: `Your password is changed.${result.signedOutOthers > 0 ? ` ${result.signedOutOthers} other device(s) were signed out.` : ''}`,
      });
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle title="Change password" detail={`Last changed ${longDate(profile.signIn.lastPasswordChange)}`} />
      <Field label="Current password" value={current} onChangeText={setCurrent} secure autoComplete="current-password" />
      <Field
        label="New password"
        value={next}
        onChangeText={setNext}
        secure
        autoComplete="new-password"
        hint={`At least ${min} characters. A few words together make a strong password that's easy to remember.`}
      />
      <Field label="Type it again" value={again} onChangeText={setAgain} secure autoComplete="new-password" onSubmitEditing={() => void save()} />
      <SwitchRow label="Sign out other devices" hint="Keeps you signed in here." value={signOutOthers} onChange={setSignOutOthers} />
      {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}
      <ActionButton label="Change password" onPress={() => void save()} busy={busy} />
      <Pressable onPress={() => void sendLink()} accessibilityRole="button" className="items-center py-1">
        <Text className="text-sm font-semibold" style={{ color: colors.accent }}>
          Forgot your current password? Email me a reset link
        </Text>
      </Pressable>
    </Card>
  );
}

// --- email --------------------------------------------------------------------------------------------

function EmailCard({ profile }: { profile: Profile }) {
  const refresh = useAccountRefresh(profile.id);
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  async function send() {
    setNotice(null);
    const address = newEmail.trim();
    if (!/^\S+@\S+\.\S+$/.test(address)) return setNotice({ tone: 'error', text: 'Enter a valid email address.' });
    if (profile.signIn.password && !password) return setNotice({ tone: 'error', text: 'Enter your password to confirm.' });
    setBusy(true);
    try {
      const result = await requestEmailChange(address, profile.signIn.password ? password : undefined);
      setNewEmail('');
      setPassword('');
      await refresh();
      setNotice({
        tone: 'success',
        text: `Check ${result.newEmail} for a link to confirm it. It works for 1 hour. Your email stays ${profile.email} until then.`,
      });
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await cancelEmailChange();
      await refresh();
      setNotice({ tone: 'info', text: 'The email change was cancelled.' });
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle title="Email" detail="You sign in with it, and security notices go to it." />
      <InfoRow label="Current email" value={profile.email} />
      {profile.pendingEmail ? (
        <>
          <Message tone="info">{`Waiting for you to open the link we sent to ${profile.pendingEmail.email}. Didn't get it? Check spam, or ask again below.`}</Message>
          <ActionButton label="Cancel the change" tone="plain" onPress={() => void cancel()} busy={busy} />
        </>
      ) : null}
      <Field label="New email" value={newEmail} onChangeText={setNewEmail} keyboard="email-address" autoComplete="email" placeholder="you@example.com" />
      {profile.signIn.password ? (
        <Field label="Your password" hint="To confirm it's you." value={password} onChangeText={setPassword} secure autoComplete="current-password" onSubmitEditing={() => void send()} />
      ) : null}
      {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}
      <ActionButton label="Send confirmation link" icon="mail-outline" onPress={() => void send()} busy={busy} />
    </Card>
  );
}

// --- devices ------------------------------------------------------------------------------------------

function DevicesCard({ userId }: { userId: string }) {
  const colors = useDashboardColors();
  const security = useSecurity(userId);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const sessions = security.data?.sessions ?? [];
  const others = sessions.filter((s) => !s.current);

  async function run(key: string, ask: [string, string, string], action: () => Promise<{ signedOut: number }>) {
    if (!(await confirm(...ask))) return;
    setBusy(key);
    setNotice(null);
    try {
      const { signedOut } = await action();
      await security.refetch();
      setNotice({ tone: 'success', text: signedOut === 1 ? 'Signed out 1 device.' : `Signed out ${signedOut} devices.` });
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardTitle title="Signed-in devices" detail="If you don't recognise one, sign it out and change your password." />
      {security.isError ? <Message tone="error">{messageOf(security.error)}</Message> : null}
      {security.isPending ? (
        <Text style={{ color: colors.muted }}>Loading…</Text>
      ) : (
        sessions.map((s) => (
          <DeviceRow
            key={s.id}
            session={s}
            busy={busy === s.id}
            onSignOut={() =>
              void run(s.id, ['Sign out this device?', `${s.device} will need to sign in again.`, 'Sign out'], () => signOutDevice(s.id))
            }
          />
        ))
      )}
      {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}
      {others.length > 0 ? (
        <ActionButton
          label="Sign out all other devices"
          tone="danger"
          icon="log-out-outline"
          busy={busy === 'others'}
          onPress={() =>
            void run('others', ['Sign out other devices?', 'Every device except this one will need to sign in again.', 'Sign out'], signOutOtherDevices)
          }
        />
      ) : null}
    </Card>
  );
}

function DeviceRow({ session, busy, onSignOut }: { session: DeviceSession; busy: boolean; onSignOut: () => void }) {
  const colors = useDashboardColors();
  const phone = /app|iPhone|Android/i.test(session.device);
  return (
    <View className="flex-row items-center gap-3 rounded-2xl p-3" style={{ backgroundColor: colors.raised }}>
      <Icon name={phone ? 'phone-portrait-outline' : 'desktop-outline'} size={22} color={colors.accent} />
      <View className="flex-1">
        <Text className="text-base font-semibold" style={{ color: colors.ink }}>
          {session.device}
          {session.current ? ' · This device' : ''}
        </Text>
        <Text className="text-xs" style={{ color: colors.muted }}>
          {`Active ${shortDateTime(session.lastActiveAt)}${session.ipAddress ? ` · ${session.ipAddress}` : ''}`}
        </Text>
      </View>
      {session.current ? null : (
        <Pressable
          onPress={onSignOut}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Sign out ${session.device}`}
          className="rounded-xl px-3 py-2"
          style={{ borderWidth: 1, borderColor: colors.line }}
        >
          <Text className="text-sm font-semibold" style={{ color: '#ec5a5a' }}>
            {busy ? 'Signing out…' : 'Sign out'}
          </Text>
        </Pressable>
      )}
    </View>
  );
}
