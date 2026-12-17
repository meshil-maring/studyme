import type { Env } from './env.ts';
import { isAddedUserEmail } from './members/household.ts';

export type Email = { to: string; subject: string; text: string; html: string };

/** Sends emails (password reset links). */
export type Mailer = { send(email: Email): Promise<void> };

/** The email service answered with an error: `status` is its HTTP status. */
export class EmailRefusedError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Whether the email service will never take this email: it found something wrong with it (often the
 * address). Anything else (the service down, a rate or daily limit, a key it doesn't accept) may
 * pass later.
 */
export const refusedForGood = (error: unknown) => error instanceof EmailRefusedError && (error.status === 400 || error.status === 422);

/**
 * What is wrong with EMAIL_FROM as the sender, if anything:
 * - 'malformed': not `email@example.com` or `Name <email@example.com>`, the two forms Resend takes
 *   (resend.com/docs/api-reference/emails/send-email);
 * - 'testing': on Resend's testing domain, resend.dev, which only sends to the email address of the
 *   Resend account (resend.com/docs/knowledge-base/403-error-resend-dev-domain).
 */
export function senderProblem(from: string): 'malformed' | 'testing' | null {
  const address = /^[^<>\r\n]*<([^<>]*)>$/.exec(from)?.[1] ?? from;
  if (!/^[^\s@<>"]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(address)) return 'malformed';
  const domain = address.slice(address.indexOf('@') + 1).toLowerCase();
  return domain === 'resend.dev' || domain.endsWith('.resend.dev') ? 'testing' : null;
}

/**
 * Throws, refused for good, for the stand-in address of a user a main account added to its plan
 * (src/members): they have no email, and `.invalid` never takes mail. The routes that email someone
 * leave them out already; this is in case one doesn't.
 */
function checkRecipient(to: string): void {
  if (isAddedUserEmail(to)) throw new EmailRefusedError('Email not sent: the user was added to a plan and has no email address.', 422);
}

/**
 * Resend (https://resend.com) when RESEND_API_KEY is set. Otherwise, while developing, the email
 * is printed in the server's terminal so its link can be opened from there.
 */
export function createMailer(env: Env): Mailer {
  const { resendApiKey, from } = env.email;
  if (!resendApiKey) {
    return {
      async send(email) {
        checkRecipient(email.to);
        if (!env.isDev) {
          console.error(`Email to ${email.to} not sent: set RESEND_API_KEY (see .env.example).`);
          return;
        }
        console.log(`\n--- Email (not sent: no RESEND_API_KEY) ---\nTo: ${email.to}\nSubject: ${email.subject}\n\n${email.text}\n---\n`);
      },
    };
  }
  // Resend refuses a sender it can't read, likely with the 400 or 422 it gives a bad address, so each
  // trial reminder would be marked refused for good and never sent. Nothing is sent instead: the
  // reminders wait, and go out once EMAIL_FROM is fixed (the server warns at start).
  const unreadable = senderProblem(from) === 'malformed';
  return {
    async send(email) {
      checkRecipient(email.to);
      if (unreadable) throw new Error(`Email not sent: EMAIL_FROM ${JSON.stringify(from)} isn't an email address or "Name <email@example.com>".`);
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
      });
      if (!res.ok) throw new EmailRefusedError(`Resend refused the email (${res.status}): ${(await res.text()).slice(0, 300)}`, res.status);
    },
  };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/** The "reset your password" email. */
export function passwordResetEmail(to: string, name: string, url: string): Email {
  const greeting = name ? `Hi ${name},` : 'Hi,';
  return {
    to,
    subject: 'Reset your StudyMeAI password',
    text: `${greeting}

Someone (hopefully you) asked to reset the password for your StudyMeAI account.
Open this link to choose a new password. It works for 1 hour, once:

${url}

If you didn't ask for this, ignore this email: your password stays the same.

StudyMeAI`,
    html: `<div style="font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#1f2933;max-width:480px">
<p style="font-weight:800;color:#2f6bd8;font-size:18px">StudyMeAI</p>
<p>${escapeHtml(greeting)}</p>
<p>Someone (hopefully you) asked to reset the password for your StudyMeAI account. The link works for 1 hour, once.</p>
<p><a href="${escapeHtml(url)}" style="display:inline-block;background:#2f6bd8;color:#fff;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:12px">Choose a new password</a></p>
<p style="color:#5c6773;font-size:14px">If you didn't ask for this, ignore this email: your password stays the same.</p>
</div>`,
  };
}
