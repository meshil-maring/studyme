import { useQuery } from '@tanstack/react-query';

import type { AiUsage } from '@/services/ai-api';
import { API_URL } from '@/services/api';
import { signedInFetchOptions } from '@/services/auth-fetch';

// The plans (backend src/plans/routes.ts): GET /api/plans lists every plan's terms, and
// GET /api/plans/mine says which one the signed-in student has and how much of it they use.
// Paid plans can't be bought in the app yet (PLACEHOLDER (Gate 4, billing): the server's side of Google
// Play billing is built and switched off, backend/docs/billing-design.md; the app has no Buy button).

/** A plan's terms: prices in paise (₹1 = 100), storage in MB, `mcpWritesPerDay: null` = no daily limit. */
export type Plan = {
  id: string;
  name: string;
  version: number;
  monthlyPaise: number;
  /** null: no yearly price (Free). */
  annualPaise: number | null;
  dailyCredits: number;
  mcpWritesPerDay: number | null;
  storageMb: number;
  /** Most unused AI credits that carry over to later days; 0 = none. */
  rolloverCap: number;
  ads: boolean;
  /** The people it is for, the main account included (services/members-api.ts); missing from a server from before. */
  maxUsers?: number;
  features: string[];
};

export type PlanList = { currency: string; plans: Plan[] };

/**
 * Where the plan comes from: none (Free), the free trial, given by StudyMeAI, free days from an offer
 * (services/offers-api.ts), or paid for through Google Play.
 */
export type PlanSource = 'free' | 'trial' | 'grant' | 'offer' | 'play';

export type MyPlan = {
  plan: Plan;
  source: PlanSource;
  /** When it ends (then Free), or the next payment is due when it `renews`; null when it doesn't end. */
  endsAt: string | null;
  /** Only for one paid for through Google Play: whether Google takes the next payment, and how often. */
  renews?: boolean;
  /**
   * Set for a user a main account added to its plan: that account, whose plan and use these are. Missing
   * from a server from before users on one plan.
   */
  sharedBy?: { id: string; name: string } | null;
  period?: 'monthly' | 'yearly' | null;
  usage: {
    ai: AiUsage;
    /** `keptUntil`: after it, the oldest files are deleted until the rest fit (a paid plan ended). */
    storage: { usedBytes: number; limitBytes: number; keptUntil?: string };
    /** Changes AI apps (ChatGPT, Claude) made today; `limit: null` = no daily limit. */
    mcp: { writesToday: number; limit: number | null; resetsAt: string };
  };
};

export class PlansApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'PlansApiError';
  }
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isPlan(v: unknown): v is Plan {
  const p = v as Plan | null;
  return (
    typeof p === 'object' &&
    p !== null &&
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    isNumber(p.monthlyPaise) &&
    (p.annualPaise === null || isNumber(p.annualPaise)) &&
    isNumber(p.dailyCredits) &&
    (p.mcpWritesPerDay === null || isNumber(p.mcpWritesPerDay)) &&
    isNumber(p.storageMb) &&
    isNumber(p.rolloverCap)
  );
}

export function isMyPlan(v: unknown): v is MyPlan {
  const m = v as MyPlan | null;
  return (
    typeof m === 'object' &&
    m !== null &&
    isPlan(m.plan) &&
    typeof m.source === 'string' &&
    isNumber(m.usage?.ai?.left) &&
    isNumber(m.usage?.ai?.limit) &&
    isNumber(m.usage?.storage?.usedBytes) &&
    isNumber(m.usage?.storage?.limitBytes) &&
    isNumber(m.usage?.mcp?.writesToday)
  );
}

const isPlanList = (v: unknown): v is PlanList => Array.isArray((v as PlanList | null)?.plans) && (v as PlanList).plans.every(isPlan);

async function get<T>(path: string, valid: (body: unknown) => body is T): Promise<T> {
  // Loaded when needed, so screens that only might use this don't load the sign-in client.
  const { credentials, headers } = await signedInFetchOptions();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/plans${path}`, { credentials, headers });
  } catch {
    throw new PlansApiError("Couldn't reach StudyMeAI. Check your connection and try again.", 0);
  }
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  if (res.status === 401) throw new PlansApiError('Please sign in again.', 401);
  // A server from before plans has no such route (404), or answers something else here.
  if (res.status === 404 || (res.ok && !valid(body))) throw new PlansApiError(NOT_LOADED, res.status);
  if (!res.ok || !valid(body)) throw new PlansApiError(body?.error ?? `The server said ${res.status}.`, res.status);
  return body;
}

const NOT_LOADED = "The plans couldn't be loaded. Try again later.";

/** Tries again only when the server couldn't be reached or failed, not when it answered. */
const retry = (failures: number, error: Error) => error instanceof PlansApiError && (error.status === 0 || error.status >= 500) && failures < 2;

export const fetchPlans = () => get('', isPlanList);
export const fetchMyPlan = () => get('/mine', isMyPlan);

export const planKeys = {
  all: ['plans'] as const,
  mine: (userId: string | null) => ['plans', 'mine', userId] as const,
};

/** Every plan's terms, cheapest first. */
export function usePlans() {
  return useQuery({ queryKey: planKeys.all, queryFn: fetchPlans, staleTime: 60 * 60 * 1000, retry });
}

/** The signed-in student's plan and what they have used of it today. Off for guests. */
export function useMyPlan(userId: string | null) {
  return useQuery({ queryKey: planKeys.mine(userId), queryFn: fetchMyPlan, enabled: userId !== null, staleTime: 30 * 1000, retry });
}
