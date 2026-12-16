import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { AccountScreen, ActionButton, Card, CardTitle, Field, Message } from '@/components/account/account-ui';
import { Avatar } from '@/components/account/avatar';
import { peopleText, userLabel } from '@/components/account/plan-users';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { Icon } from '@/components/ui';
import { useSwitchUser } from '@/hooks/use-switch-user';
import { confirm } from '@/lib/confirm';
import { useAccount } from '@/providers/account';
import { addPlanUser, memberKeys, removePlanUser, renamePlanUser, usePlanUsers, type PlanUser, type PlanUsers } from '@/services/members-api';

type Notice = { tone: 'error' | 'success' | 'info'; text: string } | null;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Please try again.');
/**
 * Who is on the plan against how many people it is for. More can be on it than that once the plan got smaller
 * (or ended): they stay, and only adding needs room.
 */
function onPlanText({ users, plan }: PlanUsers): string {
  if (users.length > plan.maxUsers) {
    return `${peopleText(users.length)}, the main account included. ${plan.name} is for ${peopleText(plan.maxUsers)}: everyone here stays, and nobody new can be added.`;
  }
  return `${users.length} of ${peopleText(plan.maxUsers)}, the main account included.`;
}

/** As the server's display names (backend src/account/profile.ts NAME_MAX). */
const NAME_MAX = 50;

/**
 * URL: /account/users — everyone on the plan (Pro, Pro Max: services/members-api.ts). Anyone on it switches to
 * anyone else from here; the main account also adds, renames and removes users.
 */
export default function UsersScreen() {
  const colors = useDashboardColors();
  const { user } = useAccount();
  const userId = user?.id ?? null;
  const members = usePlanUsers(userId);
  const client = useQueryClient();
  const { switchingTo, switchUser } = useSwitchUser();
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);

  const keep = (data: PlanUsers) => client.setQueryData(memberKeys.list(userId), data);

  async function run(key: string, work: () => Promise<string | null>) {
    setBusy(key);
    setNotice(null);
    try {
      const done = await work();
      if (done) setNotice({ tone: 'success', text: done });
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setBusy(null);
    }
  }

  const add = () =>
    run('add', async () => {
      const added = name.trim();
      keep(await addPlanUser(added));
      setName('');
      return `${added} was added. Tap them to switch to them on this device.`;
    });

  const rename = () =>
    run('rename', async () => {
      if (!renaming) return null;
      keep(await renamePlanUser(renaming.id, renaming.name.trim()));
      setRenaming(null);
      return null;
    });

  async function remove(target: PlanUser) {
    const ok = await confirm(
      `Remove ${target.name}?`,
      `${target.name}'s notes, decks, files and study history are deleted for good, and any device they're using is signed out. This can't be undone.`,
      'Remove',
    );
    if (!ok) return;
    await run(target.id, async () => {
      keep(await removePlanUser(target.id));
      return `${target.name} was removed.`;
    });
  }

  if (members.isPending && userId) {
    return (
      <AccountScreen>
        <ActivityIndicator className="mt-16" color={colors.accent} accessibilityLabel="Loading" />
      </AccountScreen>
    );
  }
  const data = members.data;
  if (!data) {
    return (
      <AccountScreen>
        {members.error ? <Message tone="error">{messageOf(members.error)}</Message> : null}
      </AccountScreen>
    );
  }
  const main = data.users.find((u) => u.main);

  return (
    <AccountScreen>
      <Card>
        <CardTitle
          title={`On ${data.plan.name}`}
          detail={`${onPlanText(data)} Tap someone to switch to them on this device.`}
        />
        {data.users.map((member, index) =>
          renaming?.id === member.id ? (
            <View key={member.id} className="gap-3 pt-3" style={{ borderTopWidth: index === 0 ? 0 : 1, borderTopColor: colors.line }}>
              <Field
                label={`New name for ${member.name}`}
                value={renaming.name}
                onChangeText={(text) => setRenaming({ id: member.id, name: text })}
                autoComplete="name"
                maxLength={NAME_MAX}
                onSubmitEditing={() => void rename()}
              />
              <View className="flex-row gap-2">
                <View className="flex-1">
                  <ActionButton label="Cancel" tone="plain" onPress={() => setRenaming(null)} disabled={busy === 'rename'} />
                </View>
                <View className="flex-1">
                  <ActionButton label="Save" onPress={() => void rename()} busy={busy === 'rename'} disabled={renaming.name.trim().length === 0} />
                </View>
              </View>
            </View>
          ) : (
            <UserRow
              key={member.id}
              user={member}
              first={index === 0}
              manage={data.manage && !member.main}
              switching={switchingTo === member.id}
              busy={busy === member.id}
              disabled={switchingTo !== null || busy !== null}
              onSwitch={() => void switchUser(member)}
              onRename={() => setRenaming({ id: member.id, name: member.name })}
              onRemove={() => void remove(member)}
            />
          ),
        )}
      </Card>

      {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}

      {data.manage ? (
        <Card>
          <CardTitle title="Add a user" detail="They get their own notes, decks and study history, and no email or password: they use the app by switching to them here." />
          {data.canAdd ? (
            <>
              <Field label="Name" value={name} onChangeText={setName} autoComplete="off" maxLength={NAME_MAX} placeholder="Their first name" onSubmitEditing={() => void add()} />
              <ActionButton label="Add user" icon="person-add-outline" onPress={() => void add()} busy={busy === 'add'} disabled={name.trim().length === 0 || busy !== null} />
            </>
          ) : data.addProblem ? (
            <Message tone="info">{data.addProblem}</Message>
          ) : null}
        </Card>
      ) : (
        <Card>
          <Text className="text-sm" style={{ color: colors.muted }}>
            {`Only ${main?.name ?? 'the main account'} can add, rename or remove users. Switch to them to do it.`}
          </Text>
        </Card>
      )}

      <Card>
        <CardTitle title="How it works" />
        {[
          "Everyone has their own notes, decks, quizzes and study history. Nobody sees anyone else's.",
          "The plan's AI credits and file storage are shared by everyone on it.",
          "Only one person's notes are on this device at a time: switching saves yours to your account and downloads theirs.",
          'Signing out signs everyone out of this device. The main account signs in again to use it.',
        ].map((line) => (
          <View key={line} className="flex-row items-start gap-2">
            <Icon name="checkmark-circle-outline" size={18} color={colors.accent} />
            <Text className="flex-1 text-sm" style={{ color: colors.ink }}>
              {line}
            </Text>
          </View>
        ))}
      </Card>
    </AccountScreen>
  );
}

