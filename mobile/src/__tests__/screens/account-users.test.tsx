import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import UsersScreen from '@/app/account/users';
import { confirm } from '@/lib/confirm';
import { AccountContext, type AccountContextValue } from '@/providers/account-context';
import type { PlanUser, PlanUsers } from '@/services/members-api';
import { TestQueryProvider } from '@/test-utils/query';

// The Users screen (app/account/users.tsx): everyone on a Pro or Pro Max plan; the main account adds,
// renames and removes users, anyone switches.

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(async () => true) }));
jest.mock('@/services/auth-client', () => ({
  authClient: { $store: { notify: jest.fn() }, $fetch: jest.fn() },
  authFetchOptions: async () => ({ credentials: 'omit', headers: { Cookie: 'session=abc' } }),
}));

// --- a fake /api/members -------------------------------------------------------------------------

const asha: PlanUser = { id: 'u1', name: 'Asha', main: true, you: true, avatarUrl: null };
const alex: PlanUser = { id: 'alex', name: 'Alex', main: false, you: false, avatarUrl: null };
let state: PlanUsers;
let requests: { method: string; path: string; body: Record<string, unknown> | null }[];
let refuse: { status: number; body: unknown } | null;

beforeEach(() => {
  jest.clearAllMocks();
  state = { users: [asha, alex], plan: { name: 'Pro Max', maxUsers: 5 }, manage: true, canAdd: true, addProblem: null };
  requests = [];
  refuse = null;
  global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^https?:\/\/[^/]+\/api\/members/, '');
    const method = init.method ?? 'GET';
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    requests.push({ method, path, body });
    const reply = (status: number, json: unknown) => ({ ok: status < 300, status, json: async () => json }) as Response;
    if (method !== 'GET' && refuse) return reply(refuse.status, refuse.body);
    if (method === 'POST') {
      state = { ...state, users: [...state.users, { id: 'kim', name: String(body?.name), main: false, you: false, avatarUrl: null }] };
      return reply(201, { ...state, added: 'kim' });
    }
    if (method === 'PATCH') state = { ...state, users: state.users.map((u) => (path === `/${u.id}` ? { ...u, name: String(body?.name) } : u)) };
    if (method === 'DELETE') state = { ...state, users: state.users.filter((u) => path !== `/${u.id}`) };
    return reply(200, state);
  }) as unknown as typeof fetch;
});

const switchUser = jest.fn(async () => null);
function renderScreen(user: AccountContextValue['user'] = { id: 'u1', name: 'Asha', email: 'asha@example.com' }) {
  const account: AccountContextValue = {
    user,
    isPending: false,
    syncStatus: 'idle',
    syncError: null,
    lastSyncedAt: null,
    syncNow: async () => undefined,
    reloadScreens: () => {},
    signOut: async () => null,
    switchUser,
  };
  return render(
    <TestQueryProvider>
      <AccountContext.Provider value={account}>
        <UsersScreen />
      </AccountContext.Provider>
    </TestQueryProvider>,
  );
}

const sent = (method: string) => requests.filter((r) => r.method === method);

