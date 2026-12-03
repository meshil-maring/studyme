import { fireEvent, render, screen } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';

import ConnectAiScreen from '@/app/connect-ai';
import { confirm } from '@/lib/confirm';
import { useAccount } from '@/providers/account';
import { isReachableFromInternet, MCP_URL } from '@/services/api';
import { useConnections, useDisconnect } from '@/services/connections-api';
import { mockRouter } from '@/test-utils/mock-router';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('@/providers/account', () => ({ useAccount: jest.fn() }));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(async () => true) }));
jest.mock('@/services/connections-api', () => ({
  ...jest.requireActual('@/services/connections-api'),
  useConnections: jest.fn(),
  useDisconnect: jest.fn(),
}));

const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' } };
const mutate = jest.fn();
const connected = {
  account: { email: 'asha@example.com', name: 'Asha' },
  connections: [
    {
      clientId: 'c1',
      name: 'ChatGPT',
      connectedAt: '2026-12-01T10:00:00.000Z',
      lastUsedAt: '2026-12-02T10:00:00.000Z',
      scopes: ['openid'],
      permissions: ['See your learning paths and progress', 'Create learning paths you approve, plan their study sessions, and add exercises and lessons'],
    },
  ],
  activity: [{ app: 'ChatGPT', tool: 'create_learning_path', status: 'ok', at: '2026-12-02T10:00:00.000Z' }],
};
const withConnections = (data: unknown) =>
  jest.mocked(useConnections).mockReturnValue({ data, isLoading: false, error: null, refetch: jest.fn() } as never);

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  withConnections({ ...connected, connections: [], activity: [] });
  jest.mocked(useDisconnect).mockReturnValue({ mutate, isPending: false, variables: undefined } as never);
});

describe('Connect AI screen', () => {
  it('shows the connector link and copies it', async () => {
    await render(<ConnectAiScreen />);
    expect(screen.getByLabelText('Connector link')).toHaveTextContent(MCP_URL);
    expect(MCP_URL).toMatch(/\/mcp$/);

    await fireEvent.press(screen.getByText('Copy link'));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(MCP_URL);
    expect(await screen.findByText('Copied')).toBeTruthy();
  });

  it('shows the steps for ChatGPT and Claude', async () => {
    await render(<ConnectAiScreen />);
    expect(screen.getByText('ChatGPT')).toBeTruthy();
    expect(screen.getByText('Claude')).toBeTruthy();
    expect(screen.queryByText('Sign in first')).toBeNull();
  });

  it('says when no AI app is connected yet', async () => {
    await render(<ConnectAiScreen />);
    expect(screen.getByText(/Not connected yet/)).toBeTruthy();
    expect(screen.getByText('asha@example.com')).toBeTruthy();
  });

  it('shows a connected app: when, what it may do, and what it did', async () => {
    withConnections(connected);
    await render(<ConnectAiScreen />);
    expect(screen.getByLabelText('ChatGPT, connected')).toBeTruthy();
    expect(screen.getByText(/Connected .*last used/)).toBeTruthy();
    expect(screen.getByText(/See your learning paths and progress/)).toBeTruthy();
    expect(screen.getByText(/ChatGPT: Saved a learning path/)).toBeTruthy();
  });

  it('disconnects an app after asking', async () => {
    withConnections(connected);
    await render(<ConnectAiScreen />);
    await fireEvent.press(screen.getByText('Disconnect'));
    expect(confirm).toHaveBeenCalledWith('Disconnect ChatGPT?', expect.stringContaining('stop being able'));
    expect(mutate).toHaveBeenCalledWith('c1', expect.anything());
  });

  it('keeps the app connected when the student changes their mind', async () => {
    withConnections(connected);
    jest.mocked(confirm).mockResolvedValueOnce(false);
    await render(<ConnectAiScreen />);
    await fireEvent.press(screen.getByText('Disconnect'));
    expect(mutate).not.toHaveBeenCalled();
  });

  it('asks a guest to sign in first', async () => {
    jest.mocked(useAccount).mockReturnValue({ user: null } as never);
    await render(<ConnectAiScreen />);
    await fireEvent.press(screen.getByText('Sign in or create account'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/account');
  });

  it('warns when the server is only on this network', async () => {
    await render(<ConnectAiScreen />);
    // Tests use the default local server address.
    expect(screen.getByText(/This is a local address/)).toBeTruthy();
  });
});

describe('isReachableFromInternet', () => {
  it.each([
    ['https://studyme.example.com/mcp', true],
    ['https://abc.trycloudflare.com/mcp', true],
    ['http://studyme.example.com/mcp', false],
    ['https://localhost:4000/mcp', false],
    ['http://10.0.2.2:4000/mcp', false],
    ['https://192.168.1.5/mcp', false],
    ['https://172.20.0.1/mcp', false],
    ['not a url', false],
  ])('%s → %s', (url, expected) => {
    expect(isReachableFromInternet(url)).toBe(expected);
  });
});
