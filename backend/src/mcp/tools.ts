import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import type { Db } from '../db/client.ts';
import { fetchImage as defaultFetchImage, type ImageFetcher } from '../files/fetch-image.ts';
import { ImageError, mb } from '../files/images.ts';
import { createUploadLink, storeImage, UNATTACHED_HOURS, UPLOAD_LINK_MINUTES, type ImageDeps } from '../files/uploads.ts';
import { featureCheck } from '../plans/features.ts';
import { planOf, type Plan } from '../plans/service.ts';
import { mendLatexDeep } from '../share/app/math-text.ts';
import { audit, auditDetail, type AuditEntry } from './audit.ts';
import { cleanDiagrams } from './diagrams.ts';
import * as edits from './edits.ts';
import * as noteImages from './note-images.ts';
import * as parts from './parts.ts';
import { PATH_TOOL_NAMES, registerPathTools, type PathToolOptions } from './path-tools.ts';
import {
  argsHash,
  claimKey,
  countWrite,
  flagIfOver,
  giveBack,
  isWriteTool,
  keepAnswer,
  KEY_STILL_RUNNING,
  KEY_USED_FOR_OTHER,
  limitMessage,
  releaseKey,
} from './quota.ts';
import { registerReminderTools, REMINDER_TOOL_NAMES } from './reminder-tools.ts';
import { studyStats } from './stats.ts';
import * as store from './store.ts';
import * as tabs from './tabs.ts';

/** Who is calling: the signed-in user, the AI app's OAuth client id, and its name (shown on notes it writes). */
export type McpCaller = { userId: string; clientId: string | null; appName: string };

/** What the image tools need: file storage and its limits, and where upload links point. */
export type McpImageOptions = ImageDeps & { baseURL: string; secret: string; fetchImage?: ImageFetcher };

/** A paid plan's day with more changes than this is flagged for review (MCP_FLAG_WRITES_PER_DAY; 0 = never). */
export type McpQuotaOptions = { flagWritesPerDay: number };

/** Everything the tools need besides the database and the caller. */
export type McpOptions = McpImageOptions & PathToolOptions & McpQuotaOptions;

export { FORMATTING, NOTE_EXTRAS } from './formatting.ts';
import { CARD_MATHS, DIAGRAM_ORDER, FORMATTING, MATHS, NOTE_EXTRAS } from './formatting.ts';

const text = (max: number) => z.string().trim().min(1).max(max);
const card = z.object({
  front: text(5000).describe('The question or prompt: plain text, apart from formulas in LaTeX ($…$).'),
  back: text(10000).describe(`The answer. ${FORMATTING} ${CARD_MATHS}`),
  group: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe(
      'Optional group inside the deck to put the card in, e.g. "Chapter 1" or "Formulas". Reuses the deck\'s group ' +
        'with this name, or makes it. Leave out for no group.',
    ),
});
const cards = z.array(card).min(1).max(200);
const fromNote = z
  .string()
  .min(1)
  .optional()
  .describe(
    'The note these cards are made from (its id from list_notes or create_note). Always give it when the cards ' +
      "come from one of the user's notes: the app links each card to the note, so the student can open it while " +
      'revising. Leave out when the cards are not from a note.',
  );
const folderPath = z
  .array(text(100))
  .max(10)
  .describe('Folder names from the top level down, e.g. ["Class 10", "Physics", "Chapter 1"]. Empty = top level.');

function json(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

/** Runs a tool, turning a ToolError into an error message the AI can read and act on. */
export async function run(work: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return json(await work());
  } catch (error) {
    if (error instanceof store.ToolError || error instanceof ImageError) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
    throw error;
  }
}

const toolError = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

/** Added to every tool that changes something (see quota.ts). */
const IDEMPOTENCY_KEY = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .optional()
  .describe(
    'Optional: a new random string for each change. Send the same one again only to retry this change after a timeout ' +
      'or error, so it is not made (or counted) twice.',
  );

/** Every tool this server offers, as AI apps see them (also shown by /health). */
export const MCP_TOOL_NAMES = [
  'get_study_stats',
  'list_decks',
  'get_deck',
  'create_deck',
  'add_cards',
  'list_folders',
  'list_notes',
  'get_note',
  'get_note_part',
  'create_note',
  'add_note_tab',
  'update_note_tab',
  'delete_note_tabs',
  'add_good_to_know',
  'upload_image',
  'attach_image_to_note',
  'create_note_with_images',
  'list_note_attachments',
  'remove_note_attachment',
  'update_deck',
  'delete_deck',
  'update_cards',
  'move_cards',
  'delete_cards',
  'update_note',
  'edit_note_part',
  'move_notes',
  'delete_notes',
  'rename_folder',
  'move_folder',
  'delete_folder',
  ...PATH_TOOL_NAMES,
  ...REMINDER_TOOL_NAMES,
] as const;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const ADDS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const REMOVES = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;
/** Overwrites what is there (a rename, an edit, a move), so AI apps may ask the user first. */
const CHANGES = REMOVES;

/** Said on every delete tool, so the AI only deletes what the user asked for. */
const ONLY_WHEN_ASKED =
  'Only when the user clearly asks for it: it is removed from all their devices on the next sync and cannot be undone.';
const ids = (what: string, max: number) => z.array(z.string().min(1)).min(1).max(max).describe(`Ids of the ${what}.`);

/** An uploaded image's id: from upload_image or list_note_attachments. */
const attachmentId = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,100}$/, 'An attachment id from upload_image or list_note_attachments.')
  .describe('The attachment_id from upload_image (or list_note_attachments).');
const caption = z.string().trim().max(500).optional().describe('Shown under the image, e.g. "Figure 1: A four-way intersection".');
const altText = z
  .string()
  .trim()
  .max(1000)
  .optional()
  .describe('What the image shows, for screen readers and read-aloud, e.g. "Diagram of the conflict points at a crossroads".');
const sourceUrl = z
  .string()
  .trim()
  .max(2000)
  .regex(/^https:\/\/\S+$/i, 'An https:// link.')
  .optional()
  .describe(
    'Where the image comes from, shown under it as its source: the page that shows the image and its licence ' +
      '(e.g. its Wikimedia Commons page). Leave out to use the link it was uploaded from.',
  );
const cornellRow = z
  .number()
  .int()
  .min(1)
  .max(100)
  .optional()
  .describe(
    'Cornell notes only: the row (1 = first) to show the image in, under that row\'s notes, e.g. the row the ' +
      'picture explains. Leave out to show it after the note.',
  );

