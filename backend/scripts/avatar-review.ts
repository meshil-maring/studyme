// Human review of profile photos that moderation wasn't sure about (src/account/moderation.ts). Only
// people who run the server (with its .env and database) can use it: there is no review API.
//   npm run avatar:review                          → list photos waiting, oldest first
//   npm run avatar:review -- save <id> [folder]    → save one to look at (default ./review), a 512 px WebP
//   npm run avatar:review -- approve <id> <name>   → publish it as the student's photo
//   npm run avatar:review -- reject <id> <name>    → throw it away (the student keeps their old photo)
// Saved copies are the student's photo: delete them once you have decided.
// It never brings the tables up to date (only the server does), so it can run on production's database
// before a deploy without changing them.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { decideReview, pendingReviews } from '../src/account/avatar.ts';
import { createStorage } from '../src/app.ts';
import { openDatabase } from '../src/db/client.ts';
import { readEnv } from '../src/env.ts';

const [command = 'list', idText, extra] = process.argv.slice(2);
const usage = () => {
  console.error('Usage: npm run avatar:review -- [list | save <id> [folder] | approve <id> <your name> | reject <id> <your name>]');
  process.exit(1);
};

const env = readEnv();
const { db, close } = await openDatabase(env.databaseUrl, { caCertFile: env.databaseCaCert, migrate: false });
const { storage } = createStorage(env);
try {
  if (command === 'list') {
    const items = await pendingReviews(db);
    if (items.length === 0) console.log('No profile photos are waiting for review.');
    else console.table(items.map((i) => ({ id: i.id, user: i.userId, flagged: i.reason ?? '(unsure)', checkedBy: i.checkedBy, since: i.createdAt })));
  } else {
    const id = Number(idText);
    if (!Number.isInteger(id)) usage();
    if (command === 'save') {
      const item = (await pendingReviews(db)).find((i) => i.id === id);
      if (!item) throw new Error(`No photo waiting for review with id ${id}.`);
      const bytes = await storage.read(item.storageKey);
      if (!bytes) throw new Error('The photo is missing from storage.');
      const folder = resolve(extra ?? './review');
      await mkdir(folder, { recursive: true });
      const path = join(folder, `${id}.webp`);
      await writeFile(path, bytes);
      console.log(`Saved to ${path}. Delete it once you have decided.`);
    } else if (command === 'approve' || command === 'reject') {
      if (!extra?.trim()) usage();
      const result = await decideReview({ db, storage, config: env.account }, id, command, extra!.trim());
      console.log(`Photo ${id} ${result}.`);
    } else {
      usage();
    }
  }
} finally {
  await close();
}
