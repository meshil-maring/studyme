// The handwriting tools, laid out as drawing apps do.
//
// At the top, a bar of icons only: back (where the screen has no back of its own), pen, text,
// hand, shapes (where the page draws them), + (pages and paper), then undo, redo and ⋮ (zoom,
// full screen, pen only, clearing the page). With the Text tool, its colour and sizes show under
// the bar; with shapes, the shapes to choose from.
//
// At the bottom, a dark tray of pens drawn as pens: ballpoint, fountain pen, pencil,
// highlighter and eraser, then select and the colour button. The chosen pen stands up out of
// the tray; tapping it again shows its sizes. The colour button opens the colour panel
// (color-picker.tsx).

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { ColorPanel, HueRing, PANEL, type NamedColor } from '@/components/notes/color-picker';
import {
  HIGHLIGHTER_COLORS,
  PEN_ONLY,
  type FullScreen,
  type InkEditor,
  type InkSheets,
  type InkTool,
} from '@/components/notes/handwriting';
import { MAX_ZOOM, MIN_ZOOM, ZOOM_STEP } from '@/components/notes/ink-zoom';
import { useColors } from '@/components/ui';
import { Tabler, type TablerName } from '@/components/ui/tabler';
import { hasInk, hexToHsl, TEXT_SIZES, textsOf, type Paper, type PenKind } from '@/lib/ink';


const SIZE_NAMES = ['Extra fine', 'Thin', 'Medium', 'Thick'];
/** The sizes of typed text (see TEXT_SIZES in lib/ink.ts). */
const TEXT_SIZE_NAMES = ['Small', 'Medium', 'Large', 'Heading'];

/** The colours offered first for pens and text. */
export const PEN_PRESETS: NamedColor[] = [
  { color: '#d64545', name: 'Red' },
  { color: '#f0743e', name: 'Orange' },
  { color: '#f2b705', name: 'Yellow' },
  { color: '#2e9d4f', name: 'Green' },
  { color: '#1f6fe5', name: 'Blue' },
  { color: '#7c5cd6', name: 'Purple' },
  { color: '#1f2933', name: 'Black' },
  { color: '#4b5563', name: 'Grey' },
  { color: '#ffffff', name: 'White' },
];
const HIGHLIGHTER_PRESETS: NamedColor[] = [
  ...HIGHLIGHTER_COLORS,
  { color: '#ffb347', name: 'Orange' },
  { color: '#c9a7ff', name: 'Purple' },
];

const PAPER_CHOICES: { paper: Paper; icon: TablerName; label: string }[] = [
  { paper: 'lined', icon: 'align-justified', label: 'Lined paper' },
  { paper: 'grid', icon: 'grid-4x4', label: 'Squared paper' },
  { paper: 'dotted', icon: 'grid-dots', label: 'Dotted paper' },
  { paper: 'plain', icon: 'square', label: 'Plain paper' },
];

/** The tools of the tray: the Pen button at the top is chosen while one of them is. */
const DRAWING: InkTool[] = ['pen', 'highlighter', 'eraser', 'select'];

// --- What the colour button colours ------------------------------------------------------------

type ColorTarget = {
  label: string;
  color: string;
  presets: NamedColor[];
  pick: (color: string) => void;
  opacity?: number;
  setOpacity?: (opacity: number) => void;
};

/** What the colour button sets with the tool now: the selection, the highlighter, the text or the pen. */
function colorTarget(editor: InkEditor): ColorTarget {
  const { tool } = editor;
  const texts = textsOf(editor.ink);
  if (tool === 'select') {
    const picked = [
      ...editor.selection.map((i) => editor.ink.strokes[i]?.c),
      ...editor.textSelection.map((i) => texts[i]?.c),
    ].filter((c): c is string => !!c);
    if (picked.length > 0) {
      return {
        label: 'Colour of the selection',
        color: picked.every((c) => c === picked[0]) ? picked[0] : '',
        presets: PEN_PRESETS,
        pick: editor.recolorSelection,
      };
    }
  }
  if (tool === 'highlighter') {
    return {
      label: 'Highlighter colour',
      color: editor.highlighterColor,
      presets: HIGHLIGHTER_PRESETS,
      pick: editor.setHighlighterColor,
      opacity: editor.highlighterOpacity,
      setOpacity: (o) => editor.setOpacity('highlighter', o),
    };
  }
  if (tool === 'text') {
    return {
      label: 'Text colour',
      color: texts[editor.typingIndex]?.c ?? editor.textColor,
      presets: PEN_PRESETS,
      pick: editor.setTextColor,
    };
  }
  return {
    label: 'Pen colour',
    color: editor.penColor,
    presets: PEN_PRESETS,
    pick: editor.setPenColor,
    opacity: editor.penOpacity,
    setOpacity: (o) => editor.setOpacity('pen', o),
  };
}

