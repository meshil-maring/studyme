import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import AccountScreen from '@/app/account';
import { createDeck, listDecks } from '@/data/decks';
import { countPendingChanges } from '@/data/sync';
import { AccountProvider } from '@/providers/account';
import { authClient } from '@/services/auth-client';
import { confirm } from '@/lib/confirm';
import { fetchServerConfig, postSync } from '@/services/sync-api';
import { mockRouter } from '@/test-utils/mock-router';
import { TestQueryProvider } from '@/test-utils/query';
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
  },
  authFetchOptions: async () => ({ credentials: 'omit', headers: {} }),
}));
jest.mock('@/services/auth-fetch', () => ({ signedInFetchOptions: async () => ({ credentials: 'omit', headers: {} }) }));
jest.mock('@/services/sync-api', () => ({
  postSync: jest.fn(async () => ({ cursor: 1, changes: [], more: false })),
  fetchServerConfig: jest.fn(async () => ({ providers: [], passwordMinLength: 12 })),
}));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(async () => true) }));

function renderAccount() {
  return render(
    <TestQueryProvider>
      <AccountProvider>
        <AccountScreen />
      </AccountProvider>
    </TestQueryProvider>,
  );
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  mockSession = null;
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
