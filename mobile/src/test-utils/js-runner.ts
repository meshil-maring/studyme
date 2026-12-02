import { RUNNER_SOURCE } from '@/lib/code-runner-source';
import { SandboxClient, type SandboxTransport } from '@/lib/sandbox-client';

/**
 * A code runner for tests: the real sandbox script, run in-process as if in a worker (its own
 * postMessage and onmessage). JavaScript only; Python is checked by `npm run check:runner`.
 */
export function inProcessRunner(): SandboxClient {
  const make = (): SandboxTransport => {
    const worker: { onmessage?: (e: { data: unknown }) => void } = {};
    return {
      start: (onMessage) => {
        new Function('importScripts', 'postMessage', 'self', 'window', RUNNER_SOURCE)(() => {}, onMessage, worker, undefined);
      },
      send: (msg) => worker.onmessage?.({ data: msg }),
      stop: () => {},
    };
  };
  return new SandboxClient(make, '');
}
