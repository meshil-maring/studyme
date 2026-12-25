import type { ViewProps } from 'react-native';

/** What a touch does: write, erase whole lines, or move the page. Two fingers always pinch and pan. */
export type InkCanvasTool = 'draw' | 'erase' | 'pan';

/** The pens. marker and pressure-pen are AndroidX Ink's stock brushes, for comparison. */
export type InkCanvasBrush = 'fountain' | 'ballpoint' | 'pencil' | 'highlighter' | 'marker' | 'pressure-pen';

export type InkCanvasPaper = 'lined' | 'grid' | 'dotted' | 'plain';

/** Sent once per finished change (a line, or a few quick lines together; an erase; undo...). */
export type InkStrokesChangedEvent = {
  /** Lines on the page now. */
  count: number;
  added: number;
  removed: number;
  reason: 'draw' | 'erase' | 'undo' | 'redo' | 'clear' | 'fill' | 'reload';
};

export type InkHistoryEvent = { canUndo: boolean; canRedo: boolean };

/**
 * Measurements. kind says which: "stats" (asked for with requestStats), "fill", "export" (the
 * draft v3 format), "reload" (opening that draft again) or "error". The other fields depend on it.
 */
export type InkStatsEvent = { kind: 'stats' | 'fill' | 'export' | 'reload' | 'error' } & Record<string, unknown>;

export type InkCanvasProps = ViewProps & {
  tool?: InkCanvasTool;
  brush?: InkCanvasBrush;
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
};

/** What a ref to the page can do. Each only starts the work; results come as onStats events. */
export type InkCanvasHandle = {
  undo(): Promise<void>;
  redo(): Promise<void>;
  clear(): Promise<void>;
  /** Adds this many test lines, as one step to undo. */
  fill(count: number): Promise<void>;
  /** Writes the page in the draft v3 format (kept in memory) and reports sizes and times. */
  exportDraft(): Promise<void>;
  /** Opens that draft again, as opening a note would, and reports how long it took. */
  reloadDraft(): Promise<void>;
  requestStats(): Promise<void>;
  resetStats(): Promise<void>;
};
