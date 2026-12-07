import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps } from 'react';
import { useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, Text, TextInput, View, type TextStyle } from 'react-native';

import { RichText } from '@/components/ui/rich-text';
import { canOfferVoice, VoiceSheet } from '@/components/ui/voice-input';
import { scaled, useColors } from '@/components/ui';
import { insertSpoken, type VoiceField } from '@/lib/dictation';
import { insertBox, insertTable, toggleLinePrefix, wrapSelection, type Edit, type Selection } from '@/lib/rich-text';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

type ToolIcon = ComponentProps<typeof MaterialCommunityIcons>['name'];
type Tool = { icon: ToolIcon; label: string; apply: (text: string, sel: Selection) => Edit };

const TOOLS: Tool[] = [
  { icon: 'format-header-1', label: 'Heading', apply: (t, s) => toggleLinePrefix(t, s, '# ') },
  { icon: 'format-header-2', label: 'Subheading', apply: (t, s) => toggleLinePrefix(t, s, '## ') },
  { icon: 'format-header-3', label: 'Heading 3', apply: (t, s) => toggleLinePrefix(t, s, '### ') },
  { icon: 'format-header-4', label: 'Heading 4', apply: (t, s) => toggleLinePrefix(t, s, '#### ') },
  { icon: 'format-bold', label: 'Bold', apply: (t, s) => wrapSelection(t, s, '**') },
  { icon: 'format-italic', label: 'Italic', apply: (t, s) => wrapSelection(t, s, '*') },
  { icon: 'format-underline', label: 'Underline', apply: (t, s) => wrapSelection(t, s, '__') },
  { icon: 'marker', label: 'Highlight', apply: (t, s) => wrapSelection(t, s, '==') },
  { icon: 'format-list-bulleted', label: 'Bullet list', apply: (t, s) => toggleLinePrefix(t, s, '- ') },
  { icon: 'format-list-numbered', label: 'Numbered list', apply: (t, s) => toggleLinePrefix(t, s, '1. ') },
  { icon: 'table', label: 'Table', apply: insertTable },
  { icon: 'check-circle-outline', label: 'Advantages box', apply: (t, s) => insertBox(t, s, 'good') },
  { icon: 'close-circle-outline', label: 'Limitations box', apply: (t, s) => insertBox(t, s, 'bad') },
  { icon: 'card-text-outline', label: 'Key points box', apply: (t, s) => insertBox(t, s, 'note') },
];

type Props = {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  /** Border colour while typing (defaults to the primary blue). */
  accent?: string;
  /** What screen readers call the text box. */
  label?: string;
  /** Smaller box, for several of them on one screen (Cornell note rows). */
  compact?: boolean;
  /**
   * Voice typing (the microphone in the toolbar): 'note' for a study note, which StudyMe AI can also
   * make into study notes; 'text' for other text; false for none.
   */
  voice?: Exclude<VoiceField, 'line'> | false;
};

/**
 * A text box with a formatting toolbar (headings, bold, underline, highlight, lists, tables), voice
 * typing and a preview.
 */
export function RichTextInput({
  value,
  onChangeText,
  placeholder,
  accent,
  label = 'Answer',
  compact = false,
  voice = 'text',
}: Props) {
  const colors = useColors();
  const minHeight = compact ? 'min-h-20' : 'min-h-32';
  const selection = useRef<Selection>({ start: value.length, end: value.length });
  // Set only right after a toolbar edit, to put the cursor in the right place; then let the user move it.
  const [forcedSelection, setForcedSelection] = useState<Selection | undefined>(undefined);
  const [focused, setFocused] = useState(false);
  const [preview, setPreview] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  // Whether the cursor has been in the box. Until then its text may have loaded after `selection`
  // was set, so spoken words go at the end.
  const placed = useRef(false);

  function applyEdit(edit: Edit) {
    selection.current = edit.selection;
    onChangeText(edit.text);
    setForcedSelection(edit.selection);
  }

  function applyTool(tool: Tool) {
    applyEdit(tool.apply(value, selection.current));
  }

  /** Spoken words go where the cursor was (or at the end, if the box was never touched). */
  function addSpoken(spoken: string) {
    setSpeaking(false);
    applyEdit(insertSpoken(value, placed.current ? selection.current : null, spoken, voice || 'text'));
  }

  return (
    <View
      className="overflow-hidden rounded-xl"
      style={{ borderWidth: 1.5, borderColor: focused ? (accent ?? colors.primary) : colors.line }}
    >
      <View className="flex-row items-center border-b border-line bg-surface">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="px-1" keyboardShouldPersistTaps="always">
          {TOOLS.map((tool) => (
            <Pressable
              key={tool.label}
              onPress={() => applyTool(tool)}
              disabled={preview}
              accessibilityRole="button"
              accessibilityLabel={tool.label}
              className={`h-11 w-10 items-center justify-center rounded-lg active:bg-line ${preview ? 'opacity-40' : ''}`}
            >
              <MaterialCommunityIcons name={tool.icon} size={scaled(30)} color={colors.ink} />
            </Pressable>
          ))}
        </ScrollView>
        {voice && canOfferVoice() ? (
          <Pressable
            onPress={() => {
              Keyboard.dismiss();
              setSpeaking(true);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Voice typing: ${label}`}
            className="h-11 w-10 items-center justify-center rounded-lg active:bg-line"
          >
            <MaterialCommunityIcons name="microphone-outline" size={scaled(28)} color={colors.primary} />
          </Pressable>
        ) : null}
        <Pressable
          onPress={() => setPreview((p) => !p)}
          accessibilityRole="switch"
          accessibilityLabel="Preview"
          accessibilityState={{ checked: preview }}
          className={`mx-1 flex-row items-center gap-1 rounded-full border px-2.5 py-1.5 ${preview ? 'border-primary bg-primary' : 'border-line bg-card'}`}
        >
          <MaterialCommunityIcons name={preview ? 'pencil-outline' : 'eye-outline'} size={scaled(24)} color={preview ? colors.white : colors.primary} />
          <Text className={`text-xs font-bold ${preview ? 'text-white' : 'text-primary'}`}>{preview ? 'Edit' : 'Preview'}</Text>
        </Pressable>
      </View>

      {preview ? (
        <View className={`${minHeight} bg-card px-4 py-3`}>
          {value.trim() ? <RichText text={value} /> : <Text className="text-base text-muted">Nothing to preview yet</Text>}
        </View>
      ) : (
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.faint}
          multiline
          textAlignVertical="top"
          selection={forcedSelection}
          onSelectionChange={(e) => {
            selection.current = e.nativeEvent.selection;
            if (forcedSelection) setForcedSelection(undefined);
          }}
          onFocus={() => {
            placed.current = true;
            setFocused(true);
          }}
          onBlur={() => setFocused(false)}
          accessibilityLabel={label}
          style={NO_WEB_FOCUS_RING}
          className={`${minHeight} bg-card px-4 py-3 text-base text-ink`}
        />
      )}
      {voice ? (
        <VoiceSheet visible={speaking} label={label} field={voice} onClose={() => setSpeaking(false)} onAdd={addSpoken} />
      ) : null}
    </View>
  );
}
