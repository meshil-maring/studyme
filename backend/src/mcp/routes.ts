import { requireMcpAuth } from '@better-auth/mcp';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { createThrottle } from '../ai/throttle.ts';
import type { Auth } from '../auth/auth.ts';
import type { Db } from '../db/client.ts';
import { oauthClient, oauthConsent } from '../db/schema.ts';
import type { Env } from '../env.ts';
import { audit } from './audit.ts';
import { clientName } from './pages.ts';
import { PATH_READ_TOOLS } from './path-tools.ts';
import { REMINDER_READ_TOOLS } from './reminder-tools.ts';
import { createMcpServer, type McpOptions } from './tools.ts';

/** Tools that only read: every other tool call counts against the write limit. */
const READ_TOOLS = new Set(['get_study_stats', 'list_decks', 'get_deck', 'list_folders', 'list_notes', 'get_note', 'list_note_attachments', ...PATH_READ_TOOLS, ...REMINDER_READ_TOOLS]);

/** The tools/call names in a JSON-RPC message (or batch). */
async function toolCalls(request: Request): Promise<string[]> {
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  const messages = Array.isArray(body) ? body : [body];
  return messages.flatMap((m) => {
    const msg = m as { method?: unknown; params?: { name?: unknown } } | null;
    return msg?.method === 'tools/call' && typeof msg.params?.name === 'string' ? [msg.params.name] : [];
  });
}

/** Whether the user still allows this AI app (they can disconnect it in the app at any time). */
async function stillAllowed(db: Db, userId: string, clientId: string | null): Promise<boolean> {
  if (!clientId) return false;
  const [client] = await db.select({ disabled: oauthClient.disabled }).from(oauthClient).where(eq(oauthClient.clientId, clientId));
  if (!client || client.disabled) return false;
  const [consent] = await db
    .select({ id: oauthConsent.id })
    .from(oauthConsent)
    .where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
    .limit(1);
  return Boolean(consent);
}

const jsonRpcError = (status: number, message: string, headers: Record<string, string> = {}) =>
  Response.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }, { status, headers });

/**
 * The MCP server AI apps connect to, at {BETTER_AUTH_URL}/mcp (Streamable HTTP, stateless:
 * each request gets a fresh server). A request without a valid access token gets a 401 whose
 * WWW-Authenticate header points the app to /.well-known/oauth-protected-resource/mcp, which
 * is how ChatGPT and Claude find out where to sign the user in.
 *
 * On top of the token check: the user must still allow the app (disconnecting it in StudyMe
 * takes effect at once, even for access tokens not yet expired), and each user's requests are
 * limited per minute (MCP_PER_MINUTE, and MCP_WRITES_PER_MINUTE for tools that change things).
 */
export function mcpRoutes(db: Db, auth: Auth, env: Env, options: McpOptions) {
  const requests = createThrottle(env.mcp.perMinute);
  const writes = createThrottle(env.mcp.writesPerMinute);
  const unauthorized = (message: string) =>
    Response.json(
      { error: 'invalid_token', error_description: message },
      { status: 401, headers: { 'WWW-Authenticate': `Bearer error="invalid_token", error_description="${message}", resource_metadata="${env.baseURL}/.well-known/oauth-protected-resource/mcp"` } },
    );

  const handle = requireMcpAuth(
    auth,
    async (request, claims) => {
      if (typeof claims.sub !== 'string') return Response.json({ error: 'Token has no user.' }, { status: 401 });
      const userId = claims.sub;
      const clientId = typeof claims.azp === 'string' ? claims.azp : null;
      if (!(await stillAllowed(db, userId, clientId))) return unauthorized('This app was disconnected from StudyMe. Connect it again.');

      const calls = await toolCalls(request);
      const refuse = async (wait: number, what: string) => {
        for (const tool of calls.length ? calls : ['(request)']) await audit(db, { userId, clientId, tool, status: 'refused' });
        return jsonRpcError(429, `Too many ${what}. Try again in ${wait} seconds.`, { 'Retry-After': String(wait) });
      };
      if (!requests.take(userId)) return refuse(requests.waitSeconds(userId), 'requests');
      const changing = calls.filter((name) => !READ_TOOLS.has(name)).length;
      for (let i = 0; i < changing; i++) if (!writes.take(userId)) return refuse(writes.waitSeconds(userId), 'changes');

      const appName = (await clientName(db, clientId)) ?? 'AI';
      const server = createMcpServer(db, { userId, clientId, appName }, options);
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await server.connect(transport);
      return transport.handleRequest(request);
    },
    { resource: env.mcpResource },
  );

  // Room for an image sent as base64 (a third bigger than the file; upload_image takes up to twice the limit).
  const maxSize = Math.ceil((env.files.maxImageBytes * 8) / 3) + 4 * 1024 * 1024;
  return new Hono().all(
    '/',
    bodyLimit({ maxSize, onError: (c) => c.json({ error: 'The request is too big.' }, 413) }),
    (c) => handle(c.req.raw),
  );
}
