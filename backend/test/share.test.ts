import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { APP_FILES, copyOf, copyPath, readAppFile } from '../scripts/copy-app-files.ts';
import { files } from '../src/db/schema.ts';
import { fileKey } from '../src/files/routes.ts';
import { save } from '../src/mcp/store.ts';
import { readNotesFile } from '../src/share/app/studyme-file.ts';
import { createTestServer } from './helpers.ts';
import { PNG_1X1 } from './image-fixtures.ts';

// Links to notes: sharing one, its page for anyone with the link, and the copy the app imports.

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer();
});
afterAll(() => server.close());

let n = 0;
const now = () => new Date().toISOString();

/** A user with a note in a private folder, with tags, tabs, handwriting, a picture and a PDF. */
async function studentWithNote(body = '# Photosynthesis\nPlants make **glucose** from light.\n\n:::image IMAGE') {
  const { cookie, user } = await server.signUp(`share-${++n}@example.com`);
  const noteId = randomUUID();
  const imageId = randomUUID();
  const pdfId = randomUUID();
  const folderId = randomUUID();
  const tagId = randomUUID();
  const at = now();
  const key = fileKey(user.id, imageId);
  await server.disk.write(key, PNG_1X1);
  await server.db.insert(files).values({ key, userId: user.id, size: PNG_1X1.length, mimeType: 'image/png', uploadedAt: at });
  const ink = JSON.stringify({ v: 1, paper: 'lined', height: 1414, strokes: [{ p: [10, 10, 0.5, 200, 200, 0.5], c: '#1f2933', w: 4 }] });
  await save(server.db, user.id, [
    { table: 'folders', id: folderId, data: { id: folderId, parent_id: null, name: 'Secret folder', created_at: at, updated_at: at, deleted_at: null } },
    {
      table: 'notes',
      id: noteId,
      data: {
        id: noteId,
        folder_id: folderId,
        title: 'Photosynthesis',
        style: 'plain',
        body: body.replace('IMAGE', imageId),
        cornell_rows: '[]',
        summary: '',
        created_by: 'Claude',
        created_at: at,
        updated_at: at,
        deleted_at: null,
      },
    },
    { table: 'tags', id: tagId, data: { id: tagId, name: 'private-tag', color: 'red', created_at: at, updated_at: at, deleted_at: null } },
    { table: 'note_tags', id: `${noteId}:${tagId}`, data: { id: `${noteId}:${tagId}`, note_id: noteId, tag_id: tagId, created_at: at, deleted_at: null } },
    {
      table: 'note_tabs',
      id: randomUUID(),
      data: { id: randomUUID(), note_id: noteId, kind: 'qa', title: 'Questions & answers', body: 'Q: What does a leaf make?\nA: Glucose.', position: 1, created_by: null, created_at: at, updated_at: at, deleted_at: null },
    },
    {
      table: 'note_tabs',
      id: randomUUID(),
      data: { id: randomUUID(), note_id: noteId, kind: 'key_points', title: 'Key points', body: '- Light in\n- Sugar out', position: 0, created_by: 'Claude', created_at: at, updated_at: at, deleted_at: null },
    },
    {
      table: 'note_tabs',
      id: randomUUID(),
      data: {
        id: randomUUID(),
        note_id: noteId,
        kind: 'quiz',
        title: 'Quiz',
        body: JSON.stringify({ questions: [{ id: 'q1', type: 'true_false', question: 'Plants need light.', answer: true }], quizzes: true, memories: false }),
        position: 2,
        created_by: null,
        created_at: at,
        updated_at: at,
        deleted_at: null,
      },
    },
    { table: 'note_pages', id: `${noteId}:h1`, data: { id: `${noteId}:h1`, note_id: noteId, page: 'h1', title: 'Photosynthesis', ink, created_at: at, updated_at: at, deleted_at: null } },
    {
      table: 'note_attachments',
      id: imageId,
      data: { id: imageId, note_id: noteId, kind: 'image', uri: '', name: 'leaf.png', mime_type: 'image/png', remote_key: key, caption: 'A leaf', alt_text: null, position: 0, created_at: at, deleted_at: null },
    },
    {
      table: 'note_attachments',
      id: pdfId,
      data: { id: pdfId, note_id: noteId, kind: 'pdf', uri: '', name: 'textbook.pdf', mime_type: 'application/pdf', remote_key: fileKey(user.id, pdfId), position: 1, created_at: at, deleted_at: null },
    },
  ]);
  return { cookie, user, noteId, imageId, pdfId };
}

