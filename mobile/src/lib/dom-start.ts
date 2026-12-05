// The start of an Expo DOM component's page (the textbook reader) in a web view. It runs before
// Expo's DOM runtime: metro.config.js gives the entry Expo generates for the page
// src/lib/dom-runtime.ts, which imports this first.
//
// Expo's runtime needs two globals as soon as it loads, $$EXPO_DOM_HOST_OS and
// $$EXPO_INITIAL_PROPS, which Expo's page sets from what the web view injects. On Android,
// react-native-webview injects that (and the reader's own start script, readerStartScript) with
// evaluateJavascript from onPageStarted, whenever the app's UI thread gets to it, and that can be
// after the page's bundle has run. Expo's runtime then threw ("Top OS is not defined") and the
// reader stayed blank: some of the times it was opened, not all.
//
// So when they are still missing, they are set here: the app's OS from the user agent, and no
// props yet. Expo's page then tells the app it is ready and the app sends the props (DOM_READY in
// expo/src/dom/webview-wrapper.tsx); until they arrive the reader shows nothing.

/** The globals of the page that Expo's DOM runtime starts from. */
export type DomPageGlobals = {
  ReactNativeWebView?: unknown;
  $$EXPO_DOM_HOST_OS?: string;
  $$EXPO_INITIAL_PROPS?: unknown;
};

/** Sets what Expo's DOM runtime starts from, where the web view hasn't set it yet. */
export function prepareDomComponentPage(page: DomPageGlobals, userAgent: string): void {
  // Only in a web view (Expo's runtime only talks to the app through one).
  if (page.ReactNativeWebView == null) return;
  if (typeof page.$$EXPO_DOM_HOST_OS === 'undefined') {
    page.$$EXPO_DOM_HOST_OS = /android/i.test(userAgent) ? 'android' : 'ios';
  }
  if (typeof page.$$EXPO_INITIAL_PROPS === 'undefined') {
    page.$$EXPO_INITIAL_PROPS = { names: [], props: {} };
  }
}

if (typeof window !== 'undefined') {
  prepareDomComponentPage(
    window as unknown as DomPageGlobals,
    typeof navigator === 'undefined' ? '' : navigator.userAgent,
  );
}
