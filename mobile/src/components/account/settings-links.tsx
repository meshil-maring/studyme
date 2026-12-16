import type { Profile } from '@/services/account-api';

import { securityDetail } from './account-home';
import { Card, LinkRow } from './account-ui';

/**
 * The Account settings sections: Profile, Security, Privacy & notifications, Account management.
 * With the profile, each row says where things stand (photo, password, alerts). A user the main account
 * added to its plan (`added`) has only a profile: its email, password, devices and deletion are the main
 * account's.
 */
export function AccountSettingsLinks({ profile, added = false }: { profile?: Profile; added?: boolean }) {
  const photo = !profile ? 'Name and profile photo' : profile.avatarReview ? 'New photo waiting for review' : profile.avatar ? 'Name and profile photo' : 'Add a profile photo';
  const alerts = !profile ? 'Who sees what, and security alerts' : `Sign-in alerts ${profile.privacy.signInAlerts ? 'on' : 'off'}`;
  if (added) {
    return (
      <Card className="gap-0 py-2">
        <LinkRow first icon="person-circle-outline" title="Profile" detail={photo} href="/account/profile" />
      </Card>
    );
  }
  return (
    <Card className="gap-0 py-2">
      <LinkRow first icon="person-circle-outline" title="Profile" detail={photo} href="/account/profile" />
      <LinkRow
        icon="shield-checkmark-outline"
        title="Security"
        detail={securityDetail(profile)}
        badge={profile?.pendingEmail ? 'Email pending' : undefined}
        href="/account/security"
      />
      <LinkRow icon="notifications-outline" title="Privacy & notifications" detail={alerts} href="/account/privacy" />
      <LinkRow icon="settings-outline" title="Account management" detail="Sign out, or delete your account" href="/account/manage" />
      {/* PLACEHOLDER (Gate 4, legal): rows for the terms and the privacy policy, once they are written
          and published (backend/docs/legal). */}
    </Card>
  );
}
