import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { decideReview } from '../src/account/avatar.ts';
import { checkDisplayName, isReservedName } from '../src/account/profile.ts';
import { AiError, type AiModel } from '../src/ai/model.ts';
import {
  accountAuditLog,
  accountTokens,
  adminActions,
  aiRequests,
  aiUsage,
  avatarModeration,
  creditBalances,
  creditLedger,
  files,
  planVersions,
  session,
  subscriptionEmails,
  syncedRows,
  user,
  userProfiles,
} from '../src/db/schema.ts';
import { addSubscription } from '../src/plans/service.ts';
import { startTrial } from '../src/plans/trial.ts';
import { createTestServer } from './helpers.ts';
import { jpeg } from './image-fixtures.ts';
import { callTool, connectWithRefresh, registerClient, useServer } from './mcp-client.ts';

// Account & profile management (src/account): profile, photos and their moderation, email and
// password changes, devices, privacy, and deleting the account.

/** What the fake vision models answer, by model name: scores, any other text, or an error. */
let answers: Record<string, Record<string, number> | string | Error> = {};
const SAFE = {};
const scores = (s: Record<string, number>) =>
  JSON.stringify({
    sexual: 0,
    sexual_minors: 0,
    violence_graphic: 0,
    self_harm: 0,
    hate_symbols: 0,
    harassment_threats: 0,
    illegal_abuse: 0,
    other_prohibited: 0,
    ...s,
  });
const seen: string[] = [];
const budgets: number[] = [];
const aiModel: AiModel = async (request) => {
  const system = String(request.messages[0]?.content ?? '');
  if (!system.includes('You check profile photos')) throw new Error('Only moderation in these tests.');
  seen.push(request.model);
  budgets.push(request.maxTokens);
  const answer = answers[request.model] ?? SAFE;
  if (answer instanceof Error) throw answer;
  return { text: typeof answer === 'string' ? answer : scores(answer), usage: { inputTokens: 100, outputTokens: 20, cost: 0.0001 } };
};

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer(
    {
      MODERATION_MODEL: 'vision-test',
      MODERATION_SECOND_MODEL: 'second-test',
      AVATAR_MAX_MB: '0.5',
      AVATAR_UPLOADS_PER_HOUR: '6',
      ACCOUNT_SENSITIVE_PER_HOUR: '20',
    },
    { aiModel },
  );
});
afterAll(() => server.close());
beforeEach(() => {
  answers = {};
  seen.length = 0;
  budgets.length = 0;
});

let n = 0;
const fresh = (name = 'student') => `${name}-${++n}@example.com`;
const PASSWORD = 'correct-horse-battery';

type Init = { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> };
async function call(path: string, { method = 'GET', body, cookie, headers = {} }: Init = {}) {
  const res = await server.request(path, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body === undefined ? undefined : body instanceof Uint8Array ? (body as BodyInit) : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as Record<string, any> | null;
  return { status: res.status, json: json!, res };
}

async function signIn(email: string, password = PASSWORD, userAgent?: string) {
  const res = await server.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: userAgent ? { 'User-Agent': userAgent } : {},
    body: JSON.stringify({ email, password }),
  });
  return { status: res.status, cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}

const emailsTo = (to: string) => server.emails.filter((e) => e.to === to);
const linkIn = (text: string, path: string) => text.match(new RegExp(`https?://\\S+${path}\\?token=([A-Za-z0-9_-]+)`))?.[1] ?? null;
const settle = () => new Promise((r) => setTimeout(r, 10));

/** A real photo: a plain colour, or two halves (left, right). */
async function photo(width: number, height: number, left = '#c08060', right?: string, format: 'jpeg' | 'png' | 'webp' = 'jpeg') {
  let image = sharp({ create: { width, height, channels: 3, background: right ?? left } });
  if (right) {
    const half = await sharp({ create: { width: Math.floor(width / 2), height, channels: 3, background: left } }).png().toBuffer();
    image = sharp(await image.composite([{ input: half, left: 0, top: 0 }]).png().toBuffer());
  }
  return format === 'jpeg' ? image.jpeg().toBuffer() : format === 'png' ? image.png().toBuffer() : image.webp().toBuffer();
}

const upload = (cookie: string, bytes: Uint8Array, type = 'image/jpeg', query = '') =>
  call(`/api/account/avatar${query}`, { method: 'POST', cookie, body: bytes, headers: { 'Content-Type': type } });

/** Downloads a link the profile gave (disk storage, served by this server). */
async function download(url: string) {
  const u = new URL(url);
  const res = await server.request(u.pathname + u.search);
  return Buffer.from(await res.arrayBuffer());
}

// --- profile ------------------------------------------------------------------------------

describe('display names', () => {
  it('tidies spaces and accepts names from any language', () => {
    expect(checkDisplayName('  Asha   Mehta ')).toBe('Asha Mehta');
    for (const name of ["Seán O'Brien", 'Zoë-Lou', '李小龍', 'José María', 'Anaïs', 'محمد علی', 'Nguyễn Văn An', 'J. R. R. Tolkien', 'Joe Root']) {
      expect(checkDisplayName(name)).toBe(name.normalize('NFC'));
    }
  });

  it('refuses empty, too short, too long and odd names', () => {
    for (const bad of ['', '   ', 'A', 'x'.repeat(51), '😀😀😀', 'Ann <script>', '1234', 'a‮b', 42]) {
      expect(() => checkDisplayName(bad)).toThrow();
    }
    expect(checkDisplayName('x'.repeat(50))).toHaveLength(50);
  });

  it('refuses names that pretend to be StudyMeAI or its staff', () => {
    for (const bad of ['StudyMe AI', 'Study Me Team', 'studymeai', 'Admin', 'ADM1N', 'Аdmin', 'System', 'Moderator Kim', 'Official Support', 'Ådmin']) {
      expect(isReservedName(bad), bad).toBe(true);
    }
    for (const ok of ['Badminton Fan', 'Modesty Blaise', 'Studious Me', 'Rootkit Fan', 'Supporto']) expect(isReservedName(ok), ok).toBe(false);
  });
});