/** The colours already on the page, most used first. */
function pageColors(editor: InkEditor): string[] {
  const counts = new Map<string, number>();
  for (const s of editor.ink.strokes) counts.set(s.c, (counts.get(s.c) ?? 0) + 1);
  for (const t of textsOf(editor.ink)) counts.set(t.c, (counts.get(t.c) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 24)
    .map(([c]) => c);
}

/** The round colour button: a ring of every colour round the colour now. */
function ColorButton({ color, onPress, dark = false }: { color: string; onPress: () => void; dark?: boolean }) {
  const size = 40;
  const inner = size - 12;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Colour"
      accessibilityHint={color ? `Now ${color}` : undefined}
      className="h-12 w-12 items-center justify-center"
    >
      <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
        <HueRing size={size} thickness={4} />
        <View
          style={{
            width: inner,
            height: inner,
            borderRadius: inner / 2,
            backgroundColor: color || '#888888',
            borderWidth: 2,
            borderColor: dark ? PANEL.back : '#ffffff',
          }}
        />
      </View>
    </Pressable>
  );
}

/** The colour panel for whatever the tool now colours, shown while `open`. */
function ColorChooser({ editor, open, onClose }: { editor: InkEditor; open: boolean; onClose: () => void }) {
  const target = colorTarget(editor);
  return (
    <ColorPanel
      visible={open}
      label={target.label}
      color={target.color}
      presets={target.presets}
      pageColors={open ? pageColors(editor) : []}
      opacity={target.opacity}
      onOpacity={target.setOpacity}
      onPick={target.pick}
      onClose={onClose}
    />
  );
}

// --- The top bar -------------------------------------------------------------------------------

