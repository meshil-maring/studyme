// Shared data shapes. IDs are UUIDs created on the device so guest data can be
// synced to the server later (v2) without ID clashes.

export type Deck = {
  id: string;
  name: string;
  description: string;
  createdAt: string; // ISO date string
  updatedAt: string;
  deletedAt: string | null; // soft delete: set instead of removing the row
  lastStudiedAt: string | null; // when a study session last opened this deck
  studySeconds: number; // total time spent studying this deck's cards
  /** The AI app that made it, e.g. 'Claude'; empty when not recorded. */
  createdBy?: string | null;
};

export type DeckWithCount = Deck & {
  cardCount: number;
  /** When one of its cards was last added or changed; null without cards. */
  cardsEditedAt?: string | null;
};

/** How a card felt the last time it was revised. */
export type Rating = 'hard' | 'ok' | 'easy';

/** A named group of cards inside a deck, e.g. "Chapter 1" or "Formulas". */
export type CardGroup = {
  id: string;
  deckId: string;
  name: string;
  position: number; // order in the deck, smallest first
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type Card = {
  id: string;
  deckId: string;
  groupId: string | null; // null = not in a group
  front: string; // plain text
  back: string; // light formatting, see src/lib/rich-text.ts
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  favoritedAt: string | null; // null = not a favourite
  rating: Rating | null; // null = not rated yet ("new")
  ratedAt: string | null;
  /** The AI app that made it, e.g. 'Claude'; empty when not recorded. */
  createdBy?: string | null;
  /** The note it was made from; null when it wasn't, or that note was deleted. */
  noteId?: string | null;
  /** That note's title. */
  noteTitle?: string | null;
  /** "Recall me": when the card should come back (ISO time); null = not asked for. */
  recallAt?: string | null;
};

/** A favourite card, with the deck it belongs to. */
export type FavoriteCard = Card & { deckName: string };

export type AttachmentKind = 'image' | 'pdf' | 'audio';
export type CardSide = 'front' | 'back';

// --- Notes ---------------------------------------------------------------------

/** A folder of notes. Folders can hold folders, to any depth (Class → Subject → Chapter → Topic). */
export type Folder = {
  id: string;
  parentId: string | null; // null = top level
  name: string;
  favoritedAt: string | null; // null = not a favourite
  /** The AI app that made it, e.g. 'Claude'; empty when not recorded. */
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

/** A folder with how many folders and notes are directly inside it. */
export type FolderWithCounts = Folder & { folderCount: number; noteCount: number };

/** A folder on the way to another one, for showing "Class 10 › Physics". */
export type FolderCrumb = { id: string; name: string };

/**
 * plain = one page of text; cornell = cue / notes rows with a summary at the bottom;
 * handwritten = written by hand with a finger or digital pen (the drawing is in `body`, see src/lib/ink.ts).
 */
export type NoteStyle = 'plain' | 'cornell' | 'handwritten';

/** One row of a Cornell note: a cue (keyword or question) and the notes next to it. */
export type CornellRow = { cue: string; notes: string };

/** What the student marked a note as; the names and colours are in src/lib/study-marks.ts. */
export type StudyMark = 'important' | 'recall' | 'doubt' | 'reading' | 'read';

export type Note = {
  id: string;
  folderId: string | null; // null = top level
  title: string;
  style: NoteStyle;
  body: string; // plain notes, light formatting (see src/lib/rich-text.ts); handwritten notes: the drawing as JSON
  rows: CornellRow[]; // Cornell notes
  summary: string; // Cornell notes
  createdBy: string | null; // null = the user; else the AI app that wrote it, e.g. 'Claude'
  favoritedAt: string | null; // null = not a favourite
  studyMarks: StudyMark[]; // [] = not marked
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type NoteInput = {
  title: string;
  style: NoteStyle;
  body?: string;
  rows?: CornellRow[];
  summary?: string;
};

/** Who is creating a note: leave out for the user, or name the AI app (used only when creating). */
export type NoteSource = { createdBy?: string | null };

/** A note with the folders it is in (for lists that mix notes from many folders). */
export type NoteWithPath = Note & { path: FolderCrumb[] };
/** A note found by search, with the folders it is in. */
export type NoteSearchResult = NoteWithPath;
/** A favourite folder, with what's in it and where it is. */
export type FavoriteFolder = FolderWithCounts & { path: FolderCrumb[] };

/** Colours a tag can have; the colour values are in src/lib/tags.ts. */
export type TagColor = 'blue' | 'teal' | 'orange' | 'red' | 'amber' | 'purple' | 'pink' | 'gray';

/** A label that groups notes from any folder, e.g. "Exam 1" or "Important". */
export type Tag = {
  id: string;
  name: string;
  color: TagColor;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type TagWithCount = Tag & { noteCount: number };
/** A folder found by search, with the folders it is in. */
export type FolderSearchResult = Folder & { path: FolderCrumb[] };

export type NoteAttachment = {
  id: string;
  noteId: string;
  kind: AttachmentKind;
  /** This device's copy; '' while it is still being downloaded from the account. */
  uri: string;
  name: string;
  mimeType: string | null;
  createdAt: string;
  /** Shown under an image. */
  caption: string | null;
  /** What an image shows, for screen readers. */
  altText: string | null;
  /** Where an image came from (an https link, e.g. one an AI app found it at), credited under it. */
  sourceUrl: string | null;
  /** Order on the note, smallest first. */
  position: number;
  /** Where the file is in the account; null = only on this device so far (not uploaded yet). */
  remoteKey: string | null;
};

export type Attachment = {
  id: string;
  cardId: string;
  side: CardSide;
  kind: AttachmentKind;
  uri: string; // a file in the app's storage (a data: URL on web)
  name: string;
  mimeType: string | null;
  createdAt: string;
};
