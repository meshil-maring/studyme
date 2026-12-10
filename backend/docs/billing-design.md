# Buying plans through Google Play: design

**Status: design only. Nothing here is built.** No billing code, table, migration or Play library exists
yet, and none should be added until:

1. the Google Play Console account exists, and
2. Google's current fee and free-trial rules are checked (the list is at the end: "What to verify").

Everything about Google Play below comes from Google's documentation as I know it, not from this
repository. Each such point is marked **(verify)** and must be checked against Google's current
documentation before it is built. Nothing here is legal or tax advice; the legal and tax gaps are
marked **PLACEHOLDER** and listed in [legal/README.md](legal/README.md).

## What exists today (checked in the code)

- **Plans** (`src/plans/catalog.ts`, `src/plans/service.ts`): Free, Starter, Plus, Pro and Pro Max,
  priced in rupees and stored in paise. Each change to a plan is its next row in `plan_versions`, and a
  row is never edited. A subscription keeps the version it started with.
- **Subscriptions** (`subscriptions` table): `source` is `trial` or `grant` (given by an admin). A user's
  plan is their best subscription in force: the highest plan, then the one that runs longest, then the
  newest (`planOf`). With none in force, the user is on Free.
- **Free trial** (`src/plans/trial.ts`): 7 days of Starter (`TRIAL_DAYS`), with no card, once per
  account, ever. It starts at sign-up. Reminders go out 3 days and 1 day before the end, unless another
  plan carries on after the trial.
- **AI credits** (`src/ai/credits.ts`): the day's allowance comes from the plan in force when the request
  is made. A change of plan therefore applies to the next AI request, minus what was already used that
  day.
- **Storage and feature locks**: on a smaller plan the student's files stay. They can still open them, but
  can't upload more until there is room. Paths and Memories already made keep working; only new ones
  are locked.
- **The app** (`mobile/src/app/plans.tsx`): it lists plans and says "Paid plans can't be bought in the app
  yet". There is no purchase library in `mobile/package.json` and no payment code in `backend/`.

## Scope at launch (assumptions to confirm)

