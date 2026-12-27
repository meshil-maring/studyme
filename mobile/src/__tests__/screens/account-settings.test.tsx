import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import type { ReactNode } from 'react';

import ManageAccountScreen from '@/app/account/manage';
import PrivacyScreen from '@/app/account/privacy';
import ProfileScreen from '@/app/account/profile';
import SecurityScreen from '@/app/account/security';
import { confirm } from '@/lib/confirm';
import { AccountContext, type AccountContextValue } from '@/providers/account-context';
import { uploadAvatar, type Profile } from '@/services/account-api';
import { authClient } from '@/services/auth-client';
import { mockRouter } from '@/test-utils/mock-router';
import { TestQueryProvider } from '@/test-utils/query';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(),
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' },
}));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(async () => true) }));
jest.mock('@/services/auth-client', () => ({
  authClient: { $store: { notify: jest.fn() }, getSession: jest.fn(async () => ({ data: null })) },
  authFetchOptions: async () => ({ credentials: 'omit', headers: { Cookie: 'session=abc' } }),
}));
// The upload goes through XMLHttpRequest (for progress); everything else through the fake server below.
jest.mock('@/services/account-api', () => ({ ...jest.requireActual('@/services/account-api'), uploadAvatar: jest.fn() }));

// --- a fake /api/account -----------------------------------------------------------------------

let profile: Profile;
let requests: { method: string; path: string; body: Record<string, unknown> | null }[];
/** Answers to give instead, by "METHOD /path". */
let replies: Record<string, { status: number; body: unknown }>;

const baseProfile = (): Profile => ({
  id: 'u1',
  name: 'Asha Mehta',
  email: 'asha@example.com',
  emailVerified: false,
  createdAt: '2026-01-15T10:00:00.000Z',
  profileUpdatedAt: null,
  avatar: null,
  avatarReview: null,
  pendingEmail: null,
  signIn: { password: true, providers: [], lastPasswordChange: '2026-01-15T10:00:00.000Z' },
  privacy: { signInAlerts: false },
  limits: { avatarMaxBytes: 10 * 1024 * 1024, avatarMinSide: 128, passwordMinLength: 12, passwordMaxLength: 128, nameMax: 50 },
});

const sessions = [
  { id: 's1', device: 'Chrome on Windows', ipAddress: '203.0.113.5', signedInAt: '2026-12-01T10:00:00Z', lastActiveAt: '2026-12-08T10:00:00Z', expiresAt: '2026-12-15T10:00:00Z', current: true },
  { id: 's2', device: 'StudyMeAI app on Android', ipAddress: null, signedInAt: '2026-11-01T10:00:00Z', lastActiveAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', current: false },
];
let pendingDeletion: { expiresAt: string } | null;

function answer(method: string, path: string, body: Record<string, unknown> | null): { status: number; body: unknown } {
  const key = `${method} ${path}`;
  if (replies[key]) return replies[key];
  switch (key) {
    case 'GET /profile':
      return { status: 200, body: profile };
    case 'PATCH /profile':
      profile = { ...profile, name: String(body?.name) };
      return { status: 200, body: profile };
    case 'PATCH /privacy':
      profile = { ...profile, privacy: { signInAlerts: Boolean(body?.signInAlerts) } };
      return { status: 200, body: profile };
    case 'DELETE /avatar':
      profile = { ...profile, avatar: null };
      return { status: 200, body: profile };
    case 'POST /email/change':
      profile = { ...profile, pendingEmail: { email: String(body?.newEmail), expiresAt: '2026-12-08T12:00:00Z' } };
      return { status: 200, body: { newEmail: body?.newEmail, expiresAt: '2026-12-08T12:00:00Z' } };
    case 'POST /email/cancel':
      profile = { ...profile, pendingEmail: null };
      return { status: 200, body: { cancelled: true } };
    case 'POST /password/change':
      return { status: 200, body: { changed: true, signedOutOthers: 1 } };
    case 'POST /password/reset':
      return { status: 200, body: { sentTo: profile.email } };
    case 'GET /security':
      return { status: 200, body: { signIn: profile.signIn, sessions, pendingDeletion, deletionSummary: ['Your notes', 'Your flashcards'] } };
    case 'DELETE /sessions/s2':
      return { status: 200, body: { signedOut: 1 } };
    case 'POST /sessions/revoke-others':
      return { status: 200, body: { signedOut: 1 } };
    case 'POST /delete/request':
      pendingDeletion = { expiresAt: '2026-12-08T12:00:00Z' };
      return { status: 200, body: { sentTo: 'a•••@example.com', expiresAt: '2026-12-08T12:00:00Z' } };
    case 'POST /delete/cancel':
      pendingDeletion = null;
      return { status: 200, body: { cancelled: true } };
    default:
      return { status: 404, body: { error: `No fake for ${key}` } };
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  profile = baseProfile();
  requests = [];
  replies = {};
  pendingDeletion = null;
  global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    // React Native's URL can't give the pathname, so read it from the string.
    const path = url.replace(/^https?:\/\/[^/]+\/api\/account/, '').replace(/\?.*$/, '');
    const method = init.method ?? 'GET';
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    requests.push({ method, path, body });
    const reply = answer(method, path, body);
    return { ok: reply.status < 300, status: reply.status, json: async () => reply.body } as Response;
  }) as unknown as typeof fetch;
});

