import type { SQLiteDatabase } from 'expo-sqlite';

import { purgeOldTrash } from './trash';

export const DATABASE_NAME = 'flashcards.db';

// Each entry upgrades the schema by one version. Never edit an entry that has
// shipped; append a new one instead.
const MIGRATIONS: string[] = [
  // v1: decks and cards
  `
  CREATE TABLE IF NOT EXISTS decks (
    id          TEXT PRIMARY KEY NOT NULL,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE TABLE IF NOT EXISTS cards (
    id          TEXT PRIMARY KEY NOT NULL,
    deck_id     TEXT NOT NULL REFERENCES decks(id),
    front       TEXT NOT NULL,
    back        TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_cards_deck_id ON cards(deck_id);
  `,
  // v2: remember when a deck was last studied (for "Continue Studying" on Home)
  `
  ALTER TABLE decks ADD COLUMN last_studied_at TEXT;
  `,
  // v3: cards reviewed per day (for the streak and the consistency grid on Home)
  `
  CREATE TABLE IF NOT EXISTS study_log (
    day   TEXT PRIMARY KEY NOT NULL, -- local date, YYYY-MM-DD
    cards INTEGER NOT NULL DEFAULT 0
  );
  `,
  // v4: favourite cards, how hard a card felt last time, and files attached to cards
  `
  ALTER TABLE cards ADD COLUMN favorited_at TEXT;
  ALTER TABLE cards ADD COLUMN rating TEXT; -- 'hard' | 'ok' | 'easy', null = not rated yet
  ALTER TABLE cards ADD COLUMN rated_at TEXT;
  CREATE TABLE IF NOT EXISTS attachments (
    id          TEXT PRIMARY KEY NOT NULL,
    card_id     TEXT NOT NULL REFERENCES cards(id),
    side        TEXT NOT NULL, -- 'front' | 'back'
    kind        TEXT NOT NULL, -- 'image' | 'pdf' | 'audio'
    uri         TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    mime_type   TEXT,
    created_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_attachments_card_id ON attachments(card_id);
  `,
  // v5: small app settings, e.g. whether the welcome tour has been seen
  `
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  );
  `,
  // v6: total time spent studying each deck, in seconds
  `
  ALTER TABLE decks ADD COLUMN study_seconds INTEGER NOT NULL DEFAULT 0;
  `,
  // v7: notes in folders that can be nested to any depth (e.g. Class → Subject → Chapter → Topic)
  `
  CREATE TABLE IF NOT EXISTS folders (
    id          TEXT PRIMARY KEY NOT NULL,
    parent_id   TEXT REFERENCES folders(id), -- null = top level
    name        TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_folders_parent_id ON folders(parent_id);
  CREATE TABLE IF NOT EXISTS notes (
    id           TEXT PRIMARY KEY NOT NULL,
    folder_id    TEXT REFERENCES folders(id), -- null = top level
    title        TEXT NOT NULL,
    style        TEXT NOT NULL DEFAULT 'plain', -- 'plain' | 'cornell' | 'handwritten'
    body         TEXT NOT NULL DEFAULT '',      -- plain notes (light formatting)
    cornell_rows TEXT NOT NULL DEFAULT '[]',    -- Cornell notes: JSON [{ "cue": "", "notes": "" }]
    summary      TEXT NOT NULL DEFAULT '',      -- Cornell notes: summary at the bottom
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    deleted_at   TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_notes_folder_id ON notes(folder_id);
  CREATE TABLE IF NOT EXISTS note_attachments (
    id          TEXT PRIMARY KEY NOT NULL,
    note_id     TEXT NOT NULL REFERENCES notes(id),
    kind        TEXT NOT NULL, -- 'image' | 'pdf' | 'audio'
    uri         TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    mime_type   TEXT,
    created_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_note_attachments_note_id ON note_attachments(note_id);
  `,
  // v8: who made a note: null = the user, else the AI app's name (e.g. 'Claude'), for notes added through MCP
  `
  ALTER TABLE notes ADD COLUMN created_by TEXT;
  `,
  // v9: favourite notes and folders, and tags (labels) that group notes from any folder
  `
  ALTER TABLE notes ADD COLUMN favorited_at TEXT;
  ALTER TABLE folders ADD COLUMN favorited_at TEXT;
  CREATE TABLE IF NOT EXISTS tags (
    id          TEXT PRIMARY KEY NOT NULL,
    name        TEXT NOT NULL,
    color       TEXT NOT NULL DEFAULT 'blue',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE TABLE IF NOT EXISTS note_tags (
    note_id     TEXT NOT NULL REFERENCES notes(id),
    tag_id      TEXT NOT NULL REFERENCES tags(id),
    created_at  TEXT NOT NULL,
    deleted_at  TEXT, -- soft delete, like everything else, so removing a tag can be synced
    PRIMARY KEY (note_id, tag_id)
  );
  CREATE INDEX IF NOT EXISTS idx_note_tags_tag_id ON note_tags(tag_id);
  `,
  // v10: sync with the user's account. Triggers note every changed row in sync_outbox, so the
  // data functions don't need to know about syncing. While sync writes rows that came from the
  // server it sets sync_state 'applying', and the triggers stay quiet.
  `
  CREATE TABLE IF NOT EXISTS sync_outbox (
    table_name  TEXT NOT NULL,
    row_id      TEXT NOT NULL, -- note_tags: '<note_id>:<tag_id>'
    changed_at  TEXT NOT NULL, -- ISO time of the latest local change
    PRIMARY KEY (table_name, row_id)
  );
  CREATE TABLE IF NOT EXISTS sync_state (
    key   TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  );
  ${syncTriggers('decks', 'NEW.id')}
  ${syncTriggers('cards', 'NEW.id')}
  ${syncTriggers('folders', 'NEW.id')}
  ${syncTriggers('notes', 'NEW.id')}
  ${syncTriggers('tags', 'NEW.id')}
  ${syncTriggers('note_tags', "NEW.note_id || ':' || NEW.tag_id")}
  `,
  // v11: time studied per day, in seconds (shown when you tap a day in the consistency grid)
  `
  ALTER TABLE study_log ADD COLUMN seconds INTEGER NOT NULL DEFAULT 0;
  `,
  // v12: attachments sync too. The file itself goes to the account's file storage; remote_key
  // is where (null = not uploaded yet). uri is this device's copy ('' = not downloaded yet), so
  // it never syncs and changing it doesn't count as a change.
  `
  ALTER TABLE attachments ADD COLUMN remote_key TEXT;
  ALTER TABLE note_attachments ADD COLUMN remote_key TEXT;
  ${syncTriggers('attachments', 'NEW.id', ['card_id', 'side', 'kind', 'name', 'mime_type', 'deleted_at', 'remote_key'])}
  ${syncTriggers('note_attachments', 'NEW.id', ['note_id', 'kind', 'name', 'mime_type', 'deleted_at', 'remote_key'])}
  -- Deleting a card or note (also through its deck or folder) deletes its attachments, so their
  -- stored files are removed from the account too.
  CREATE TRIGGER IF NOT EXISTS cards_delete_attachments AFTER UPDATE OF deleted_at ON cards
  WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
  BEGIN
    UPDATE attachments SET deleted_at = NEW.deleted_at WHERE card_id = NEW.id AND deleted_at IS NULL;
  END;
  CREATE TRIGGER IF NOT EXISTS notes_delete_attachments AFTER UPDATE OF deleted_at ON notes
  WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
  BEGIN
    UPDATE note_attachments SET deleted_at = NEW.deleted_at WHERE note_id = NEW.id AND deleted_at IS NULL;
  END;
  UPDATE attachments SET deleted_at = (SELECT deleted_at FROM cards WHERE cards.id = attachments.card_id)
   WHERE deleted_at IS NULL AND card_id IN (SELECT id FROM cards WHERE deleted_at IS NOT NULL);
  UPDATE note_attachments SET deleted_at = (SELECT deleted_at FROM notes WHERE notes.id = note_attachments.note_id)
   WHERE deleted_at IS NULL AND note_id IN (SELECT id FROM notes WHERE deleted_at IS NOT NULL);
  INSERT OR IGNORE INTO sync_outbox (table_name, row_id, changed_at)
    SELECT 'attachments', id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM attachments
     WHERE EXISTS (SELECT 1 FROM sync_state WHERE key = 'user_id');
  INSERT OR IGNORE INTO sync_outbox (table_name, row_id, changed_at)
    SELECT 'note_attachments', id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM note_attachments
     WHERE EXISTS (SELECT 1 FROM sync_state WHERE key = 'user_id');
  `,
  // v13: groups of cards inside a deck (e.g. "Chapter 1", "Formulas"). A card's group_id is
  // null when it isn't in a group. Deleting a group keeps its cards; they become ungrouped.
  `
  CREATE TABLE IF NOT EXISTS card_groups (
    id          TEXT PRIMARY KEY NOT NULL,
    deck_id     TEXT NOT NULL REFERENCES decks(id),
    name        TEXT NOT NULL,
    position    INTEGER NOT NULL DEFAULT 0, -- order in the deck, smallest first
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_card_groups_deck_id ON card_groups(deck_id);
  -- No foreign key: a sync can bring a card before its group. A missing group reads as no group.
  ALTER TABLE cards ADD COLUMN group_id TEXT;
  ${syncTriggers('card_groups', 'NEW.id')}
  `,
  // v14: images on notes get a caption, alt text (what the picture shows, for screen readers)
  // and an order. AI apps can add images to notes (MCP upload_image / attach_image_to_note).
  // The update trigger is made again so changes to the new columns sync too.
  `
  ALTER TABLE note_attachments ADD COLUMN caption TEXT;
  ALTER TABLE note_attachments ADD COLUMN alt_text TEXT;
  ALTER TABLE note_attachments ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
  DROP TRIGGER IF EXISTS sync_note_attachments_insert;
  DROP TRIGGER IF EXISTS sync_note_attachments_update;
  ${syncTriggers('note_attachments', 'NEW.id', ['note_id', 'kind', 'name', 'mime_type', 'deleted_at', 'remote_key', 'caption', 'alt_text', 'position'])}
  `,
  // v15: a handwriting page for each heading or question of a note (tap "1 Learning objectives"
  // to write about it). The id is "<note_id>:<page>", so two devices that start the same page
  // write the same row. `page` is the heading's key (lib/textbook.ts pageKey); `ink` is the drawing.
  `
  CREATE TABLE IF NOT EXISTS note_pages (
    id          TEXT PRIMARY KEY NOT NULL,
    note_id     TEXT NOT NULL REFERENCES notes(id),
    page        TEXT NOT NULL,
    title       TEXT NOT NULL DEFAULT '', -- the heading or question, as it was when last written on
    ink         TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_note_pages_note_id ON note_pages(note_id);
  ${syncTriggers('note_pages', 'NEW.id')}
  CREATE TRIGGER IF NOT EXISTS notes_delete_pages AFTER UPDATE OF deleted_at ON notes
  WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
  BEGIN
    UPDATE note_pages SET deleted_at = NEW.deleted_at WHERE note_id = NEW.id AND deleted_at IS NULL;
  END;
  `,
  // v16: who made a deck, card or folder, like notes.created_by: null = not recorded (made in
  // the app, or before this was kept), else the AI app's name.
  `
  ALTER TABLE decks ADD COLUMN created_by TEXT;
  ALTER TABLE cards ADD COLUMN created_by TEXT;
  ALTER TABLE folders ADD COLUMN created_by TEXT;
  `,
  // v17: study history syncs, so the streak follows the account. Each device keeps its own
  // total for a day (id "<day>:<device_id>") and the totals are added up, so studying on two
  // devices in one day counts both. Existing history moves over from study_log.
  `
  CREATE TABLE IF NOT EXISTS study_days (
    id      TEXT PRIMARY KEY NOT NULL,
    day     TEXT NOT NULL, -- local date, YYYY-MM-DD
    cards   INTEGER NOT NULL DEFAULT 0,
    seconds INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_study_days_day ON study_days(day);
  INSERT OR IGNORE INTO sync_state (key, value) VALUES ('device_id', lower(hex(randomblob(8))));
  INSERT INTO study_days (id, day, cards, seconds)
    SELECT day || ':' || (SELECT value FROM sync_state WHERE key = 'device_id'), day, cards, seconds FROM study_log;
  DROP TABLE study_log;
  ${syncTriggers('study_days', 'NEW.id')}
  -- Already signed in: send the history, and read the account again from the start, in case
  -- another device sent its history before this one could understand it.
  INSERT OR IGNORE INTO sync_outbox (table_name, row_id, changed_at)
    SELECT 'study_days', id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM study_days
     WHERE EXISTS (SELECT 1 FROM sync_state WHERE key = 'user_id');
  UPDATE sync_state SET value = '0' WHERE key = 'cursor';
  `,
  // v18: what was studied, for the statistics (data/events.ts). One table for every kind of
  // event; rows are only added or grow, never removed, and refer to cards, decks and notes by
  // id without a foreign key, so history stays when they are deleted.
  `
  CREATE TABLE IF NOT EXISTS study_events (
    id          TEXT PRIMARY KEY NOT NULL,
    type        TEXT NOT NULL, -- 'review' | 'session' | 'reading' | 'goal'
    day         TEXT NOT NULL, -- local date when it happened, YYYY-MM-DD
    hour        INTEGER NOT NULL DEFAULT 0, -- local hour when it happened, 0-23
    occurred_at TEXT NOT NULL, -- ISO time
    deck_id     TEXT,
    card_id     TEXT,
    note_id     TEXT,
    rating      TEXT,          -- reviews: 'hard' | 'ok' | 'easy'
    seconds     INTEGER NOT NULL DEFAULT 0, -- sessions and reading
    data        TEXT           -- goals: JSON
  );
  CREATE INDEX IF NOT EXISTS idx_study_events_type_day ON study_events(type, day);
  CREATE INDEX IF NOT EXISTS idx_study_events_card_id ON study_events(card_id);
  ${syncTriggers('study_events', 'NEW.id')}
  -- Read the account again from the start: an older version of the app skips events another
  -- device sent.
  UPDATE sync_state SET value = '0' WHERE key = 'cursor';
  `,
  // v19: a note's extra tabs next to its text: "Key points", "Questions & answers" (Q:/A: lines,
  // see lib/note-tabs.ts) or any title. Made in the app or by AI apps (MCP add_note_tab).
  `
  CREATE TABLE IF NOT EXISTS note_tabs (
    id          TEXT PRIMARY KEY NOT NULL,
    note_id     TEXT NOT NULL REFERENCES notes(id),
    kind        TEXT NOT NULL DEFAULT 'custom', -- 'key_points' | 'qa' | 'quiz' | 'custom'
    title       TEXT NOT NULL DEFAULT '',
    body        TEXT NOT NULL DEFAULT '',
    position    INTEGER NOT NULL DEFAULT 0,
    created_by  TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_note_tabs_note_id ON note_tabs(note_id);
  ${syncTriggers('note_tabs', 'NEW.id')}
  CREATE TRIGGER IF NOT EXISTS notes_delete_tabs AFTER UPDATE OF deleted_at ON notes
  WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
  BEGIN
    UPDATE note_tabs SET deleted_at = NEW.deleted_at WHERE note_id = NEW.id AND deleted_at IS NULL;
  END;
  -- Read the account again from the start: an older version of the app skipped tabs an AI app added.
  UPDATE sync_state SET value = '0' WHERE key = 'cursor';
  `,
  // v20: the note a card was made from (Make flashcards on a note), so the card can open its note
  // and the note can list its cards. No foreign key: a sync can bring a card before its note, and a
  // deleted note just reads as no note.
  `
  ALTER TABLE cards ADD COLUMN note_id TEXT;
  CREATE INDEX IF NOT EXISTS idx_cards_note_id ON cards(note_id);
  `,
  // v21: conversations with the study assistant (data/assistant.ts). The messages are one JSON
  // list, so a chat syncs as one row; `scope` is what it is about (JSON: all notes, a folder, a note).
  `
  CREATE TABLE IF NOT EXISTS ai_chats (
    id          TEXT PRIMARY KEY NOT NULL,
    title       TEXT NOT NULL DEFAULT '',
    scope       TEXT NOT NULL DEFAULT '{"kind":"all"}',
    messages    TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ai_chats_updated_at ON ai_chats(updated_at);
  ${syncTriggers('ai_chats', 'NEW.id')}
  `,
  // v22: quizzes (data/quizzes.ts, lib/quiz.ts) and the student's attempts at them. A quiz's
  // questions and an attempt's answers are JSON lists, so each syncs as one row. No foreign key from
  // attempts to quizzes: a sync can bring an attempt before its quiz.
  `
  CREATE TABLE IF NOT EXISTS quizzes (
    id          TEXT PRIMARY KEY NOT NULL,
    title       TEXT NOT NULL DEFAULT '',
    source      TEXT NOT NULL DEFAULT '{}', -- JSON: the note, folder or notes it was made from
    difficulty  TEXT NOT NULL DEFAULT 'medium',
    questions   TEXT NOT NULL DEFAULT '[]',
    created_by  TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    deleted_at  TEXT
  );
  ${syncTriggers('quizzes', 'NEW.id')}
  CREATE TABLE IF NOT EXISTS quiz_attempts (
    id           TEXT PRIMARY KEY NOT NULL,
    quiz_id      TEXT NOT NULL,
    mode         TEXT NOT NULL DEFAULT 'all', -- 'all' | 'wrong' (only questions answered wrong before)
    responses    TEXT NOT NULL DEFAULT '[]',
    score        REAL NOT NULL DEFAULT 0,      -- right answers, a partly right one counting half
    total        INTEGER NOT NULL DEFAULT 0,
    started_at   TEXT NOT NULL,
    finished_at  TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    deleted_at   TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_quiz_attempts_quiz_id ON quiz_attempts(quiz_id);
  ${syncTriggers('quiz_attempts', 'NEW.id')}
  CREATE TRIGGER IF NOT EXISTS quizzes_delete_attempts AFTER UPDATE OF deleted_at ON quizzes
  WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
  BEGIN
    UPDATE quiz_attempts SET deleted_at = NEW.deleted_at, updated_at = NEW.deleted_at
     WHERE quiz_id = NEW.id AND deleted_at IS NULL;
  END;
  `,
  // v23: learning paths (data/paths.ts, lib/paths.ts). A path's roadmap is one row per stage, module,
  // topic, project or milestone in path_nodes (parent_id makes the tree), so editing one topic never
  // clashes with another in a sync. Sessions are the study calendar: a missed one is kept as 'missed'
  // and a new row takes its place, so history is never rewritten. Exercise attempts are only ever
  // added. Lessons are notes, topic quizzes are quizzes and a path's cards are a deck, so they live
  // in the existing tables. Mastery and recommendations are worked out from attempts, not stored;
  // only the student's answer to a recommendation is (path_decisions).
  // No foreign keys between these tables: a sync can bring a child before its parent. No CHECKs
  // either: a value from a newer app must not stop an older one from syncing; readers tidy instead.
  `
  CREATE TABLE IF NOT EXISTS learning_paths (
    id            TEXT PRIMARY KEY NOT NULL,
    title         TEXT NOT NULL DEFAULT '',
    goal          TEXT NOT NULL DEFAULT '',          -- the goal as the student wrote it
    subject       TEXT NOT NULL DEFAULT '',
    level         TEXT NOT NULL DEFAULT 'beginner',  -- where the student starts: 'beginner' | 'intermediate' | 'advanced'
    target        TEXT NOT NULL DEFAULT 'intermediate', -- where they want to get: same values, or 'expert'
    availability  TEXT NOT NULL DEFAULT '{}',        -- JSON: days, time window, minutes a day, break, dates
    preferences   TEXT NOT NULL DEFAULT '{}',        -- JSON: learning style, practice weight, source notes
    status        TEXT NOT NULL DEFAULT 'draft',     -- 'draft' | 'active' | 'paused' | 'completed' | 'archived'
    folder_id     TEXT,                              -- where its lessons are saved as notes
    deck_id       TEXT,                              -- its flashcards
    start_date    TEXT,                              -- YYYY-MM-DD
    end_date      TEXT,                              -- target finish, YYYY-MM-DD; null = no deadline
    paused_at     TEXT,
    created_by    TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    deleted_at    TEXT
  );
  ${syncTriggers('learning_paths', 'NEW.id')}

  CREATE TABLE IF NOT EXISTS path_nodes (
    id            TEXT PRIMARY KEY NOT NULL,
    path_id       TEXT NOT NULL,
    parent_id     TEXT,                              -- null = a stage (top level)
    kind          TEXT NOT NULL DEFAULT 'topic',     -- 'stage' | 'module' | 'topic' | 'project' | 'milestone'
    position      INTEGER NOT NULL DEFAULT 0,        -- order under its parent, smallest first
    title         TEXT NOT NULL DEFAULT '',
    description   TEXT NOT NULL DEFAULT '',
    objectives    TEXT NOT NULL DEFAULT '[]',        -- JSON list of what the student will be able to do
    prereq_ids    TEXT NOT NULL DEFAULT '[]',        -- JSON list of node ids that must come first
    details       TEXT NOT NULL DEFAULT '{}',        -- JSON: study material, practice activities
    criteria      TEXT NOT NULL DEFAULT '{}',        -- JSON: what counts as mastered (lib/paths.ts)
    est_minutes   INTEGER NOT NULL DEFAULT 0,
    difficulty    TEXT NOT NULL DEFAULT 'medium',    -- 'easy' | 'medium' | 'hard'
    state         TEXT NOT NULL DEFAULT 'not_started', -- 'not_started' | 'in_progress' | 'completed' | 'skipped'
    note_id       TEXT,                              -- the lesson, once made
    origin        TEXT NOT NULL DEFAULT 'ai',        -- 'ai' | 'student' | 'adapted' (added because of results)
    started_at    TEXT,
    completed_at  TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    deleted_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_path_nodes_path_id ON path_nodes(path_id);
  CREATE INDEX IF NOT EXISTS idx_path_nodes_parent_id ON path_nodes(parent_id);
  ${syncTriggers('path_nodes', 'NEW.id')}

  CREATE TABLE IF NOT EXISTS path_sessions (
    id            TEXT PRIMARY KEY NOT NULL,
    path_id       TEXT NOT NULL,
    node_id       TEXT,                              -- null for a session not about one topic
    kind          TEXT NOT NULL DEFAULT 'learn',     -- 'learn' | 'practice' | 'quiz' | 'revision' | 'project'
    day           TEXT NOT NULL,                     -- local date, YYYY-MM-DD
    start_minute  INTEGER NOT NULL DEFAULT 0,        -- local time, minutes after midnight
    minutes       INTEGER NOT NULL DEFAULT 0,        -- planned length
    status        TEXT NOT NULL DEFAULT 'planned',   -- 'planned' | 'done' | 'missed' | 'skipped'
    replaces_id   TEXT,                              -- the missed session this one makes up for
    edited        INTEGER NOT NULL DEFAULT 0,        -- 1 = the student moved it; rescheduling leaves it be
    seconds       INTEGER NOT NULL DEFAULT 0,        -- time actually studied
    done_at       TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    deleted_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_path_sessions_path_day ON path_sessions(path_id, day);
  CREATE INDEX IF NOT EXISTS idx_path_sessions_day ON path_sessions(day);
  CREATE INDEX IF NOT EXISTS idx_path_sessions_node_id ON path_sessions(node_id);
  ${syncTriggers('path_sessions', 'NEW.id')}

  CREATE TABLE IF NOT EXISTS path_exercises (
    id            TEXT PRIMARY KEY NOT NULL,
    path_id       TEXT NOT NULL,
    node_id       TEXT NOT NULL,
    kind          TEXT NOT NULL DEFAULT 'problem',   -- 'mcq' | 'coding' | 'problem' | 'assignment' | 'mini_project' | 'project'
    title         TEXT NOT NULL DEFAULT '',
    prompt        TEXT NOT NULL DEFAULT '',
    language      TEXT,                              -- coding: 'javascript' | 'python' | other
    spec          TEXT NOT NULL DEFAULT '{}',        -- JSON: starter code, tests, hints, solution, rubric
    difficulty    TEXT NOT NULL DEFAULT 'medium',
    position      INTEGER NOT NULL DEFAULT 0,
    origin        TEXT NOT NULL DEFAULT 'ai',
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    deleted_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_path_exercises_node_id ON path_exercises(node_id);
  CREATE INDEX IF NOT EXISTS idx_path_exercises_path_id ON path_exercises(path_id);
  ${syncTriggers('path_exercises', 'NEW.id')}

  CREATE TABLE IF NOT EXISTS exercise_attempts (
    id            TEXT PRIMARY KEY NOT NULL,
    exercise_id   TEXT NOT NULL,
    path_id       TEXT NOT NULL,
    node_id       TEXT NOT NULL,
    submission    TEXT NOT NULL DEFAULT '',
    result        TEXT NOT NULL DEFAULT '{}',        -- JSON: tests run and passed, feedback
    score         REAL NOT NULL DEFAULT 0,           -- 0 to 1
    passed        INTEGER NOT NULL DEFAULT 0,
    hints_used    INTEGER NOT NULL DEFAULT 0,
    solution_seen INTEGER NOT NULL DEFAULT 0,        -- 1 = the solution was shown before this attempt
    seconds       INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    deleted_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_exercise_attempts_exercise_id ON exercise_attempts(exercise_id);
  CREATE INDEX IF NOT EXISTS idx_exercise_attempts_node_id ON exercise_attempts(node_id);
  CREATE INDEX IF NOT EXISTS idx_exercise_attempts_path_id ON exercise_attempts(path_id);
  ${syncTriggers('exercise_attempts', 'NEW.id')}

  -- The student's answer to a recommendation; id "<path_id>:<recommendation key>", so two devices
  -- answering the same one write the same row.
  CREATE TABLE IF NOT EXISTS path_decisions (
    id            TEXT PRIMARY KEY NOT NULL,
    path_id       TEXT NOT NULL,
    rec_key       TEXT NOT NULL,
    decision      TEXT NOT NULL,                     -- 'accepted' | 'dismissed'
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    deleted_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_path_decisions_path_id ON path_decisions(path_id);
  ${syncTriggers('path_decisions', 'NEW.id')}

  -- Deleting a path deletes its roadmap, calendar, exercises and attempts. Its lesson notes and
  -- deck stay: they are the student's notes and cards now.
  CREATE TRIGGER IF NOT EXISTS learning_paths_delete_children AFTER UPDATE OF deleted_at ON learning_paths
  WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
  BEGIN
    UPDATE path_nodes SET deleted_at = NEW.deleted_at, updated_at = NEW.deleted_at WHERE path_id = NEW.id AND deleted_at IS NULL;
    UPDATE path_sessions SET deleted_at = NEW.deleted_at, updated_at = NEW.deleted_at WHERE path_id = NEW.id AND deleted_at IS NULL;
    UPDATE path_exercises SET deleted_at = NEW.deleted_at, updated_at = NEW.deleted_at WHERE path_id = NEW.id AND deleted_at IS NULL;
    UPDATE exercise_attempts SET deleted_at = NEW.deleted_at, updated_at = NEW.deleted_at WHERE path_id = NEW.id AND deleted_at IS NULL;
    UPDATE path_decisions SET deleted_at = NEW.deleted_at, updated_at = NEW.deleted_at WHERE path_id = NEW.id AND deleted_at IS NULL;
  END;
  -- Removing a topic removes its exercises and the sessions still to come; sessions already
  -- studied or missed, and attempts, stay as history.
  CREATE TRIGGER IF NOT EXISTS path_nodes_delete_children AFTER UPDATE OF deleted_at ON path_nodes
  WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
  BEGIN
    UPDATE path_exercises SET deleted_at = NEW.deleted_at, updated_at = NEW.deleted_at WHERE node_id = NEW.id AND deleted_at IS NULL;
    UPDATE path_sessions SET deleted_at = NEW.deleted_at, updated_at = NEW.deleted_at
     WHERE node_id = NEW.id AND deleted_at IS NULL AND status = 'planned';
  END;
  `,
  // v24: the recycle bin (data/trash.ts). A deleted note or folder stays in the bin, and can be
  // restored, until purged_at is set: emptied from the bin, or 30 days after it was deleted.
  // So a note's attachments are now deleted (and their files removed from the account) when it
  // is purged, not when it goes in the bin. Notes and folders deleted before the bin existed
  // already lost their attachments, so they count as purged.
  `
  ALTER TABLE notes ADD COLUMN purged_at TEXT;
  ALTER TABLE folders ADD COLUMN purged_at TEXT;
  DROP TRIGGER IF EXISTS notes_delete_attachments;
  CREATE TRIGGER IF NOT EXISTS notes_purge_attachments AFTER UPDATE OF purged_at ON notes
  WHEN NEW.purged_at IS NOT NULL AND OLD.purged_at IS NULL
  BEGIN
    UPDATE note_attachments SET deleted_at = NEW.purged_at WHERE note_id = NEW.id AND deleted_at IS NULL;
  END;
  UPDATE notes SET purged_at = deleted_at WHERE deleted_at IS NOT NULL;
  UPDATE folders SET purged_at = deleted_at WHERE deleted_at IS NOT NULL;
  `,
  // v25: where a note's image came from (an https link), shown under it as its source. Set by
  // AI apps that add an image from a link (MCP upload_image). The update trigger is made again
  // so a change to it syncs too.
  `
  ALTER TABLE note_attachments ADD COLUMN source_url TEXT;
  DROP TRIGGER IF EXISTS sync_note_attachments_insert;
  DROP TRIGGER IF EXISTS sync_note_attachments_update;
  ${syncTriggers('note_attachments', 'NEW.id', ['note_id', 'kind', 'name', 'mime_type', 'deleted_at', 'remote_key', 'caption', 'alt_text', 'source_url', 'position'])}
  `,
  // v26: "Recall me": when a card should come back (ISO time), picked while studying. Cleared once
  // the card is rated after that time. The cards sync trigger counts any column, so it syncs.
  `
  ALTER TABLE cards ADD COLUMN recall_at TEXT;
  CREATE INDEX IF NOT EXISTS cards_recall_at ON cards (recall_at) WHERE recall_at IS NOT NULL;
  `,
  // v27: the Calendar's reminders and exams (data/calendar-reminders.ts, lib/calendar-reminders.ts).
  // A day and a time of day (local, like path sessions), how it repeats, when it reminds, and what
  // it opens. Revision days planned for an exam point back to it (parent_id). Synced.
  `
  CREATE TABLE IF NOT EXISTS reminders (
    id            TEXT PRIMARY KEY NOT NULL,
    kind          TEXT NOT NULL DEFAULT 'reminder',  -- 'reminder' | 'exam'
    title         TEXT NOT NULL,
    details       TEXT NOT NULL DEFAULT '',
    day           TEXT NOT NULL,                     -- local date, YYYY-MM-DD: the only or first day
    minute        INTEGER,                           -- minutes after midnight; null = all day
    repeat        TEXT NOT NULL DEFAULT 'none',      -- 'none' | 'daily' | 'weekly' | 'monthly'
    repeat_days   TEXT NOT NULL DEFAULT '[]',        -- weekly: weekdays, 0 = Sunday (JSON)
    until_day     TEXT,                              -- the last day it repeats on; null = for good
    alert_minutes INTEGER,                           -- reminds this many minutes before; null = doesn't
    link_kind     TEXT,                              -- what it opens: 'deck' | 'note' | 'folder' | 'quiz' | 'path' | 'due' | 'memories'
    link_id       TEXT,
    link_title    TEXT NOT NULL DEFAULT '',
    parent_id     TEXT,                              -- a revision day: its exam's id
    done_days     TEXT NOT NULL DEFAULT '[]',        -- days ticked off (JSON)
    snooze        TEXT,                              -- JSON {day, at}: put off from the banner
    created_by    TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    deleted_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_reminders_day ON reminders(day);
  CREATE INDEX IF NOT EXISTS idx_reminders_parent_id ON reminders(parent_id) WHERE parent_id IS NOT NULL;
  ${syncTriggers('reminders', 'NEW.id')}
  `,
  // v28: study sessions on the Calendar (kind 'study'): a time to study something, from `minute` to
  // end_minute ("Maths, 9:30 am to 11:00 am"). Null for reminders and exams. The reminders sync
  // trigger counts any column, so it syncs.
  `
  ALTER TABLE reminders ADD COLUMN end_minute INTEGER;
  `,
  // v29: when a learning path was marked finished (setPathStatus), the day its XP is earned on. It
  // was the day the path last changed, which moved with every later change, deleting it included.
  // The learning_paths sync trigger counts any column, so it syncs.
  `
  ALTER TABLE learning_paths ADD COLUMN completed_at TEXT;
  `,
  // v30: decks and cards go in the recycle bin too, like notes and folders (v24): a card's
  // attachments are deleted when it is purged, not when it goes in the bin. Decks and cards deleted
  // before this already lost their attachments, so they count as purged. That is marked on this
  // device only ('applying' keeps the sync triggers quiet): another device may have put some of
  // them in its bin since, and sending this would empty them from it. The account is read again
  // from the start instead, which brings those back as they are there.
  `
  ALTER TABLE decks ADD COLUMN purged_at TEXT;
  ALTER TABLE cards ADD COLUMN purged_at TEXT;
  DROP TRIGGER IF EXISTS cards_delete_attachments;
  INSERT OR REPLACE INTO sync_state (key, value) VALUES ('applying', '1');
  UPDATE decks SET purged_at = deleted_at WHERE deleted_at IS NOT NULL;
  UPDATE cards SET purged_at = deleted_at WHERE deleted_at IS NOT NULL;
  DELETE FROM sync_state WHERE key = 'applying';
  CREATE TRIGGER IF NOT EXISTS cards_purge_attachments AFTER UPDATE OF purged_at ON cards
  WHEN NEW.purged_at IS NOT NULL AND OLD.purged_at IS NULL
  BEGIN
    UPDATE attachments SET deleted_at = NEW.purged_at WHERE card_id = NEW.id AND deleted_at IS NULL;
  END;
  UPDATE sync_state SET value = '0' WHERE key = 'cursor';
  `,
  // v31: the recycle bin for a note's tabs too (data/trash.ts). Tabs deleted before this show in it as
  // well, as their text was always kept. The account is read again from the start, for tabs a device
  // with this version emptied from the bin.
  `
  ALTER TABLE note_tabs ADD COLUMN purged_at TEXT;
  UPDATE sync_state SET value = '0' WHERE key = 'cursor';
  `,
  // v32: what the student marked a note as, comma-separated: "important,read" (lib/study-marks.ts);
  // null = nothing. The notes sync trigger counts any column, so it syncs. The account is read again
  // from the start, for marks another device sent before this one had the column.
  `
  ALTER TABLE notes ADD COLUMN study_marks TEXT;
  UPDATE sync_state SET value = '0' WHERE key = 'cursor';
  `,
];

