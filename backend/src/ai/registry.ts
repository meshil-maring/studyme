import { ACTIONS as CORE_ACTIONS, type Action } from './actions.ts';
import { HANDWRITING_ACTIONS } from './handwriting-actions.ts';
import { PATH_ACTIONS } from './path-actions.ts';
import { REMINDER_ACTIONS } from './reminder-actions.ts';
import { VOICE_ACTIONS } from './voice-actions.ts';

/** Every action the app can call as POST /api/ai/<name> (see routes.ts). */
export const ACTIONS: Record<string, Action<unknown>> = {
  ...CORE_ACTIONS,
  ...PATH_ACTIONS,
  ...REMINDER_ACTIONS,
  ...VOICE_ACTIONS,
  ...HANDWRITING_ACTIONS,
};

export const ACTION_NAMES = Object.keys(ACTIONS);