const signOut = jest.fn(async () => null);
function renderScreen(node: ReactNode, user: AccountContextValue['user'] = { id: 'u1', name: 'Asha Mehta', email: 'asha@example.com' }) {
  const account: AccountContextValue = {
    user,
    isPending: false,
    syncStatus: 'idle',
    syncError: null,
    lastSyncedAt: null,
    syncNow: async () => undefined,
    reloadScreens: () => {},
    signOut,
    switchUser: jest.fn(async () => null),
  };
  return render(
    <TestQueryProvider>
      <AccountContext.Provider value={account}>{node}</AccountContext.Provider>
    </TestQueryProvider>,
  );
}

const sent = (method: string, path: string) => requests.filter((r) => r.method === method && r.path === path);

// --- profile ------------------------------------------------------------------------------------

describe('Profile', () => {
  it('asks guests to sign in', async () => {
    await renderScreen(<ProfileScreen />, null);
    expect(screen.getByText('Sign in to manage your account')).toBeOnTheScreen();
  });

  it('shows the profile with the default avatar', async () => {
    await renderScreen(<ProfileScreen />);
    expect(await screen.findByLabelText('Asha Mehta profile photo: none yet')).toBeOnTheScreen();
    expect(screen.getByText('AM')).toBeOnTheScreen();
    expect(screen.getByText('asha@example.com')).toBeOnTheScreen();
    expect(screen.getByText('Add a photo')).toBeOnTheScreen();
  });

  it('shows a user a main account added whose plan they are on, and no email of their own', async () => {
    profile = { ...baseProfile(), id: 'alex', name: 'Alex', email: 'alex@users.studymeai.invalid', addedBy: { id: 'u1', name: 'Asha Mehta' } };
    await renderScreen(<ProfileScreen />, { id: 'alex', name: 'Alex', email: 'alex@users.studymeai.invalid' });
    expect(await screen.findByText('On the plan of')).toBeOnTheScreen();
    expect(screen.getByText('Asha Mehta')).toBeOnTheScreen();
    expect(screen.queryByText(/users\.studymeai\.invalid/)).toBeNull();
    expect(screen.queryByText('Change email')).toBeNull();
  });

  it('previews, saves and cancels a new display name', async () => {
    await renderScreen(<ProfileScreen />);
    const field = await screen.findByLabelText('Display name');
    await fireEvent.changeText(field, '  Asha   M. ');
    expect(screen.getByText('Asha M.')).toBeOnTheScreen(); // the preview

    await fireEvent.press(screen.getByText('Cancel'));
    expect(screen.getByLabelText('Display name').props.value).toBe('Asha Mehta');

    await fireEvent.changeText(screen.getByLabelText('Display name'), 'Asha M.');
    await fireEvent.press(screen.getByText('Save'));
    expect(await screen.findByText('Your name is saved.')).toBeOnTheScreen();
    expect(sent('PATCH', '/profile')[0].body).toEqual({ name: 'Asha M.' });
    expect(authClient.$store.notify).toHaveBeenCalledWith('$sessionSignal');
  });

  it('checks the name before sending it, and shows what the server refuses', async () => {
    await renderScreen(<ProfileScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Display name'), 'A');
    await fireEvent.press(screen.getByText('Save'));
    expect(screen.getByText('Use at least 2 characters.')).toBeOnTheScreen();
    expect(sent('PATCH', '/profile')).toHaveLength(0);

    replies['PATCH /profile'] = { status: 400, body: { error: "This name looks like it's from StudyMeAI or its team. Please choose another.", code: 'reserved_name' } };
    await fireEvent.changeText(screen.getByLabelText('Display name'), 'StudyMe Support');
    await fireEvent.press(screen.getByText('Save'));
    expect(await screen.findByText(/looks like it's from StudyMeAI/)).toBeOnTheScreen();
  });

  it('crops and uploads a new photo, showing the outcome', async () => {
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///me.jpg', width: 1200, height: 800, mimeType: 'image/jpeg', fileSize: 200_000, fileName: 'me.jpg' }],
    } as never);
    jest.mocked(uploadAvatar).mockImplementation(async (_photo, _crop, onProgress) => {
      onProgress?.(0.5);
      return { status: 'approved', profile: { ...profile, avatar: { url: 'https://files/a.webp', thumbUrl: 'https://files/a-sm.webp', updatedAt: null } } };
    });
    await renderScreen(<ProfileScreen />);
    await fireEvent.press(await screen.findByText('Add a photo'));
    expect(await screen.findByText('Crop your photo')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Zoom in'));
    expect(screen.getByText('125%')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Use photo'));

    await waitFor(() => expect(uploadAvatar).toHaveBeenCalled());
    const [photo, crop] = jest.mocked(uploadAvatar).mock.calls[0];
    expect(photo).toEqual({ uri: 'file:///me.jpg', width: 1200, height: 800, mimeType: 'image/jpeg' });
    expect(crop.size).toBeCloseTo(0.8);
    expect(crop.x).toBeCloseTo(280 / 1200); // a 640 px square around the middle (600, 400)
    expect(crop.y).toBeCloseTo(0.1);
    expect(await screen.findByText('Your new profile photo is saved.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Asha Mehta profile photo')).toBeOnTheScreen();
  });

  it('explains a rejected photo, and one waiting for review', async () => {
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///x.png', width: 600, height: 600, mimeType: 'image/png' }],
    } as never);
    jest.mocked(uploadAvatar).mockResolvedValueOnce({
      status: 'rejected',
      reason: 'violence_graphic',
      message: 'This image contains graphic violence and cannot be used as a profile photo.',
      profile,
    });
    await renderScreen(<ProfileScreen />);
    await fireEvent.press(await screen.findByText('Add a photo'));
    await fireEvent.press(await screen.findByText('Use photo'));
    expect(await screen.findByText(/graphic violence and cannot be used as a profile photo\. Please choose another image\./)).toBeOnTheScreen();

    jest.mocked(uploadAvatar).mockResolvedValueOnce({
      status: 'review',
      message: "We couldn't verify this image automatically, so it's waiting for a review before anyone can see it.",
      profile: { ...profile, avatarReview: { submittedAt: '2026-12-08T10:00:00Z' } },
    });
    await fireEvent.press(screen.getByText('Add a photo'));
    await fireEvent.press(await screen.findByText('Use photo'));
    expect(await screen.findByText(/couldn't verify this image automatically/)).toBeOnTheScreen();
    expect(screen.getByText(/waiting for a review before anyone can see it\. Until then/)).toBeOnTheScreen();
  });

  it('refuses unsupported or tiny photos before uploading', async () => {
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///x.gif', width: 600, height: 600, mimeType: 'image/gif', fileName: 'x.gif' }],
    } as never);
    await renderScreen(<ProfileScreen />);
    await fireEvent.press(await screen.findByText('Add a photo'));
    expect(await screen.findByText('Choose a JPG, PNG or WebP photo.')).toBeOnTheScreen();

    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///x.jpg', width: 90, height: 90, mimeType: 'image/jpeg' }],
    } as never);
    await fireEvent.press(screen.getByText('Add a photo'));
    expect(await screen.findByText(/at least 128 × 128/)).toBeOnTheScreen();
    expect(uploadAvatar).not.toHaveBeenCalled();
  });

  it('removes the photo after asking', async () => {
    profile.avatar = { url: 'https://files/a.webp', thumbUrl: 'https://files/a-sm.webp', updatedAt: null };
    await renderScreen(<ProfileScreen />);
    await fireEvent.press(await screen.findByText('Remove photo'));
    expect(confirm).toHaveBeenCalled();
    expect(await screen.findByText('Your profile photo was removed.')).toBeOnTheScreen();
    expect(sent('DELETE', '/avatar')).toHaveLength(1);
    expect(screen.getByText('Add a photo')).toBeOnTheScreen();
  });
});

