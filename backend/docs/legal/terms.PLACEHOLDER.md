# PLACEHOLDER: terms of service (not written)

> **NOT LEGAL TEXT. DO NOT PUBLISH OR LINK TO THIS FILE.**
> The terms must be written or approved by the owner and a lawyer. This file lists only what they have to
> cover and how the product really works, so the terms match it. Nothing in the app links to terms yet;
> the places that will are marked `PLACEHOLDER (Gate 4, legal)` in the code (see [README.md](README.md)).

## How the product works today (checked in the code), for the terms to match

- **Plans** (`backend/src/plans/catalog.ts`): Free, Starter, Plus, Pro and Pro Max, priced in rupees. A
  change to a plan's price or limits is a new version. Subscriptions already running keep the version they
  started with. Free users get Free's newest version.
- **Free trial** (`backend/src/plans/trial.ts`): 7 days of Starter, once per account, with no payment
  details. It starts at sign-up and ends on Free. Nothing is deleted when it ends.
- **AI credits** (`backend/src/ai/credits.ts`): a daily allowance that starts again at midnight India time.
  Unused credits carry over only on Pro Max, up to 5,000. A failed request gives its credits back.
- **Limits**: storage per plan (files stay after a downgrade; new uploads wait for room), daily changes
  by AI apps, per-minute rate limits, and the feature locks on new learning paths and Memories.
- **Files after a paid plan ends** (`backend/src/files/retention.ts`, decided 2026-12-14): files over
  Free's storage are kept for 12 months (`STORAGE_KEEP_MONTHS`). Then the oldest are deleted until the
  rest fit, after emails 3 months, 1 month and 1 week before. Buying a plan again stops it. Notes and
  flashcards are never deleted. Nothing is deleted after a free trial or a plan given by an admin. The
  terms must say this before the first plan is sold.
- **Paying** (`backend/src/billing/`, built and switched off): through Google Play only, monthly or
  yearly, renewing until cancelled. A cancelled plan lasts until the paid period ends. A refund ends it
  at once. Deleting the account stops the renewal.
- **Admins** (`backend/src/admin/`) can give a plan, end one early, and see an account's AI use and
  whether it is flagged.
- **Content**: students' notes are theirs. Shared notes are visible to anyone with the link. Profile
  photos are checked by AI and can be refused.
- **AI output** can be wrong. The app doesn't promise accuracy.
- **Deleting the account** removes the student's data at once (`backend/src/account/deletion.ts`).

## Topics they must cover: TO BE WRITTEN by the owner and a lawyer

1. Who provides the service, and how to contact them. **[TO FILL]**
2. Who may use it: the minimum age, and parental consent. **[VERIFY]**
3. Plans, prices, AI credits, limits and the free trial, matching the list above.
4. Paying through Google Play: auto-renewal, cancelling, refunds (Google's rules), and price changes for
   existing subscribers. **[TO FILL before billing is switched on; see ../billing-design.md]**
5. Taxes: whether prices include GST. **[VERIFY with an accountant]**
6. Acceptable use: what may not be uploaded or shared, and the AI apps' use of the account.
7. Students' content: who owns it, and the licence StudyMe needs to store it and send it to AI.
8. AI output: no guarantee of accuracy, and that it is not professional advice.
9. Suspending or ending accounts, and what happens to the data.
10. Liability, governing law, and disputes. **[TO FILL with a lawyer]**
11. How changes to the terms are announced and accepted. **[TO FILL]**

## Where they must appear (once written)

- A public web address (the website is served from `mobile/worker`; the address is **[TO FILL]**).
- In the app: the sign-up screen, Account settings, and the Plans screen next to Buy (marked
  PLACEHOLDER in the code).
- Whether students must tick to agree, or agree by signing up: **[VERIFY with a lawyer]**.