const post = (path: string, cookie: string, body: unknown) =>
  server.request(path, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

async function share(cookie: string, noteId: string) {
  const res = await post('/api/shares', cookie, { noteId });
  expect(res.status).toBe(200);
  return ((await res.json()) as { link: { token: string; url: string } }).link;
}

describe('the app files the server uses', () => {
  it('are copies of the app’s own (run npm run share:copy after changing them)', () => {
    for (const name of APP_FILES) {
      const copy = readFileSync(copyPath(name), 'utf8').replace(/\r\n/g, '\n');
      expect(copy, `src/share/app/${name}.ts`).toBe(copyOf(name, readAppFile(name)));
    }
  });
});

describe('sharing a note', () => {
  it('makes one link per note, for its owner only', async () => {
    const { cookie, noteId } = await studentWithNote();
    const link = await share(cookie, noteId);
    expect(link.token).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(link.url).toBe(`http://localhost:4000/s/${link.token}`);
    expect((await share(cookie, noteId)).token).toBe(link.token);

    const mine = await server.request(`/api/shares/${noteId}`, { headers: { Cookie: cookie } });
    expect(((await mine.json()) as { link: { token: string } }).link.token).toBe(link.token);
    const other = await server.signUp(`share-other-${++n}@example.com`);
    const theirs = await server.request(`/api/shares/${noteId}`, { headers: { Cookie: other.cookie } });
    expect(await theirs.json()).toEqual({ link: null });
    // Someone else can't share or stop it.
    expect((await post('/api/shares', other.cookie, { noteId })).status).toBe(409);
    expect(await (await post('/api/shares/stop', other.cookie, { noteId })).json()).toEqual({ stopped: false });
    expect((await server.request(`/s/${link.token}`)).status).toBe(200);
  });

  it('waits for a note that hasn’t synced, and needs a signed-in user', async () => {
    const { cookie } = await server.signUp(`share-${++n}@example.com`);
    const res = await post('/api/shares', cookie, { noteId: randomUUID() });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'not_synced' });
    expect((await server.request('/api/shares', { method: 'POST', body: JSON.stringify({ noteId: randomUUID() }) })).status).toBe(401);
    expect((await post('/api/shares', cookie, { noteId: '../etc' })).status).toBe(400);
  });

  it('gives the app the note as a StudyMe file, with its tabs, handwriting and picture, but not its folder or tags', async () => {
    const { cookie, noteId, imageId } = await studentWithNote();
    const { token } = await share(cookie, noteId);
    const res = await server.request(`/api/shared/${token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    expect(text).not.toContain('Secret folder');
    expect(text).not.toContain('private-tag');
    expect(text).not.toContain('textbook.pdf');

    // The app reads it with its own reader.
    const file = readNotesFile(text);
    expect(file.folders).toEqual([]);
    const [note] = file.notes;
    expect(note).toMatchObject({ title: 'Photosynthesis', style: 'plain', folder: null, tags: [], createdBy: 'Claude' });
    expect(note.body).toContain(`:::image ${imageId}`);
    expect(note.tabs.map((t) => [t.kind, t.title])).toEqual([
      ['key_points', 'Key points'],
      ['qa', 'Questions & answers'],
      ['quiz', 'Quiz'],
    ]);
    expect(note.pages).toHaveLength(1);
    expect(note.files).toHaveLength(1);
    expect(note.files[0]).toMatchObject({ id: imageId, kind: 'image', name: 'leaf.png', mimeType: 'image/png', caption: 'A leaf' });
    // The picture downloads from its link.
    const download = await server.request(new URL(note.files[0].url!).pathname + new URL(note.files[0].url!).search);
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer())).toEqual(PNG_1X1);
  });

  it('shows the note on a page anyone can open, safely', async () => {
    const { cookie, noteId, imageId, pdfId } = await studentWithNote(
      '# Photosynthesis\nPlants make **glucose**. <script>alert(1)</script> <img src=x onerror=alert(2)>\n\n$$E = mc^2$$\n\n:::image IMAGE',
    );
    const { token } = await share(cookie, noteId);
    const res = await server.request(`/s/${token}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14)' } });
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9+/=]+'/);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const html = await res.text();

    expect(html).toContain('<title>Photosynthesis · StudyMeAI</title>');
    expect(html).toContain('og:description');
    expect(html).toContain('<strong>glucose</strong>');
    expect(html).toContain('<math'); // KaTeX's MathML
    expect(html).toContain('Questions &amp; answers');
    expect(html).toContain('<details'); // answers fold until tapped
    expect(html).toContain(`/s/${token}/files/${imageId}`);
    expect(html).toContain('textbook.pdf'); // named, not shared
    expect(html).not.toContain(pdfId);
    expect(html).toContain('data:image/svg+xml;base64,'); // the handwriting
    // On Android, "Save a copy" opens the app, or else the web app.
    expect(html).toContain(`intent://shared/${token}#Intent;scheme=studyme;S.browser_fallback_url=${encodeURIComponent(`http://localhost:8081/shared/${token}`)};end`);
    expect(html).toContain(`studyme://shared/${token}`);
    // Nothing from the note runs: its only script is the page's own, with the nonce.
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain(`<script nonce="${/'nonce-([^']+)'/.exec(csp)?.[1]}">`);
    expect(html).not.toContain('Secret folder');
    expect(html).not.toContain('private-tag');

    // Its picture, through a short-lived link; nothing else of the student's.
    const image = await server.request(`/s/${token}/files/${imageId}`);
    expect(image.status).toBe(302);
    expect(image.headers.get('location')).toContain('/api/local-files/');
    expect((await server.request(`/s/${token}/files/${pdfId}`)).status).toBe(404);
    const other = await studentWithNote();
    expect((await server.request(`/s/${token}/files/${other.imageId}`)).status).toBe(404);
  });

  it('stops working when sharing stops, and when the note is deleted', async () => {
    const { cookie, user, noteId } = await studentWithNote();
    const first = await share(cookie, noteId);
    expect(await (await post('/api/shares/stop', cookie, { noteId })).json()).toEqual({ stopped: true });
    const gone = await server.request(`/s/${first.token}`);
    expect(gone.status).toBe(404);
    expect(await gone.text()).toContain("This link doesn't open a note any more");
    expect((await server.request(`/api/shared/${first.token}`)).status).toBe(404);

    // Sharing again makes a new link; the old one stays dead.
    const second = await share(cookie, noteId);
    expect(second.token).not.toBe(first.token);
    expect((await server.request(`/s/${first.token}`)).status).toBe(404);

    const at = now();
    await save(server.db, user.id, [
      {
        table: 'notes',
        id: noteId,
        data: { id: noteId, folder_id: null, title: 'Photosynthesis', style: 'plain', body: '', cornell_rows: '[]', summary: '', created_by: null, created_at: at, updated_at: at, deleted_at: at },
      },
    ]);
    expect((await server.request(`/api/shared/${second.token}`)).status).toBe(404);
    // The link went with the note.
    const after = await server.request(`/api/shares/${noteId}`, { headers: { Cookie: cookie } });
    expect(await after.json()).toEqual({ link: null });
    expect((await server.request('/s/not-a-token')).status).toBe(404);
  });
});