// --- security --------------------------------------------------------------------------------------

describe('Security', () => {
  it('checks a new password, then changes it and signs out other devices', async () => {
    await renderScreen(<SecurityScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Current password'), 'old-password-1');
    await fireEvent.changeText(screen.getByLabelText('New password'), 'too short');
    await fireEvent.press(screen.getAllByText('Change password')[1]);
    expect(screen.getByText('Use at least 12 characters for your new password.')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText('New password'), 'a long new passphrase');
    await fireEvent.changeText(screen.getByLabelText('Type it again'), 'a long new passphrasE');
    await fireEvent.press(screen.getAllByText('Change password')[1]);
    expect(screen.getByText("The new passwords don't match.")).toBeOnTheScreen();
    expect(sent('POST', '/password/change')).toHaveLength(0);

    await fireEvent.changeText(screen.getByLabelText('Type it again'), 'a long new passphrase');
    await fireEvent.press(screen.getAllByText('Change password')[1]);
    expect(await screen.findByText('Your password is changed. 1 other device(s) were signed out.')).toBeOnTheScreen();
    expect(sent('POST', '/password/change')[0].body).toEqual({
      currentPassword: 'old-password-1',
      newPassword: 'a long new passphrase',
      confirmPassword: 'a long new passphrase',
      signOutOtherDevices: true,
    });
  });

  it("shows the server's answer to a wrong current password", async () => {
    replies['POST /password/change'] = { status: 403, body: { error: 'Your current password is not right.', code: 'wrong_password' } };
    await renderScreen(<SecurityScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Current password'), 'nope-nope-nope');
    await fireEvent.changeText(screen.getByLabelText('New password'), 'a long new passphrase');
    await fireEvent.changeText(screen.getByLabelText('Type it again'), 'a long new passphrase');
    await fireEvent.press(screen.getAllByText('Change password')[1]);
    expect(await screen.findByText('Your current password is not right.')).toBeOnTheScreen();
  });

  it('offers to set a password to accounts that sign in with Google', async () => {
    profile.signIn = { password: false, providers: ['google'], lastPasswordChange: null };
    await renderScreen(<SecurityScreen />);
    expect(await screen.findByText(/You sign in with Google/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Set a password'));
    expect(await screen.findByText(/We emailed a link to asha@example.com/)).toBeOnTheScreen();
    expect(screen.queryByLabelText('Current password')).toBeNull();
    expect(screen.queryByLabelText('Your password')).toBeNull(); // the email form needs no password either
  });

  it('asks for a new email with the password, then shows it waiting until cancelled', async () => {
    await renderScreen(<SecurityScreen />);
    await screen.findByText('Send confirmation link');
    await fireEvent.changeText(screen.getByLabelText('New email'), 'asha.new@example.com');
    await fireEvent.press(screen.getByText('Send confirmation link'));
    expect(screen.getByText('Enter your password to confirm.')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText('Your password'), 'correct-horse-battery');
    await fireEvent.press(screen.getByText('Send confirmation link'));
    expect(await screen.findByText(/Check asha.new@example.com for a link to confirm it/)).toBeOnTheScreen();
    expect(sent('POST', '/email/change')[0].body).toEqual({ newEmail: 'asha.new@example.com', password: 'correct-horse-battery' });
    expect(await screen.findByText(/Waiting for you to open the link we sent to asha.new@example.com/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Cancel the change'));
    expect(await screen.findByText('The email change was cancelled.')).toBeOnTheScreen();
  });

  it('lists devices and signs out another one', async () => {
    await renderScreen(<SecurityScreen />);
    expect(await screen.findByText('Chrome on Windows · This device')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Sign out Chrome on Windows')).toBeNull(); // not this one
    await fireEvent.press(screen.getByLabelText('Sign out StudyMeAI app on Android'));
    expect(await screen.findByText('Signed out 1 device.')).toBeOnTheScreen();
    expect(sent('DELETE', '/sessions/s2')).toHaveLength(1);

    await fireEvent.press(screen.getByText('Sign out all other devices'));
    await waitFor(() => expect(sent('POST', '/sessions/revoke-others')).toHaveLength(1));
  });
});

// --- privacy ------------------------------------------------------------------------------------------

describe('Privacy & notifications', () => {
  it('explains who sees what and turns sign-in alerts on', async () => {
    await renderScreen(<PrivacyScreen />);
    expect(screen.getByText(/no public profiles/)).toBeOnTheScreen();
    const toggle = await screen.findByLabelText('Sign-in alerts');
    await waitFor(() => expect(toggle.props.disabled).toBeFalsy());
    await fireEvent(toggle, 'valueChange', true);
    await waitFor(() => expect(sent('PATCH', '/privacy')[0]?.body).toEqual({ signInAlerts: true }));
    await waitFor(() => expect(screen.getByLabelText('Sign-in alerts').props.value).toBe(true));
  });
});

// --- account management --------------------------------------------------------------------------------

describe('Account management', () => {
  it('needs DELETE and the password before emailing a deletion link, and can keep the account', async () => {
    await renderScreen(<ManageAccountScreen />);
    expect(await screen.findByText('Your notes')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Email me a link to delete my account'));
    expect(screen.getByText('Type DELETE to confirm.')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText('Type DELETE to confirm'), 'DELETE');
    await fireEvent.press(screen.getByText('Email me a link to delete my account'));
    expect(screen.getByText('Enter your password.')).toBeOnTheScreen();
    expect(sent('POST', '/delete/request')).toHaveLength(0);

    await fireEvent.changeText(screen.getByLabelText('Your password'), 'correct-horse-battery');
    await fireEvent.press(screen.getByText('Email me a link to delete my account'));
    expect(await screen.findByText(/We emailed a link to a•••@example.com/)).toBeOnTheScreen();
    expect(sent('POST', '/delete/request')[0].body).toEqual({ confirmation: 'DELETE', password: 'correct-horse-battery' });

    await fireEvent.press(await screen.findByText('Keep my account'));
    expect(await screen.findByText(/Deleting your account was cancelled/)).toBeOnTheScreen();
    expect(sent('POST', '/delete/cancel')).toHaveLength(1);
  });

  it('clears this device once the account is deleted from the email', async () => {
    pendingDeletion = { expiresAt: '2026-12-08T12:00:00Z' };
    jest.mocked(authClient.getSession).mockResolvedValueOnce({ data: null } as never);
    await renderScreen(<ManageAccountScreen />);
    await fireEvent.press(await screen.findByText("I've deleted it in the email"));
    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ force: true }));
    expect(mockRouter.router.replace).toHaveBeenCalledWith('/');
  });

  it('signs out of this device after asking', async () => {
    await renderScreen(<ManageAccountScreen />);
    await fireEvent.press(screen.getByText('Sign out of this device'));
    await waitFor(() => expect(signOut).toHaveBeenCalledWith());
    expect(confirm).toHaveBeenCalledWith('Sign out?', expect.any(String), 'Sign out');
  });
});
