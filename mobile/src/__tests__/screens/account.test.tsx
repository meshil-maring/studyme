import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import AccountScreen from '@/app/account';
import { addCalendarReminder, listCalendarReminders } from '@/data/calendar-reminders';
import { createCard, listRecallCards, setRecall } from '@/data/cards';
import { createDeck, listDecks } from '@/data/decks';
import { accountOnDevice, countPendingChanges } from '@/data/sync';
import { tell, toast } from '@/lib/dialogs';
import type { ReminderDraft } from '@/lib/calendar-reminders';
import { onRecallsChanged } from '@/lib/recall-events';
import { onRemindersChanged } from '@/lib/reminder-events';
import { AccountProvider } from '@/providers/account';
import { authClient } from '@/services/auth-client';
import { confirm } from '@/lib/confirm';
import { refreshStudyAlerts } from '@/services/notifications';
import { fetchServerConfig, postSync } from '@/services/sync-api';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;
let mockSession: { user: { id: string; name: string; email: string } } | null = null;

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/services/auth-client', () => ({
  authClient: {
    useSession: () => ({ data: mockSession, isPending: false }),
    signIn: { email: jest.fn(), social: jest.fn() },
    signUp: { email: jest.fn() },
    signOut: jest.fn(async () => ({})),
    requestPasswordReset: jest.fn(),
    $store: { notify: jest.fn() },
    $fetch: jest.fn(),
  },
  authFetchOptions: async () => ({ credentials: 'omit', headers: {} }),
}));
jest.mock('@/services/auth-fetch', () => ({ signedInFetchOptions: async () => ({ credentials: 'omit', headers: {} }) }));
jest.mock('@/services/sync-api', () => ({
  postSync: jest.fn(async () => ({ cursor: 1, changes: [], more: false })),
  fetchServerConfig: jest.fn(async () => ({ providers: [], passwordMinLength: 12 })),
}));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(async () => true) }));
jest.mock('@/lib/dialogs', () => ({ ...jest.requireActual('@/lib/dialogs'), tell: jest.fn(), toast: jest.fn() }));
jest.mock('@/services/notifications', () => ({ refreshStudyAlerts: jest.fn(async () => 'ok') }));

/** An exam on the Calendar, with a notification an hour before. */
const exam: ReminderDraft = {
  kind: 'exam',
  title: 'Chemistry final',
  details: '',
  day: '2027-01-10',
  minute: 9 * 60,
  endMinute: null,
  repeat: 'none',
  repeatDays: [],
  untilDay: null,
  alertMinutes: 60,
  link: null,
};

/** What was on the Calendar each time the phone's notifications were planned again. */
function remindersWhenPlanned(): Promise<string[]>[] {
  const seen: Promise<string[]>[] = [];
  jest.mocked(refreshStudyAlerts).mockImplementation(async () => {
    seen.push(listCalendarReminders(mockDb).then((list) => list.map((r) => r.title)));
    return 'ok';
  });
  return seen;
}

/** Ways to stop listening for the app's change events, called after each test. */
const listening: (() => void)[] = [];

/**
 * Each time the reminder banners were told to look again: what they then found, on the Calendar and among
 * the cards to recall ("Recall me").
 */
function bannersWhenTold(): { reminders: Promise<string[]>[]; recalls: Promise<string[]>[] } {
  const seen = { reminders: [] as Promise<string[]>[], recalls: [] as Promise<string[]>[] };
  listening.push(
    onRemindersChanged(() => seen.reminders.push(listCalendarReminders(mockDb).then((list) => list.map((r) => r.title)))),
    onRecallsChanged(() => seen.recalls.push(listRecallCards(mockDb).then((list) => list.map((c) => c.front)))),
  );
  return seen;
}

function renderAccount(client = createTestQueryClient()) {
  return render(
    <TestQueryProvider client={client}>
      <AccountProvider>
        <AccountScreen />
      </AccountProvider>
    </TestQueryProvider>,
  );
}

