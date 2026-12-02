import { ACTIONS as CORE_ACTIONS, type Action } from './actions.ts';
import { PATH_ACTIONS } from './path-actions.ts';

/** Every action the app can call as POST /api/ai/<name> (see routes.ts). */
export const ACTIONS: Record<string, Action<unknown>> = { ...CORE_ACTIONS, ...PATH_ACTIONS };

export const ACTION_NAMES = Object.keys(ACTIONS);
