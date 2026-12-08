import { Image } from 'expo-image';
import { Text, View } from 'react-native';

import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { scaled } from '@/components/ui';
import { initials } from '@/lib/avatar-crop';
import { useAccount } from '@/providers/account';
import { useProfile } from '@/services/account-api';

/** A round profile photo, or the default avatar (initials on the accent colour) when there is none. */
export function Avatar({ uri, name, email, size = 64 }: { uri?: string | null; name: string; email?: string; size?: number }) {
  const colors = useDashboardColors();
  const side = scaled(size);
  if (uri) {
    return (
      <Image
        source={{ uri }}
        accessibilityLabel={`${name || 'Your'} profile photo`}
        style={{ width: side, height: side, borderRadius: side / 2, backgroundColor: colors.raised }}
        contentFit="cover"
        transition={150}
      />
    );
  }
  return (
    <View
      accessible
      accessibilityLabel={`${name || 'Your'} profile photo: none yet`}
      className="items-center justify-center"
      style={{ width: side, height: side, borderRadius: side / 2, backgroundColor: colors.accent }}
    >
      <Text style={{ color: colors.onAccent, fontSize: side * 0.38, fontWeight: '800' }}>{initials(name, email)}</Text>
    </View>
  );
}

/** The signed-in student's own avatar, kept up to date with their profile. */
export function MyAvatar({ size = 64, large }: { size?: number; large?: boolean }) {
  const { user } = useAccount();
  const profile = useProfile(user?.id ?? null);
  if (!user) return null;
  const avatar = profile.data?.avatar;
  return <Avatar uri={large ? avatar?.url : avatar?.thumbUrl} name={profile.data?.name ?? user.name} email={user.email} size={size} />;
}
