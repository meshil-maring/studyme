import type { ViewProps } from 'react-native';

/**
 * What a touch does: write, erase whole lines, select lines (draw a loop round them, or tap one;
 * drag the selection to move it), drag out a shape, tap to type (a drag moves the page), move
 * the page, or pick a colour off the page (the eyedropper: the colour under the finger shows
 * above it, and lifting picks it, see onColorPick). Two fingers always pinch and pan.
 */
export type InkCanvasTool = 'draw' | 'erase' | 'select' | 'shape' | 'text' | 'pan' | 'pick';

/**
 * What the shape tool draws, from corner to corner of the drag (a line or an arrow from start to
 * end); with a second finger down while dragging, it comes out even (a square, a circle, an
 * equilateral triangle, a regular star or hexagon, a line at a multiple of 15°). Shapes are drawn
 * with the pen, colour, width and opacity chosen, and remember what they are: their fill and
 * corners can be changed later (styleSelection). A polygon is a regular hexagon; a rounded
 * rectangle is a rectangle with round corners to start with.
 */
export type InkCanvasShape =
  | 'rectangle'
  | 'rounded-rectangle'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'triangle'
  | 'star'
  | 'polygon';

/** The pens. marker and pressure-pen are AndroidX Ink's stock brushes, for comparison. */
export type InkCanvasBrush = 'fountain' | 'ballpoint' | 'pencil' | 'highlighter' | 'marker' | 'pressure-pen';

export type InkCanvasPaper = 'lined' | 'grid' | 'dotted' | 'plain';

/** Sent once per finished change (a line, or a few quick lines together; an erase; undo...). */
export type InkStrokesChangedEvent = {
  /** Lines on the page now. */
  count: number;
  added: number;
  removed: number;
  reason:
    | 'draw'
    | 'shape'
    | 'style'
    | 'text'
    | 'erase'
    | 'move'
    | 'resize'
    | 'delete'
    | 'duplicate'
    | 'undo'
    | 'redo'
    | 'clear'
    | 'fill'
    | 'reload'
    | 'load';
};

export type InkHistoryEvent = { canUndo: boolean; canRedo: boolean };

/**
 * When the selection changes or is restyled: how many things are selected (0: none; a shape
 * counts once), the first one's colour ("#rrggbb"; "" with nothing selected), and of its shapes:
 * how many, how many can be filled (not lines and arrows) and how many have corners (not ellipses
 * either), the first fillable one's fill ("#rrggbb", "" for none) and opacity, and how round the
 * first one's corners are (0 to 1).
 */
export type InkSelectionEvent = {
  count: number;
  color: string;
  shapes: number;
  fillable: number;
  cornered: number;
  fill: string;
  fillOpacity: number;
  corner: number;
};

/** The eyedropper lifted: the colour of what was under it, as it was chosen ("#rrggbb"), and how solid. */
export type InkColorPickEvent = { color: string; opacity: number };

/**
 * A new look for the selection: `color` for its lines, shapes and texts ("#rrggbb"; each line
 * keeps how see-through it is), `fill` for the shapes that can be filled ("#aarrggbb" or
 * "#rrggbb"; "" for none), `corner` for those with corners (0 square to 1 as round as can be).
 * Changes made one after another to the same selection are one step to undo.
 */
export type InkShapeStyle = { color?: string; fill?: string; corner?: number };

/**
 * Typed text on the page, as InkText in mobile/src/lib/ink.ts. A text written with the note's
 * formatting has `r`: its lines as the page draws them (InkRichLine[] from src/lib/ink-rich-text.ts,
 * as JSON). The page lays such a text out itself, so its `w` and `l` come from the page.
 */
export type InkCanvasText = { x: number; y: number; w: number; s: number; c: string; t: string; l: string[]; r?: string };

/** Where the page is on screen: dp per page unit, and how far it is scrolled (dp). */
export type InkCamera = { scale: number; scrollX: number; scrollY: number; pageWidth: number; pageHeight: number };

/**
 * A tap with the text tool: where (page units), the text there if any (with its id), how many
 * texts the page has, and where the page is on screen. The page has already scrolled the place
 * tapped up out of the keyboard's way.
 */
export type InkTextTapEvent = {
  x: number;
  y: number;
  text?: InkCanvasText & { id: number };
  texts: number;
  camera: InkCamera;
};

/**
 * Measurements. kind says which: "stats" (asked for with requestStats), "fill", "export" (the
 * draft v3 format), "reload" (opening that draft again) or "error". The other fields depend on it.
 */
export type InkStatsEvent = { kind: 'stats' | 'fill' | 'export' | 'reload' | 'error' } & Record<string, unknown>;