beforeEach(async () => {
  jest.clearAllMocks();
  // A test that makes syncs fail doesn't make the next one's fail.
  jest.mocked(postSync).mockImplementation(async () => ({ cursor: 1, changes: [], more: false }));
  jest.mocked(refreshStudyAlerts).mockImplementation(async () => 'ok');
  mockDb = await createTestDb();
  mockSession = null;
});

afterEach(() => {
  for (const stop of listening.splice(0)) stop();
});

describe('Account screen, signed out', () => {
  it('signs in with email and password', async () => {
    jest.mocked(authClient.signIn.email).mockResolvedValue({ data: {}, error: null } as never);
    await renderAccount();

    await fireEvent.changeText(screen.getByLabelText('Email'), ' asha@example.com ');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'correct-horse');
    await fireEvent.press(screen.getAllByText('Sign in')[1]);

    expect(authClient.signIn.email).toHaveBeenCalledWith({ email: 'asha@example.com', password: 'correct-horse' });
  });

  it('shows and hides the password', async () => {
    await renderAccount();
    const password = screen.getByLabelText('Password');
    expect(password.props.secureTextEntry).toBe(true);

    await fireEvent.press(screen.getByLabelText('Show password'));
    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(false);

    await fireEvent.press(screen.getByLabelText('Hide password'));
    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(true);
  });

  it('sends a reset link for a forgotten password', async () => {
    jest.mocked(authClient.requestPasswordReset).mockResolvedValue({ data: { status: true }, error: null } as never);
    await renderAccount();
    await fireEvent.changeText(screen.getByLabelText('Email'), 'asha@example.com');

    await fireEvent.press(screen.getByText('Forgot password?'));
    expect(screen.getByText('Reset your password')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Password')).toBeNull();

    await fireEvent.press(screen.getByText('Send reset link'));
    expect(authClient.requestPasswordReset).toHaveBeenCalledWith({ email: 'asha@example.com' });
    expect(await screen.findByText(/a link to choose a new password is on its way/)).toBeOnTheScreen();
    expect(screen.getByText('Send the link again')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Back to sign in'));
    expect(screen.getByText('Welcome back')).toBeOnTheScreen();
  });

  it('asks for an email before sending a reset link', async () => {
    await renderAccount();
    await fireEvent.press(screen.getByText('Forgot password?'));
    await fireEvent.press(screen.getByText('Send reset link'));
    expect(screen.getByText('Enter the email you signed up with.')).toBeOnTheScreen();
    expect(authClient.requestPasswordReset).not.toHaveBeenCalled();
  });

  it("shows the server's error", async () => {
    jest.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: { message: 'Invalid email or password' },
    } as never);
    await renderAccount();

    await fireEvent.changeText(screen.getByLabelText('Email'), 'asha@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'wrong-password');
    await fireEvent.press(screen.getAllByText('Sign in')[1]);

    expect(await screen.findByText('Invalid email or password')).toBeOnTheScreen();
  });

  it('checks the form before creating an account', async () => {
    await renderAccount();
    await fireEvent.press(screen.getByRole('tab', { name: 'Create account' }));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Asha');
    await fireEvent.changeText(screen.getByLabelText('Email'), 'asha@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'short');
    await fireEvent.press(screen.getAllByText('Create account')[1]);

    expect(screen.getByText('Use at least 12 characters for your password.')).toBeOnTheScreen();
    expect(authClient.signUp.email).not.toHaveBeenCalled();
  });

  it('offers only the sign-in providers the server has', async () => {
    await renderAccount();
    expect(screen.queryByText('Continue with Google')).toBeNull();

    jest.mocked(fetchServerConfig).mockResolvedValueOnce({ providers: ['google', 'facebook'], passwordMinLength: 12 });
    await screen.unmount();
    await renderAccount();
    expect(await screen.findByText('Continue with Google')).toBeOnTheScreen();
    expect(screen.getByText('Continue with Facebook')).toBeOnTheScreen();
    expect(screen.queryByText('Continue with Microsoft')).toBeNull();
  });

  it("says when the sign-in options couldn't be loaded, and retries", async () => {
    jest.mocked(fetchServerConfig).mockRejectedValueOnce(new Error('Network request failed'));
    await renderAccount();
    expect(await screen.findByText(/Google sign-in is unavailable right now/)).toBeOnTheScreen();

    jest.mocked(fetchServerConfig).mockResolvedValueOnce({ providers: ['google'], passwordMinLength: 12 });
    await fireEvent.press(screen.getByText('Retry'));
    expect(await screen.findByText('Continue with Google')).toBeOnTheScreen();
    expect(screen.queryByText(/Couldn't reach the server/)).toBeNull();
  });

  it('starts sign-in with the provider you tap', async () => {
    jest.mocked(fetchServerConfig).mockResolvedValueOnce({ providers: ['microsoft'], passwordMinLength: 12 });
    jest.mocked(authClient.signIn.social).mockResolvedValueOnce({ error: { message: 'Cancelled.' } } as never);
    await renderAccount();

    await fireEvent.press(await screen.findByText('Continue with Microsoft'));

    expect(authClient.signIn.social).toHaveBeenCalledWith({ provider: 'microsoft', callbackURL: '/account' });
    expect(await screen.findByText('Cancelled.')).toBeOnTheScreen();
  });
});

describe('Account screen, signed in', () => {
  beforeEach(() => {
    mockSession = { user: { id: 'user-1', name: 'Asha', email: 'asha@example.com' } };
  });

  it('uploads guest data on sign-in and shows the sync time', async () => {
    await createDeck(mockDb, { name: 'Physics' });
    await renderAccount();

    expect(screen.getByText('asha@example.com')).toBeOnTheScreen();
    expect(await screen.findByText('Synced just now')).toBeOnTheScreen();
    const request = jest.mocked(postSync).mock.calls[0][0];
    expect(request.changes.map((c) => c.data.name)).toEqual(['Physics']);
    expect(await countPendingChanges(mockDb)).toBe(0);
  });

  it('shows a sync error', async () => {
    jest.mocked(postSync).mockRejectedValueOnce(new Error('Network request failed'));
    await renderAccount();
    expect(await screen.findByText('Network request failed')).toBeOnTheScreen();

    // The status in the header is also the button that tries again.
    await fireEvent.press(screen.getByLabelText('Network request failed. Try again'));
    expect(await screen.findByText('Synced just now')).toBeOnTheScreen();
  });

  it('signs out and removes the data from this device', async () => {
    await createDeck(mockDb, { name: 'Physics' });
    await renderAccount();
    await screen.findByText('Synced just now');

    await fireEvent.press(screen.getByText('Sign out'));
    await waitFor(() => expect(authClient.signOut).toHaveBeenCalled());
    expect(await listDecks(mockDb)).toEqual([]);
    expect(mockRouter.router.back).toHaveBeenCalled();
  });

  it("signs out without leaving the Calendar's exams, or their notifications, for the next person", async () => {
    await addCalendarReminder(mockDb, exam);
    const deck = await createDeck(mockDb, { name: 'Chemistry' });
    const card = await createCard(mockDb, deck, { front: 'Avogadro constant', back: '6.022 × 10²³ per mole' });
    await setRecall(mockDb, card, '2027-01-09T09:00:00.000Z');
    const planned = remindersWhenPlanned();
    await renderAccount();
    await screen.findByText('Synced just now');

    const told = bannersWhenTold();
    await fireEvent.press(screen.getByText('Sign out'));
    await waitFor(() => expect(refreshStudyAlerts).toHaveBeenCalledWith(mockDb));
    expect(await listCalendarReminders(mockDb)).toEqual([]);
    expect(await listRecallCards(mockDb)).toEqual([]);
    // Planned again once the exam was gone, so its notification is taken off the phone.
    expect(await Promise.all(planned)).toEqual([[]]);
    // A reminder banner already on the screen looks again once it is all gone, finds nothing, and closes.
    expect(await Promise.all(told.reminders)).toEqual([[]]);
    expect(await Promise.all(told.recalls)).toEqual([[]]);
  });

  it('warns before losing changes that could not be sent', async () => {
    await renderAccount();
    await screen.findByText('Synced just now');
    await createDeck(mockDb, { name: 'Made offline' });
    jest.mocked(postSync).mockRejectedValue(new Error('offline'));
    jest.mocked(confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await fireEvent.press(screen.getByText('Sign out'));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(jest.mocked(confirm).mock.calls[1][0]).toBe('Some changes are not saved');
    expect(authClient.signOut).not.toHaveBeenCalled();
    expect((await listDecks(mockDb)).map((d) => d.name)).toEqual(['Made offline']);
  });

  it("removes another account's data left on the device instead of moving it into this one", async () => {
    // Someone else's session here ended elsewhere (signed out from another device, or removed from a plan).
    await mockDb.runAsync("INSERT INTO sync_state (key, value) VALUES ('user_id', 'someone-else')");
    await createDeck(mockDb, { name: 'Not Asha’s' });
    await addCalendarReminder(mockDb, exam);
    const planned = remindersWhenPlanned();
    await renderAccount();

    expect(await screen.findByText('Synced just now')).toBeOnTheScreen();
    expect(jest.mocked(postSync).mock.calls[0][0].changes).toEqual([]);
    expect(await listDecks(mockDb)).toEqual([]);
    expect(await listCalendarReminders(mockDb)).toEqual([]);
    expect(await Promise.all(planned)).toEqual([[]]);
    expect(await accountOnDevice(mockDb)).toBe('user-1');
  });
});

describe('Account screen, users on the plan', () => {
  const profile = {
    id: 'user-1',
    name: 'Asha',
    email: 'asha@example.com',
    emailVerified: true,
    createdAt: '2026-03-04T10:00:00Z',
    profileUpdatedAt: null,
    avatar: null,
    avatarReview: null,
    pendingEmail: null,
    signIn: { password: true, providers: [], lastPasswordChange: '2026-06-01T10:00:00Z' },
    privacy: { signInAlerts: false },
    limits: { avatarMaxBytes: 5_000_000, avatarMinSide: 128, passwordMinLength: 12, passwordMaxLength: 128, nameMax: 50 },
    addedBy: null,
  };
  const users = (over: object = {}) => ({
    users: [
      { id: 'user-1', name: 'Asha', main: true, you: true, avatarUrl: null },
      { id: 'alex', name: 'Alex', main: false, you: false, avatarUrl: null },
    ],
    plan: { name: 'Pro', maxUsers: 3 },
    manage: true,
    canAdd: true,
    addProblem: null,
    ...over,
  });
  const realFetch = global.fetch;
  /** The profile, and who is on the plan at GET /api/members. */
  function serve(me: object, members: object) {
    global.fetch = jest.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => (url.endsWith('/api/members') ? members : url.endsWith('/api/account/profile') ? me : null),
    })) as unknown as typeof fetch;
  }

  beforeEach(() => {
    mockSession = { user: { id: 'user-1', name: 'Asha', email: 'asha@example.com' } };
    jest.mocked(authClient.$fetch).mockResolvedValue({ data: { user: { id: 'alex', name: 'Alex' } }, error: null } as never);
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  it("shows everyone on a plan for more than one, and the main account's way to manage them", async () => {
    serve(profile, users());
    await renderAccount();
    expect(await screen.findByText('Users on this plan')).toBeOnTheScreen();
    expect(screen.getByLabelText('Asha, using the app now')).toBeOnTheScreen();
    expect(screen.getByLabelText('Switch to Alex')).toBeOnTheScreen();
    expect(screen.getByText('Manage users')).toBeOnTheScreen();
    expect(screen.getByText('2 of 3 places used')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Manage users'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/account/users');
  });

  it('still shows the users once the plan got smaller, and says it is for fewer people now', async () => {
    const sam = { id: 'sam', name: 'Sam', main: false, you: false, avatarUrl: null };
    serve(profile, users({ users: [...users().users, sam], plan: { name: 'Free', maxUsers: 1 }, canAdd: false, addProblem: 'Adding users is part of Pro and Pro Max.' }));
    await renderAccount();
    expect(await screen.findByText('Users on this plan')).toBeOnTheScreen();
    expect(screen.getByLabelText('Switch to Sam')).toBeOnTheScreen();
    expect(screen.getByText('3 people; Free is for 1 person')).toBeOnTheScreen();
  });

  it('shows nothing about users on a plan for one person', async () => {
    serve(profile, users({ users: [users().users[0]], plan: { name: 'Free', maxUsers: 1 }, canAdd: false, addProblem: 'Adding users is part of Pro and Pro Max.' }));
    await renderAccount();
    expect(await screen.findByText('asha@example.com')).toBeOnTheScreen();
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/api\/members$/), expect.anything()));
    expect(screen.queryByText('Users on this plan')).toBeNull();
  });

  it("switches user: this user's data leaves the device first, then the session changes, and it goes home", async () => {
    serve(profile, users());
    await createDeck(mockDb, { name: 'Physics' });
    await addCalendarReminder(mockDb, exam);
    const client = createTestQueryClient();
    await renderAccount(client);
    await screen.findByText('Synced just now');
    expect(client.getQueryCache().getAll().length).toBeGreaterThan(0);
    const syncsBefore = jest.mocked(postSync).mock.calls.length;
    const planned = remindersWhenPlanned();
    // What is on the device at the moment the session changes: nothing of Asha's, on it or in what the app
    // has kept from the server (her profile, plan and users) to show the next user.
    let atSwitch: unknown[] | null = null;
    let remindersAtSwitch: unknown[] | null = null;
    let cachedAtSwitch: unknown[] | null = null;
    jest.mocked(authClient.$fetch).mockImplementationOnce((async () => {
      cachedAtSwitch = client.getQueryCache().getAll().map((q) => q.queryKey);
      atSwitch = await listDecks(mockDb);
      remindersAtSwitch = await listCalendarReminders(mockDb);
      return { data: { user: { id: 'alex', name: 'Alex' } }, error: null };
    }) as never);

    await fireEvent.press(await screen.findByLabelText('Switch to Alex'));
    await waitFor(() => expect(mockRouter.router.dismissTo).toHaveBeenCalledWith('/'));
    expect(atSwitch).toEqual([]);
    expect(remindersAtSwitch).toEqual([]);
    expect(cachedAtSwitch).toEqual([]);
    // Asha's exam notification was taken off the phone before Alex's session began.
    expect(await Promise.all(planned)).toEqual([[]]);
    const fetches = jest.mocked(authClient.$fetch).mock;
    const switchedAt = fetches.invocationCallOrder[fetches.calls.findIndex(([path]) => path === '/members/switch')];
    expect(jest.mocked(refreshStudyAlerts).mock.invocationCallOrder[0]).toBeLessThan(switchedAt);
    expect(jest.mocked(confirm).mock.calls[0][0]).toBe('Switch to Alex?');
    expect(authClient.$fetch).toHaveBeenCalledWith('/members/switch', { method: 'POST', body: { userId: 'alex' } });
    expect(authClient.$store.notify).toHaveBeenCalledWith('$sessionSignal');
    expect(await listDecks(mockDb)).toEqual([]);
    expect(await accountOnDevice(mockDb)).toBeNull();
    expect(toast).toHaveBeenCalledWith('Now using StudyMeAI as Alex');
    // A last sync of Asha's went before the switch; none after it, until the session is Alex's.
    const syncs = jest.mocked(postSync).mock;
    expect(syncs.calls.length).toBeGreaterThan(syncsBefore);
    expect(Math.max(...syncs.invocationCallOrder)).toBeLessThan(jest.mocked(authClient.$fetch).mock.invocationCallOrder[0]);
    const count = syncs.calls.length;
    await fireEvent.press(screen.getByLabelText(/\. Sync now$/));
    await new Promise((r) => setTimeout(r, 20));
    expect(syncs.calls.length).toBe(count);
  });

  it("doesn't switch while changes couldn't be sent, unless told to lose them", async () => {
    serve(profile, users());
    await renderAccount();
    await screen.findByText('Synced just now');
    await createDeck(mockDb, { name: 'Made offline' });
    jest.mocked(postSync).mockRejectedValue(new Error('offline'));
    jest.mocked(confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await fireEvent.press(await screen.findByLabelText('Switch to Alex'));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(jest.mocked(confirm).mock.calls[1][0]).toBe('Some changes are not saved');
    expect(authClient.$fetch).not.toHaveBeenCalled();
    expect((await listDecks(mockDb)).map((d) => d.name)).toEqual(['Made offline']);
  });

  it('says why a switch was refused, and brings this user\'s data back', async () => {
    serve(profile, users());
    await createDeck(mockDb, { name: 'Physics' });
    await renderAccount();
    await screen.findByText('Synced just now');
    jest.mocked(authClient.$fetch).mockResolvedValueOnce({
      data: null,
      error: { status: 401, message: "The main account's sign-in on this device has ended. Sign in again.", code: 'MAIN_SIGNED_OUT' },
    } as never);
    const syncsBefore = jest.mocked(postSync).mock.calls.length;

    await fireEvent.press(await screen.findByLabelText('Switch to Alex'));
    await waitFor(() => expect(tell).toHaveBeenCalledWith("Couldn't switch user", "The main account's sign-in on this device has ended. Sign in again."));
    expect(mockRouter.router.dismissTo).not.toHaveBeenCalled();
    // Still Asha: her account syncs again, from the start.
    await waitFor(() => expect(jest.mocked(postSync).mock.calls.length).toBeGreaterThan(syncsBefore + 1));
    expect(jest.mocked(postSync).mock.calls.at(-1)![0].cursor).toBe(0);
  });

  it('shows a user the main account added as theirs: no email, sign-in or account settings of its own', async () => {
    mockSession = { user: { id: 'alex', name: 'Alex', email: 'alex@users.studymeai.invalid' } };
    serve(
      { ...profile, id: 'alex', name: 'Alex', email: 'alex@users.studymeai.invalid', emailVerified: false, signIn: { password: false, providers: [], lastPasswordChange: null }, addedBy: { id: 'user-1', name: 'Asha' } },
      users({
        users: [
          { id: 'user-1', name: 'Asha', main: true, you: false, avatarUrl: null },
          { id: 'alex', name: 'Alex', main: false, you: true, avatarUrl: null },
        ],
        manage: false,
        canAdd: false,
        addProblem: 'Only the main account can add, rename or remove users. Switch to it first.',
      }),
    );
    await renderAccount();
    expect(await screen.findByText("On Asha's plan")).toBeOnTheScreen();
    expect(screen.queryByText(/users\.studymeai\.invalid/)).toBeNull();
    expect(screen.queryByText('Security')).toBeNull();
    expect(screen.queryByText('Privacy & notifications')).toBeNull();
    expect(screen.queryByText('Account management')).toBeNull();
    expect(screen.getByText('Profile')).toBeOnTheScreen();
    expect(await screen.findByText('Only Asha can add or remove users')).toBeOnTheScreen();
    expect(screen.getByLabelText('Switch to Asha')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Sign out'));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(jest.mocked(confirm).mock.calls[0][1]).toMatch(/Everyone on the plan is signed out of it: Asha signs in again to use it\./);
  });
});

describe('Account screen, the profile', () => {
  const profile = {
    id: 'user-1',
    name: 'Asha Rao',
    email: 'asha@example.com',
    emailVerified: true,
    createdAt: '2026-03-04T10:00:00Z',
    profileUpdatedAt: null,
    avatar: null,
    avatarReview: null,
    pendingEmail: null,
    signIn: { password: true, providers: ['google'], lastPasswordChange: '2026-06-01T10:00:00Z' },
    privacy: { signInAlerts: true },
    limits: { avatarMaxBytes: 5_000_000, avatarMinSide: 128, passwordMinLength: 12, passwordMaxLength: 128, nameMax: 50 },
  };
  const realFetch = global.fetch;
  function serve(body: object) {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch;
  }

  beforeEach(() => {
    mockSession = { user: { id: 'user-1', name: 'Asha', email: 'asha@example.com' } };
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('shows who is signed in, how, and where each setting stands', async () => {
    serve(profile);
    await renderAccount();

    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    expect(screen.getByLabelText('Verified email')).toBeOnTheScreen();
    expect(screen.getByText('Email & Google')).toBeOnTheScreen();
    expect(screen.getByText(/^Member since/)).toBeOnTheScreen();
    expect(screen.getByText('Add a profile photo')).toBeOnTheScreen();
    expect(screen.getByText(/^Password changed/)).toBeOnTheScreen();
    expect(screen.getByText('Sign-in alerts on')).toBeOnTheScreen();
    // Nothing is waiting, so no notices.
    expect(screen.queryByText('Confirm your new email')).toBeNull();

    expect(screen.queryByText('Edit profile')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Change your profile photo'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/account/profile');
  });

  it('points out a new email to confirm and a photo waiting for review', async () => {
    serve({
      ...profile,
      pendingEmail: { email: 'new@example.com', expiresAt: '2026-12-08T12:00:00Z' },
      avatarReview: { submittedAt: '2026-12-08T10:00:00Z' },
    });
    await renderAccount();

    expect(await screen.findByText('Confirm your new email')).toBeOnTheScreen();
    expect(screen.getByText(/new@example\.com/)).toBeOnTheScreen();
    expect(screen.getByText('Your new photo is being reviewed')).toBeOnTheScreen();
    expect(screen.getByLabelText('Security, Email pending')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Confirm your new email'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/account/security');
  });

  it('says how an account without a password signs in', async () => {
    serve({ ...profile, signIn: { password: false, providers: ['microsoft'], lastPasswordChange: null } });
    await renderAccount();

    expect(await screen.findByText('Signs in with Microsoft · no password')).toBeOnTheScreen();
    expect(screen.getByText('Microsoft')).toBeOnTheScreen();
  });

  describe('your plan', () => {
    const MB = 1024 * 1024;
    const mine = (over: object = {}) => ({
      plan: { id: 'starter', name: 'Starter', version: 1, monthlyPaise: 7_900, annualPaise: 49_000, dailyCredits: 10, mcpWritesPerDay: 50, storageMb: 200, rolloverCap: 0, ads: false, features: [] },
      source: 'trial',
      endsAt: (() => {
        const now = new Date();
        return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 23, 59).toISOString();
      })(),
      usage: {
        ai: { used: 4, limit: 10, left: 6, rollover: null, resetsAt: new Date(2026, 11, 10, 0, 0).toISOString() },
        storage: { usedBytes: 12.4 * MB, limitBytes: 200 * MB },
        mcp: { writesToday: 50, limit: 50, resetsAt: new Date(2026, 11, 10, 0, 0).toISOString() },
      },
      ...over,
    });
    /** The profile, and the plan at GET /api/plans/mine. */
    function servePlan(plan: object) {
      global.fetch = jest.fn(async (url: string) => ({
        ok: true,
        status: 200,
        json: async () => (url.endsWith('/api/plans/mine') ? plan : profile),
      })) as unknown as typeof fetch;
    }

    it('shows the plan, its trial and what is used of it today, and opens the plans', async () => {
      servePlan(mine());
      await renderAccount();

      expect(await screen.findByText('Starter')).toBeOnTheScreen();
      expect(screen.getByText("Free trial. It ends tomorrow at 11:59 pm, then you're on Free. Nothing is deleted.")).toBeOnTheScreen();
      expect(screen.getByText('AI credits used today')).toBeOnTheScreen();
      expect(screen.getByText('4 of 10')).toBeOnTheScreen();
      expect(screen.getByText('New credits at 12:00 am.')).toBeOnTheScreen();
      expect(screen.getByText('12.4 MB of 200 MB')).toBeOnTheScreen();
      expect(screen.getByText('50 of 50')).toBeOnTheScreen();

      await fireEvent.press(screen.getByLabelText(/^Starter plan\./));
      expect(mockRouter.router.push).toHaveBeenCalledWith('/plans');
    });

    it('shows credits carried over, and no bar for changes without a daily limit', async () => {
      servePlan(
        mine({
          plan: { id: 'pro_max', name: 'Pro Max', version: 1, monthlyPaise: 199_900, annualPaise: 1_999_000, dailyCredits: 500, mcpWritesPerDay: null, storageMb: 10_240, rolloverCap: 5_000, ads: false, features: [] },
          source: 'grant',
          endsAt: null,
          usage: {
            ai: { used: 20, limit: 500, left: 480, rollover: 1_200, resetsAt: new Date(2026, 11, 10, 0, 0).toISOString() },
            storage: { usedBytes: 0, limitBytes: 10_240 * MB },
            mcp: { writesToday: 3, limit: null, resetsAt: new Date(2026, 11, 10, 0, 0).toISOString() },
          },
        }),
      );
      await renderAccount();

      expect(await screen.findByText('Pro Max')).toBeOnTheScreen();
      expect(screen.getByText('Given to you by StudyMeAI.')).toBeOnTheScreen();
      expect(screen.getByText('1,200 carried over (up to 5,000). New credits at 12:00 am.')).toBeOnTheScreen();
      expect(screen.getByText('0 MB of 10 GB')).toBeOnTheScreen();
      expect(screen.getByText('3 today, no daily limit')).toBeOnTheScreen();
    });

    it('says when a plan paid for through Google Play renews, or ends once it is cancelled', async () => {
      servePlan(mine({ source: 'play', renews: true, period: 'monthly' }));
      const { unmount } = await renderAccount();
      expect(await screen.findByText('Paid monthly through Google Play. It renews tomorrow at 11:59 pm.')).toBeOnTheScreen();
      await unmount();

      servePlan(mine({ source: 'play', renews: false, period: 'yearly' }));
      await renderAccount();
      expect(await screen.findByText("Paid yearly through Google Play. It ends tomorrow at 11:59 pm, then you're on Free.")).toBeOnTheScreen();
    });

    it('says until when files over the plan are kept, once a paid plan has ended', async () => {
      const keptUntil = new Date(2027, 11, 14, 11, 30).toISOString();
      const kept = 'Everything is kept until 14 December 2027. After that, your oldest files are deleted until the rest fit in 100 MB.';
      servePlan(mine({ source: 'free', endsAt: null, usage: { ...mine().usage, storage: { usedBytes: 5_120 * MB, limitBytes: 100 * MB, keptUntil } } }));
      await renderAccount();

      expect(await screen.findByText('5 GB of 100 MB')).toBeOnTheScreen();
      expect(screen.getByText(kept)).toBeOnTheScreen();
      expect(screen.getByLabelText(/^Starter plan\./).props.accessibilityLabel).toContain(kept);
    });

    it('leaves the plan out when the server has none to show', async () => {
      // A server from before plans: no such route, so here it answers with something else.
      serve(profile);
      await renderAccount();

      expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
      expect(screen.queryByText('Your plan')).toBeNull();
      expect(screen.queryByText('AI credits used today')).toBeNull();
    });

    it('leaves the plan out when part of it is missing', async () => {
      servePlan(mine({ usage: { ...mine().usage, storage: { limitBytes: 200 * MB } } }));
      await renderAccount();

      expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
      expect(screen.queryByText('AI credits used today')).toBeNull();
    });
  });
});
