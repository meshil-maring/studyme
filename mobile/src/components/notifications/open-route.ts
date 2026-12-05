import { router, type Href } from 'expo-router';

/**
 * Opens the screen a notification, or an item on the Notifications screen, is about. Home is a tab,
 * so it's gone back to rather than opened again on top.
 */
export function openRoute(url: string): void {
  if (!url.startsWith('/')) return;
  if (url === '/') router.navigate('/');
  else router.push(url as Href);
}