describe('profile', () => {
  it('needs a signed-in user', async () => {
    expect((await call('/api/account/profile')).status).toBe(401);
    expect((await call('/api/account/profile', { method: 'PATCH', body: { name: 'Hacker' } })).status).toBe(401);
  });

  it('shows the profile and changes the display name everywhere', async () => {
    const email = fresh();
    const { cookie } = await server.signUp(email);
    const before = await call('/api/account/profile', { cookie });
    expect(before.status).toBe(200);
    expect(before.json).toMatchObject({ email, avatar: null, avatarReview: null, pendingEmail: null, signIn: { password: true, providers: [] } });
    expect(new Date(before.json.createdAt).getTime()).toBeGreaterThan(0);

    const changed = await call('/api/account/profile', { method: 'PATCH', cookie, body: { name: '  Asha   Mehta ' } });
    expect(changed.status).toBe(200);
    expect(changed.json.name).toBe('Asha Mehta');
    expect(changed.json.profileUpdatedAt).toBeTruthy();

    // The session (what the app and AI apps read) has it too.
    const sessionRes = await server.request('/api/auth/get-session', { headers: { Cookie: cookie } });
    expect(((await sessionRes.json()) as { user: { name: string } }).user.name).toBe('Asha Mehta');
    const events = await server.db.select().from(accountAuditLog).where(eq(accountAuditLog.userId, before.json.id));
    expect(events.map((e) => e.event)).toContain('profile.name_changed');
  });

  it('refuses bad names with a message', async () => {
    const { cookie } = await server.signUp(fresh());
    for (const name of ['', '   ', 'x'.repeat(51), 'StudyMe Support']) {
      const res = await call('/api/account/profile', { method: 'PATCH', cookie, body: { name } });
      expect(res.status, name).toBe(400);
      expect(res.json.error).toBeTruthy();
    }
  });

  it("closes Better Auth's own update-user route, so its checks can't be skipped", async () => {
    const { cookie } = await server.signUp(fresh());
    const res = await server.request('/api/auth/update-user', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({ name: 'Admin', image: 'https://evil.example/x.png' }),
    });
    expect(res.status).toBe(404);
  });
});

// --- profile photos ---------------------------------------------------------------------------

