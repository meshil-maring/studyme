// A browser page for tests of plain React DOM code, such as the textbook reader on the web. The app's
// tests run as React Native, whose Jest setup takes over `window`, so `@jest-environment jsdom` can't
// run them; this puts a jsdom page in its place instead. Import it before anything that loads react-dom.
import { JSDOM } from 'jsdom';

const page = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' }).window;

// What the page has and Node doesn't, plus the few things Node has its own of (events made with
// Node's Event can't be sent to the page's elements).
const missing = Object.getOwnPropertyNames(page).filter((name) => !name.startsWith('_') && !(name in globalThis));
for (const name of [...missing, 'window', 'navigator', 'Event', 'EventTarget', 'CustomEvent']) {
  const value: unknown = name === 'window' ? page : Reflect.get(page, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    // Functions like getSelection are the page's methods; classes like Range are used as they are.
    value: typeof value === 'function' && /^[a-z]/.test(name) ? value.bind(page) : value,
  });
}
