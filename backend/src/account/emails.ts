import type { Email } from '../email.ts';
import { escapeHtml } from '../html.ts';

// The emails account changes send. Security notices (email or password changed, account deleted) are
// always sent: they are how someone finds out their account was taken over. Links work once.

/** "a•••@example.com": enough to recognise an address without spelling it out. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '•••';
  return `${local.slice(0, 1)}•••@${domain}`;
}

const greetingOf = (name: string) => (name ? `Hi ${name},` : 'Hi,');

function html(greeting: string, paragraphs: string[], button?: { url: string; label: string }, footer?: string): string {
  return `<div style="font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#1f2933;max-width:480px">
<p style="font-weight:800;color:#2f6bd8;font-size:18px">StudyMeAI</p>
<p>${escapeHtml(greeting)}</p>
${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n')}
${
  button
    ? `<p><a href="${escapeHtml(button.url)}" style="display:inline-block;background:#2f6bd8;color:#fff;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:12px">${escapeHtml(button.label)}</a></p>`
    : ''
}
${footer ? `<p style="color:#5c6773;font-size:14px">${escapeHtml(footer)}</p>` : ''}
</div>`;
}

function text(greeting: string, paragraphs: string[], url?: string, footer?: string): string {
  return [greeting, '', ...paragraphs.flatMap((p) => [p, '']), ...(url ? [url, ''] : []), ...(footer ? [footer, ''] : []), 'StudyMeAI'].join('\n');
}

function email(to: string, subject: string, name: string, paragraphs: string[], button?: { url: string; label: string }, footer?: string): Email {
  const greeting = greetingOf(name);
  return { to, subject, text: text(greeting, paragraphs, button?.url, footer), html: html(greeting, paragraphs, button, footer) };
}

/** An email in StudyMeAI's look (greeting, paragraphs, an optional button and footer), for other parts of the server. */
export { email as composeEmail };

/** To the new address: the link that makes it the account's email. */
export const confirmNewEmail = (to: string, name: string, url: string) =>
  email(
    to,
    'Confirm your new StudyMeAI email',
    name,
    ['Someone (hopefully you) asked to use this email address for their StudyMeAI account.', 'Open this link to confirm it. It works for 1 hour, once:'],
    { url, label: 'Confirm this email' },
    "If you didn't ask for this, ignore this email: nothing changes.",
  );

/** To the current address, while a change is waiting: a way to stop it. */
export const emailChangeStarted = (to: string, name: string, newEmail: string, cancelUrl: string) =>
  email(
    to,
    'Your StudyMeAI email is being changed',
    name,
    [
      `Someone asked to change the email of your StudyMeAI account to ${maskEmail(newEmail)}. Nothing changes until that address is confirmed.`,
      "If this wasn't you, stop it now and change your password:",
    ],
    { url: cancelUrl, label: "This wasn't me: stop the change" },
  );

/** To a new address that already has an account: no change can happen, and the asker isn't told. */
export const emailAlreadyUsed = (to: string) =>
  email(
    to,
    'Someone tried to use your email on StudyMeAI',
    '',
    [
      'Someone asked to move another StudyMeAI account to this email address. This address already has its own account, so nothing was changed.',
      'If that was you, sign in to the account this email belongs to instead. If it wasn’t, you can ignore this email.',
    ],
  );

/** To the old address, once the change is done. */
export const emailChanged = (to: string, name: string, newEmail: string) =>
  email(
    to,
    'Your StudyMeAI email was changed',
    name,
    [
      `The email of your StudyMeAI account is now ${maskEmail(newEmail)}. You'll sign in with it from now on.`,
      "If you didn't do this, reply to this email or contact StudyMeAI support straight away.",
    ],
  );

export const passwordChanged = (to: string, name: string, signedOutOthers: boolean) =>
  email(
    to,
    'Your StudyMeAI password was changed',
    name,
    [
      `The password of your StudyMeAI account was changed${signedOutOthers ? ', and your other devices were signed out' : ''}.`,
      "If you didn't do this, choose Sign in → Forgot password? in StudyMeAI straight away to set a new one.",
    ],
  );

export const confirmDeletion = (to: string, name: string, url: string) =>
  email(
    to,
    'Confirm deleting your StudyMeAI account',
    name,
    [
      'You asked to delete your StudyMeAI account. Deleting it removes your notes, flashcards, decks, files, learning paths and AI history for good, and signs you out everywhere.',
      'To go ahead, open this link. It works for 1 hour, once:',
    ],
    { url, label: 'Review and delete my account' },
    "If you didn't ask for this, ignore this email and change your password: your account stays as it is.",
  );

export const accountDeleted = (to: string, name: string) =>
  email(to, 'Your StudyMeAI account was deleted', name, [
    'Your StudyMeAI account and everything in it have been deleted, and every device was signed out.',
    'Thanks for studying with us. You can make a new account any time.',
  ]);

export const signInAlert = (to: string, name: string, device: string, when: Date) =>
  email(
    to,
    'New sign-in to your StudyMeAI account',
    name,
    [
      `Your StudyMeAI account was signed in to on ${device}, ${when.toUTCString()}.`,
      "If this was you, there's nothing to do. If it wasn't, change your password and sign out other devices in Account → Security.",
    ],
    undefined,
    'You get these because sign-in alerts are on in Account → Privacy & notifications.',
  );
