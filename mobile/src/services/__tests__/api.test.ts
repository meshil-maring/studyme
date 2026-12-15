import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { chooseApiUrl } from '@/services/api';

const TUNNEL = 'https://studyme-dev.ngrok-free.app';

describe('chooseApiUrl', () => {
  it('sends phones to the tunnel and keeps the web on localhost', () => {
    expect(chooseApiUrl('android', 'http://localhost:4000', TUNNEL)).toBe(TUNNEL);
    expect(chooseApiUrl('ios', 'http://localhost:4000', TUNNEL)).toBe(TUNNEL);
    expect(chooseApiUrl('web', 'http://localhost:4000', TUNNEL)).toBe('http://localhost:4000');
  });

  it('uses the one address everywhere when no phone address is set', () => {
    expect(chooseApiUrl('android', 'https://api.studyme.app')).toBe('https://api.studyme.app');
    expect(chooseApiUrl('web', 'https://api.studyme.app', '')).toBe('https://api.studyme.app');
  });

  it('falls back to this computer', () => {
    expect(chooseApiUrl('web')).toBe('http://localhost:4000');
    expect(chooseApiUrl('ios')).toBe('http://localhost:4000');
    expect(chooseApiUrl('android')).toBe('http://10.0.2.2:4000');
  });

  it('drops a trailing slash', () => {
    expect(chooseApiUrl('android', undefined, `${TUNNEL}/`)).toBe(TUNNEL);
  });
});

describe('eas.json', () => {
  type Profile = { developmentClient?: boolean; env?: Record<string, string> };
  const profiles = JSON.parse(readFileSync(join(__dirname, '../../../eas.json'), 'utf8')).build as Record<string, Profile>;

  // Builds made by EAS don't get mobile/.env (git ignores it), and expo.dev's environments set no address, so
  // without one here a build would look for the server on this computer (10.0.2.2 on Android): no student's
  // phone can reach it.
  it('points every build students install at the live server', () => {
    const installed = Object.entries(profiles).filter(([, profile]) => !profile.developmentClient);
    expect(installed.map(([name]) => name)).toEqual(expect.arrayContaining(['preview', 'production']));
    for (const [name, { env = {} }] of installed) {
      for (const os of ['android', 'ios', 'web']) {
        expect([name, os, chooseApiUrl(os, env.EXPO_PUBLIC_API_URL, env.EXPO_PUBLIC_PHONE_API_URL)]).toEqual([
          name,
          os,
          'https://api.studymeai.com',
        ]);
      }
    }
  });
});