/**
 * A file the user attached in ChatGPT. ChatGPT fills this in for fields listed in
 * _meta["openai/fileParams"] (all four properties must be declared; download_url and file_id
 * required); the server downloads download_url itself.
 */
const chatGptFile = z
  .object({
    download_url: z.string().describe('Temporary link to the file.'),
    file_id: z.string().describe("The file's id in ChatGPT."),
    mime_type: z.string().optional(),
    file_name: z.string().optional(),
  })
  .describe('An image the user attached in ChatGPT (ChatGPT fills this in).');

/** The fields of a new note, shared by create_note and create_note_with_images. */
const noteFields = {
  title: text(200),
  folder_path: folderPath.optional(),
  style: z.enum(['plain', 'cornell']).default('plain'),
  body: z.string().max(100_000).optional().describe('For plain notes.'),
  cornell_rows: z
    .array(
      z.object({
        cue: z.string().max(2000).describe('A short question or keyword, e.g. "How does traffic move?".'),
        notes: z.string().max(80_000).describe('The answer: bullets, tables, boxes or a diagram.'),
      }),
    )
    .max(100)
    .optional()
    .describe('For Cornell notes.'),
  summary: z.string().max(10_000).optional().describe('For Cornell notes.'),
  tags: z.array(text(50)).max(store.MAX_TAGS_PER_NOTE).optional().describe(`Up to ${store.MAX_TAGS_PER_NOTE} tag names; new ones are made.`),
  good_to_know: z
    .array(text(300))
    .max(8)
    .optional()
    .describe(
      `2 to 5 key points from this note, one short line each (plain sentences, no bullet marks). ` +
        `Added under the note's title in the folder's "${store.GOOD_TO_KNOW_TITLE}" note.`,
    ),
};

type NoteArgs = { [K in keyof typeof noteFields]: z.infer<(typeof noteFields)[K]> };

/** Checks a new note's fields and turns them into the store's input (cleaning diagrams). */
function noteInput(args: NoteArgs): store.NoteInput {
  if (args.title.trim().toLowerCase() === store.GOOD_TO_KNOW_TITLE.toLowerCase())
    throw new store.ToolError(
      `"${store.GOOD_TO_KNOW_TITLE}" is kept for you: write the topic as its own note and pass its key points in good_to_know.`,
    );
  if (args.style === 'plain' && !args.body?.trim()) throw new store.ToolError('A plain note needs a body.');
  if (args.style === 'cornell' && !args.cornell_rows?.length && !args.summary?.trim())
    throw new store.ToolError('A Cornell note needs cornell_rows or a summary.');
  return {
    title: args.title,
    folderPath: args.folder_path,
    style: args.style,
    body: cleanDiagrams(args.body, 'body'),
    cornellRows: args.cornell_rows?.map((row, i) => ({
      cue: row.cue,
      notes: cleanDiagrams(row.notes, `cornell_rows[${i}]`) ?? '',
    })),
    summary: cleanDiagrams(args.summary, 'summary'),
    tags: args.tags,
    goodToKnow: args.good_to_know,
  };
}

/** Bytes from base64 (also a data: URL); a readable error for anything else. */
function decodeBase64(value: string): { bytes: Uint8Array; type: string | null } {
  const dataUrl = /^data:([^;,]+)?(?:;[^,]*)?;base64,/i.exec(value);
  const body = (dataUrl ? value.slice(dataUrl[0].length) : value).replace(/\s+/g, '');
  if (body.length === 0 || !/^[A-Za-z0-9+/_-]*={0,2}$/.test(body)) throw new ImageError('image_base64 is not valid base64.');
  return { bytes: new Uint8Array(Buffer.from(body, 'base64')), type: dataUrl?.[1] ?? null };
}