describe('profile photos', () => {
  it('approves a normal portrait, re-encodes it without metadata, and shows it only to its owner', async () => {
    const { cookie, user: owner } = await server.signUp(fresh());
    const original = await sharp(await photo(800, 600)).withMetadata({ orientation: 1, exif: { IFD0: { Copyright: 'secret-gps' } } }).jpeg().toBuffer();
    expect((await sharp(original).metadata()).exif).toBeTruthy();

    const res = await upload(cookie, original);
    expect(res.status).toBe(200);
    expect(res.json.status).toBe('approved');
    expect(res.json).not.toHaveProperty('scores');
    expect(seen).toEqual(['vision-test']);
    // Thinking models reason before the JSON; a small budget cut most answers off (seen with Nemotron).
    expect(Math.min(...budgets)).toBeGreaterThanOrEqual(2000);
    const avatar = res.json.profile.avatar;
    expect(avatar.url).toBeTruthy();

    const stored = await download(avatar.url);
    const meta = await sharp(stored).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 512, height: 512 });
    expect(meta.exif).toBeUndefined();
    expect(stored.includes(Buffer.from('secret-gps'))).toBe(false);
    expect(await sharp(await download(avatar.thumbUrl)).metadata()).toMatchObject({ width: 128, height: 128 });

    // Not an attachment: it isn't in the files table, so no other route hands out links to it.
    const [profile] = await server.db.select().from(userProfiles).where(eq(userProfiles.userId, owner.id));
    expect(profile.avatarKey).toMatch(new RegExp(`^a/${owner.id}/`));
    expect(await server.db.select().from(files).where(eq(files.key, profile.avatarKey!))).toHaveLength(0);

    // Someone else sees their own (empty) profile and can't get a link to this photo.
    const other = await server.signUp(fresh());
    expect((await call('/api/account/profile', { cookie: other.cookie })).json.avatar).toBeNull();
    const links = await call('/api/files/download-urls', { method: 'POST', cookie: other.cookie, body: { keys: [profile.avatarKey] } });
    expect(links.json.urls).toEqual({});

    const [decision] = await server.db.select().from(avatarModeration).where(eq(avatarModeration.userId, owner.id));
    expect(decision).toMatchObject({ status: 'approved', reason: null, checkedBy: 'ai:vision-test' });
    expect(decision.imageHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps the square the student cropped, from the upright photo', async () => {
    const { cookie } = await server.signUp(fresh());
    // Left half red, right half blue; keep the right half.
    const res = await upload(cookie, await photo(400, 200, '#ff0000', '#0000ff', 'png'), 'image/png', '?x=0.5&y=0&size=1');
    expect(res.status).toBe(200);
    const { data } = await sharp(await download(res.json.profile.avatar.url)).raw().toBuffer({ resolveWithObject: true });
    expect(data[2]).toBeGreaterThan(200); // blue
    expect(data[0]).toBeLessThan(50);

    // A photo taken sideways (EXIF orientation 6) is turned upright before cropping.
    const sideways = await sharp(await photo(400, 200, '#ff0000', '#0000ff', 'png')).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const top = await upload(cookie, sideways, 'image/jpeg', '?x=0&y=0&size=1');
    expect(top.status).toBe(200);
    const upright = await sharp(await download(top.json.profile.avatar.url)).raw().toBuffer({ resolveWithObject: true });
    expect(upright.data[0]).toBeGreaterThan(200); // red is on top once upright

    // A crop reaching past the edge is moved back inside; a zoomed-in one keeps less of the photo.
    const pastEdge = await upload(cookie, await photo(400, 200, '#ff0000', '#0000ff', 'png'), 'image/png', '?x=0.9&y=0.5&size=0.7');
    expect(pastEdge.status).toBe(200);
    const corner = await sharp(await download(pastEdge.json.profile.avatar.url)).raw().toBuffer({ resolveWithObject: true });
    expect(corner.data[2]).toBeGreaterThan(200);
    for (const bad of ['?x=0&y=0', '?x=2&y=0&size=1', '?x=0&y=0&size=0', '?x=-1&y=0&size=1', '?x=a&y=0&size=1']) {
      expect((await upload(cookie, await photo(400, 200), 'image/jpeg', bad)).json.code, bad).toBe('bad_crop');
    }
  });

  it('accepts JPG, PNG and WebP, judged by their bytes', async () => {
    const { cookie } = await server.signUp(fresh());
    expect((await upload(cookie, await photo(300, 300, '#336699', undefined, 'png'), 'image/png')).status).toBe(200);
    expect((await upload(cookie, await photo(300, 300, '#336699', undefined, 'webp'), 'image/webp')).status).toBe(200);
    // No type given: the bytes decide.
    expect((await upload(cookie, await photo(300, 300), 'application/octet-stream')).status).toBe(200);
  });

  it('refuses files that are not real, supported, whole images of a usable size', async () => {
    const { cookie } = await server.signUp(fresh());
    const text = await upload(cookie, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png');
    expect([text.status, text.json.code]).toEqual([415, 'unsupported_image']);

    const gif = await upload(cookie, Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary'), 'image/gif');
    expect(gif.status).toBe(415);

    const lying = await upload(cookie, await photo(300, 300), 'image/png'); // a JPEG that says it is a PNG
    expect(lying.status).toBe(415);

    const damaged = await upload(cookie, jpeg(400, 400)); // a JPEG header with no picture
    expect([damaged.status, damaged.json.code]).toEqual([415, 'damaged_image']);

    const tiny = await upload(cookie, await photo(64, 64));
    expect([tiny.status, tiny.json.code]).toEqual([400, 'too_small']);

    const noise = Buffer.from(Array.from({ length: 700 * 700 * 3 }, () => Math.floor(Math.random() * 256)));
    const huge = await sharp(noise, { raw: { width: 700, height: 700, channels: 3 } }).png().toBuffer();
    expect(huge.length).toBeGreaterThan(0.5 * 1024 * 1024);
    const big = await upload(cookie, huge, 'image/png');
    expect(big.status).toBe(413);

    expect(seen).toEqual([]); // nothing reached moderation
    expect((await call('/api/account/profile', { cookie })).json.avatar).toBeNull();
  });

  it('rejects sexual content and keeps nothing of it', async () => {
    const { cookie, user: owner } = await server.signUp(fresh());
    answers['vision-test'] = { sexual: 0.97 };
    const res = await upload(cookie, await photo(300, 300));
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ status: 'rejected', reason: 'sexual' });
    expect(res.json.message).toBe('This image contains explicit sexual content and cannot be used as a profile photo.');
    expect(res.json.profile.avatar).toBeNull();
    const [profile] = await server.db.select().from(userProfiles).where(eq(userProfiles.userId, owner.id));
    expect(profile?.avatarKey ?? null).toBeNull();
    const [decision] = await server.db.select().from(avatarModeration).where(eq(avatarModeration.userId, owner.id));
    expect(decision).toMatchObject({ status: 'rejected', reason: 'sexual', storageKey: null });
  });

  it('rejects graphic violence, and keeps the photo the student already had', async () => {
    const { cookie } = await server.signUp(fresh());
    const first = await upload(cookie, await photo(300, 300));
    const before = first.json.profile.avatar.url;
    answers['vision-test'] = { violence_graphic: 0.9, sexual: 0.1 };
    const res = await upload(cookie, await photo(300, 300, '#880000'));
    expect(res.json).toMatchObject({ status: 'rejected', reason: 'violence_graphic' });
    expect(res.json.message).toBe('This image contains graphic violence and cannot be used as a profile photo.');
    expect(new URL(res.json.profile.avatar.url).pathname).toBe(new URL(before).pathname);
  });

  it('rejects anything sexual involving children at the lower threshold', async () => {
    const { cookie } = await server.signUp(fresh());
    answers['vision-test'] = { sexual_minors: 0.45 };
    expect((await upload(cookie, await photo(300, 300))).json).toMatchObject({ status: 'rejected', reason: 'sexual_minors' });
  });

  it('asks a second model when unsure, and its clear answer decides', async () => {
    const { cookie } = await server.signUp(fresh());
    answers['vision-test'] = { sexual: 0.5 };
    answers['second-test'] = { sexual: 0.05 };
    const ok = await upload(cookie, await photo(300, 300));
    expect(ok.json.status).toBe('approved');
    expect(seen).toEqual(['vision-test', 'second-test']);

    answers['second-test'] = { sexual: 0.95 };
    expect((await upload(cookie, await photo(300, 300))).json).toMatchObject({ status: 'rejected', reason: 'sexual' });
  });

  it('holds a photo for review when both checks are unsure, and shows it only once a person approves it', async () => {
    const { cookie, user: owner } = await server.signUp(fresh());
    answers['vision-test'] = { violence_graphic: 0.5 };
    answers['second-test'] = "I can't help with that.";
    const res = await upload(cookie, await photo(300, 300));
    expect(res.status).toBe(202);
    expect(res.json.status).toBe('review');
    expect(res.json.message).toMatch(/couldn't verify this image/);
    expect(res.json.profile.avatar).toBeNull();
    expect(res.json.profile.avatarReview.submittedAt).toBeTruthy();

    const [row] = await server.db.select().from(avatarModeration).where(eq(avatarModeration.userId, owner.id));
    expect(row).toMatchObject({ status: 'review', reason: 'violence_graphic' });
    expect(row.storageKey).toMatch(new RegExp(`^a/${owner.id}/r-`));
    expect(await server.storage.read(row.storageKey!)).not.toBeNull();

    expect(await decideReview({ db: server.db, storage: server.storage, config: server.env.account }, row.id, 'approve', 'Test reviewer')).toBe('approved');
    const after = (await call('/api/account/profile', { cookie })).json;
    expect(after.avatar.url).toBeTruthy();
    expect(after.avatarReview).toBeNull();
    expect(await server.storage.read(row.storageKey!)).toBeNull();
    const [reviewed] = await server.db.select().from(avatarModeration).where(eq(avatarModeration.id, row.id));
    expect(reviewed).toMatchObject({ status: 'review_approved', reviewedBy: 'Test reviewer', storageKey: null });
  });

  it('throws away a photo a person rejects', async () => {
    const { cookie, user: owner } = await server.signUp(fresh());
    answers['vision-test'] = 'not json at all';
    answers['second-test'] = 'still not json';
    expect((await upload(cookie, await photo(300, 300))).json.status).toBe('review');
    const [row] = await server.db.select().from(avatarModeration).where(eq(avatarModeration.userId, owner.id));
    await decideReview({ db: server.db, storage: server.storage, config: server.env.account }, row.id, 'reject', 'Test reviewer');
    const after = (await call('/api/account/profile', { cookie })).json;
    expect([after.avatar, after.avatarReview]).toEqual([null, null]);
    expect(await server.storage.read(row.storageKey!)).toBeNull();
  });

  it("refuses photos when moderation can't run, instead of letting them through", async () => {
    const { cookie } = await server.signUp(fresh());
    answers['vision-test'] = new AiError('The AI assistant is not set up on this server yet.', 503);
    const res = await upload(cookie, await photo(300, 300));
    expect([res.status, res.json.code]).toEqual([503, 'moderation_unavailable']);
    expect((await call('/api/account/profile', { cookie })).json.avatar).toBeNull();
  });

  it('replaces and removes photos, deleting the old files', async () => {
    const { cookie, user: owner } = await server.signUp(fresh());
    await upload(cookie, await photo(300, 300));
    const [first] = await server.db.select().from(userProfiles).where(eq(userProfiles.userId, owner.id));
    await upload(cookie, await photo(300, 300, '#224466'));
    const [second] = await server.db.select().from(userProfiles).where(eq(userProfiles.userId, owner.id));
    expect(second.avatarKey).not.toBe(first.avatarKey);
    expect(await server.storage.read(first.avatarKey!)).toBeNull();
    expect(await server.storage.read(`${first.avatarKey}-sm`)).toBeNull();

    const removed = await call('/api/account/avatar', { method: 'DELETE', cookie });
    expect(removed.status).toBe(200);
    expect(removed.json.avatar).toBeNull();
    expect(await server.storage.read(second.avatarKey!)).toBeNull();
  });

  it('limits how many photos one student can upload in an hour', async () => {
    const { cookie } = await server.signUp(fresh());
    const image = await photo(300, 300);
    for (let i = 0; i < 6; i++) expect((await upload(cookie, image)).status).toBe(200);
    const limited = await upload(cookie, image);
    expect(limited.status).toBe(429);
    expect(limited.res.headers.get('Retry-After')).toBeTruthy();
  });

  it('needs a signed-in user', async () => {
    expect((await upload('', await photo(300, 300))).status).toBe(401);
    expect((await call('/api/account/avatar', { method: 'DELETE' })).status).toBe(401);
  });
});

