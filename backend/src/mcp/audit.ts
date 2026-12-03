import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { and, desc, eq, lt } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { mcpAuditLog, mcpPathDrafts } from '../db/schema.ts';

// The audit log of what AI apps did in each account through MCP: which app, which tool, whether it
// worked and the ids and counts it touched. Never the student's text: only top-level ids, numbers
// and true/false values of a tool's answer are kept.

export type AuditEntry = {
  userId: string;
  clientId: string | null;
  tool: string;
  status: 'ok' | 'error' | 'refused';
  detail?: Record<string, unknown> | null;
  durationMs?: number;
};

export async function audit(db: Db, entry: AuditEntry): Promise<void> {
  try {
    await db.insert(mcpAuditLog).values({
      userId: entry.userId,
      clientId: entry.clientId,
      tool: entry.tool.slice(0, 100),
      status: entry.status,
      detail: entry.detail ?? null,
      durationMs: Math.max(0, Math.round(entry.durationMs ?? 0)),
    });
  } catch (error) {
    // Never fail the student's request because the log couldn't be written.
    console.error('Could not write the MCP audit log:', error);
  }
}

/** Ids, counts and flags from a tool's answer: what it touched, without any of the text. */
export function auditDetail(result: CallToolResult): Record<string, unknown> | null {
  const first = result.content?.[0];
  if (result.isError || !first || first.type !== 'text') return null;
  let value: unknown;
  try {
    value = JSON.parse(first.text);
  } catch {
    return null;
  }
  if (Array.isArray(value)) return { items: value.length };
  if (typeof value !== 'object' || value === null) return null;
  const detail: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (typeof v === 'number' || typeof v === 'boolean') detail[key] = v;
    else if (typeof v === 'string' && /Id$/.test(key) && v.length <= 100) detail[key] = v;
    else if (Array.isArray(v)) detail[key] = v.length;
  }
  return Object.keys(detail).length ? detail : null;
}

/** The latest entries for a user, newest first (for the app's Connect AI screen). */
export async function recentActivity(db: Db, userId: string, limit = 20) {
  return db
    .select({ clientId: mcpAuditLog.clientId, tool: mcpAuditLog.tool, status: mcpAuditLog.status, createdAt: mcpAuditLog.createdAt })
    .from(mcpAuditLog)
    .where(eq(mcpAuditLog.userId, userId))
    .orderBy(desc(mcpAuditLog.createdAt), desc(mcpAuditLog.id))
    .limit(limit);
}

/** Removes audit entries older than `days` and roadmap drafts that expired unsaved. */
export async function pruneMcpRecords(db: Db, days: number, now: Date = new Date()): Promise<{ audit: number; drafts: number }> {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const removedAudit = await db.delete(mcpAuditLog).where(lt(mcpAuditLog.createdAt, cutoff)).returning({ id: mcpAuditLog.id });
  const removedDrafts = await db
    .delete(mcpPathDrafts)
    .where(and(lt(mcpPathDrafts.expiresAt, now.toISOString())))
    .returning({ id: mcpPathDrafts.id });
  return { audit: removedAudit.length, drafts: removedDrafts.length };
}
