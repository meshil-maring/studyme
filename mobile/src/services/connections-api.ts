import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { API_URL } from '@/services/api';

// The AI apps (ChatGPT, Claude) connected to the signed-in account, and disconnecting one
// (backend src/mcp/connections.ts).

export type Connection = {
  clientId: string;
  name: string;
  connectedAt: string;
  lastUsedAt: string | null;
  scopes: string[];
  permissions: string[];
};
export type ConnectionActivity = { app: string; tool: string; status: 'ok' | 'error' | 'refused'; at: string };
export type Connections = { account: { email: string; name: string }; connections: Connection[]; activity: ConnectionActivity[] };

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { authFetchOptions } = await import('@/services/auth-client');
  const { credentials, headers } = await authFetchOptions();
  const res = await fetch(`${API_URL}/api/connections${path}`, { ...init, credentials, headers: { ...headers, 'Content-Type': 'application/json' } });
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error ?? (res.status === 401 ? 'Please sign in again.' : `The server said ${res.status}.`));
  return body;
}

export const fetchConnections = () => call<Connections>('');
export const disconnectApp = (clientId: string) => call<{ disconnected: true }>(`/${encodeURIComponent(clientId)}/disconnect`, { method: 'POST' });

export const connectionsKey = (userId: string | null) => ['ai-connections', userId] as const;

/** The signed-in user's connected AI apps (nothing for guests). */
export function useConnections(userId: string | null) {
  return useQuery({ queryKey: connectionsKey(userId), queryFn: fetchConnections, enabled: userId !== null, retry: 1 });
}

export function useDisconnect(userId: string | null) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: disconnectApp,
    onSuccess: () => client.invalidateQueries({ queryKey: connectionsKey(userId) }),
  });
}

/** What a tool name means, for the activity list. */
export const TOOL_LABELS: Record<string, string> = {
  get_user_learning_preferences: 'Read your learning preferences',
  generate_learning_path: 'Drafted a learning path',
  preview_learning_path: 'Previewed a learning path',
  create_learning_path: 'Saved a learning path',
  create_learning_schedule: 'Planned study sessions',
  create_learning_exercises: 'Added exercises',
  get_learning_progress: 'Read your learning progress',
  update_learning_path: 'Changed a learning path',
  create_deck: 'Made a deck',
  add_cards: 'Added cards',
  create_note: 'Wrote a note',
  get_study_stats: 'Read your study statistics',
};