function BarButton({
  icon,
  label,
  selected = false,
  disabled = false,
  badge,
  onPress,
}: {
  icon: TablerName;
  label: string;
  selected?: boolean;
  disabled?: boolean;
  /** A small number on the icon (which page this is). */
  badge?: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      className={`h-11 w-10 items-center justify-center rounded-xl ${selected ? 'bg-primary-soft' : 'active:bg-surface'} ${
        disabled ? 'opacity-30' : ''
      }`}
    >
      <Tabler name={icon} size={24} color={selected ? colors.primary : colors.ink} />
      {badge ? (
        <View className="absolute right-0 top-0.5 min-w-4 items-center rounded-full bg-primary px-1">
          <Text allowFontScaling={false} className="text-[10px] font-bold text-white">
            {badge}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** A row in a menu under the bar: an icon and words. */
function MenuRow({
  icon,
  text,
  label,
  danger = false,
  disabled = false,
  onPress,
}: {
  icon: TablerName;
  text: string;
  label?: string;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label ?? text}
      accessibilityState={{ disabled }}
      className={`min-h-11 flex-row items-center gap-3 rounded-xl px-2 active:bg-surface ${disabled ? 'opacity-30' : ''}`}
    >
      <Tabler name={icon} size={22} color={danger ? colors.alert : colors.ink} />
      <Text className={`flex-1 text-sm font-semibold ${danger ? 'text-alert' : 'text-ink'}`}>{text}</Text>
    </Pressable>
  );
}

/** What the shape tool draws: from corner to corner of the drag (a line or an arrow from start to end). */
export type ShapeKind = 'rectangle' | 'rounded-rectangle' | 'ellipse' | 'line' | 'arrow' | 'triangle' | 'star' | 'polygon';

/**
 * Shapes, for a page that draws them (the native page): whether the tool is on, and which shape.
 * Shapes are drawn with the pen chosen in the tray, its colour and width.
 */
export type InkShapes = {
  on: boolean;
  kind: ShapeKind;
  toggle: () => void;
  choose: (kind: ShapeKind) => void;
  /** Closed shapes drawn filled (in the pen's colour, light), or as outlines only. */
  fill: boolean;
  toggleFill: () => void;
};

/** The shapes, with the outline each one's button shows (SVG, 24 by 24). */
// From the icon font the app already has: pictures made from SVG text didn't show on phones.
const SHAPES: { kind: ShapeKind; label: string; icon: keyof typeof MaterialCommunityIcons.glyphMap }[] = [
  { kind: 'rectangle', label: 'Rectangle', icon: 'rectangle-outline' },
  { kind: 'rounded-rectangle', label: 'Rounded rectangle', icon: 'square-rounded-outline' },
  { kind: 'ellipse', label: 'Ellipse', icon: 'ellipse-outline' },
  { kind: 'line', label: 'Line', icon: 'vector-line' },
  { kind: 'arrow', label: 'Arrow', icon: 'arrow-top-right' },
  { kind: 'triangle', label: 'Triangle', icon: 'triangle-outline' },
  { kind: 'star', label: 'Star', icon: 'star-outline' },
  { kind: 'polygon', label: 'Polygon (hexagon)', icon: 'hexagon-outline' },
];

/** The row of shapes under the bar while the shape tool is on. */
function ShapeOptions({ shapes }: { shapes: InkShapes }) {
  const colors = useColors();
  return (
    <View className="border-t border-line">
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View className="flex-row items-center" accessibilityRole="radiogroup">
          {SHAPES.map((shape) => {
            const selected = shapes.kind === shape.kind;
            return (
              <Pressable
                key={shape.kind}
                onPress={() => shapes.choose(shape.kind)}
                accessibilityRole="radio"
                accessibilityLabel={shape.label}
                accessibilityState={{ checked: selected }}
                className={`h-11 w-10 items-center justify-center rounded-xl ${selected ? 'bg-primary-soft' : 'active:bg-surface'}`}
              >
                <MaterialCommunityIcons name={shape.icon} size={24} color={selected ? colors.primary : colors.ink} />
              </Pressable>
            );
          })}
          <View className="mx-1 h-7 w-px bg-line" />
          <Pressable
            onPress={shapes.toggleFill}
            accessibilityRole="switch"
            accessibilityLabel="Fill shapes"
            accessibilityState={{ checked: shapes.fill }}
            className={`h-9 flex-row items-center gap-1 rounded-full px-3 ${shapes.fill ? 'bg-primary' : 'border border-line'}`}
          >
            <MaterialCommunityIcons name="format-color-fill" size={20} color={shapes.fill ? colors.white : colors.ink} />
            <Text className="text-xs font-bold" style={{ color: shapes.fill ? colors.white : colors.ink }}>
              Fill
            </Text>
          </Pressable>
        </View>
      </ScrollView>
      {/* On its own line, so it wraps instead of being cut off at the screen's edge. */}
      <Text className="px-3 pb-1.5 text-xs text-muted">Drag to draw. Drag a shape to move it, or a corner to resize it.</Text>
    </View>
  );
}

function Divider() {
  return <View className="mx-1 h-7 w-px bg-line" />;
}

/**
 * The bar of icons over the page: back (when `onBack` is given), pen, text (where it can be
 * typed), hand, + (pages and paper), undo, redo and ⋮. With the Text tool, the text's colour and
 * sizes show under it.
 */
export function InkToolbar({
  editor,
  sheets,
  fullScreen,
  tags,
  attachments,
  shapes,
  onBack,
}: {
  editor: InkEditor;
  sheets?: InkSheets;
  /** Offers full screen in the ⋮ menu. */
  fullScreen?: FullScreen;
  /** Offers the note's tags in the ⋮ menu: how many it has, and opening them. */
  tags?: InkTags;
  /** Offers the note's attachments in the + menu: adding one, and seeing those it has. */
  attachments?: InkAttachments;
  /** Offers the shape tool, on a page that draws shapes. */
  shapes?: InkShapes;
  /** Shows a back arrow first, for where the screen shows none of its own (full screen). */
  onBack?: () => void;
}) {
  const { tool, penOnly } = editor;
  const [menu, setMenu] = useState<'add' | 'more' | null>(null);
  const toggle = (which: 'add' | 'more') => setMenu((m) => (m === which ? null : which));
  const drawing = DRAWING.includes(tool) && !shapes?.on;

  return (
    <View
      className="gap-1 rounded-2xl border border-line bg-card px-1 py-0.5"
      style={{ shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2 }}
    >
      <View className="flex-row items-center">
        {onBack ? <BarButton icon="arrow-left" label="Back" onPress={onBack} /> : null}
        <BarButton
          icon="pencil"
          label="Pen"
          selected={drawing}
          onPress={() => {
            if (shapes?.on) shapes.toggle();
            else if (!drawing) editor.setTool('pen');
          }}
        />
        {editor.canType ? (
          <BarButton icon="typography" label="Text" selected={tool === 'text'} onPress={() => editor.setTool('text')} />
        ) : null}
        <BarButton
          icon="hand-stop"
          label="Hand: move and zoom the page"
          selected={tool === 'hand'}
          onPress={() => editor.setTool('hand')}
        />
        {shapes ? <BarButton icon="square" label="Shapes" selected={shapes.on} onPress={shapes.toggle} /> : null}
        <BarButton
          icon="circle-plus"
          label="Add"
          selected={menu === 'add'}
          badge={sheets && sheets.count > 1 ? `${sheets.index + 1}` : undefined}
          onPress={() => toggle('add')}
        />
        <View className="flex-1 items-center">
          <Divider />
        </View>
        <BarButton icon="arrow-back-up" label="Undo" disabled={!editor.canUndo} onPress={editor.undo} />
        <BarButton icon="arrow-forward-up" label="Redo" disabled={!editor.canRedo} onPress={editor.redo} />
        <BarButton icon="dots-vertical" label="More" selected={menu === 'more'} onPress={() => toggle('more')} />
      </View>
      {tool === 'text' ? <TextOptions editor={editor} /> : null}
      {shapes?.on ? <ShapeOptions shapes={shapes} /> : null}
      {penOnly.justTurnedOn ? (
        <Text className="px-2 pb-1 text-xs font-semibold text-primary" accessibilityLiveRegion="polite">
          Pen found: now only the pen writes, so you can rest your hand on the page. Fingers scroll and pinch to zoom.
        </Text>
      ) : null}
      {menu === 'add' ? (
        <AddMenu editor={editor} sheets={sheets} attachments={attachments} onDone={() => setMenu(null)} />
      ) : null}
      {menu === 'more' ? <MoreMenu editor={editor} fullScreen={fullScreen} tags={tags} onDone={() => setMenu(null)} /> : null}
    </View>
  );
}

/** The Text tool's colour and sizes. */
function TextOptions({ editor }: { editor: InkEditor }) {
  const colors = useColors();
  const [picking, setPicking] = useState(false);
  const typing = textsOf(editor.ink)[editor.typingIndex];
  const textSize = typing ? TEXT_SIZES.indexOf(typing.s) : editor.textSizeIndex;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" className="border-t border-line">
      <View className="flex-row items-center" accessibilityRole="radiogroup">
        <ColorButton color={typing?.c ?? editor.textColor} onPress={() => setPicking(true)} />
        <Divider />
        {TEXT_SIZE_NAMES.map((name, index) => {
          const selected = textSize === index;
          return (
            <Pressable
              key={name}
              onPress={() => editor.setTextSize(index)}
              accessibilityRole="radio"
              accessibilityLabel={`${name} text`}
              accessibilityState={{ checked: selected }}
              className={`h-11 w-10 items-center justify-center rounded-xl ${selected ? 'bg-primary-soft' : 'active:bg-surface'}`}
            >
              <Text
                allowFontScaling={false}
                style={{ fontSize: 13 + index * 4, fontWeight: '700', color: selected ? colors.primary : colors.ink }}
              >
                A
              </Text>
            </Pressable>
          );
        })}
        {typing ? null : <Text className="px-2 text-xs text-muted">Tap the page to type, or tap text to change it.</Text>}
      </View>
      <ColorChooser editor={editor} open={picking} onClose={() => setPicking(false)} />
    </ScrollView>
  );
}

/** The kinds of file the + menu attaches to the note. */
export type AttachKind = 'image' | 'pdf' | 'record' | 'audio';

const ATTACH_CHOICES: { kind: AttachKind; icon: TablerName; label: string }[] = [
  { kind: 'image', icon: 'photo', label: 'Attach an image' },
  { kind: 'pdf', icon: 'file-type-pdf', label: 'Attach a PDF' },
  { kind: 'record', icon: 'microphone', label: 'Record audio' },
  { kind: 'audio', icon: 'music', label: 'Attach an audio file' },
];

/** The note's attachments, for the + menu: how many, adding one, and opening the list. */
export type InkAttachments = { count: number; onAdd: (kind: AttachKind) => void; onOpen: () => void };

/** +: the pages (go to one, delete it, add one), attachments, and this page's paper. */
function AddMenu({
  editor,
  sheets,
  attachments,
  onDone,
}: {
  editor: InkEditor;
  sheets?: InkSheets;
  attachments?: InkAttachments;
  onDone: () => void;
}) {
  const colors = useColors();
  return (
    <View className="gap-1 border-t border-line px-1 pb-1 pt-1.5">
      {sheets ? (
        <>
          <View className="flex-row items-center">
            <Pressable
              onPress={() => sheets.go(sheets.index - 1)}
              disabled={sheets.index === 0}
              accessibilityRole="button"
              accessibilityLabel="Previous page"
              accessibilityState={{ disabled: sheets.index === 0 }}
              className={`h-10 w-10 items-center justify-center rounded-full active:bg-surface ${sheets.index === 0 ? 'opacity-30' : ''}`}
            >
              <Tabler name="chevron-left" size={24} color={colors.ink} />
            </Pressable>
            <Text className="min-w-20 text-center text-sm font-semibold text-ink" accessibilityLiveRegion="polite">
              Page {sheets.index + 1} of {sheets.count}
            </Text>
            <Pressable
              onPress={() => sheets.go(sheets.index + 1)}
              disabled={sheets.index >= sheets.count - 1}
              accessibilityRole="button"
              accessibilityLabel="Next page"
              accessibilityState={{ disabled: sheets.index >= sheets.count - 1 }}
              className={`h-10 w-10 items-center justify-center rounded-full active:bg-surface ${
                sheets.index >= sheets.count - 1 ? 'opacity-30' : ''
              }`}
            >
              <Tabler name="chevron-right" size={24} color={colors.ink} />
            </Pressable>
            <View className="flex-1" />
            {sheets.count > 1 ? (
              <BarButton
                icon="file-minus"
                label="Delete page"
                onPress={() => {
                  onDone();
                  void sheets.remove();
                }}
              />
            ) : null}
          </View>
          <MenuRow
            icon="file-plus"
            text="New page after this one"
            label="Add page"
            disabled={!sheets.canAdd}
            onPress={() => {
              sheets.add();
              onDone();
            }}
          />
        </>
      ) : null}
      {attachments ? (
        <>
          <View className="flex-row flex-wrap items-center gap-1 px-1">
            <Text className="pr-1 text-xs font-bold uppercase tracking-wider text-muted">Attach</Text>
            {ATTACH_CHOICES.map((a) => (
              <BarButton
                key={a.kind}
                icon={a.icon}
                label={a.label}
                onPress={() => {
                  onDone();
                  attachments.onAdd(a.kind);
                }}
              />
            ))}
          </View>
          {attachments.count > 0 ? (
            <MenuRow
              icon="paperclip"
              text={`Attachments (${attachments.count})`}
              label={`Attachments: ${attachments.count}`}
              onPress={() => {
                onDone();
                attachments.onOpen();
              }}
            />
          ) : null}
        </>
      ) : null}
      <View className="flex-row flex-wrap items-center gap-1 px-1">
        <Text className="pr-1 text-xs font-bold uppercase tracking-wider text-muted">Paper</Text>
        {PAPER_CHOICES.map((p) => (
          <BarButton
            key={p.paper}
            icon={p.icon}
            label={p.label}
            selected={editor.ink.paper === p.paper}
            onPress={() => editor.setPaper(p.paper)}
          />
        ))}
      </View>
    </View>
  );
}

/** The note's tags, for the ⋮ menu. */
export type InkTags = { count: number; onOpen: () => void };

/** ⋮: zoom, full screen, tags, only the pen writes, clearing the page, and a tip. */
function MoreMenu({
  editor,
  fullScreen,
  tags,
  onDone,
}: {
  editor: InkEditor;
  fullScreen?: FullScreen;
  tags?: InkTags;
  onDone: () => void;
}) {
  const colors = useColors();
  const { zoom, setZoom, penOnly } = editor;
  const percent = `${Math.round(zoom * 100)}%`;
  return (
    <View className="gap-1 border-t border-line px-1 pb-1 pt-1.5">
      <View className="flex-row items-center">
        <BarButton icon="zoom-out" label="Zoom out" disabled={zoom <= MIN_ZOOM} onPress={() => setZoom(zoom / ZOOM_STEP)} />
        <Pressable
          onPress={() => setZoom(MIN_ZOOM)}
          accessibilityRole="button"
          accessibilityLabel={`Zoom ${percent}. Fit the page`}
          className="h-10 min-w-14 items-center justify-center rounded-xl active:bg-surface"
        >
          <Text className="text-sm font-semibold text-ink" accessibilityLiveRegion="polite">
            {percent}
          </Text>
        </Pressable>
        <BarButton icon="zoom-in" label="Zoom in" disabled={zoom >= MAX_ZOOM} onPress={() => setZoom(zoom * ZOOM_STEP)} />
      </View>
      {fullScreen ? (
        <MenuRow
          icon={fullScreen.on ? 'minimize' : 'maximize'}
          text={fullScreen.on ? 'Exit full screen' : 'Full screen'}
          onPress={() => {
            fullScreen.toggle();
            onDone();
          }}
        />
      ) : null}
      {tags ? (
        <MenuRow
          icon="tags"
          text={tags.count > 0 ? `Tags (${tags.count})` : 'Tags'}
          label={tags.count > 0 ? `Tags: ${tags.count}` : 'Tags'}
          onPress={() => {
            onDone();
            tags.onOpen();
          }}
        />
      ) : null}
      {PEN_ONLY ? (
        <Pressable
          onPress={() => penOnly.set(!penOnly.on)}
          accessibilityRole="switch"
          accessibilityLabel="Only the pen writes"
          accessibilityState={{ checked: penOnly.on }}
          className="flex-row items-center gap-3 rounded-xl px-2 py-2 active:bg-surface"
        >
          <Tabler name="hand-off" size={22} color={penOnly.on ? colors.primary : colors.ink} />
          <View className="flex-1">
            <Text className="text-sm font-semibold text-ink">Only the pen writes</Text>
            <Text className="text-xs text-muted">
              Rest your hand on the page while you write. Fingers scroll, pinch to zoom, two-finger tap undoes and
              three-finger tap redoes.
            </Text>
          </View>
          <View
            className={`h-7 w-12 justify-center rounded-full px-0.5 ${penOnly.on ? 'bg-primary' : 'bg-line'}`}
            style={{ alignItems: penOnly.on ? 'flex-end' : 'flex-start' }}
          >
            <View className="h-6 w-6 rounded-full bg-white" />
          </View>
        </Pressable>
      ) : null}
      <MenuRow
        icon="trash"
        text="Clear page"
        label="Clear the page"
        danger
        disabled={!hasInk(editor.ink)}
        onPress={() => {
          onDone();
          void editor.clear();
        }}
      />
      <View className="flex-row items-center gap-3 px-2 pb-1">
        <Tabler name="vector-spline" size={22} color={colors.muted} />
        <Text className="flex-1 text-xs text-muted">
          Tip: hold the pen still at the end of a line to make it straight, then move it to place the end.
        </Text>
      </View>
    </View>
  );
}

// --- The tray of pens --------------------------------------------------------------------------

/** A triangle pointing up, `w` wide at its base and `h` tall. */
function Tip({ w, h, color }: { w: number; h: number; color: string }) {
  return (
    <View
      style={{
        width: 0,
        height: 0,
        borderLeftWidth: w / 2,
        borderRightWidth: w / 2,
        borderBottomWidth: h,
        borderLeftColor: 'transparent',
        borderRightColor: 'transparent',
        borderBottomColor: color,
      }}
    />
  );
}

/** A shape `top` wide at the top and `bottom` wide at the bottom: a pen's cone. */
function Cone({ top, bottom, h, color }: { top: number; bottom: number; h: number; color: string }) {
  // A width takes in the borders: the bottom edge is `bottom` wide, the top what the borders leave.
  return (
    <View
      style={{
        width: bottom,
        height: 0,
        borderLeftWidth: (bottom - top) / 2,
        borderRightWidth: (bottom - top) / 2,
        borderBottomWidth: h,
        borderLeftColor: 'transparent',
        borderRightColor: 'transparent',
        borderBottomColor: color,
      }}
    />
  );
}

/** How long a pen's body is drawn: the tray hides the end of it. */
const BODY = 76;

type TrayPen = PenKind | 'highlighter' | 'eraser';

/** A drawing of each pen, tip up, in the colour it writes with. */
function PenDrawing({ kind, color }: { kind: TrayPen; color: string }) {
  if (kind === 'ball') {
    return (
      <View className="items-center">
        <Tip w={4} h={5} color={color} />
        <Cone top={4} bottom={16} h={16} color="#b9b9be" />
        <View style={{ width: 16, height: BODY, backgroundColor: '#6e6e73', borderRadius: 2 }}>
          <View style={{ position: 'absolute', right: 2, top: 8, width: 3, height: 28, borderRadius: 1.5, backgroundColor: '#2c2c2e' }} />
        </View>
      </View>
    );
  }
  if (kind === 'fountain') {
    return (
      <View className="items-center">
        <View>
          <Tip w={16} h={22} color="#d8d8dc" />
          <View style={{ position: 'absolute', left: 7.5, top: 5, width: 1, height: 12, backgroundColor: '#48484a' }} />
        </View>
        <View style={{ width: 18, height: 5, backgroundColor: color }} />
        <View style={{ width: 18, height: BODY, backgroundColor: '#3a3a3c', borderRadius: 2 }}>
          <View style={{ position: 'absolute', left: 0, right: 0, top: 14, height: 3, backgroundColor: '#8e8e93' }} />
        </View>
      </View>
    );
  }
  if (kind === 'pencil') {
    return (
      <View className="items-center">
        <Tip w={5} h={6} color={color} />
        <Cone top={5} bottom={16} h={16} color="#e6c79c" />
        <View style={{ width: 16, height: BODY, backgroundColor: '#7c7c80', flexDirection: 'row' }}>
          <View style={{ flex: 1 }} />
          <View style={{ flex: 1, backgroundColor: '#8e8e93' }} />
          <View style={{ flex: 1, backgroundColor: '#6e6e73' }} />
        </View>
      </View>
    );
  }
  if (kind === 'highlighter') {
    return (
      <View className="items-center">
        <View style={{ width: 10, height: 8, backgroundColor: color, borderTopLeftRadius: 6, borderTopRightRadius: 1 }} />
        <Cone top={10} bottom={20} h={10} color="#8e8e93" />
        <View style={{ width: 20, height: BODY, backgroundColor: '#5a5a5f', borderRadius: 3 }} />
      </View>
    );
  }
  return (
    <View className="items-center">
      <View style={{ width: 20, height: 18, backgroundColor: '#d8d8dc', borderTopLeftRadius: 4, borderTopRightRadius: 4 }} />
      <View style={{ width: 20, height: BODY, backgroundColor: '#6e6e73' }} />
    </View>
  );
}

/** How far down each pen sits: the chosen one stands up out of the tray. */
const STAND = 2;
const SIT = 18;
/** A pen's room: the tray's height and some above it. */
const SLOT_HEIGHT = 84;
const TRAY_HEIGHT = 64;

function PenSlot({
  kind,
  label,
  color,
  selected,
  onPress,
}: {
  kind: TrayPen;
  label: string;
  color: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      accessibilityHint={selected ? 'Tap again for its sizes' : undefined}
      style={{ width: 40, height: SLOT_HEIGHT, overflow: 'hidden', alignItems: 'center' }}
    >
      <View style={{ transform: [{ translateY: selected ? STAND : SIT }] }}>
        <PenDrawing kind={kind} color={color} />
      </View>
    </Pressable>
  );
}

/** A bubble over the tray, for sizes and for what to do with the selection. */
function Bubble({ children }: { children: ReactNode }) {
  return (
    <View
      className="mb-3 flex-row flex-wrap items-center justify-center self-center rounded-3xl px-2 py-1"
      style={{
        backgroundColor: PANEL.back,
        maxWidth: '96%',
        shadowColor: '#000',
        shadowOpacity: 0.25,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 3 },
        elevation: 8,
      }}
    >
      {children}
    </View>
  );
}

function BubbleButton({ icon, label, onPress }: { icon: TablerName; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} className="h-11 w-11 items-center justify-center rounded-full">
      <Tabler name={icon} size={22} color={PANEL.text} />
    </Pressable>
  );
}

