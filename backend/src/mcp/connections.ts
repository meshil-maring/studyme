import { and, desc, eq, isNull, max } from 'drizzle-orm';
import { Hono } from 'hono';

import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import type { Db } from '../db/client.ts';
import { mcpAuditLog, oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken } from '../db/schema.ts';
import { recentActivity } from './audit.ts';

// The AI apps (ChatGPT, Claude) a signed-in user has connected, for the app's Connect AI screen:
//   GET  /api/connections                     each app, when it was connected and last used, what it may do
//   POST /api/connections/:clientId/disconnect takes the app's access away at once
// Disconnecting removes the user's consent and revokes the app's tokens; the MCP route checks the
// consent on every request, so even an access token that hasn't expired stops working.

/** What a connected app may do, in words (the same as the consent page says). */
export const PERMISSIONS = [
  'See your decks, notes, folders, tags and study statistics',
  'Add decks, cards and notes, and change or delete them when you ask',
  'See your learning paths and progress',
  'Create learning paths you approve, plan their study sessions, and add exercises and lessons',
];

export function connectionRoutes(db: Db, auth: Auth) {
  const app = new Hono<SessionVars>();
  app.use('*', requireSession(auth));

  app.get('/', async (c) => {
    const userId = c.get('session').user.id;
    const consents = await db
      .select({ clientId: oauthConsent.clientId, name: oauthClient.name, scopes: oauthConsent.scopes, createdAt: oauthConsent.createdAt })
      .from(oauthConsent)
      .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
      .where(eq(oauthConsent.userId, userId))
      .orderBy(desc(oauthConsent.createdAt));
    const lastUsed = await db
      .select({ clientId: mcpAuditLog.clientId, at: max(mcpAuditLog.createdAt) })
      .from(mcpAuditLog)
      .where(eq(mcpAuditLog.userId, userId))
      .groupBy(mcpAuditLog.clientId);
    const lastUsedOf = new Map(lastUsed.map((r) => [r.clientId, r.at]));
    const names = new Map(consents.map((r) => [r.clientId, r.name?.trim() || 'AI app']));
    const activity = await recentActivity(db, userId, 20);
    return c.json({
      account: { email: c.get('session').user.email, name: c.get('session').user.name },
      connections: consents.map((r) => ({
        clientId: r.clientId,
        name: names.get(r.clientId)!,
        connectedAt: new Date(r.createdAt).toISOString(),
        lastUsedAt: lastUsedOf.get(r.clientId) ?? null,
        scopes: r.scopes,
        permissions: PERMISSIONS,
      })),
      activity: activity.map((a) => ({ app: (a.clientId && names.get(a.clientId)) || 'AI app', tool: a.tool, status: a.status, at: a.createdAt })),
    });
  });

  app.post('/:clientId/disconnect', async (c) => {
    const userId = c.get('session').user.id;
    const clientId = c.req.param('clientId');
    const now = new Date();
    const removed = await db.transaction(async (tx) => {
      const gone = await tx
        .delete(oauthConsent)
        .where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
        .returning({ id: oauthConsent.id });
      await tx
        .update(oauthRefreshToken)
        .set({ revoked: now })
        .where(and(eq(oauthRefreshToken.userId, userId), eq(oauthRefreshToken.clientId, clientId), isNull(oauthRefreshToken.revoked)));
      await tx
        .update(oauthAccessToken)
        .set({ revoked: now })
        .where(and(eq(oauthAccessToken.userId, userId), eq(oauthAccessToken.clientId, clientId), isNull(oauthAccessToken.revoked)));
      return gone.length;
    });
    if (removed === 0) return c.json({ error: 'That app is not connected.' }, 404);
    return c.json({ disconnected: true });
  });

  return app;
}