- Plans can be bought **only in the Android app, through Google Play Billing**. Google requires Play
  Billing for digital subscriptions sold inside a Play app (verify, including India's "user choice
  billing" option, which would allow a second payment system).
- The web app and any iOS build keep showing plans with no Buy button, as today. Selling on iOS needs
  Apple's in-app purchase, which this design doesn't cover.
- Prices are in rupees only. Play may show buyers in other countries a price in their own currency
  (verify which countries the app will be offered in).

## Products in the Play Console

| StudyMe plan | Play product ID | Base plans | Launch price (plan version 1) |
|---|---|---|---|
| Starter | `starter` | `monthly`, `yearly` | ₹79 a month, ₹490 a year |
| Plus | `plus` | `monthly`, `yearly` | ₹159 a month, ₹1,590 a year |
| Pro | `pro` | `monthly`, `yearly` | ₹499 a month, ₹4,990 a year |
| Pro Max | `pro_max` | `monthly`, `yearly` | ₹1,999 a month, ₹19,990 a year |

- There is one subscription product per paid plan, each with a monthly and a yearly base plan. Product
  and base-plan IDs can never be reused once made (verify). They name the plan, never a price, so a new
  price is a change to the base plan rather than a new product.
- The mapping from plan to product ID lives in code, beside `LAUNCH_PLANS`. It does not live in
  `plan_versions`, because the ID stays the same across versions.
- The price shown on the Buy button comes from Play (its formatted price), because that is what the
  buyer is charged. Our price stays the reference. A check run by hand (not built) compares each Play
  base plan's price with the plan's current version, so the two can't drift apart unnoticed.
- **PLACEHOLDER (tax):** whether these prices include GST, and what the Plans screen must say about it.
  There is no tax logic anywhere, by rule.
- **Free trial offers in Play:** none (decided; see "The free trial" below).

## How a purchase works

```
App (Android)                    StudyMe server                      Google Play
-------------                    --------------                      -----------
Plans → Buy Plus, monthly
  launch the billing flow  ───────────────────────────────────────▶  charge, make the purchase
  (obfuscatedAccountId = sha256(user id))
                         ◀───────────────────────────────────────────  purchaseToken
POST /api/billing/play/purchases { purchaseToken }  ─▶
                                 read the purchase from Play  ─────▶  purchases.subscriptionsv2.get (verify)
                                 check: our package, a known product, active,
                                        its account id is this user's,
                                        the token isn't another user's
                                 record it: play_purchases row + subscriptions row (source 'play')
                                 acknowledge it  ──────────────────▶  acknowledge (verify)
                         ◀─────  200: the student's plan (same shape as GET /api/plans/mine)
```

- **The server never trusts the app.** It reads every purchase from Google itself, with a service
  account that has access to the Play Developer API (verify the permissions it needs).
- **The server acknowledges only after it has recorded the purchase.** Play refunds a purchase that
  isn't acknowledged within 3 days (verify). If the app never reaches the server, the student is
  therefore not charged for a plan they never got. On each launch the app asks Play for purchases
  still unacknowledged and sends them again.
- **One purchase, one StudyMe account.** The token is the key of `play_purchases`. A token already
  recorded for another user is refused with `409 { code: 'purchase_other_account' }`, and the
  student is told it belongs to another StudyMe account, without saying which. The
  `obfuscatedAccountId` must match the signed-in user (verify its length limit: a sha256 hex is 64
  characters).
- **Sending the same token again changes nothing** and returns the same answer.
- **Restore** (a new phone, reinstalling the app): signing in and opening Plans asks Play for the Google
  account's active subscriptions and sends their tokens. A token is recorded only for the account it
  was bought for.

## Keeping the plan up to date: Play's notifications

- Play sends real-time developer notifications to a Google Cloud Pub/Sub topic (verify). A push
  subscription delivers them to `POST /api/billing/play/notifications`.
- **Every notification is checked.** The push request carries a Google-signed token, and the server
  checks its signature, audience and sender service account (verify the details). A notification that
  fails the check gets 401 and changes nothing.
- **A notification only says something changed.** For each one, the server reads the purchase from Play
  again and acts on what Play returns, never on the message body. A message seen twice (its
  `messageId` is kept) does nothing the second time. When handling fails, the server answers with an
  error, so Pub/Sub delivers the message again (verify the retry rules).
- **A daily sweep backs this up.** It re-reads purchases near their end date and lists refunded ones
  (the Voided Purchases API, verify), in case a notification was lost.

## How each Play state maps to a StudyMe plan

| Play state (verify names) | The student has | What changes in `subscriptions` |
|---|---|---|
| Pending (payment not done) | nothing yet | nothing |
| Active, renewing | the plan | `ends_at` = Play's expiry time; each renewal moves it on |
| Active, auto-renew turned off | the plan until the paid period ends | `ends_at` = expiry; the app says "Ends on …" |
| In grace period (payment failing) | the plan | `ends_at` = end of grace |
| On hold (payment failed after grace) | Free | the row ends at once; recovery starts a new row |
| Paused | Free | the row ends; resuming starts a new row |
| Expired | Free | the row ends at expiry (already set) |
| Revoked or refunded | Free, at once | `revoked_at` = now |

- **One `subscriptions` row covers one unbroken stretch of a plan.** A renewal moves `ends_at` on. A gap
  (on hold, paused) ends the row, and a recovery starts a new one. `planAt` and the credit history then
  stay true for every past day, as they do for trials and grants today.
- **The row keeps the plan version it started with.** This matches today's rule that running
  subscriptions keep their terms.
- **A Play subscription can sit alongside a trial or a grant**, and `planOf` already picks the best. A
  student who buys Starter during the Starter trial loses nothing, and the trial reminder isn't sent,
  because another plan carries on after the trial (this already works in `dueReminders`).

## Upgrades, downgrades and price changes

- **Upgrades take effect at once** (a higher plan, or monthly to yearly). Play charges the prorated
  difference (replacement mode `CHARGE_PRORATED_PRICE`, verify). The new purchase names the old token
  as its `linkedPurchaseToken`. The server ends the old row and starts the new one at the same moment,
  and the new plan's credits apply from the next AI request.
- **Downgrades take effect at the next renewal** (replacement mode `DEFERRED`, verify). The student keeps
  the higher plan until the date they have paid for, and the app says when the change happens.
- **Changing a price.** When an admin publishes a plan version with a new price, existing Play
  subscribers keep their price and their plan version. Only new buyers pay the new price, which matches
  the spec's rule against silently changing paid terms. In Play, that means keeping existing
  subscribers on the old price (a "legacy price" cohort, verify). Raising prices for existing
  subscribers needs Play's notice-and-consent flow (verify). That is out of scope until it is decided.
- **The admin pages** show Play subscriptions and their state, but don't end them. Ending one early is
  a refund, done in the Play Console. The refund then comes back as a revocation and is recorded as
  above.

## Account deletion, refunds and receipts

- **Deleting the account doesn't stop Google charging** (verify). The delete screen
  (`mobile/src/app/account/manage.tsx`) must say so while a Play subscription is renewing, and link to
  Play's subscription page. The server could also cancel the subscription through the API when the
  account goes (verify that the API allows this, and whether it should).
- **What happens to payment records when an account is deleted:** PLACEHOLDER. Today, everything about a
  user cascades away except the account audit log. How long payment records must be kept (for tax or
  accounting) needs checking. The proposed `play_purchases` table therefore has no cascading foreign
  key, like `account_audit_log`.
- **Refunds** are made in the Play Console, under Google's refund rules (verify). They reach us as a
  revocation.
- **Receipts and invoices:** Google emails the buyer a receipt (verify). Whether a GST tax invoice is
  needed, and who issues it (Google as the seller, or StudyMe), is a PLACEHOLDER (tax). The app's
  payment history is "Manage in Google Play", a link to Play's subscription page.

## The interface (sketch only: nothing below exists)

**Server endpoints**

| Endpoint | Who | Does |
|---|---|---|
| `POST /api/billing/play/purchases` | signed in | `{ purchaseToken }` → 200 the student's plan; 409 `purchase_other_account`; 422 `purchase_not_active`; 503 `billing_off` |
| `POST /api/billing/play/notifications` | Google Pub/Sub | checks the push token, re-reads the purchase, updates the plan; 204 |
| `GET /api/plans` (changed) | anyone | each paid plan gains `play: { productId, monthly: 'monthly', yearly: 'yearly' } \| null`; null while billing is off |
| `GET /api/plans/mine` (changed) | signed in | `source` gains `'play'`; adds `renews: boolean`, `period: 'monthly' \| 'yearly' \| null` |

**Server module** (`src/billing/play.ts`, not built). Google is reached only through `PlayClient`, so
tests pass a fake and never call Google:

```ts
export type PlayState = 'pending' | 'active' | 'grace' | 'on_hold' | 'paused' | 'canceled' | 'expired' | 'revoked';

export type PlayPurchase = {
  state: PlayState;
  productId: string;          // 'plus'
  basePlanId: string;         // 'monthly' | 'yearly'
  obfuscatedAccountId: string | null;
  expiresAt: Date | null;
  autoRenewing: boolean;
  linkedPurchaseToken: string | null;
  acknowledged: boolean;
  testPurchase: boolean;      // licence testers: recorded, marked, never counted as revenue
  regionCode: string | null;  // the buyer's billing country, ISO 3166-1 ('IN') (verify: regionCode in subscriptionsv2)
  currency: string | null;    // the currency the buyer pays in, ISO 4217 ('INR') (verify: the base plan's price in the purchase)
};

export interface PlayClient {
  getPurchase(purchaseToken: string): Promise<PlayPurchase | null>;
  acknowledge(productId: string, purchaseToken: string): Promise<void>;
  voidedSince(since: Date): Promise<{ purchaseToken: string; voidedAt: Date }[]>;
}

/** Records a purchase the app sent: checks it with Play, then saves and acknowledges it. */
export function recordPlayPurchase(db: Db, play: PlayClient, userId: string, purchaseToken: string, now?: Date):
  Promise<{ ok: true; plan: UserPlan } | { ok: false; code: 'purchase_other_account' | 'purchase_not_active' | 'unknown_product' }>;

/** Handles one checked notification: re-reads the purchase and brings the subscription in line. */
export function onPlayNotification(db: Db, play: PlayClient, purchaseToken: string, messageId: string, now?: Date): Promise<void>;
```

**Proposed tables** (shown here only; no migration is written):

```sql
-- One row per Play purchase token. No cascading foreign key on user_id: payment records outlive the account (PLACEHOLDER: how long).
CREATE TABLE play_purchases (
  purchase_token        text PRIMARY KEY,
  user_id               text NOT NULL,
  product_id            text NOT NULL,
  base_plan_id          text NOT NULL,
  state                 text NOT NULL,
  expires_at            timestamptz,
  auto_renewing         boolean NOT NULL,
  linked_purchase_token text,
  subscription_id       text REFERENCES subscriptions(id) ON DELETE SET NULL,
  test_purchase         boolean NOT NULL DEFAULT false,
  region_code           text,
  currency              text,
  acknowledged_at       timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
-- Pub/Sub messages already handled, so a repeat does nothing.
CREATE TABLE play_notifications (
  message_id     text PRIMARY KEY,
  purchase_token text NOT NULL,
  received_at    timestamptz NOT NULL DEFAULT now()
);
```

`subscriptions.source` would also allow `'play'`. That is a comment and type change only, since the
column is plain text.

**Settings** (names only; their values are secrets and are never written into the repository):
`BILLING_PLAY` (off by default), `GOOGLE_PLAY_PACKAGE_NAME`, `GOOGLE_PLAY_SERVICE_ACCOUNT`, and
`GOOGLE_PLAY_PUBSUB_AUDIENCE` with `GOOGLE_PLAY_PUBSUB_SENDER` for checking pushes.

**The app** (not built):

- A Play Billing library for Expo. Choose one that supports the Play Billing Library version Google
  requires at the time (verify), and works with the dev client already in use (`expo-dev-client`).
- On Plans: Buy buttons only on Android, and only when `GET /api/plans` gives a `play` entry. Older
  app builds, the web and iOS therefore never see a Buy button. Each button shows Play's price.
- On the plan card: "Manage in Google Play" and when the plan renews or ends.
- In the trial reminder email (`trialReminderEmail`, already marked PLACEHOLDER): a button to keep the
  plan, opening Plans in the app.
- On the delete-account screen: the warning about Play charges above.

## Tests to write when it is built (Play always faked)

- A good purchase is recorded once, acknowledged once, and gives the plan. Sending it again changes
  nothing.
- A token belonging to another user, a wrong package, an unknown product or a pending payment is refused,
  and nothing is recorded or acknowledged.
- Every state in the table above gives the plan shown there, including grace, hold and recovery
  (starting a new row) and revocation (at once).
- An upgrade ends the old row and starts the new one at the same moment; a downgrade waits for the
  renewal.
- A notification with a bad signature changes nothing. A repeated `messageId` does nothing.
- Credits, storage and feature locks follow the plan through each change (these use the existing
  `planOf`, so the existing tests cover most of it).
- A price change leaves running Play subscriptions on their version.

## The free trial (decided 2026-12-09)

**Today's trial stays, and Play plans are sold without a Play free trial.**

- The no-card 7-day Starter trial stays as built. Students aren't asked for payment details to try the
  app, and nobody is charged automatically when a trial ends, which matters with many students under 18
  (verify the rules for minors).
- There is never more than one trial per StudyMe account. Play's own trial eligibility follows the
  Google account (verify), so it can't enforce that limit.
- Rejected: replacing our trial with a Play free-trial offer on Starter. It needs payment details, renews
  into paid Starter unless cancelled, and would mean reworking the trial at sign-up, the reminders and
  the launch backfill.

## Country and currency on the AI request log

`ai_requests` has `country` and `currency` columns (migration `0019_ai_request_country`, `src/ai/log.ts`), so AI
cost can be set against revenue by country. Until billing exists, `currency` is the currency every plan is priced
in (`INR`, `CURRENCY` in `src/plans/catalog.ts`) and `country` is left empty: nothing tells the server where a
student is, and no new location data is collected for it (decided 2026-12-10). Once billing is built:

- `recordPlayPurchase` and `onPlayNotification` keep the purchase's `regionCode` and `currency` on `play_purchases`.
- `logRequest` fills both from the student's current Play purchase, if there is one. A student on Free, a trial or
  a plan given by hand keeps an empty `country`, and the plan's currency.
- Rows logged before then aren't filled in afterwards.

## The AI ceiling once there is revenue (PLACEHOLDER)

Today the AI ceiling is a monthly budget set by hand, `AI_MONTHLY_BUDGET_USD` (README "AI ceiling",
`src/ai/ceiling.ts`). The first plan was a ceiling of **40% of last month's kept revenue (revenue × 0.72)**.
That needs payment records, so it waits for billing. To decide when billing is built:

- What the 0.72 stands for (Play's fee, GST or both), checked against item 2 below and the accountant.
- Revenue is in rupees and AI spend in US dollars: which exchange rate, and how often it is read.
- What the ceiling is in a month with no revenue last month (the first month, or a bad one): the budget
  set by hand, or nothing.
- Whether `AI_MONTHLY_BUDGET_USD` stays as a hard cap above the revenue rule.

## What to verify before building

Google Play (in the Play Console and Google's current documentation):

1. The Play Console account exists, under the name, address and payment profile the business uses.
2. Google's service fee on subscriptions in India: the rate, from the first day and after a year,
   and any reduced-fee programme the app qualifies for.
3. The free-trial and introductory-offer rules: eligibility (per Google account), and whether payment
   details are needed.
4. Whether Play Billing is required for these plans, and whether user-choice billing in India applies.
5. The API details marked (verify) above: purchase states, the 3-day acknowledgement, replacement
   modes, legacy price cohorts, price increases for existing subscribers, the Voided Purchases API,
   real-time developer notifications through Pub/Sub, the push token checks, and where a purchase gives
   the buyer's country and currency.
6. The Play Billing Library version currently required, and an Expo library that supports it.
7. Whether a subscription can be cancelled through the API when an account is deleted, and whether
   deleting the account must do so.
8. The Data safety form and the privacy policy URL that the store listing needs (see
   [legal/data-inventory.md](legal/data-inventory.md)).
9. Rules for apps used by children: whether the app is in the Families programme, and what that
   requires.

Tax and legal (with an accountant or lawyer): GST on Play sales, tax invoices, how long payment records
must be kept, and the terms and privacy policy. All of these are listed in
[legal/README.md](legal/README.md).