// --- email ------------------------------------------------------------------------------------

describe('changing the email', () => {
  it('needs the password, then confirms the new address before using it', async () => {
    const oldEmail = fresh('old');
    const newEmail = fresh('new');
    const { cookie, user: owner } = await server.signUp(oldEmail);

    expect((await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail } })).json.code).toBe('password_required');
    expect((await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail, password: 'wrong-password-x' } })).status).toBe(403);

    const res = await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail: ` ${newEmail.toUpperCase()} `, password: PASSWORD } });
    expect(res.status).toBe(200);
    expect(res.json.newEmail).toBe(newEmail);
    await settle();

    // Nothing has changed yet: the old address still signs in, the new one doesn't.
    expect((await call('/api/account/profile', { cookie })).json).toMatchObject({ email: oldEmail, pendingEmail: { email: newEmail } });
    expect((await signIn(newEmail)).status).toBe(401);

    const [confirmMail] = emailsTo(newEmail);
    expect(confirmMail.subject).toBe('Confirm your new StudyMeAI email');
    const [notice] = emailsTo(oldEmail);
    expect(notice.subject).toBe('Your StudyMeAI email is being changed');
    expect(notice.text).not.toContain(newEmail); // only a masked hint
    const token = linkIn(confirmMail.text, '/account/verify-email')!;
    expect(token).toBeTruthy();

    // Opening the page changes nothing; its button does.
    const page = await server.request(`/account/verify-email?token=${token}`);
    expect(await page.text()).toContain('Confirm new email');
    expect(page.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect((await call('/api/account/profile', { cookie })).json.email).toBe(oldEmail);

    const verified = await call('/api/account/email/verify', { method: 'POST', body: { token } });
    expect(verified.status).toBe(200);
    await settle();

    const [row] = await server.db.select().from(user).where(eq(user.id, owner.id));
    expect(row).toMatchObject({ email: newEmail, emailVerified: true });
    const session = await (await server.request('/api/auth/get-session', { headers: { Cookie: cookie } })).json();
    expect((session as { user: { email: string } }).user.email).toBe(newEmail);
    expect((await signIn(newEmail)).status).toBe(200);
    expect((await signIn(oldEmail)).status).toBe(401);
    expect(emailsTo(oldEmail).map((e) => e.subject)).toContain('Your StudyMeAI email was changed');
    expect((await call('/api/account/profile', { cookie })).json.pendingEmail).toBeNull();

    // The link works once.
    expect((await call('/api/account/email/verify', { method: 'POST', body: { token } })).status).toBe(410);
  });

  it("answers the same for an address that already has an account, and can't take it over", async () => {
    const taken = fresh('taken');
    await server.signUp(taken);
    const asker = fresh('asker');
    const { cookie } = await server.signUp(asker);
    const free = await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail: fresh('free'), password: PASSWORD } });
    const used = await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail: taken, password: PASSWORD } });
    expect(used.status).toBe(free.status);
    expect(Object.keys(used.json).sort()).toEqual(Object.keys(free.json).sort());
    await settle();
    const mails = emailsTo(taken);
    expect(mails.map((m) => m.subject)).toEqual(['Someone tried to use your email on StudyMeAI']);
    expect(linkIn(mails[0].text, '/account/verify-email')).toBeNull();
    expect((await call('/api/account/profile', { cookie })).json.email).toBe(asker);
  });

  it('refuses an address someone took while the link was waiting', async () => {
    const { cookie } = await server.signUp(fresh());
    const target = fresh('race');
    await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail: target, password: PASSWORD } });
    await settle();
    const token = linkIn(emailsTo(target)[0].text, '/account/verify-email')!;
    await server.signUp(target);
    const res = await call('/api/account/email/verify', { method: 'POST', body: { token } });
    expect([res.status, res.json.code]).toEqual([409, 'email_taken']);
  });

  it('expires links, and a newer request replaces the older link', async () => {
    const { cookie, user: owner } = await server.signUp(fresh());
    const first = fresh('first');
    await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail: first, password: PASSWORD } });
    const second = fresh('second');
    await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail: second, password: PASSWORD } });
    await settle();
    const oldToken = linkIn(emailsTo(first)[0].text, '/account/verify-email')!;
    expect((await call('/api/account/email/verify', { method: 'POST', body: { token: oldToken } })).status).toBe(410);

    const token = linkIn(emailsTo(second)[0].text, '/account/verify-email')!;
    await server.db.update(accountTokens).set({ expiresAt: new Date(Date.now() - 1000).toISOString() }).where(eq(accountTokens.userId, owner.id));
    const expired = await call('/api/account/email/verify', { method: 'POST', body: { token } });
    expect([expired.status, expired.json.code]).toEqual([410, 'expired']);
    expect(await (await server.request('/account/verify-email?token=nope')).text()).toContain('This link has expired');
    // Only hashes are stored.
    const rows = await server.db.select().from(accountTokens).where(eq(accountTokens.userId, owner.id));
    expect(rows.every((r) => r.tokenHash !== token && /^[0-9a-f]{64}$/.test(r.tokenHash))).toBe(true);
  });

  it('can be stopped from the old address, or in the app', async () => {
    const oldEmail = fresh();
    const { cookie } = await server.signUp(oldEmail);
    const target = fresh('stop');
    await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail: target, password: PASSWORD } });
    await settle();
    const cancelToken = linkIn(emailsTo(oldEmail).at(-1)!.text, '/account/cancel-email-change')!;
    expect(await (await server.request(`/account/cancel-email-change?token=${cancelToken}`)).text()).toContain('Stop the change');
    expect((await call('/api/account/email/cancel', { method: 'POST', body: { token: cancelToken } })).status).toBe(200);
    const token = linkIn(emailsTo(target)[0].text, '/account/verify-email')!;
    expect((await call('/api/account/email/verify', { method: 'POST', body: { token } })).status).toBe(410);

    await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail: fresh('again'), password: PASSWORD } });
    expect((await call('/api/account/profile', { cookie })).json.pendingEmail).not.toBeNull();
    expect((await call('/api/account/email/cancel', { method: 'POST', cookie, body: {} })).status).toBe(200);
    expect((await call('/api/account/profile', { cookie })).json.pendingEmail).toBeNull();
    expect((await call('/api/account/email/cancel', { method: 'POST', body: {} })).status).toBe(401);
  });

  it('refuses the same or an invalid address', async () => {
    const email = fresh();
    const { cookie } = await server.signUp(email);
    expect((await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail: email, password: PASSWORD } })).json.code).toBe('same_email');
    expect((await call('/api/account/email/change', { method: 'POST', cookie, body: { newEmail: 'not-an-email', password: PASSWORD } })).json.code).toBe('invalid_email');
    expect((await call('/api/account/email/change', { method: 'POST', body: { newEmail: fresh(), password: PASSWORD } })).status).toBe(401);
  });
});