function UserRow({
  user,
  first,
  manage,
  switching,
  busy,
  disabled,
  onSwitch,
  onRename,
  onRemove,
}: {
  user: PlanUser;
  first: boolean;
  /** Whether the one using the app may rename and remove this user. */
  manage: boolean;
  switching: boolean;
  busy: boolean;
  disabled: boolean;
  onSwitch: () => void;
  onRename: () => void;
  onRemove: () => void;
}) {
  const colors = useDashboardColors();
  const label = userLabel(user);
  return (
    <View className="flex-row items-center gap-3 py-2" style={first ? undefined : { borderTopWidth: 1, borderTopColor: colors.line }}>
      <Pressable
        onPress={onSwitch}
        disabled={user.you || disabled}
        accessibilityRole="button"
        accessibilityLabel={user.you ? `${user.name}, using the app now` : `Switch to ${user.name}`}
        accessibilityState={{ disabled: user.you || disabled, busy: switching }}
        className="flex-1 flex-row items-center gap-3 active:opacity-70"
      >
        <Avatar uri={user.avatarUrl} name={user.name} size={44} />
        <View className="flex-1">
          <Text className="text-base font-semibold" style={{ color: colors.ink }} numberOfLines={1}>
            {user.name}
          </Text>
          {label ? (
            <Text className="text-sm" style={{ color: user.you ? colors.accent : colors.muted }}>
              {label}
            </Text>
          ) : null}
        </View>
        {switching ? <ActivityIndicator color={colors.accent} /> : user.you ? null : <Icon name="swap-horizontal-outline" size={20} color={colors.muted} />}
      </Pressable>
      {manage ? (
        busy ? (
          <ActivityIndicator color={colors.accent} />
        ) : (
          <View className="flex-row">
            <Pressable onPress={onRename} disabled={disabled} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Rename ${user.name}`} className="h-10 w-10 items-center justify-center rounded-full active:opacity-70">
              <Icon name="create-outline" size={20} color={colors.muted} />
            </Pressable>
            <Pressable onPress={onRemove} disabled={disabled} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Remove ${user.name}`} className="h-10 w-10 items-center justify-center rounded-full active:opacity-70">
              <Icon name="trash-outline" size={20} color="#ec5a5a" />
            </Pressable>
          </View>
        )
      ) : null}
    </View>
  );
}