/** The chosen pen's (or the eraser's) sizes, and for the eraser, how much it rubs out. */
function SizeBubble({ editor }: { editor: InkEditor }) {
  const { tool } = editor;
  const eraser = tool === 'eraser';
  const ink = tool === 'highlighter' ? editor.highlighterColor : editor.penColor;
  // A dark ink would not show on the dark bubble: its sizes are drawn light then.
  const color = hexToHsl(ink).l < 40 ? PANEL.text : ink;
  return (
    <Bubble>
      <View className="flex-row items-center" accessibilityRole="radiogroup">
        {SIZE_NAMES.map((name, index) => {
          const selected = editor.sizeIndex === index;
          // Pens: a short line as thick as theirs will be. Eraser: its circle.
          const thickness = tool === 'pen' ? 2 + index * 2 : 4 + index * 3;
          const dot = 8 + index * 5;
          return (
            <Pressable
              key={name}
              onPress={() => editor.setSize(index)}
              accessibilityRole="radio"
              accessibilityLabel={`${name} ${eraser ? 'eraser' : 'line'}`}
              accessibilityState={{ checked: selected }}
              className="h-11 w-11 items-center justify-center rounded-full"
              style={selected ? { backgroundColor: PANEL.raised } : undefined}
            >
              {eraser ? (
                <View style={{ width: dot, height: dot, borderRadius: dot / 2, borderWidth: 1.5, borderColor: PANEL.text }} />
              ) : (
                <View
                  style={{
                    width: 24,
                    height: thickness,
                    borderRadius: thickness / 2,
                    backgroundColor: color,
                    opacity: tool === 'highlighter' ? 0.7 : 1,
                  }}
                />
              )}
            </Pressable>
          );
        })}
      </View>
      {eraser ? (
        <View className="ml-1 flex-row rounded-full p-0.5" style={{ backgroundColor: PANEL.raised }} accessibilityRole="radiogroup">
          {[
            { whole: false, text: 'Partial', label: 'Erase only the part of a line under the eraser' },
            { whole: true, text: 'Whole line', label: 'Erase whole lines' },
          ].map((mode) => {
            const selected = editor.eraseWhole === mode.whole;
            return (
              <Pressable
                key={mode.text}
                onPress={() => editor.setEraseWhole(mode.whole)}
                accessibilityRole="radio"
                accessibilityLabel={mode.label}
                accessibilityState={{ checked: selected }}
                className="h-9 justify-center rounded-full px-3"
                style={selected ? { backgroundColor: PANEL.chosen } : undefined}
              >
                <Text className="text-xs font-bold" style={{ color: selected ? '#1c1c1e' : PANEL.text }}>
                  {mode.text}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </Bubble>
  );
}

/** The select tool: a hint, or what to do with what is selected. */
function SelectBubble({ editor }: { editor: InkEditor }) {
  const count = editor.selection.length + editor.textSelection.length;
  if (count === 0) {
    return (
      <Bubble>
        <Text className="px-3 py-2 text-center text-xs" style={{ color: PANEL.text }}>
          {editor.canType
            ? 'Draw a loop round your writing to select it, or tap a line or some text.'
            : 'Draw a loop round your writing to select it, or tap a line.'}
        </Text>
      </Bubble>
    );
  }
  return (
    <Bubble>
      <Text className="px-2 text-sm font-semibold" style={{ color: PANEL.text }} accessibilityLiveRegion="polite">
        {count} selected
      </Text>
      <BubbleButton icon="copy" label="Duplicate the selection" onPress={editor.duplicateSelection} />
      <BubbleButton icon="trash" label="Delete the selection" onPress={editor.deleteSelection} />
      <BubbleButton icon="x" label="Select nothing" onPress={editor.deselect} />
    </Bubble>
  );
}

const PENS: { kind: PenKind; label: string }[] = [
  { kind: 'ball', label: 'Ballpoint pen' },
  { kind: 'fountain', label: 'Fountain pen' },
  { kind: 'pencil', label: 'Pencil' },
];

/**
 * The dark tray of pens at the bottom of the screen. Put it over the page, last inside a view
 * as big as the page's area: it sits `bottom` above that view's bottom edge. It hides with the
 * Text tool (the keyboard is up then).
 */
export function InkTray({ editor, bottom = 12, pens = true }: { editor: InkEditor; bottom?: number; pens?: boolean }) {
  const { tool } = editor;
  const [sizes, setSizes] = useState(false);
  const [picking, setPicking] = useState(false);
  if (tool === 'text') return null;
  const target = colorTarget(editor);

  /** Picks a tool; tapping the one already chosen shows (or hides) its sizes. */
  function choose(next: InkTool, kind?: PenKind) {
    if (tool === next && (!kind || editor.penKind === kind)) {
      setSizes((s) => !s);
      return;
    }
    if (kind) editor.setPenKind(kind);
    editor.setTool(next);
    setSizes(false);
  }

  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom, alignItems: 'center', paddingHorizontal: 12 }}>
      {/* A shape just drawn on the native page is selected too, with the pen still chosen. */}
      {tool === 'select' || editor.selection.length + editor.textSelection.length > 0 ? (
        <SelectBubble editor={editor} />
      ) : sizes && tool !== 'hand' ? (
        <SizeBubble editor={editor} />
      ) : null}
      <View
        style={{
          // Without the pens, only as wide as the lasso and the colour.
          width: pens ? '100%' : undefined,
          maxWidth: 440,
          height: TRAY_HEIGHT,
          borderRadius: TRAY_HEIGHT / 2,
          backgroundColor: PANEL.back,
          flexDirection: 'row',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          paddingHorizontal: 14,
          shadowColor: '#000',
          shadowOpacity: 0.25,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 4 },
          elevation: 10,
        }}
      >
        {/* Shapes draw with the pen chosen, so while they are on the tray only keeps the lasso and colour. */}
        <View className="flex-row items-end" style={{ height: SLOT_HEIGHT, overflow: 'hidden', display: pens ? 'flex' : 'none' }}>
          {PENS.map((pen) => (
            <PenSlot
              key={pen.kind}
              kind={pen.kind}
              label={pen.label}
              color={editor.penColor}
              selected={tool === 'pen' && editor.penKind === pen.kind}
              onPress={() => choose('pen', pen.kind)}
            />
          ))}
          <PenSlot
            kind="highlighter"
            label="Highlighter"
            color={editor.highlighterColor}
            selected={tool === 'highlighter'}
            onPress={() => choose('highlighter')}
          />
          <PenSlot kind="eraser" label="Eraser" color="#d8d8dc" selected={tool === 'eraser'} onPress={() => choose('eraser')} />
        </View>
        <View className="flex-row items-center gap-1" style={{ height: TRAY_HEIGHT }}>
          <View className="mr-1 h-8 w-px" style={{ backgroundColor: PANEL.raised }} />
          <Pressable
            onPress={() => choose('select')}
            accessibilityRole="button"
            accessibilityLabel="Select"
            accessibilityState={{ selected: tool === 'select' }}
            className="h-11 w-11 items-center justify-center rounded-xl"
            style={tool === 'select' ? { backgroundColor: '#5b5340' } : undefined}
          >
            <Tabler name="lasso" size={24} color={tool === 'select' ? '#f5e6c4' : PANEL.text} />
          </Pressable>
          <ColorButton color={target.color} onPress={() => setPicking(true)} dark />
        </View>
      </View>
      <ColorChooser editor={editor} open={picking} onClose={() => setPicking(false)} />
    </View>
  );
}
