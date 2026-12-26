import { readdirSync, readFileSync } from 'fs';
import path from 'path';

// React Native's own events on every Android view. Expo names a native view's event "onX" as
// "topX" (normalizeEventName in expo-modules-core), and a view's own event can't have the name of
// one of these, which bubble: the screen stops with "Event cannot be both direct and bubbling".
// The fakes in the screen tests can't show that, so the names are checked here.
const base = (
  jest.requireActual('react-native/Libraries/NativeComponent/BaseViewConfig.android') as {
    default: { bubblingEventTypes: Record<string, unknown> };
  }
).default;

const MODULES = path.join(__dirname, '../../modules/ink-canvas/android/src/ink/expo/modules/inkcanvas');

/** The names in a module's Events("…", "…") calls. */
function eventsOf(file: string): string[] {
  const source = readFileSync(path.join(MODULES, file), 'utf8');
  return [...source.matchAll(/Events\(([^)]*)\)/g)].flatMap((call) => [...call[1].matchAll(/"([^"]+)"/g)].map((name) => name[1]));
}

const topName = (name: string) => (name.startsWith('on') ? `top${name.slice(2)}` : name);

describe('the native views’ events', () => {
  const files = readdirSync(MODULES).filter((file) => file.endsWith('Module.kt'));

  it('are read from every module, against the list React Native has', () => {
    expect(files).toEqual(expect.arrayContaining(['InkCanvasModule.kt', 'RichEditorModule.kt']));
    for (const file of files) expect(eventsOf(file).length).toBeGreaterThan(0);
    // What a text box's "onFocus" would have clashed with.
    expect(base.bubblingEventTypes[topName('onFocus')]).toBeDefined();
  });

  it.each(files)('in %s are named apart from React Native’s own', (file) => {
    expect(eventsOf(file).filter((name) => base.bubblingEventTypes[topName(name)] != null)).toEqual([]);
  });
});