describe('Users', () => {
  it('lists everyone on the plan, the main account first, and says how it works', async () => {
    await renderScreen();
    expect(await screen.findByText('On Pro Max')).toBeOnTheScreen();
    expect(screen.getByText('2 of 5 people, the main account included. Tap someone to switch to them on this device.')).toBeOnTheScreen();
    expect(screen.getByText('Main account · You')).toBeOnTheScreen();
    expect(screen.getByLabelText('Switch to Alex')).toBeOnTheScreen();
    expect(screen.getByText(/The plan's AI credits and file storage are shared/)).toBeOnTheScreen();
    // The main account can't be renamed or removed here.
    expect(screen.queryByLabelText('Remove Asha')).toBeNull();
    expect(screen.getByLabelText('Remove Alex')).toBeOnTheScreen();
  });

  it('adds a user by name', async () => {
    await renderScreen();
    await fireEvent.changeText(await screen.findByLabelText('Name'), '  Kim ');
    await fireEvent.press(screen.getByText('Add user'));
    expect(await screen.findByText('Kim was added. Tap them to switch to them on this device.')).toBeOnTheScreen();
    expect(sent('POST')).toEqual([{ method: 'POST', path: '', body: { name: 'Kim' } }]);
    expect(screen.getByLabelText('Switch to Kim')).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('');
  });

  it("shows the server's reason when a user can't be added", async () => {
    refuse = { status: 409, body: { error: 'Someone on this plan is already called Alex. Choose another name.', code: 'name_taken' } };
    await renderScreen();
    await fireEvent.changeText(await screen.findByLabelText('Name'), 'alex');
    await fireEvent.press(screen.getByText('Add user'));
    expect(await screen.findByText('Someone on this plan is already called Alex. Choose another name.')).toBeOnTheScreen();
  });

  it('says why nobody can be added when the plan is full', async () => {
    state = { ...state, plan: { name: 'Pro', maxUsers: 2 }, canAdd: false, addProblem: 'Pro is for up to 2 people, the main account included. Remove a user to add someone else.' };
    await renderScreen();
    expect(await screen.findByText('Pro is for up to 2 people, the main account included. Remove a user to add someone else.')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('says everyone stays when the plan is now for fewer people, and that nobody can be added', async () => {
    const sam: PlanUser = { id: 'sam', name: 'Sam', main: false, you: false, avatarUrl: null };
    state = { users: [asha, alex, sam], plan: { name: 'Free', maxUsers: 1 }, manage: true, canAdd: false, addProblem: 'Adding users is part of Pro and Pro Max. This account is on Free.' };
    await renderScreen();
    expect(
      await screen.findByText('3 people, the main account included. Free is for 1 person: everyone here stays, and nobody new can be added. Tap someone to switch to them on this device.'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Adding users is part of Pro and Pro Max. This account is on Free.')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.getByLabelText('Switch to Sam')).toBeOnTheScreen();
    expect(screen.getByLabelText('Remove Sam')).toBeOnTheScreen();
  });

  it('renames a user', async () => {
    await renderScreen();
    await fireEvent.press(await screen.findByLabelText('Rename Alex'));
    await fireEvent.changeText(screen.getByLabelText('New name for Alex'), 'Alexander');
    await fireEvent.press(screen.getByText('Save'));
    expect(await screen.findByLabelText('Switch to Alexander')).toBeOnTheScreen();
    expect(sent('PATCH')).toEqual([{ method: 'PATCH', path: '/alex', body: { name: 'Alexander' } }]);
  });

  it('removes a user once the student confirms, and not before', async () => {
    jest.mocked(confirm).mockResolvedValueOnce(false);
    await renderScreen();
    await fireEvent.press(await screen.findByLabelText('Remove Alex'));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(jest.mocked(confirm).mock.calls[0][0]).toBe('Remove Alex?');
    expect(jest.mocked(confirm).mock.calls[0][1]).toMatch(/deleted for good/);
    expect(sent('DELETE')).toEqual([]);

    await fireEvent.press(screen.getByLabelText('Remove Alex'));
    expect(await screen.findByText('Alex was removed.')).toBeOnTheScreen();
    expect(sent('DELETE')).toEqual([{ method: 'DELETE', path: '/alex', body: null }]);
    expect(screen.queryByLabelText('Switch to Alex')).toBeNull();
  });

  it('switches to the user tapped, after asking', async () => {
    await renderScreen();
    await fireEvent.press(await screen.findByLabelText('Switch to Alex'));
    await waitFor(() => expect(switchUser).toHaveBeenCalledWith('alex'));
    expect(jest.mocked(confirm).mock.calls[0][0]).toBe('Switch to Alex?');
  });

  it("lets an added user switch, and not change who's on the plan", async () => {
    state = {
      ...state,
      users: [
        { ...asha, you: false },
        { ...alex, you: true },
      ],
      manage: false,
      canAdd: false,
      addProblem: 'Only the main account can add, rename or remove users. Switch to it first.',
    };
    await renderScreen({ id: 'alex', name: 'Alex', email: 'alex@users.studymeai.invalid' });
    expect(await screen.findByText('Only Asha can add, rename or remove users. Switch to them to do it.')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.queryByLabelText(/^Remove /)).toBeNull();
    expect(screen.queryByLabelText(/^Rename /)).toBeNull();
    expect(screen.getByLabelText('Switch to Asha')).toBeOnTheScreen();
  });
});
