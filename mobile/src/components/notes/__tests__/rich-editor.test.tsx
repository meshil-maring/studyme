import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { Keyboard, Platform, StyleSheet } from 'react-native';

import { LIGHT_LOOK } from '@/components/notes/editor/look';
import type { Selection } from '@/lib/rich-text';

jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/settings', () => ({
  ...jest.requireActual('@/data/settings'),
  getSetting: jest.fn(() => Promise.resolve(null)),
  setSetting: jest.fn(() => Promise.resolve()),
}));
// A build with the formatted text box, which here is a stand-in that keeps its props and the calls made to it.
jest.mock('expo', () => {
  const { Component } = jest.requireActual('react');
  const box = { props: {} as Record<string, unknown>, calls: [] as string[], blurFocused: jest.fn(() => Promise.resolve()) };
  class FakeBox extends Component<Record<string, unknown>> {
    focus = () => {
      box.calls.push('focus');
      return Promise.resolve();
    };
    blur = () => {
      box.calls.push('blur');
      return Promise.resolve();
    };
    render() {
      box.props = this.props;
      return null;
    }
  }
  return {
    ...jest.requireActual('expo'),
    requireOptionalNativeModule: (name: string) => (name === 'RichEditor' ? { blurFocused: box.blurFocused } : null),
    requireNativeView: () => FakeBox,
    fakeRichBox: box,
  };
});

// The box is only on Android, so Android is set before the modules are required.
Object.defineProperty(Platform, 'OS', { get: () => 'android' });
/* eslint-disable @typescript-eslint/no-require-imports */
const { dismissKeyboard, RichEditor, richEditorAvailable } = require('@/components/notes/editor/rich-editor') as typeof import('@/components/notes/editor/rich-editor');
const { RichTextInput } = require('@/components/ui/rich-text-input') as typeof import('@/components/ui/rich-text-input');
const box = (require('expo') as { fakeRichBox: { props: Record<string, unknown>; calls: string[]; blurFocused: jest.Mock } }).fakeRichBox;
/* eslint-enable @typescript-eslint/no-require-imports */

type Handler = (event: { nativeEvent: Record<string, unknown> }) => void;
const send = (name: string, nativeEvent: Record<string, unknown>) => act(() => (box.props[name] as Handler)({ nativeEvent }));
const height = () => (StyleSheet.flatten(box.props.style as never) as { height: number }).height;

/** The box in a screen that keeps its text and where the cursor is, as the note editor does. */
function Note({ selection, minHeight }: { selection?: Selection; minHeight?: number }) {
  const [value, setValue] = useState('**Mitosis**');
  const [cursor, setCursor] = useState<Selection | null>(null);
  return (
    <RichEditor
      value={value}
      onChangeText={setValue}
      selection={selection}
      onSelectionChange={(e) => setCursor(e.nativeEvent.selection)}
      look={LIGHT_LOOK}
      minHeight={minHeight}
      accessibilityLabel={cursor ? `Note, cursor at ${cursor.start}–${cursor.end}` : 'Note'}
    />
  );
}

beforeEach(() => {
  box.props = {};
  box.calls = [];
  box.blurFocused.mockClear();
});

describe('the formatted text box', () => {
  it('is there on Android builds that have it', () => {
    expect(richEditorAvailable).toBe(true);
  });

  it('takes the text it typed back with the count of its changes, so it can skip what is out of date', async () => {
    await render(<Note />);
    expect(box.props).toMatchObject({ value: '**Mitosis**', eventCount: 0, selection: null, accessibilityLabel: 'Note' });
    await send('onChangeText', { text: '**Mitosis** splits', eventCount: 3 });
    expect(box.props).toMatchObject({ value: '**Mitosis** splits', eventCount: 3 });
  });

  it('passes where the cursor goes, and tells where the student put it', async () => {
    await render(<Note selection={{ start: 2, end: 9 }} />);
    expect(box.props.selection).toEqual({ start: 2, end: 9 });
    await send('onSelectionChange', { start: 4, end: 4 });
    expect(box.props.accessibilityLabel).toBe('Note, cursor at 4–4');
  });

  it('gets its colours from the look, as numbers', async () => {
    await render(<Note />);
    const colors = box.props.colors as Record<string, unknown>;
    expect(Object.keys(colors)).toEqual(expect.arrayContaining(['text', 'accent', 'goodFill', 'badBar', 'noteFill', 'cursor']));
    for (const value of Object.values(colors)) expect(typeof value).toBe('number');
  });

  it('is as tall as its text, at least one line or the height asked for', async () => {
    await render(<Note />);
    expect(height()).toBe(28);
    await send('onContentSize', { height: 140.2 });
    expect(height()).toBe(141);
    await render(<Note minHeight={320} />);
    expect(height()).toBe(320);
  });

  it('takes the cursor out of the box when the keyboard is put away', () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    dismissKeyboard();
    expect(dismiss).toHaveBeenCalled();
    expect(box.blurFocused).toHaveBeenCalled();
  });
});

describe('a note text box shown formatted', () => {
  function Answer({ rendered }: { rendered: boolean }) {
    const [value, setValue] = useState('');
    return <RichTextInput value={value} onChangeText={setValue} label="Summary" rendered={rendered} />;
  }

  it('has no preview, and its toolbar styles the text in the box', async () => {
    await render(<Answer rendered />);
    expect(screen.queryByLabelText('Preview')).toBeNull();
    expect(box.props.accessibilityLabel).toBe('Summary');
    await fireEvent.press(screen.getByLabelText('Bold'));
    expect(box.props.value).toBe('****');
    expect(box.props.selection).toEqual({ start: 2, end: 2 });
  });

  it('keeps the preview where it is not asked to be shown formatted', async () => {
    await render(<Answer rendered={false} />);
    expect(screen.getByLabelText('Preview')).toBeTruthy();
    expect(box.props.value).toBeUndefined();
  });
});
