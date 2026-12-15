// Railway's health check (README "Deploys"): on a deploy Railway calls GET /health on the new server, from the
// host healthcheck.railway.app and without signing in, and sends it traffic only once it answers 2xx.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestServer } from './helpers.ts';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer();
});
afterAll(() => server.close());

describe('/health', () => {
  it("answers Railway's health check, from Railway's host and without signing in", async () => {
    const response = await server.app.request('http://healthcheck.railway.app/health');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, commit: expect.any(String), startedAt: expect.any(String) });
  });
});
