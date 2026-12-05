import { prepareDomComponentPage, type DomPageGlobals } from '@/lib/dom-start';

const ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP4A.250105.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

/** A DOM component's page in a web view, as its bundle starts. */
const inWebView = (globals: DomPageGlobals = {}): DomPageGlobals => ({ ReactNativeWebView: { postMessage: () => {} }, ...globals });

describe('the start of a DOM component page', () => {
  it('starts without props when the web view has not given them yet (its start script came late)', () => {
    const page = inWebView();
    prepareDomComponentPage(page, ANDROID);
    expect(page.$$EXPO_DOM_HOST_OS).toBe('android');
    // The props come from the app once the page says it is ready.
    expect(page.$$EXPO_INITIAL_PROPS).toEqual({ names: [], props: {} });
  });

  it('names iOS on an iPhone', () => {
    const page = inWebView();
    prepareDomComponentPage(page, IPHONE);
    expect(page.$$EXPO_DOM_HOST_OS).toBe('ios');
  });

  it('keeps what Expo’s page or the reader’s start script already set', () => {
    const initial = { names: ['onNavigate'], props: { data: '%7B%7D' } };
    const page = inWebView({ $$EXPO_DOM_HOST_OS: 'android', $$EXPO_INITIAL_PROPS: initial });
    prepareDomComponentPage(page, IPHONE);
    expect(page.$$EXPO_DOM_HOST_OS).toBe('android');
    expect(page.$$EXPO_INITIAL_PROPS).toBe(initial);
  });

  it('does nothing outside a web view', () => {
    const page: DomPageGlobals = {};
    prepareDomComponentPage(page, ANDROID);
    expect(page).toEqual({});
  });
});