// --- password ---------------------------------------------------------------------------------

describe('changing the password', () => {
  const change = (cookie: string, body: Record<string, unknown>) =>
    call('/api/account/password/change', { method: 'POST', cookie, body: { currentPassword: PASSWORD, confirmPassword: body.newPassword, ...body } });

  it('changes it, tells the student, and can sign out other devices while keeping this one', async () => {
    const email = fresh();
    const { cookie } = await server.signUp(email);
    const other = await signIn(email);
    const res = await change(cookie, { newPassword: 'a whole new passphrase', signOutOtherDevices: true });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ changed: true, signedOutOthers: 1 });
    expect((await signIn(email, 'a whole new passphrase')).status).toBe(200);
    expect((await signIn(email)).status).toBe(401);
    expect(await (await server.request('/api/auth/get-session', { headers: { Cookie: other.cookie } })).json()).toBeNull();
    expect(await (await server.request('/api/auth/get-session', { headers: { Cookie: cookie } })).json()).not.toBeNull();
    await settle();
    expect(emailsTo(email).map((e) => e.subject)).toContain('Your StudyMeAI password was changed');
    const profile = (await call('/api/account/profile', { cookie })).json;
    expect(profile.signIn.lastPasswordChange).toBeTruthy();
  });

  it('keeps other devices signed in unless asked', async () => {
    const email = fresh();
    const { cookie } = await server.signUp(email);
    const other = await signIn(email);
    expect((await change(cookie, { newPassword: 'another long passphrase' })).json.signedOutOthers).toBe(0);
    expect(await (await server.request('/api/auth/get-session', { headers: { Cookie: other.cookie } })).json()).not.toBeNull();
  });

  it('refuses a wrong current password, a mismatch, and weak or common passwords', async () => {
    const email = fresh('weak');
    const { cookie } = await server.signUp(email);
    expect((await change(cookie, { currentPassword: 'not-my-password', newPassword: 'a whole new passphrase' })).json.code).toBe('wrong_password');
    expect((await change(cookie, { newPassword: 'a whole new passphrase', confirmPassword: 'a whole new passphrasE' })).json.code).toBe('password_mismatch');
    for (const weak of ['short-one', 'password1234', 'Password2024!!', '123456789012', 'aaaaaaaaaaaaaaa', 'abcdefghijklmn', email]) {
      const res = await change(cookie, { newPassword: weak });
      expect(res.json.code, weak).toBe('weak_password');
    }
    expect((await change(cookie, { newPassword: PASSWORD })).json.code).toBe('same_password');
    expect((await signIn(email)).status).toBe(200); // unchanged
  });

  it('accepts long passphrases with any characters', async () => {
    const { cookie } = await server.signUp(fresh());
    expect((await change(cookie, { newPassword: 'ünïcödé paßwört 🦊 with spaces' })).status).toBe(200);
  });

  it('needs a signed-in user, and the auth route itself is closed', async () => {
    expect((await call('/api/account/password/change', { method: 'POST', body: { currentPassword: PASSWORD, newPassword: 'x'.repeat(20), confirmPassword: 'x'.repeat(20) } })).status).toBe(401);
    const { cookie } = await server.signUp(fresh());
    const direct = await server.request('/api/auth/change-password', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({ currentPassword: PASSWORD, newPassword: 'skipping the checks' }),
    });
    expect(direct.status).toBe(404);
  });

  it('applies the same rules when signing up and resetting', async () => {
    const tooShort = await server.request('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ email: fresh(), password: 'elevenchars', name: 'Kim' }) });
    expect(tooShort.status).toBe(400);
    const common = await server.request('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ email: fresh(), password: 'password12345', name: 'Kim' }) });
    expect(common.status).toBe(400);
    expect(((await common.json()) as { message: string }).message).toMatch(/too easy to guess|too common/);
  });

  it('sends a set-password link to accounts without a password', async () => {
    const email = fresh('social');
    const { cookie, user: owner } = await server.signUp(email);
    // As if they had signed up with Google: no password on the account.
    await server.db.execute(sql`UPDATE account SET password = NULL WHERE user_id = ${owner.id}`);
    const profile = (await call('/api/account/profile', { cookie })).json;
    expect(profile.signIn.password).toBe(false);
    expect((await change(cookie, { newPassword: 'a whole new passphrase' })).json.code).toBe('no_password');
    const sent = await call('/api/account/password/reset', { method: 'POST', cookie });
    expect(sent.json.sentTo).toBe(email);
    await settle();
    expect(emailsTo(email).map((e) => e.subject)).toContain('Reset your StudyMeAI password');
  });
});

