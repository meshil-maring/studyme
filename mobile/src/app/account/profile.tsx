import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { AccountScreen, ActionButton, Card, CardTitle, Field, InfoRow, longDate, Message } from '@/components/account/account-ui';
import { Avatar } from '@/components/account/avatar';
import { PhotoCropper, type PickedPhoto } from '@/components/account/photo-cropper';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { nameProblem, photoProblem, photoType } from '@/lib/avatar-crop';
import { confirm } from '@/lib/confirm';
import { useAccount } from '@/providers/account';
import {
  AccountApiError,
  removeAvatar,
  updateName,
  uploadAvatar,
  useAccountRefresh,
  useProfile,
  type CropFractions,
  type Profile,
} from '@/services/account-api';

type Notice = { tone: 'error' | 'success' | 'info'; text: string } | null;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Please try again.');

/** URL: /account/profile — display name and profile photo. */
export default function ProfileScreen() {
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
        <Text style={{ color: colors.muted }}>Loading your profile…</Text>
      ) : (
        <>
          <PhotoCard profile={profile.data} />
          <NameCard profile={profile.data} />
          <Card>
            <CardTitle title="Account" />
            {/* A user a main account added has no email of its own (services/members-api.ts). */}
            {profile.data.addedBy ? (
              <InfoRow label="On the plan of" value={profile.data.addedBy.name} />
            ) : (
              <InfoRow label="Email" value={profile.data.email} />
            )}
            <InfoRow label="Member since" value={longDate(profile.data.createdAt)} />
            {profile.data.addedBy ? null : (
              <ActionButton label="Change email" tone="plain" icon="mail-outline" onPress={() => router.push('/account/security')} />
            )}
          </Card>
        </>
      )}
    </AccountScreen>
  );
}

// --- photo ---------------------------------------------------------------------------------------

function PhotoCard({ profile }: { profile: Profile }) {
  const colors = useDashboardColors();
  const refresh = useAccountRefresh(profile.id);
  const [picked, setPicked] = useState<PickedPhoto | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [removing, setRemoving] = useState(false);

  async function pick() {
    setNotice(null);
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: false,
      quality: 1,
      // HEIC photos on iPhones come as JPEG.
      preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    const type = photoType(asset.mimeType, asset.fileName);
    const problem = photoProblem({ width: asset.width, height: asset.height, fileSize: asset.fileSize, type }, profile.limits);
    if (problem) return setNotice({ tone: 'error', text: problem });
    setPicked({ uri: asset.uri, width: asset.width, height: asset.height, mimeType: type! });
  }

  async function upload(crop: CropFractions) {
    if (!picked) return;
    setProgress(0);
    setNotice(null);
    try {
      const result = await uploadAvatar(picked, crop, setProgress);
      await refresh(result.profile);
      setPicked(null);
      if (result.status === 'approved') setNotice({ tone: 'success', text: 'Your new profile photo is saved.' });
      else if (result.status === 'review') setNotice({ tone: 'info', text: result.message });
      else setNotice({ tone: 'error', text: `${result.message} Please choose another image.` });
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setProgress(null);
    }
  }

  async function remove() {
    const ok = await confirm('Remove your profile photo?', 'Your initials will show instead.', 'Remove');
    if (!ok) return;
    setRemoving(true);
    try {
      await refresh(await removeAvatar());
      setNotice({ tone: 'success', text: 'Your profile photo was removed.' });
    } catch (error) {
      setNotice({ tone: 'error', text: messageOf(error) });
    } finally {
      setRemoving(false);
    }
  }

  if (picked) {
    return (
      <Card>
        <CardTitle title="Crop your photo" detail="Only the part inside the circle is kept." />
        <PhotoCropper photo={picked} onDone={(crop) => void upload(crop)} onCancel={() => setPicked(null)} busy={progress !== null} />
        {progress !== null ? (
          <View className="gap-1.5" accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}>
            <View className="h-2 overflow-hidden rounded-full" style={{ backgroundColor: colors.track }}>
              <View className="h-2 rounded-full" style={{ width: `${Math.round(progress * 100)}%`, backgroundColor: colors.accent }} />
            </View>
            <Text className="text-xs" style={{ color: colors.muted }}>
              {progress < 1 ? `Uploading… ${Math.round(progress * 100)}%` : 'Checking your photo…'}
            </Text>
          </View>
        ) : null}
        {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}
      </Card>
    );
  }

  return (
    <Card>
      <View className="items-center gap-3">
        <Avatar uri={profile.avatar?.url} name={profile.name} email={profile.email} size={112} />
        <Text className="text-xl font-extrabold" style={{ color: colors.ink }} numberOfLines={1}>
          {profile.name}
        </Text>
      </View>
      {profile.avatarReview ? (
        <Message tone="info">
          Your new photo is waiting for a review before anyone can see it. Until then, your current one is shown.
        </Message>
      ) : null}
      {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}
      <ActionButton label={profile.avatar ? 'Change photo' : 'Add a photo'} icon="image-outline" onPress={() => void pick()} />
      {profile.avatar || profile.avatarReview ? (
        <ActionButton label="Remove photo" tone="plain" icon="trash-outline" onPress={() => void remove()} busy={removing} />
      ) : null}
      <Text className="text-xs" style={{ color: colors.muted }}>
        {`JPG, PNG or WebP, up to ${Math.round(profile.limits.avatarMaxBytes / (1024 * 1024))} MB. Every photo is checked before it's shown; photos with sexual content, graphic violence or hate symbols aren't allowed.`}
      </Text>
    </Card>
  );
}

// --- name --------------------------------------------------------------------------------------------

function NameCard({ profile }: { profile: Profile }) {
  const colors = useDashboardColors();
  const refresh = useAccountRefresh(profile.id);
  /** What the student typed; null = the saved name. */
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? profile.name;
  const setName = setDraft;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const preview = name.replace(/\s+/g, ' ').trim();
  const changed = preview !== profile.name;

  async function save() {
    const problem = nameProblem(name, profile.limits.nameMax);
    if (problem) return setNotice({ tone: 'error', text: problem });
    setBusy(true);
    setNotice(null);
    try {
      const updated = await updateName(preview);
      await refresh(updated);
      setDraft(null);
      setNotice({ tone: 'success', text: 'Your name is saved.' });
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof AccountApiError ? error.message : messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle title="Display name" detail="How you're greeted in StudyMeAI, and what connected AI apps call you." />
      <Field label="Display name" value={name} onChangeText={setName} autoComplete="name" maxLength={profile.limits.nameMax + 20} onSubmitEditing={() => void save()} />
      {changed && preview ? (
        <Text className="text-sm" style={{ color: colors.muted }}>
          {'Preview: '}
          <Text className="font-bold" style={{ color: colors.ink }}>
            {preview}
          </Text>
        </Text>
      ) : null}
      {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}
      <View className="flex-row gap-3">
        <View className="flex-1">
          <ActionButton
            label="Cancel"
            tone="plain"
            onPress={() => {
              setDraft(null);
              setNotice(null);
            }}
            disabled={!changed || busy}
          />
        </View>
        <View className="flex-1">
          <ActionButton label="Save" onPress={() => void save()} disabled={!changed} busy={busy} />
        </View>
      </View>
    </Card>
  );
}
