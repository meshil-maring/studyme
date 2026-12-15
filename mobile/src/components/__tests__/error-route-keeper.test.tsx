import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Stack } from 'expo-router';
import { renderRouter, testRouter } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { ErrorRouteKeeper } from '@/components/error-route-keeper';
import { reportError } from '@/services/crash-reports';

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

it('reports the screen by its file, never the note that was open', async () => {
  const sent: Record<string, unknown>[] = [];
  global.fetch = jest.fn(async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(init.body as string));
    return { ok: true, status: 204 };
  }) as unknown as typeof fetch;
  await renderRouter({
    // Like app/_layout.tsx: beside the screens.
    _layout: () => (
      <>
        <ErrorRouteKeeper />
        <Stack />
      </>
    ),
    index: () => <Text>Home screen</Text>,
    'note/[id]': () => <Text>Note screen</Text>,
  });
  await reportError(new Error('Could not count the cards'), 'uncaught');
  await testRouter.push('/note/n-7f3a9c');
  await reportError(new Error('Could not draw the note'), 'uncaught');

  expect(sent.map((report) => report.route)).toEqual(['/', '/note/[id]']);
  expect(JSON.stringify(sent)).not.toContain('n-7f3a9c');
});

it("the app's root layout turns error reports on and keeps the screen for them", () => {
  const layout = readFileSync(join(__dirname, '../../app/_layout.tsx'), 'utf8');
  // At the top level, as the app loads: errors before the first screen count too.
  expect(layout).toMatch(/^installCrashReporting\(\);$/m);
  expect(layout).toContain('<ErrorRouteKeeper />');
});