/** The StudyMeAI MCP server for one request from one user. */
export function createMcpServer(db: Db, caller: McpCaller, images: McpOptions): McpServer {
  const { userId } = caller;
  const fetchImage = images.fetchImage ?? defaultFetchImage;
  /** Whether this student's plan lets questions go into Memories now (src/plans/features.ts). */
  const memoriesRule = async (): Promise<tabs.MemoriesRule> => {
    const check = await featureCheck(db, userId, 'memories');
    return check.ok ? { allowed: true } : { allowed: false, message: check.message };
  };
  const server = new McpServer(
    { name: 'studyme', title: 'StudyMeAI', version: '1.0.0' },
    {
      instructions:
        "StudyMeAI is the user's study app: flashcard decks and notes in folders. Use these tools to read what the user " +
        'already has and to add new decks, cards and notes for them. Look before you add: check list_decks before ' +
        'making a deck, and list_folders before choosing where a note goes, so you reuse what exists. Keep cards short ' +
        'and focused on one fact each. To put a picture in a note, upload it with upload_image, then attach it with ' +
        'attach_image_to_note or create_note_with_images. You can also rename, edit, move and delete decks, cards, ' +
        'notes and folders when the user asks: read first (get_deck, get_note, list_folders) so you change the right ' +
        'thing, and only delete what the user asked to delete. Changes appear in the app on its next sync. ' +
        'For study advice or a study plan, read get_study_stats first. ' +
        'LEARNING PATHS: when the student wants a learning path or roadmap, call get_user_learning_preferences, ask ' +
        'for anything missing (level, time a day, days, time zone), write the roadmap yourself and pass it to ' +
        'generate_learning_path, show the student preview_learning_path, and only after they approve call ' +
        'create_learning_path and then create_learning_schedule. Say it is saved only when those tools confirm it, ' +
        'and give the student the link they return. ' +
        'CALENDAR: when the student asks to be reminded of something, wants study times planned, or mentions an exam ' +
        'or test, put it on their calendar with add_reminders (an exam can plan revision days before it), and have ' +
        'each reminder open what it is about (a deck, note, folder, quiz or learning path) where there is one. Dates ' +
        "and times are the student's local ones: ask for their time zone once, and for the day or time if they didn't " +
        'say. Read list_reminders before changing or deleting reminders. ' +
        'DAILY CHANGES: on some plans the changes you can make a day are limited (reading never is). A change refused ' +
        'for that says so: tell the student, and do not try it again today. ' +
        'NOTE PATHS: the app copies a path to a note, one of its tabs, a section or a marked place ("StudyMeAI note: ' +
        'Folder › Note › Tab › Section …" with a studymeai.com/note/… link). When the student gives you one, read that ' +
        'part with get_note_part and change only that part with edit_note_part (unless they ask for more); the rest of ' +
        'the note stays as it is. ' +
        'LINKS TO NOTES: "[[Note title]]" in a note links to another of the student\'s notes (see create_note), and ' +
        'the app opens it when tapped. To connect notes on related topics (e.g. a note "India history" and a note ' +
        '"1990 history"), find them with list_notes and add links where the text mentions the topic, with ' +
        'edit_note_part or update_note. ' +
        'CHECKLISTS: "- [ ] …" lines in a note are things to do, "- [x] …" ones are done, and the student ticks them ' +
        'in the app. When the student asks for a to-do list or a revision plan in a note, write it as a checklist; ' +
        'when they say they did something on it, tick it ("[ ]" to "[x]") with edit_note_part or update_note. ' +
        'PLANS: making a new learning path and putting questions in Memories need a plan that has them; a tool refused ' +
        'for that says which plan, and what the student keeps: tell them. Every tool that changes something takes an ' +
        'optional idempotency_key: use a new random one for each change, and the same one only to retry that change.',
    },
  );

  // Every tool call goes in the audit log: which tool, how it ended, the ids and counts it touched. A
  // tool that changes something also counts against the plan's daily changes (quota.ts): once a call,
  // only when it works, and not again when an AI app sends it again with the same idempotency_key.
  const register = server.registerTool.bind(server);
  server.registerTool = ((
    name: string,
    config: { inputSchema?: Record<string, z.ZodType> },
    handler: (...args: unknown[]) => Promise<CallToolResult>,
  ) => {
    const log = (started: number, status: AuditEntry['status'], result: CallToolResult | null, extra?: Record<string, unknown>) => {
      const detail = { ...(result ? auditDetail(result) : null), ...extra };
      return audit(db, { userId, clientId: caller.clientId, tool: name, status, detail: Object.keys(detail).length ? detail : null, durationMs: Date.now() - started });
    };

    const read = async (...args: unknown[]) => {
      const started = Date.now();
      try {
        const result = await handler(...args);
        await log(started, result.isError ? 'error' : 'ok', result);
        return result;
      } catch (error) {
        await log(started, 'error', null);
        throw error;
      }
    };

    const change = async (input: Record<string, unknown>, ...rest: unknown[]) => {
      const started = Date.now();
      const { idempotency_key: given, ...args } = input;
      const key = typeof given === 'string' ? given : null;
      if (key) {
        const claim = await claimKey(db, userId, key, name, argsHash(name, args));
        if (claim.kind === 'done') {
          await log(started, 'ok', claim.result, { replayed: true });
          return claim.result;
        }
        if (claim.kind !== 'new') {
          await log(started, 'refused', null, { reason: claim.kind === 'other' ? 'key_used_for_other' : 'key_still_running' });
          return toolError(claim.kind === 'other' ? KEY_USED_FOR_OTHER : KEY_STILL_RUNNING);
        }
      }
      const letGo = async () => {
        if (key) await releaseKey(db, userId, key);
      };

      // Until the change is made, a failure gives back what was counted and lets the key go, so sending
      // the change again runs it. Once it is made, nothing after may undo that or report it as failed.
      let plan: Plan;
      let counted: Awaited<ReturnType<typeof countWrite>>;
      try {
        ({ plan } = await planOf(db, userId));
        counted = await countWrite(db, userId, plan.mcpWritesPerDay);
      } catch (error) {
        await letGo();
        await log(started, 'error', null);
        throw error;
      }
      if (!counted) {
        await letGo();
        await log(started, 'refused', null, { reason: 'daily_limit' });
        return toolError(limitMessage(plan.mcpWritesPerDay ?? 0, plan.name));
      }

      let result: CallToolResult;
      try {
        // LaTeX an AI app sent with single backslashes arrives with "\bar" read as a backspace, "\frac"
        // as a form feed…: every text is mended before it is saved (mendLatex, the app's own code).
        result = await handler(mendLatexDeep(args), ...rest);
      } catch (error) {
        await giveBack(db, counted.counted);
        await letGo();
        await log(started, 'error', null);
        throw error;
      }
      if (result.isError) {
        await giveBack(db, counted.counted);
        await letGo();
      } else {
        try {
          if (key) await keepAnswer(db, userId, key, result);
          if (plan.id !== 'free' && (await flagIfOver(db, counted.counted, counted.writes, images.flagWritesPerDay))) {
            console.warn(`MCP: user ${userId} made more than ${images.flagWritesPerDay} changes today; flagged for review (mcp_usage).`);
          }
        } catch (error) {
          // The change stands. Without its answer the key stays held, so the same change sent again in
          // the next 10 minutes is told it is still being made instead of being made twice.
          console.error('MCP: a change was made, but its answer or the review flag could not be saved:', error);
        }
      }
      await log(started, result.isError ? 'error' : 'ok', result);
      return result;
    };

    const changes = isWriteTool(name) && config.inputSchema !== undefined;
    const withKey = changes ? { ...config, inputSchema: { ...config.inputSchema, idempotency_key: IDEMPOTENCY_KEY } } : config;
    return register(name, withKey as never, (changes ? change : read) as never);
  }) as typeof server.registerTool;

  server.registerTool(
    'get_study_stats',
    {
      title: 'Read study statistics',
      description:
        "The user's measured study habit and flashcard results: streak, goals, days and minutes studied, accuracy, " +
        'cards due, each subject (deck) and the cards they find hardest. Use it to find weak subjects, recommend what ' +
        'to revise next or make a study plan.',
      inputSchema: {
        today: z.iso.date().optional().describe("The user's local date, YYYY-MM-DD, if you know it (default: the UTC date)."),
      },
      annotations: READ_ONLY,
    },
    ({ today }) => run(() => studyStats(db, userId, today ?? new Date().toISOString().slice(0, 10))),
  );

  server.registerTool(
    'list_decks',
    {
      title: 'List flashcard decks',
      description: "The user's flashcard decks, with how many cards each has.",
      annotations: READ_ONLY,
    },
    () => run(() => store.listDecks(db, userId)),
  );

  server.registerTool(
    'get_deck',
    {
      title: 'Read a deck',
      description:
        "A deck's groups and cards (front, back and group), e.g. to avoid adding cards it already has or to reuse its groups.",
      inputSchema: { deck_id: z.string().min(1).describe('From list_decks.') },
      annotations: READ_ONLY,
    },
    ({ deck_id }) => run(() => store.getDeck(db, userId, deck_id)),
  );

  server.registerTool(
    'create_deck',
    {
      title: 'Create a deck',
      description:
        'Makes a new flashcard deck with its cards (up to 200). Cards can be sorted into groups inside the deck ' +
        `(e.g. one per chapter or subtopic) with each card's \`group\`. ${FORMATTING}`,
      inputSchema: {
        name: text(200).describe('Deck name, e.g. "Biology: Cell Structure".'),
        description: z.string().trim().max(1000).optional().describe('One line about what the deck covers.'),
        cards,
        note_id: fromNote,
      },
      annotations: ADDS,
    },
    ({ name, description, cards, note_id }) =>
      run(async () => {
        const deck = await store.createDeck(db, userId, { name, description, cards, noteId: note_id }, caller.appName);
        return { deckId: deck.id, name, cardsAdded: deck.cardIds.length, groupsMade: deck.groupsMade };
      }),
  );

  server.registerTool(
    'add_cards',
    {
      title: 'Add cards to a deck',
      description:
        "Adds cards (up to 200) to an existing deck, optionally into groups (each card's `group`; use get_deck to " +
        `see the deck's groups). ${FORMATTING}`,
      inputSchema: { deck_id: z.string().min(1).describe('From list_decks.'), cards, note_id: fromNote },
      annotations: ADDS,
    },
    ({ deck_id, cards, note_id }) =>
      run(async () => {
        const added = await store.addCards(db, userId, deck_id, cards, caller.appName, note_id);
        return { deckId: deck_id, cardsAdded: added.cardIds.length, groupsMade: added.groupsMade };
      }),
  );

  server.registerTool(
    'list_folders',
    {
      title: 'List note folders',
      description: 'Every note folder as a path, e.g. "Class 10 / Physics / Chapter 1".',
      annotations: READ_ONLY,
    },
    () => run(() => store.listFolders(db, userId)),
  );

  server.registerTool(
    'list_notes',
    {
      title: 'Find notes',
      description: 'Lists notes (title, folder, tags), optionally only those in a folder, with a tag, or containing some words.',
      inputSchema: {
        folder_path: folderPath.optional().describe('Only notes in this folder or the folders inside it.'),
        tag: z.string().trim().max(100).optional().describe('Only notes with this tag.'),
        search: z.string().trim().max(200).optional().describe('Only notes whose text contains this.'),
      },
      annotations: READ_ONLY,
    },
    ({ folder_path, tag, search }) => run(() => store.listNotes(db, userId, { folderPath: folder_path, tag, search })),
  );

  server.registerTool(
    'get_note',
    {
      title: 'Read a note',
      description: "A note's full text, e.g. to make flashcards from it (then pass its id as `note_id` to create_deck or " +
        'add_cards, so the cards link back to it), and its tabs (Key points, Questions & answers, Quiz…).',
      inputSchema: { note_id: z.string().min(1).describe('From list_notes.') },
      annotations: READ_ONLY,
    },
    ({ note_id }) =>
      run(async () => ({
        ...(await store.getNote(db, userId, note_id)),
        tabs: (await tabs.noteTabs(db, userId, note_id)).map(tabs.tabView),
      })),
  );

  // One part of a note (parts.ts): by the path the app copies ("Copy path for AI"), or by its pieces.
  const partQuery = {
    path: z
      .string()
      .trim()
      .max(4000)
      .optional()
      .describe(
        'The path the student copied in the app: a "StudyMeAI note: … › …" line with a studymeai.com/note/<id>… link. ' +
          'Pass it as it is (or just its link).',
      ),
    note_id: z.string().trim().max(100).optional().describe('Instead of `path`: the note, from list_notes.'),
    tab_id: z.string().trim().max(100).optional().describe("One of the note's tabs (from get_note), instead of the note's own text."),
    section: z
      .string()
      .trim()
      .max(300)
      .optional()
      .describe(
        'A section: its heading as the note shows it (in a Cornell note a row\'s cue, or "Summary"; in a questions & ' +
          'answers tab a question). Leave out for the whole text.',
      ),
    mark: z.string().trim().max(300).optional().describe('A place the student marked ("{#…}" in the text): its name.'),
  };
  type PartArgs = { path?: string; note_id?: string; tab_id?: string; section?: string; mark?: string };
  const partOf = ({ path, note_id, tab_id, section, mark }: PartArgs): parts.PartQuery => ({
    path,
    noteId: note_id,
    tabId: tab_id,
    section,
    mark,
  });

  server.registerTool(
    'get_note_part',
    {
      title: 'Read part of a note',
      description:
        'Reads one part of a note: the part a path the student copied in the app names (a section, a marked place, a ' +
        'Cornell row, one of the note\'s tabs, or the whole note), or a section or mark you name. Gives its text and ' +
        'where it is, with the sections and marks of the note (or tab) to name another part. Read a part before ' +
        'changing it with edit_note_part.',
      inputSchema: partQuery,
      annotations: READ_ONLY,
    },
    (args) => run(() => parts.getPart(db, userId, partOf(args))),
  );

  const questionAnswers = z
    .array(
      z.object({
        question: text(1000).describe('One question, on one line.'),
        answer: text(5000).describe(`Its answer, worked out. ${FORMATTING} Maths in LaTeX, fractions as \\frac{a}{b} (see the tool description).`),
      }),
    )
    .min(1)
    .max(200);

  // A Quiz tab's questions: one shape for every type, with the fields that type needs.
  const quizQuestions = z
    .array(
      z.object({
        id: z
          .string()
          .trim()
          .max(40)
          .optional()
          .describe(
            "When changing a tab's questions: the question's id from get_note, so the student's scores and review " +
              'schedule stay with it. Leave out for a new question.',
          ),
        type: z
          .enum(['fill_blank', 'mcq', 'true_false', 'short_answer'])
          .describe(
            '"fill_blank": a sentence with a gap the student types the missing words into; "mcq": multiple choice; ' +
              '"true_false": a statement that is true or false; "short_answer": a question answered in writing, which ' +
              'the student marks against your answer.',
          ),
        question: text(2000).describe(
          '"fill_blank": the sentence with ____ where the missing words go (or the whole sentence: the `answer` words ' +
            'in it become the gap). "true_false": the statement. Otherwise the question.',
        ),
        answer: z
          .string()
          .trim()
          .max(5000)
          .optional()
          .describe(`"fill_blank": the missing words, a few at most. "short_answer": the model answer. ${FORMATTING}`),
        accept: z
          .array(z.string().trim().max(200))
          .max(10)
          .optional()
          .describe('"fill_blank": other answers that also count as right, e.g. another spelling.'),
        options: z
          .array(z.string().trim().max(500))
          .max(tabs.MAX_QUIZ_OPTIONS)
          .optional()
          .describe(`"mcq": 2 to ${tabs.MAX_QUIZ_OPTIONS} different options, usually 4. The app shows them in a random order.`),
        correct: z
          .number()
          .int()
          .min(0)
          .max(tabs.MAX_QUIZ_OPTIONS - 1)
          .optional()
          .describe('"mcq": the index (from 0) of the right option.'),
        is_true: z.boolean().optional().describe('"true_false": whether the statement is true.'),
        explanation: z.string().trim().max(3000).optional().describe('Why the answer is right, shown after answering.'),
      }),
    )
    .min(1)
    .max(tabs.MAX_QUIZ_QUESTIONS);
  const QUIZ_PLAIN =
    'In a "quiz" tab, questions, options and explanations are plain text (no markdown), but every formula is LaTeX ' +
    'between $ signs, as in notes: $\\frac{3}{4}$, $x^{2}$, $\\sqrt{2}$, $\\ce{H2O}$.';
  const showIn = {
    in_quizzes: z
      .boolean()
      .optional()
      .describe('"quiz": also list the questions in the app\'s Quizzes, to take as a quiz with scores. Default true.'),
    in_memories: z
      .boolean()
      .optional()
      .describe(
        '"quiz": also put the questions in the app\'s Memories (spaced repetition: each comes back just before it would ' +
          'be forgotten). Default true on plans with Memories, else false (and true is refused).',
      ),
  };

  server.registerTool(
    'add_note_tab',
    {
      title: 'Add a tab to a note',
      description:
        'Adds a tab next to a note\'s text in the app, for revising it: kind "key_points" (the note\'s most important ' +
        'points as short "- " bullets; titled "Key points" unless you give a title), kind "qa" (questions with their ' +
        'answers, about what the note teaches: the app hides each answer until tapped and can turn them into ' +
        'flashcards; titled "Questions & answers" unless you give a title), kind "quiz" (questions the student ' +
        'answers in the app and gets checked: fill in the blank, multiple choice, true or false and written answers; ' +
        'they also show in the app\'s Quizzes and Memories unless `in_quizzes` / `in_memories` is false; titled "Quiz" ' +
        'unless you give a title), or kind "custom" with your own `title` (e.g. "Formulas", "Past exam questions"). ' +
        '"key_points" and "custom" use `content`; "qa" uses `questions`; "quiz" uses `quiz_questions`. ' +
        `A note can have up to ${tabs.MAX_TABS_PER_NOTE} tabs; get_note lists them, so add a tab only when the note ` +
        `does not have one like it yet (else update it). ${FORMATTING} ${MATHS} ${QUIZ_PLAIN}`,
      inputSchema: {
        note_id: z.string().min(1).describe('From list_notes.'),
        kind: z.enum(['key_points', 'qa', 'quiz', 'custom']),
        title: z.string().trim().max(60).optional().describe('The tab\'s name. Needed for "custom".'),
        content: z.string().trim().max(50000).optional().describe('The tab\'s text, for "key_points" and "custom".'),
        questions: questionAnswers.optional().describe('For "qa": the questions and their answers, in order.'),
        quiz_questions: quizQuestions.optional().describe('For "quiz": its questions, in order.'),
        ...showIn,
      },
      annotations: ADDS,
    },
    ({ note_id, kind, title, content, questions, quiz_questions, in_quizzes, in_memories }) =>
      run(async () =>
        tabs.addTab(
          db,
          userId,
          {
            noteId: note_id,
            kind,
            title,
            content: cleanDiagrams(content, 'content'),
            questions,
            quizQuestions: quiz_questions,
            inQuizzes: in_quizzes,
            inMemories: in_memories,
          },
          caller.appName,
          kind === 'quiz' ? await memoriesRule() : undefined,
        ),
      ),
  );

  server.registerTool(
    'update_note_tab',
    {
      title: "Edit a note's tab",
      description:
        'Changes a tab from get_note: its title, and its text (`content`; for a "qa" tab all of its `questions`, and ' +
        'for a "quiz" tab all of its `quiz_questions`, which replace the old ones: pass the ones to keep too, each ' +
        'with its `id` from get_note, so the student\'s scores and review schedule stay with it), and for a "quiz" ' +
        `tab where its questions also show (\`in_quizzes\`, \`in_memories\`). Pass only what should change. ${FORMATTING} ` +
        `${MATHS} ${QUIZ_PLAIN}`,
      inputSchema: {
        tab_id: z.string().min(1).describe('From get_note.'),
        title: z.string().trim().max(60).optional(),
        content: z.string().trim().max(50000).optional(),
        questions: questionAnswers.optional(),
        quiz_questions: quizQuestions.optional(),
        ...showIn,
      },
      annotations: CHANGES,
    },
    ({ tab_id, title, content, questions, quiz_questions, in_quizzes, in_memories }) =>
      run(async () =>
        tabs.updateTab(
          db,
          userId,
          tab_id,
          {
            title,
            content: cleanDiagrams(content, 'content'),
            questions,
            quizQuestions: quiz_questions,
            inQuizzes: in_quizzes,
            inMemories: in_memories,
          },
          // Only turning Memories on is checked: a quiz already in Memories stays in, edited or not.
          in_memories === true ? await memoriesRule() : undefined,
        ),
      ),
  );

  server.registerTool(
    'delete_note_tabs',
    {
      title: "Delete a note's tabs",
      description: `Deletes tabs from notes (the notes themselves stay). ${ONLY_WHEN_ASKED}`,
      inputSchema: { tab_ids: ids('tabs, from get_note', 50) },
      annotations: REMOVES,
    },
    ({ tab_ids }) => run(() => tabs.deleteTabs(db, userId, tab_ids)),
  );

  server.registerTool(
    'create_note',
    {
      title: 'Create a note',
      description:
        'Writes a study note into a folder (folders that do not exist yet are made). Style "plain" uses `body`; ' +
        'style "cornell" uses `cornell_rows` (cue questions on the left, notes on the right) and a `summary`. ' +
        'The app shows the title above the note, so do not repeat it as a heading at the start of `body`. ' +
        `Always pass \`good_to_know\`: the note's few most important points, short. They are collected, topic by ` +
        `topic, into the folder's "${store.GOOD_TO_KNOW_TITLE}" note (made the first time), so the student can revise ` +
        `the whole folder from one page. Never create a note titled "${store.GOOD_TO_KNOW_TITLE}" yourself. ` +
        'When the student asks for Cornell notes, make a full Cornell page: one row per cue question (What is it? ' +
        'Main parts? How does it work? Advantages? Limitations? Where is it used?), notes that answer it with short ' +
        'bullets, a comparison table where two things are compared, a labelled diagram in the row it explains, ' +
        'advantages and limitations as a :::good box and a :::bad box in the same row, and a 2 to 3 sentence summary. ' +
        `${FORMATTING} ${NOTE_EXTRAS} ${DIAGRAM_ORDER}`,
      inputSchema: noteFields,
      annotations: ADDS,
    },
    (args) =>
      run(async () => {
        const note = await store.createNote(db, userId, noteInput(args), caller.appName);
        return {
          noteId: note.id,
          title: args.title,
          folder: note.folder || '(top level)',
          tags: note.tags,
          goodToKnow: note.goodToKnow ?? 'not added: pass good_to_know with the key points next time',
        };
      }),
  );

  server.registerTool(
    'add_good_to_know',
    {
      title: 'Add key points to Good to know',
      description:
        `Adds key points for notes that already exist to their folder's "${store.GOOD_TO_KNOW_TITLE}" note ` +
        '(made if missing). Use it when the student asks for "good to know" on existing notes: read each note ' +
        'with get_note, then pass one topic per note. New notes get theirs through create_note instead. A topic ' +
        "that is already there has its points replaced.",
      inputSchema: {
        folder_path: folderPath,
        topics: z
          .array(
            z.object({
              topic: text(200).describe("The note's title."),
              points: z.array(text(300)).min(1).max(8).describe('2 to 5 key points, one short line each.'),
            }),
          )
          .min(1)
          .max(50),
      },
      annotations: ADDS,
    },
    ({ folder_path, topics }) => run(() => store.addGoodToKnow(db, userId, folder_path, topics, caller.appName)),
  );

  // --- images ---------------------------------------------------------------------------

  server.registerTool(
    'upload_image',
    {
      title: 'Upload an image',
      description:
        `Saves a PNG, JPEG or WebP image (up to ${mb(images.config.maxImageBytes)}) to the user's StudyMeAI account ` +
        'and returns its attachment_id. Give the image in ONE of these ways: `image` (ChatGPT fills this in with a ' +
        'file the user attached), `image_url` (a public https link to the image), or `image_base64` (the file\'s ' +
        "bytes, only if you really have them; never make them up). If you can't give the image any of these ways " +
        '(e.g. the user attached it in Claude), call this with none of them: you get an `upload_url`; show it to the ' +
        'user, ask them to open it, choose the picture and press Upload, and wait until they say it is done. ' +
        'The upload is complete when this returns status "uploaded" (or once the user has used the link); then pass ' +
        'attachment_id to attach_image_to_note or create_note_with_images. An image not attached within ' +
        `${UNATTACHED_HOURS} hours is removed. The file type is checked from the file's contents.`,
      inputSchema: {
        image: chatGptFile.optional(),
        image_url: z.string().trim().max(2000).optional().describe('A public https:// link to a PNG, JPEG or WebP image.'),
        image_base64: z
          .string()
          // Twice the limit, so a slightly-too-big image gets the size check's clearer message.
          .max(Math.ceil((images.config.maxImageBytes * 8) / 3) + 1000)
          .optional()
          .describe('The image file as base64 (a data: URL works too).'),
        filename: z.string().trim().max(200).optional().describe('A name for the file, e.g. "intersection-diagram.png".'),
        mime_type: z
          .string()
          .trim()
          .max(100)
          .optional()
          .describe('image/png, image/jpeg or image/webp. Optional: the real type is read from the file.'),
      },
      annotations: ADDS,
      _meta: { 'openai/fileParams': ['image'] },
    },
    (args) =>
      run(async () => {
        const sources = [args.image, args.image_url, args.image_base64].filter((v) => v !== undefined && v !== '');
        if (sources.length > 1) throw new store.ToolError('Give the image in one way only: image, image_url or image_base64.');
        if (sources.length === 0) {
          const link = await createUploadLink(images, userId, {
            baseURL: images.baseURL,
            secret: images.secret,
            fileName: args.filename,
          });
          return {
            attachment_id: link.attachmentId,
            status: 'waiting for the user to upload',
            upload_url: link.uploadUrl,
            link_expires_at: link.expiresAt,
            next:
              'Show the user upload_url and ask them to open it, choose the image and press Upload (the link works ' +
              `once, for ${UPLOAD_LINK_MINUTES} minutes). When they say it is done, pass attachment_id to ` +
              'attach_image_to_note or create_note_with_images.',
          };
        }
        let bytes: Uint8Array;
        let declaredType = args.mime_type || null;
        let fileName = args.filename || null;
        if (args.image_base64) {
          const decoded = decodeBase64(args.image_base64);
          bytes = decoded.bytes;
          declaredType ??= decoded.type;
        } else {
          const fetched = await fetchImage(args.image?.download_url ?? args.image_url!, {
            maxBytes: images.config.maxImageBytes,
          });
          bytes = fetched.bytes;
          // A server's Content-Type is only a hint (many send octet-stream), so it isn't used: the bytes decide.
          declaredType ??= args.image?.mime_type || null;
          fileName ??= args.image?.file_name || fetched.fileName;
        }
        // A link is kept as the image's source; ChatGPT's download_url is a short-lived link to its own file.
        const sourceUrl = args.image_url || null;
        const stored = await storeImage(images, userId, { bytes, fileName, declaredType, sourceUrl });
        return {
          attachment_id: stored.attachmentId,
          status: 'uploaded',
          filename: stored.fileName,
          mime_type: stored.type,
          file_size: stored.size,
          width: stored.width,
          height: stored.height,
          source_url: sourceUrl,
          expires_if_not_attached_at: stored.expiresAt,
          next: 'Pass attachment_id to attach_image_to_note (an existing note) or create_note_with_images (a new note).',
        };
      }),
  );

  server.registerTool(
    'attach_image_to_note',
    {
      title: 'Attach an image to a note',
      description:
        "Adds an uploaded image (from upload_image) to one of the user's notes, with an optional caption and alt " +
        'text. On a Cornell note, pass `cornell_row` to show it inside the row it belongs to (read the note with ' +
        'get_note to choose); otherwise it shows after the note. The upload must be complete first. Attaching the ' +
        'same image to the same note again only updates its caption, alt text and source (and can move it into a row). ' +
        'One image can be attached to several notes.',
      inputSchema: {
        note_id: z.string().min(1).describe('From list_notes or create_note.'),
        attachment_id: attachmentId,
        caption,
        alt_text: altText,
        source_url: sourceUrl,
        cornell_row: cornellRow,
      },
      annotations: { ...ADDS, idempotentHint: true },
    },
    ({ note_id, attachment_id, caption, alt_text, source_url, cornell_row }) =>
      run(async () => {
        const [attached] = await noteImages.attachImages(db, userId, note_id, [
          { attachmentId: attachment_id, caption, altText: alt_text, sourceUrl: source_url, cornellRow: cornell_row },
        ]);
        return { noteId: note_id, ...attached };
      }),
  );

  server.registerTool(
    'create_note_with_images',
    {
      title: 'Create a note with images',
      description:
        'Like create_note, and also attaches uploaded images (from upload_image) to the new note in the order given, ' +
        'each with an optional caption and alt text. For a Cornell note, give each image the `cornell_row` it ' +
        'explains, so it shows inside that row; images without one show after the note. In a plain note, a line ' +
        '":::image <attachment_id>" in `body` shows that image there. Everything is saved together: if any image ' +
        'is missing or not uploaded yet, no note is made. Always pass `good_to_know` (see create_note). ' +
        `${FORMATTING} ${NOTE_EXTRAS} ${DIAGRAM_ORDER}`,
      inputSchema: {
        ...noteFields,
        images: z
          .array(z.object({ attachment_id: attachmentId, caption, alt_text: altText, source_url: sourceUrl, cornell_row: cornellRow }))
          .min(1)
          .max(20)
          .describe('The images, in the order they should appear.'),
      },
      annotations: ADDS,
    },
    ({ images: imageArgs, ...args }) =>
      run(async () => {
        const { note, attachments } = await noteImages.createNoteWithImages(
          db,
          userId,
          noteInput(args),
          imageArgs.map((i) => ({
            attachmentId: i.attachment_id,
            caption: i.caption,
            altText: i.alt_text,
            sourceUrl: i.source_url,
            cornellRow: i.cornell_row,
          })),
          caller.appName,
        );
        return {
          noteId: note.id,
          title: args.title,
          folder: note.folder || '(top level)',
          tags: note.tags,
          goodToKnow: note.goodToKnow ?? 'not added: pass good_to_know with the key points next time',
          attachments,
        };
      }),
  );

  server.registerTool(
    'list_note_attachments',
    {
      title: "List a note's attachments",
      description:
        "A note's images and other attached files in display order: each one's attachment_id, file name, type, size, " +
        'caption, alt text, and a display_url to view it (the link works for a short time).',
      inputSchema: { note_id: z.string().min(1).describe('From list_notes.') },
      annotations: READ_ONLY,
    },
    ({ note_id }) => run(() => noteImages.listAttachments(db, images.storage, userId, note_id)),
  );

  server.registerTool(
    'remove_note_attachment',
    {
      title: 'Remove an attachment from a note',
      description:
        "Takes an attachment off a note. Its file is deleted from the user's account too, unless another note still " +
        'uses the same image. Use list_note_attachments to find the attachment_id.',
      inputSchema: { note_id: z.string().min(1).describe('From list_notes.'), attachment_id: attachmentId },
      annotations: REMOVES,
    },
    ({ note_id, attachment_id }) => run(() => noteImages.removeAttachment(db, images.storage, userId, note_id, attachment_id)),
  );

  // --- changing what is there --------------------------------------------------------

  server.registerTool(
    'update_deck',
    {
      title: 'Rename or edit a deck',
      description:
        "Changes a deck's name or description, renames card groups inside it, or deletes groups (their cards stay " +
        'in the deck, without a group). Pass only what should change.',
      inputSchema: {
        deck_id: z.string().min(1).describe('From list_decks.'),
        name: text(200).optional(),
        description: z.string().trim().max(1000).optional().describe('"" clears it.'),
        rename_groups: z
          .array(z.object({ from: text(100).describe("The group's name now."), to: text(100).describe('Its new name.') }))
          .max(50)
          .optional(),
        delete_groups: z.array(text(100)).max(50).optional().describe('Names of groups to delete; their cards are kept.'),
      },
      annotations: CHANGES,
    },
    ({ deck_id, name, description, rename_groups, delete_groups }) =>
      run(() =>
        edits.updateDeck(db, userId, deck_id, { name, description, renameGroups: rename_groups, deleteGroups: delete_groups }),
      ),
  );

  server.registerTool(
    'delete_deck',
    {
      title: 'Delete a deck',
      description: `Deletes a deck with all its cards and groups. ${ONLY_WHEN_ASKED}`,
      inputSchema: { deck_id: z.string().min(1).describe('From list_decks.') },
      annotations: REMOVES,
    },
    ({ deck_id }) => run(() => edits.deleteDeck(db, userId, deck_id)),
  );

  server.registerTool(
    'update_cards',
    {
      title: 'Edit flashcards',
      description:
        "Changes cards' front, back or group (up to 200 at once). Pass only what should change for each card. " +
        `\`group\` puts the card in that group of its deck (made if missing); "" takes it out of its group. ${FORMATTING}`,
      inputSchema: {
        cards: z
          .array(
            z.object({
              card_id: z.string().min(1).describe('From get_deck.'),
              front: text(5000).optional(),
              back: text(10000).optional(),
              group: z.string().trim().max(100).optional(),
            }),
          )
          .min(1)
          .max(200),
      },
      annotations: CHANGES,
    },
    ({ cards: changes }) =>
      run(() =>
        edits.updateCards(
          db,
          userId,
          changes.map((c) => ({ cardId: c.card_id, front: c.front, back: c.back, group: c.group })),
        ),
      ),
  );

  server.registerTool(
    'move_cards',
    {
      title: 'Move flashcards to another deck',
      description:
        'Moves cards into a deck, optionally into one of its groups (made if missing). Moving within the same deck ' +
        'with a `group` regroups them.',
      inputSchema: {
        card_ids: ids('cards, from get_deck', 200),
        deck_id: z.string().min(1).describe('The deck to move them to, from list_decks.'),
        group: z.string().trim().max(100).optional().describe('A group in that deck. Leave out for no group.'),
      },
      annotations: CHANGES,
    },
    ({ card_ids, deck_id, group }) => run(() => edits.moveCards(db, userId, card_ids, deck_id, group)),
  );

  server.registerTool(
    'delete_cards',
    {
      title: 'Delete flashcards',
      description: `Deletes cards (up to 200 at once). ${ONLY_WHEN_ASKED}`,
      inputSchema: { card_ids: ids('cards, from get_deck', 200) },
      annotations: REMOVES,
    },
    ({ card_ids }) => run(() => edits.deleteCards(db, userId, card_ids)),
  );

  server.registerTool(
    'update_note',
    {
      title: 'Edit a note',
      description:
        'Changes a note: its title, style, text, tags or key points. Pass only what should change; the rest stays. ' +
        'Read it with get_note first and send whole fields back: `body` replaces the whole body, `cornell_rows` ' +
        `all the rows, \`tags\` all its tags (up to ${store.MAX_TAGS_PER_NOTE}; [] takes them off). \`good_to_know\` ` +
        `replaces this note's key points in its folder's "${store.GOOD_TO_KNOW_TITLE}" note. To change the style, ` +
        `also pass the text for the new style. ${FORMATTING} ${NOTE_EXTRAS} ${DIAGRAM_ORDER}`,
      inputSchema: {
        note_id: z.string().min(1).describe('From list_notes.'),
        title: text(200).optional(),
        style: z.enum(['plain', 'cornell']).optional(),
        body: noteFields.body,
        cornell_rows: noteFields.cornell_rows,
        summary: noteFields.summary,
        tags: z.array(text(50)).max(store.MAX_TAGS_PER_NOTE).optional().describe(`Up to ${store.MAX_TAGS_PER_NOTE} tag names.`),
        good_to_know: noteFields.good_to_know,
      },
      annotations: CHANGES,
    },
    ({ note_id, title, style, body, cornell_rows, summary, tags, good_to_know }) =>
      run(() =>
        edits.updateNote(
          db,
          userId,
          note_id,
          {
            title,
            style,
            body: cleanDiagrams(body, 'body'),
            cornellRows: cornell_rows?.map((row, i) => ({
              cue: row.cue,
              notes: cleanDiagrams(row.notes, `cornell_rows[${i}]`) ?? '',
            })),
            summary: cleanDiagrams(summary, 'summary'),
            tags,
            goodToKnow: good_to_know,
          },
          caller.appName,
        ),
      ),
  );

  server.registerTool(
    'edit_note_part',
    {
      title: 'Edit part of a note',
      description:
        'Changes one part of a note and leaves the rest as it is: the part get_note_part reads (pass the same `path`, ' +
        'or note_id with section, mark or tab_id). `action`: "replace" puts `text` in place of the part (a section keeps ' +
        'its heading unless `text` starts with a new one); "append" adds `text` at the end of the part (to add a new ' +
        'section, append it to the whole note with its heading); "prepend" adds `text` at its start (under a section\'s ' +
        'heading); "replace_text" changes the words `find`, which must be in the part once, to `text`: best for small ' +
        'fixes; "delete" removes the part, only when the student asks. Keep the student\'s marks ("{#…}") where they ' +
        'are. In a questions & answers tab a part is a question: a "Q: …" line with its answer on an "A: …" line under ' +
        `it; a quiz tab is changed with update_note_tab. ${FORMATTING} ${NOTE_EXTRAS} ${DIAGRAM_ORDER}`,
      inputSchema: {
        ...partQuery,
        action: z.enum(['replace', 'append', 'prepend', 'replace_text', 'delete']),
        text: z.string().max(100_000).optional().describe('The new text (not for "delete"). For "replace_text": what `find` becomes.'),
        find: z.string().max(20_000).optional().describe('For "replace_text": the exact words to change, as get_note_part gave them.'),
        remove_marks: z
          .boolean()
          .optional()
          .describe('Only when the student asked for their marks to go: lets the change leave out marks that were in the part.'),
      },
      annotations: CHANGES,
    },
    ({ action, text: newText, find, remove_marks, ...where }) =>
      run(() => parts.editPart(db, userId, partOf(where), { action, text: newText, find, removeMarks: remove_marks }, caller.appName)),
  );

  server.registerTool(
    'move_notes',
    {
      title: 'Move notes to another folder',
      description: 'Moves notes into a folder (folders on the path that do not exist yet are made). Empty path = top level.',
      inputSchema: { note_ids: ids('notes, from list_notes', 100), folder_path: folderPath },
      annotations: CHANGES,
    },
    ({ note_ids, folder_path }) => run(() => edits.moveNotes(db, userId, note_ids, folder_path, caller.appName)),
  );

  server.registerTool(
    'delete_notes',
    {
      title: 'Delete notes',
      description:
        `Deletes notes (up to 100 at once), with their sections in each folder's "${store.GOOD_TO_KNOW_TITLE}" note. ` +
        ONLY_WHEN_ASKED,
      inputSchema: { note_ids: ids('notes, from list_notes', 100) },
      annotations: REMOVES,
    },
    ({ note_ids }) => run(() => edits.deleteNotes(db, userId, note_ids)),
  );

  server.registerTool(
    'rename_folder',
    {
      title: 'Rename a folder',
      description: 'Renames a note folder. Folders in the same place must have different names.',
      inputSchema: { folder_path: folderPath.min(1).describe('The folder now, e.g. ["Class 10", "Physics"].'), new_name: text(100) },
      annotations: CHANGES,
    },
    ({ folder_path, new_name }) => run(() => edits.renameFolder(db, userId, folder_path, new_name)),
  );

  server.registerTool(
    'move_folder',
    {
      title: 'Move a folder',
      description:
        'Moves a folder, with everything in it, into another folder that already exists (empty `to_folder_path` = ' +
        'top level). A folder cannot go inside itself.',
      inputSchema: {
        folder_path: folderPath.min(1).describe('The folder to move.'),
        to_folder_path: folderPath.describe('Where to put it. Empty = top level.'),
      },
      annotations: CHANGES,
    },
    ({ folder_path, to_folder_path }) => run(() => edits.moveFolder(db, userId, folder_path, to_folder_path)),
  );

  server.registerTool(
    'delete_folder',
    {
      title: 'Delete a folder',
      description: `Deletes a folder with every folder and note inside it. ${ONLY_WHEN_ASKED}`,
      inputSchema: { folder_path: folderPath.min(1).describe('The folder to delete.') },
      annotations: REMOVES,
    },
    ({ folder_path }) => run(() => edits.deleteFolder(db, userId, folder_path)),
  );

  registerPathTools(server, db, { userId, clientId: caller.clientId, appName: caller.appName }, images, run);
  registerReminderTools(server, db, { userId, appName: caller.appName }, images.links, run);

  return server;
}
