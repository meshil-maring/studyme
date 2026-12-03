// Phones: the code sandbox is a hidden web view (its own JavaScript engine, apart from the app's).
// It is only made when code is first run, and thrown away and made again after a run that was
// stopped. The web version is code-sandbox.web.tsx.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import WebView, { type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview';

import { pyodideBase } from '@/lib/code-runner';
import { RUNNER_SOURCE } from '@/lib/code-runner-source';
import { SandboxClient, type SandboxTransport } from '@/lib/sandbox-client';

const HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>${RUNNER_SOURCE}</script></body></html>`;
// The page's own address: a reserved name no one can own (RFC 2606), so the sandbox shares no
// origin with StudyMe or anything else (no cookies, no storage). Python is fetched from the website
// by its full address, which allows it (public/_headers).
const BASE_URL = 'https://sandbox.invalid/';

// react-native-webview's props default to `& undefined`, which TypeScript reads as never.
const SandboxWebView = WebView<object>;

const SandboxContext = createContext<SandboxClient | null>(null);

/** Gives screens inside it a code runner (useCodeRunner). */
export function CodeSandboxProvider({ children }: { children: ReactNode }) {
  // Each sandbox gets a new key, so a stop followed at once by a start still makes a fresh web view.
  const [sandbox, setSandbox] = useState<{ key: number } | null>(null);
  const counter = useRef(0);
  const onMessage = useRef<((msg: unknown) => void) | null>(null);
  const view = useRef<InstanceType<typeof SandboxWebView>>(null);

  // Made once; the sandbox inside it starts on the first run.
  const [client] = useState(
    () =>
      new SandboxClient((): SandboxTransport => {
        let alive = true;
        return {
          start: (handler) => {
            onMessage.current = handler;
            setSandbox({ key: ++counter.current });
          },
          send: (msg) => {
            if (alive) view.current?.injectJavaScript(`window.__studymeRun(${JSON.stringify(msg)}); true;`);
          },
          stop: () => {
            alive = false;
            onMessage.current = null;
            setSandbox(null);
          },
        };
      }, pyodideBase()),
  );
  useEffect(() => () => client.stop(), [client]);

  return (
    <SandboxContext.Provider value={client}>
      {children}
      {sandbox && (
        <View style={{ width: 0, height: 0, overflow: 'hidden' }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <SandboxWebView
            key={sandbox.key}
            ref={view}
            source={{ html: HTML, baseUrl: BASE_URL }}
            originWhitelist={['*']}
            javaScriptEnabled
            // The sandbox never goes anywhere: no links, no pages.
            onShouldStartLoadWithRequest={(req: WebViewNavigation) => req.url === 'about:blank' || req.url.startsWith(BASE_URL)}
            setSupportMultipleWindows={false}
            onMessage={(e: WebViewMessageEvent) => onMessage.current?.(e.nativeEvent.data)}
          />
        </View>
      )}
    </SandboxContext.Provider>
  );
}

/** Runs code in the sandbox; must be inside CodeSandboxProvider. */
export function useCodeRunner(): SandboxClient {
  const client = useContext(SandboxContext);
  if (!client) throw new Error('useCodeRunner needs a CodeSandboxProvider around it.');
  return client;
}