// An upsert, not INSERT OR REPLACE: inside a trigger, OR REPLACE is overridden by the
// conflict rule of the statement that fired it (e.g. setNoteTags's ON CONFLICT … DO UPDATE).
// `updateColumns`: only updates to these columns count (default: any column).
function syncTriggers(table: string, rowId: string, updateColumns?: string[]): string {
  return ['INSERT', 'UPDATE']
    .map(
      (event) => `
  CREATE TRIGGER IF NOT EXISTS sync_${table}_${event.toLowerCase()} AFTER ${event}${
    event === 'UPDATE' && updateColumns ? ` OF ${updateColumns.join(', ')}` : ''
  } ON ${table}
  WHEN NOT EXISTS (SELECT 1 FROM sync_state WHERE key = 'applying')
  BEGIN
    INSERT INTO sync_outbox (table_name, row_id, changed_at)
    VALUES ('${table}', ${rowId}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT (table_name, row_id) DO UPDATE SET changed_at = excluded.changed_at;
  END;`,
    )
    .join('\n');
}

/** Runs once when the app opens the database (SQLiteProvider onInit). */
export async function migrateDbIfNeeded(db: SQLiteDatabase): Promise<void> {
  // With WAL, synchronous = NORMAL saves without waiting for the disk on every write; the
  // database can't be corrupted by it, though a power cut may lose the last moment's changes.
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');

  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let version = row?.user_version ?? 0;

  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version];
    await db.withTransactionAsync(async () => {
      await db.execAsync(sql);
    });
    version += 1;
    await db.execAsync(`PRAGMA user_version = ${version}`);
  }

  // Empty what has been in the recycle bin too long. Never stops the app from opening.
  await purgeOldTrash(db).catch(() => {});
}
