// Web: the code sandbox is a Web Worker started inside a sandboxed iframe (lib/code-runner-source.ts
// sandboxFrameHtml). The frame has an opaque origin, so code run there can't use the student's
// cookies, the app's storage or its local database, and its own thread can be stopped by removing
// the frame. Phones use a hidden web view instead (code-sandbox.tsx).
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { pyodideBase } from '@/lib/code-runner';
import { FRAME_TAG, sandboxFrameHtml } from '@/lib/code-runner-source';
import { SandboxClient } from '@/lib/sandbox-client';

const SandboxContext = createContext<SandboxClient | null>(null);

export function CodeSandboxProvider({ children }: { children: ReactNode }) {
  // Made once; the sandbox inside it starts on the first run.
  const [client] = useState(
    () =>
      new SandboxClient(() => {
        let frame: HTMLIFrameElement | null = null;
        let listener: ((e: MessageEvent) => void) | null = null;
        return {
          start: (onMessage) => {
            const own = document.createElement('iframe');
            // allow-scripts only: no allow-same-origin, so the frame's origin is opaque.
            own.setAttribute('sandbox', 'allow-scripts');
            own.setAttribute('aria-hidden', 'true');
            own.tabIndex = -1;
            own.style.display = 'none';
            listener = (e: MessageEvent) => {
              const data = e.data as Record<string, unknown> | null;
              if (e.source === own.contentWindow && data && data[FRAME_TAG] === true) onMessage(data.data);
            };
            window.addEventListener('message', listener);
            own.srcdoc = sandboxFrameHtml();
            document.body.appendChild(own);
            frame = own;
          },
          send: (msg) => frame?.contentWindow?.postMessage(msg, '*'),
          stop: () => {
            if (listener) window.removeEventListener('message', listener);
            // Removing the frame ends its worker, even one stuck in a loop.
            frame?.remove();
            frame = null;
            listener = null;
          },
        };
        // From an opaque origin, Python must be fetched by its full address.
      }, pyodideBase(typeof window === 'undefined' ? undefined : window.location.origin)),
  );
  useEffect(() => () => client.stop(), [client]);
  return <SandboxContext.Provider value={client}>{children}</SandboxContext.Provider>;
}

export function useCodeRunner(): SandboxClient {
  const client = useContext(SandboxContext);
  if (!client) throw new Error('useCodeRunner needs a CodeSandboxProvider around it.');
  return client;
}