// --- devices ---------------------------------------------------------------------------------

describe('devices', () => {
  it('lists signed-in devices without their tokens, and signs one or all others out', async () => {
    const email = fresh();
    const { cookie } = await server.signUp(email);
    const phone = await signIn(email, PASSWORD, 'okhttp/4.12.0');
    const laptop = await signIn(email, PASSWORD, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36');

    const listed = await call('/api/account/sessions', { cookie });
    expect(listed.json.sessions).toHaveLength(3);
    expect(listed.json.sessions[0].current).toBe(true);
    expect(listed.json.sessions.map((s: { device: string }) => s.device)).toEqual(
      expect.arrayContaining(['StudyMeAI app on Android', 'Chrome on Windows']),
    );
    expect(JSON.stringify(listed.json)).not.toMatch(/token/i);

    const phoneSession = listed.json.sessions.find((s: { device: string }) => s.device === 'StudyMeAI app on Android');
    expect((await call(`/api/account/sessions/${phoneSession.id}`, { method: 'DELETE', cookie })).status).toBe(200);
    expect(await (await server.request('/api/auth/get-session', { headers: { Cookie: phone.cookie } })).json()).toBeNull();

    const current = listed.json.sessions[0];
    expect((await call(`/api/account/sessions/${current.id}`, { method: 'DELETE', cookie })).json.code).toBe('current_session');

    expect((await call('/api/account/sessions/revoke-others', { method: 'POST', cookie })).json.signedOut).toBe(1);
    expect(await (await server.request('/api/auth/get-session', { headers: { Cookie: laptop.cookie } })).json()).toBeNull();
    expect((await call('/api/account/security', { cookie })).json.sessions).toHaveLength(1);
  });

  it("can't sign out someone else's device", async () => {
    const victim = fresh('victim');
    await server.signUp(victim);
    const { cookie } = await server.signUp(fresh('attacker'));
    const [victimRow] = await server.db.select({ id: session.id }).from(session).innerJoin(user, eq(user.id, session.userId)).where(eq(user.email, victim));
    expect((await call(`/api/account/sessions/${victimRow.id}`, { method: 'DELETE', cookie })).status).toBe(404);
    expect(await server.db.select().from(session).where(eq(session.id, victimRow.id))).toHaveLength(1);
  });
});

// --- privacy -------------------------------------------------------------------------------------

describe('privacy & notifications', () => {
  it('sends sign-in alerts only to students who turn them on', async () => {
    const email = fresh();
    const { cookie } = await server.signUp(email);
    await signIn(email);
    await settle();
    expect(emailsTo(email).filter((e) => e.subject.startsWith('New sign-in'))).toHaveLength(0);

    const res = await call('/api/account/privacy', { method: 'PATCH', cookie, body: { signInAlerts: true } });
    expect(res.json.privacy).toEqual({ signInAlerts: true });
    await signIn(email, PASSWORD, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15');
    await settle();
    const alerts = emailsTo(email).filter((e) => e.subject.startsWith('New sign-in'));
    expect(alerts).toHaveLength(1);
    expect(alerts[0].text).toContain('Safari on Mac');
  });
});

// --- deleting the account -----------------------------------------------------------------------------

/** How many rows of each table hold `text` anywhere (an id or an email): the whole database, every column. */
async function rowsHolding(text: string): Promise<Record<string, number>> {
  const tables = await server.db.execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
  );
  const found: Record<string, number> = {};
  for (const { name } of tables.rows) {
    const { rows } = await server.db.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(name)} as r where position(${text} in r::text) > 0`);
    if (rows[0].n > 0) found[name] = rows[0].n;
  }
  return found;
}

describe('deleting the account', () => {
  it('takes typing DELETE, the password and the emailed link, then removes everything', async () => {
    const email = fresh('leaving');
    const { cookie, user: owner } = await server.signUp(email);
    // Some data: a synced deck, an attachment file and a profile photo.
    await call('/api/sync', {
      method: 'POST',
      cookie,
      body: { cursor: 0, changes: [{ table: 'decks', id: 'd1', data: { id: 'd1', name: 'Biology' }, modifiedAt: new Date().toISOString() }] },
    });
    const fileKey = `u/${owner.id}/att-1`;
    await server.storage.put(fileKey, new Uint8Array([1, 2, 3]), 'image/png');
    await server.db.insert(files).values({ key: fileKey, userId: owner.id, size: 3, mimeType: 'image/png', uploadedAt: new Date().toISOString() });
    await upload(cookie, await photo(300, 300));
    const [profile] = await server.db.select().from(userProfiles).where(eq(userProfiles.userId, owner.id));

    expect((await call('/api/account/delete/request', { method: 'POST', cookie, body: { confirmation: 'delete', password: PASSWORD } })).json.code).toBe('confirmation_required');
    expect((await call('/api/account/delete/request', { method: 'POST', cookie, body: { confirmation: 'DELETE', password: 'wrong-password-here' } })).status).toBe(403);
    const requested = await call('/api/account/delete/request', { method: 'POST', cookie, body: { confirmation: 'DELETE', password: PASSWORD } });
    expect(requested.status).toBe(200);
    expect(requested.json.sentTo).not.toBe(email); // masked
    expect((await call('/api/account/security', { cookie })).json.pendingDeletion).not.toBeNull();
    await settle();

    // Nothing is deleted yet.
    expect(await server.db.select().from(user).where(eq(user.id, owner.id))).toHaveLength(1);
    const token = linkIn(emailsTo(email).find((e) => e.subject.startsWith('Confirm deleting'))!.text, '/account/delete-account')!;
    const pageHtml = await (await server.request(`/account/delete-account?token=${token}`)).text();
    expect(pageHtml).toContain('Delete my account for good');
    expect(await server.db.select().from(user).where(eq(user.id, owner.id))).toHaveLength(1);

    const confirmed = await call('/api/account/delete/confirm', { method: 'POST', body: { token } });
    expect(confirmed.status).toBe(200);
    await settle();

    expect(await server.db.select().from(user).where(eq(user.id, owner.id))).toHaveLength(0);
    expect(await server.db.select().from(syncedRows).where(eq(syncedRows.userId, owner.id))).toHaveLength(0);
    expect(await server.db.select().from(files).where(eq(files.userId, owner.id))).toHaveLength(0);
    expect(await server.db.select().from(session).where(eq(session.userId, owner.id))).toHaveLength(0);
    expect(await server.storage.read(fileKey)).toBeNull();
    expect(await server.storage.read(profile.avatarKey!)).toBeNull();
    expect(await (await server.request('/api/auth/get-session', { headers: { Cookie: cookie } })).json()).toBeNull();
    expect((await signIn(email)).status).toBe(401);
    expect(emailsTo(email).map((e) => e.subject)).toContain('Your StudyMeAI account was deleted');

    // The audit keeps that it happened, without the email.
    const events = await server.db.select().from(accountAuditLog).where(eq(accountAuditLog.userId, owner.id));
    const deleted = events.find((e) => e.event === 'account.deleted')!;
    expect(deleted.detail).toMatchObject({ storageFailures: 0 });
    expect(JSON.stringify(events)).not.toContain(email);

    // The link works once.
    expect((await call('/api/account/delete/confirm', { method: 'POST', body: { token } })).status).toBe(410);
  });

  it("takes the plan, AI credits and AI apps with it: after, only the audit log and photo checks hold the account's id, and its email only what it did as an admin", async () => {
    useServer(server);
    const email = fresh('leaving');
    const adminEmail = fresh('admin');
    const { cookie, user: leaving } = await server.signUp(email);
    const { user: staying } = await server.signUp(fresh('staying'));
    const { user: admin } = await server.signUp(adminEmail);
    const today = new Date().toISOString().slice(0, 10);

    // What plans, AI credits and the admin pages keep about a student.
    const trial = (await startTrial(server.db, leaving.id, 7))!;
    await server.db.insert(subscriptionEmails).values({ subscriptionId: trial.id, kind: 'trial_ends_in_3_days' });
    await addSubscription(server.db, { userId: leaving.id, plan: 'plus', source: 'grant', startsAt: new Date(), endsAt: null });
    await server.db.insert(creditLedger).values([
      { userId: leaving.id, kind: 'charge', day: today, credits: 1, status: 'charged', action: 'flashcards', model: 'fast-test', requestKey: 'key-1', requestHash: 'hash-1', answer: { cards: [] } },
      { userId: leaving.id, kind: 'rollover', day: today, credits: 2, status: 'done' },
    ]);
    await server.db.insert(creditBalances).values({ userId: leaving.id, rollover: 2, rolledThrough: today });
    await server.db.insert(aiUsage).values({ userId: leaving.id, day: today, count: 1, credits: 1 });
    await server.db.insert(aiRequests).values({ userId: leaving.id, action: 'flashcards', model: 'fast-test', status: 'ok', cost: 0.001, currency: 'INR' });
    await server.db.insert(adminActions).values([
      { adminId: admin.id, adminEmail, action: 'grant_plan', userId: leaving.id, details: { plan: 'plus', note: 'pilot' } },
      // The leaving account was an admin too: what it did to someone else's account stays, with its email.
      { adminId: leaving.id, adminEmail: email, action: 'grant_plan', userId: staying.id, details: { plan: 'plus', note: 'pilot' } },
    ]);
    // A profile photo: its checks stay after, with the id only (avatar_moderation).
    expect((await upload(cookie, await photo(300, 300))).status).toBe(200);
    // A connected AI app that made a change, sent with a retry key (mcp_usage, mcp_idempotency).
    const app = await connectWithRefresh(cookie, await registerClient());
    expect((await callTool(app.accessToken, 'create_note', { title: 'The heart', body: 'It pumps blood.', idempotency_key: 'note-1' })).isError).toBe(false);

    const before = await rowsHolding(leaving.id);
    for (const table of ['subscriptions', 'credit_ledger', 'credit_balances', 'ai_usage', 'ai_requests', 'admin_actions', 'mcp_usage', 'mcp_idempotency', 'oauth_consent', 'oauth_refresh_token']) {
      expect(before[table], table).toBeGreaterThan(0);
    }
    const stayingBefore = await rowsHolding(staying.id);
    const versions = (await server.db.select().from(planVersions)).length;

    expect((await call('/api/account/delete/request', { method: 'POST', cookie, body: { confirmation: 'DELETE', password: PASSWORD } })).status).toBe(200);
    await settle();
    const token = linkIn(emailsTo(email).find((e) => e.subject.startsWith('Confirm deleting'))!.text, '/account/delete-account')!;
    // The page says what goes, the plan and AI credits too.
    expect(await (await server.request(`/account/delete-account?token=${token}`)).text()).toContain('Your plan or free trial, and your AI credits');
    expect((await call('/api/account/delete/confirm', { method: 'POST', body: { token } })).status).toBe(200);
    await settle();

    // Nothing in the database holds the account's id but the audit log and the photo's checks, both kept
    // without the email (ACCOUNT_AUDIT_DAYS).
    expect(Object.keys(await rowsHolding(leaving.id))).toEqual(['account_audit_log', 'avatar_moderation']);
    // Its email stays only on what it did as an admin, no longer tied to an account.
    expect(await rowsHolding(email)).toEqual({ admin_actions: 1 });
    const [kept] = await server.db.select().from(adminActions).where(eq(adminActions.adminEmail, email));
    expect(kept).toMatchObject({ adminId: null, userId: staying.id });
    expect(await server.db.select().from(subscriptionEmails).where(eq(subscriptionEmails.subscriptionId, trial.id))).toHaveLength(0);
    // Nobody else's rows went, and the plans' terms stay.
    expect(await rowsHolding(staying.id)).toEqual(stayingBefore);
    expect(await server.db.select().from(planVersions)).toHaveLength(versions);
  });

  it('can be cancelled before the link is used', async () => {
    const email = fresh('staying');
    const { cookie, user: owner } = await server.signUp(email);
    await call('/api/account/delete/request', { method: 'POST', cookie, body: { confirmation: 'DELETE', password: PASSWORD } });
    await settle();
    const token = linkIn(emailsTo(email).find((e) => e.subject.startsWith('Confirm deleting'))!.text, '/account/delete-account')!;
    expect((await call('/api/account/delete/cancel', { method: 'POST', cookie })).status).toBe(200);
    expect((await call('/api/account/delete/confirm', { method: 'POST', body: { token } })).status).toBe(410);
    expect(await server.db.select().from(user).where(eq(user.id, owner.id))).toHaveLength(1);
  });

  it("can't be asked for by someone who isn't signed in, and a made-up token does nothing", async () => {
    expect((await call('/api/account/delete/request', { method: 'POST', body: { confirmation: 'DELETE', password: PASSWORD } })).status).toBe(401);
    expect((await call('/api/account/delete/confirm', { method: 'POST', body: { token: 'x'.repeat(43) } })).status).toBe(410);
  });
});
