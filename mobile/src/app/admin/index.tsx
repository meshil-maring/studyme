import { Redirect } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { API_URL } from '@/services/api';

/**
 * URL: /admin and everything under it (admin/[...path].tsx). The admin pages are served by the server, not
 * by this app, so in a browser this hands the same path and query over to the server
 * ({EXPO_PUBLIC_API_URL}/admin…). In the phone app it goes home: the admin pages are for a computer's browser.
 */
export default function AdminRedirect() {
  const onWeb = Platform.OS === 'web' && typeof window !== 'undefined';
  const target = onWeb ? serverAdminUrl(window.location) : null;

  useEffect(() => {
    if (target) window.location.replace(target);
  }, [target]);

  if (!onWeb || !target) return <Redirect href="/" />;
  return null;
}

/** The server's address for this path, or null when the server is this same site (it would only come back here). */
function serverAdminUrl(location: Location): string | null {
  const server = new URL(API_URL);
  if (server.origin === location.origin) return null;
  return `${server.origin}${server.pathname.replace(/\/+$/, '')}${location.pathname}${location.search}`;
}
