/**
 * A problem with an account request that the student should be told about. `code` is for the app
 * (e.g. `reauth_required`, `weak_password`); `status` is the HTTP status to answer with.
 */
export class AccountError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 422 | 429 | 502 | 503 = 400,
    readonly code = 'bad_request',
    /** For 429: seconds to wait. */
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}
