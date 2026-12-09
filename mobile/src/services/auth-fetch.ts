// The sign-in client's fetch options (the session cookie or token), loaded when first needed: screens
// that only might call the server don't load the sign-in client. A module of its own so tests can
// mock it (Jest can't run the import() here without --experimental-vm-modules).

/** `credentials` and `headers` for a fetch as the signed-in user (services/auth-client.ts). */
export async function signedInFetchOptions() {
  const { authFetchOptions } = await import('@/services/auth-client');
  return authFetchOptions();
}