export type InkCanvasProps = ViewProps & {
  tool?: InkCanvasTool;
  brush?: InkCanvasBrush;
  /** What the shape tool draws. */
  shape?: InkCanvasShape;
  /** The colour a new closed shape (not a line or an arrow) is filled with, "#aarrggbb" or "#rrggbb"; "" or none: not filled. */
  shapeFill?: string;
  /** The pen's colour, as #rrggbb (or #aarrggbb). */
  color?: string;
  /** Line width, page units (a page is 1000 wide). */
  size?: number;
  /** How solid new lines are, 0.05 to 1. */
  opacity?: number;
  /** The eraser's radius, page units. */
  eraserSize?: number;
  paper?: InkCanvasPaper;
  /** Page height, page units (1414 is one page). */
  pageHeight?: number;
  /** Only a pen writes; one finger moves the page. */
  penOnly?: boolean;
  /** Use AndroidX Ink's stock pens in place of ours, to compare. */
  stockBrushes?: boolean;
  /** Keep recorded pictures of the lines (Android 10 and later); off draws every line each frame. */
  cache?: boolean;
  /** Draw a little ahead of the pen (motion prediction). */
  prediction?: boolean;
  onStrokesChanged?: (event: { nativeEvent: InkStrokesChangedEvent }) => void;
  onHistory?: (event: { nativeEvent: InkHistoryEvent }) => void;
  onStats?: (event: { nativeEvent: InkStatsEvent }) => void;
  onSelection?: (event: { nativeEvent: InkSelectionEvent }) => void;
  /** With the 'pick' tool: the colour picked. */
  onColorPick?: (event: { nativeEvent: InkColorPickEvent }) => void;
  onTextTap?: (event: { nativeEvent: InkTextTapEvent }) => void;
  /** While a text is being typed in (see beginTextEdit): the page moved or zoomed. */
  onCamera?: (event: { nativeEvent: InkCamera }) => void;
  /** Send onPageChanged after each change: the page is a note's. */
  pageEvents?: boolean;
  /**
   * With pageEvents, a moment after the page changed (a line, an erase, undo, a text...; not
   * loadPage): the whole page as JSON in the app's format (Ink in mobile/src/lib/ink.ts), and the
   * number given with the last loadPage (one sent before a later loadPage is for the page before).
   */
  onPageChanged?: (event: { nativeEvent: { page: string; seq: number } }) => void;
};

/** What a ref to the page can do. Each only starts the work; results come as onStats events. */
export type InkCanvasHandle = {
  undo(): Promise<void>;
  redo(): Promise<void>;
  clear(): Promise<void>;
  /** Takes the selected lines off the page (one step to undo). */
  deleteSelection(): Promise<void>;
  /** Copies the selected lines a little below and to the right; the copies become the selection. */
  duplicateSelection(): Promise<void>;
  /** Puts the selected lines back onto the page, unselected. */
  deselect(): Promise<void>;
  /** Changes the colour of the selection, or the fill or corners of its shapes (see InkShapeStyle). */
  styleSelection(style: InkShapeStyle): Promise<void>;
  /** A typing box opened over the text `id` (0: a new one): the page stops drawing it and reports onCamera. */
  beginTextEdit(id: number): Promise<void>;
  /** Typing is done: the text as typed for `id` (0: a new one). Empty deletes it. One step to undo. */
  finishTextEdit(id: number, text: InkCanvasText): Promise<void>;
  /**
   * While typing: moves the page up by `dy` (dp; less than 0, down), so the box shows above the
   * keyboard. `room` (dp) is how much of the page's view the keyboard and its toolbar cover: the
   * page may go that much further up than usual until typing is done. Reports onCamera.
   */
  scrollPage(dy: number, room: number): Promise<void>;
  /**
   * Opens a note's page: JSON in the app's format (Ink in mobile/src/lib/ink.ts; a formatted text
   * also needs its `r`, see withRichLines). It replaces what is on the page, and its undo; the
   * page reports "load" when it shows, and doesn't send onPageChanged for it. `seq` comes back with
   * the pages it sends after.
   */
  loadPage(json: string, seq: number): Promise<void>;
  /** Adds this many test lines, as one step to undo. */
  fill(count: number): Promise<void>;
  /** Writes the page in the draft v3 format (kept in memory) and reports sizes and times. */
  exportDraft(): Promise<void>;
  /** Opens that draft again, as opening a note would, and reports how long it took. */
  reloadDraft(): Promise<void>;
  requestStats(): Promise<void>;
  resetStats(): Promise<void>;
};
