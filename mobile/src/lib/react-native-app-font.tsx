import { createContext, useContext, type ComponentPropsWithRef } from 'react';
import { Platform, Text as RNText, TextInput as RNTextInput } from 'react-native';

/*
 * The app's own files get `react-native` from here (metro.config.js), so Text and TextInput use
 * the font from Settings → App font. Everything else is react-native as usual, and so are the
 * other files in this folder (src/lib/): Metro looks a module up once for each folder, so this
 * file can only be told apart from its neighbours by its folder.
 *
 * The font goes under the component's own style, so a font set on the text itself still wins:
 * icons, the reading font of notes and flashcards, handwriting, code. A text inside another text
 * takes its font from the outer one, as React Native text does.
 */
export * from 'react-native';

/** The family for the whole app's text; undefined = the phone's own font. */
export const AppFontContext = createContext<string | undefined>(undefined);

/** The phone's own font, named, for text that must show it whatever the app font is. */
export const PHONE_FONT = Platform.select({ ios: 'System', android: 'sans-serif', default: 'system-ui, sans-serif' });

/** Whether this text is inside another one (it then inherits that one's font). */
const InsideTextContext = createContext(false);

/** Tailwind font family classes, which pick their own font. */
const OWN_FONT_CLASS = /\bfont-(sans|serif|mono)\b/;

function keepsOwnFont(className: unknown): boolean {
  return typeof className === 'string' && OWN_FONT_CLASS.test(className);
}

export function Text(props: ComponentPropsWithRef<typeof RNText>) {
  const family = useContext(AppFontContext);
  const inside = useContext(InsideTextContext);
  const { children, style } = props;
  const addFont = family !== undefined && !inside && !keepsOwnFont((props as { className?: unknown }).className);
  return (
    <RNText {...props} style={addFont ? [{ fontFamily: family }, style] : style}>
      <InsideTextContext.Provider value>{children}</InsideTextContext.Provider>
    </RNText>
  );
}

export function TextInput(props: ComponentPropsWithRef<typeof RNTextInput>) {
  const family = useContext(AppFontContext);
  const { style } = props;
  const addFont = family !== undefined && !keepsOwnFont((props as { className?: unknown }).className);
  return <RNTextInput {...props} style={addFont ? [{ fontFamily: family }, style] : style} />;
}

/** Keeps a component's static parts (TextInput.State…), not React's own fields. */
function copyStatics(from: object, to: object) {
  for (const [key, value] of Object.entries(from)) {
    if (key !== '$$typeof' && key !== 'render' && key !== 'contextType') (to as Record<string, unknown>)[key] = value;
  }
}
copyStatics(RNText, Text);
copyStatics(RNTextInput, TextInput);
