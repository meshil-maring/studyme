// Web: the code sandbox is a Web Worker (its own thread, no access to the page or the app's data).
// A run that is stopped terminates the worker; the next run starts a new one. Phones use a hidden
// web view instead (code-sandbox.tsx).
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { pyodideBase } from '@/lib/code-runner';
import { RUNNER_SOURCE } from '@/lib/code-runner-source';
import { SandboxClient } from '@/lib/sandbox-client';

const SandboxContext = createContext<SandboxClient | null>(null);

export function CodeSandboxProvider({ children }: { children: ReactNode }) {
  // Made once; the sandbox inside it starts on the first run.
  const [client] = useState(
    () =>
      new SandboxClient(() => {
        let worker: Worker | null = null;
        let url = '';
        return {
          start: (onMessage) => {
            url = URL.createObjectURL(new Blob([RUNNER_SOURCE], { type: 'text/javascript' }));
            worker = new Worker(url);
            worker.onmessage = (e) => onMessage(e.data);
          },
          send: (msg) => worker?.postMessage(msg),
          stop: () => {
            worker?.terminate();
            worker = null;
            if (url) URL.revokeObjectURL(url);
          },
        };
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
