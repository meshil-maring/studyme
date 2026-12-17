import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { AccountError } from '../account/errors.ts';
import { createThrottle } from '../ai/throttle.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import { addUser, membersView, removeUser, renameUser, type MembersDeps } from './service.ts';

// /api/members — the users on the signed-in user's plan (household.ts, service.ts). Switching to one of
// them changes the session, so it is Better Auth's: POST /api/auth/members/switch { userId } (switch.ts).
//
//   GET    /            who is on the plan, its room, and whether the signed-in user may change who is
//   POST   /            { name }   the main account adds a user                           → 201, { added }
//   PATCH  /:id         { name }   the main account renames a user it added
//   DELETE /:id                    the main account removes a user it added, and everything in theirs
//
// Each answers with the plan's users as GET does.

const HOUR = 60 * 60 * 1000;
/** Users a main account may add and remove in an hour, together. */
const CHANGES_PER_HOUR = 20;

const nameRequest = z.object({ name: z.string().max(500) });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new AccountError('Bad request.', 400, 'bad_request');
  return parsed.data;
}

export function membersRoutes(deps: MembersDeps) {
  const changes = createThrottle(CHANGES_PER_HOUR, HOUR);
  const app = new Hono<SessionVars>();

  app.onError((error, c) => {
    if (error instanceof AccountError) {
      if (error.retryAfter) c.header('Retry-After', String(error.retryAfter));
      return c.json({ error: error.message, code: error.code }, error.status);
    }
    console.error('Members request failed:', error);
    return c.json({ error: 'Something went wrong. Please try again.', code: 'internal' }, 500);
  });

  app.use('*', requireSession(deps.auth));
  const me = (c: Context<SessionVars>) => c.get('session').user.id;
  const take = (userId: string) => {
    if (changes.take(userId)) return;
    const wait = changes.waitSeconds(userId);
    throw new AccountError(`Too many changes. Try again in ${Math.ceil(wait / 60)} minute(s).`, 429, 'rate_limited', wait);
  };

  app.get('/', async (c) => c.json(await membersView(deps, me(c))));
  app.post('/', async (c) => {
    const { name } = await parse(c, nameRequest);
    take(me(c));
    const added = await addUser(deps, me(c), name);
    return c.json({ ...(await membersView(deps, me(c))), added }, 201);
  });
  app.patch('/:id', async (c) => {
    const { name } = await parse(c, nameRequest);
    await renameUser(deps, me(c), c.req.param('id'), name);
    return c.json(await membersView(deps, me(c)));
  });
  app.delete('/:id', async (c) => {
    take(me(c));
    await removeUser(deps, me(c), c.req.param('id'));
    return c.json(await membersView(deps, me(c)));
  });

  return app;
}
