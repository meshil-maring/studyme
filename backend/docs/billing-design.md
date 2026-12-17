# Buying plans through Google Play

**Status (2026-12-14): the server's side is built, tested against a fake Google Play, and switched off.**
Nobody can buy a plan. The app has no Buy button, and there is no Google Play Console account yet. The
steps left are under "Switching it on".

Facts about Google below were read in Google's documentation on 2026-12-14, with the page linked. What its
pages don't say is under "Still to check with real test purchases". Nothing here is legal or tax advice; the
gaps are marked **PLACEHOLDER** and listed in [legal/README.md](legal/README.md).

## What exists (checked in the code)

- **Plans** (`src/plans/catalog.ts`, `src/plans/service.ts`): Free, Starter, Plus, Pro and Pro Max, priced in
  rupees and stored in paise. Each change to a plan is its next row in `plan_versions`, and a row is never
  edited. A subscription keeps the version it started with.
- **Subscriptions** (`subscriptions` table): `source` is `trial`, `grant` (given by an admin) or `play` (bought
  here). A user's plan is their best subscription in force: the highest plan, then the one that runs longest,
  then the newest (`planOf`). With none in force, the user is on Free.
- **Google Play** (`src/billing/`):
  - `products.ts`: which product is which plan, and the account id given to Google;
  - `google.ts`: the only code that talks to Google, and the check on its notifications;
  - `play.ts`: turns a purchase into a subscription, the hourly check, stopping renewals;
  - `routes.ts`: the two addresses.
- **The app** shows a bought plan on "Your plan" (paid monthly or yearly, when it renews or ends), and lists
  plans without a way to buy one (`mobile/src/app/plans.tsx`).

## Scope

- Plans are to be bought **only in the Android app, through Google Play Billing**. Google requires it for digital
  subscriptions sold in a Play app ([policy](https://support.google.com/googleplay/android-developer/answer/9858738)).
  India allows a second payment system beside it. That cuts the fee by 4 points, but needs enrolment, PCI DSS
  and reporting each sale within 24 hours
  ([rules](https://support.google.com/googleplay/android-developer/answer/13306652)), so it isn't used.
- **Google's fee** on auto-renewing subscriptions in India is 15%
  ([fees](https://support.google.com/googleplay/android-developer/answer/112622)).
- The web app and any iOS build keep showing plans with no Buy button. Selling on iOS needs Apple's in-app
  purchase, which isn't covered here.
- Prices are in rupees. Play may show buyers in other countries a price in their own currency; which countries
  the app is offered in is chosen in the Play Console.

## Products in the Play Console

| StudyMe plan | Play product ID | Base plans | Launch price (plan version 1) |
|---|---|---|---|
| Starter | `starter` | `monthly`, `yearly` | ₹79 a month, ₹490 a year |
| Plus | `plus` | `monthly`, `yearly` | ₹159 a month, ₹1,590 a year |
| Pro | `pro` | `monthly`, `yearly` | ₹499 a month, ₹4,990 a year |
| Pro Max | `pro_max` | `monthly`, `yearly` | ₹1,999 a month, ₹19,990 a year |

- **The IDs must be typed exactly like this**: the code knows no others (`src/billing/products.ts`). A product ID
  can never be changed or used again, and a base plan's is fixed once activated
  ([IDs](https://support.google.com/googleplay/android-developer/answer/140504)). So they name the plan, never a
  price: a new price is a change to the base plan, not a new product.
- All base plans are **auto-renewing**. Prepaid ones aren't supported.
- The price on the Buy button is to come from Play, because that is what the buyer is charged. Ours stays the
  reference. Nothing compares the two: after changing a price on the admin pages, change it in the Play Console too.
- **PLACEHOLDER (tax):** Google works out, charges and pays GST on Play sales in India, and the price shown must
  include it ([tax](https://support.google.com/googleplay/android-developer/answer/138000)). What that leaves, the
  owner's own GST registration, and tax on Google's fee are for an accountant. No tax logic is written.
- **No Play free trial offers** (see "The free trial").
- **Offers at a lower price** are Play Console offers on these base plans, each also made on the admin pages (see
  "Offers").

## How a purchase works

```
App (Android, not built)         StudyMe server (built)              Google Play
------------------------         ----------------------              -----------
Plans → Buy Plus, monthly
  launch the billing flow  ───────────────────────────────────────▶  charge, make the purchase
  (obfuscated account id = playAccountId from GET /api/plans/mine)
                         ◀───────────────────────────────────────────  purchaseToken
POST /api/billing/play/purchases { purchaseToken }  ─▶
                                 ask Google about it  ────────────▶  purchases.subscriptionsv2.get
                                 check: one of our products, paid,
                                        for this account, not another's
                                 save play_purchases + a subscriptions row (source 'play')
                                 tell Google it was received  ────▶  purchases.subscriptions.acknowledge
                         ◀─────  200: the student's plan (as GET /api/plans/mine)
```

- **The server never trusts the app, or a notification.** Both only say which purchase to look at, and every
  change comes from asking Google. So the same purchase can be handled any number of times, in any order, with the
  same result. An answer older than the one already saved is ignored.
- **Google is told only after the plan is given.** Google refunds a purchase it isn't told about within 3 days
  ([lifecycle](https://developer.android.com/google/play/billing/lifecycle/subscriptions)), so nobody pays for a
  plan they never got. If telling Google fails, the student keeps the plan and the hourly check tries again.
- **One purchase, one StudyMe account.** Google keeps the account id the app gives it: the SHA-256 of the user id,
  which names nobody. A purchase for another account is refused with `409 purchase_other_account`, without saying
  which. One without an id (bought on Play's own pages) belongs to whoever sent it first; a change of plan without
  one belongs to whoever had the plan before.
- **A purchase the app never sent** (it was closed too early) is recorded from Google's notification.
- **A new phone, or reinstalling**: the app is to ask Play for the Google account's subscriptions and send their
  tokens. Sending one again changes nothing.

## Keeping the plan up to date

- Google sends a notification to a Pub/Sub topic whenever a purchase changes, and a push subscription delivers it to
  `POST /api/billing/play/notifications`.
- **Every notification is checked** before it is read: signed by Google, for our audience, from our push
  subscription's service account, not expired
  ([how](https://docs.cloud.google.com/pubsub/docs/authenticate-push-subscriptions)). Anything else gets 401.
- When Google or the database is down the answer is 500, and Pub/Sub sends it again. One that can't be read, or is
  about another app, gets 204: sent again, it would be no better.
- **The hourly check** (`sweepPlayPurchases`) is for notifications that get lost. It asks again about purchases
  near their end, ones Google wasn't told about, and every other live one once a day, so a lost refund shows within
  a day. It stops when Google is down, and passes over one purchase that fails on its own.

## What each Google state gives

| Google's state | The student has | What changes in `subscriptions` |
|---|---|---|
| Pending (not paid yet) | nothing yet | nothing |
| Active | the plan | `ends_at` = Google's expiry; each renewal moves it on |
| Active, its expiry just gone by | the plan | `ends_at` = 2 hours on. Google tries a failed payment for at least a day before saying so |
| In grace period (payment failing) | the plan | `ends_at` = Google's expiry, which it moves on |
| Canceled (won't renew) | the plan until the paid period ends | `ends_at` = expiry |
| On hold (payment failed after grace) | Free | ends now; paying later starts a new row |
| Paused | Free | ends now; resuming starts a new row |
| Expired, refunded or charged back | Free | ends now, or at its expiry if that was earlier |

- **One row covers one unbroken stretch of a plan**, so a plan's history stays true for every past day.
- **The row keeps the plan version it started with**, also after a payment on hold is made good.
- A Play plan can run beside a trial or a given plan, and the best one counts. The trial's reminder emails stop,
  because another plan carries on.

## Changing plan, and changing prices

- **A bigger plan takes effect at once.** The new purchase names the old one (`linkedPurchaseToken`): the old row
  ends and the new one starts in the same moment, and the old purchase is never used again (`replaced`). The app is
  to ask for `CHARGE_PRORATED_PRICE`.
- **A smaller plan takes effect at the next renewal.** The app is to ask for `DEFERRED`. Until then the student
  keeps the bigger plan, on the terms it was bought on.
- **A new price** in a plan's next version is for new buyers. Running subscriptions keep their version here, and the
  Play Console must keep them on their old price too (a legacy price;
  [price changes](https://support.google.com/googleplay/android-developer/answer/12154973), not read yet). Raising
  it for people who already pay needs Google's notice and their consent: out of scope until decided.

## When a plan ends

- The account is on Free. Notes, flashcards and files all stay and open; new files are refused while they take up
  more than Free gives.
- **Files over Free's storage are kept for 12 months** (`STORAGE_KEEP_MONTHS`), then the oldest are deleted until the
  rest fit, after emails 3 months, 1 month and 1 week before (decided 2026-12-14; README "File storage"). Only
  after a plan that was paid for. Buying again, or deleting files, stops it.

## Account deletion, refunds and receipts

- **Deleting the account stops Google charging.** The server cancels the renewal through Google's API, and the app's
  delete screen says so. Done this way the student can't restore the subscription. If Google can't be reached, the
  account is deleted all the same and the hourly check stops the renewal.
- **What was bought is kept without whose it was**: the `play_purchases` row loses its user. It still holds
  Google's purchase token and order number. How long payment records must or may be kept is a **PLACEHOLDER** for an
  accountant or lawyer; nothing deletes them today.
- **Refunds** are made in the Play Console, **with the subscription revoked**. The student then falls back to Free
  when Google's notification arrives, within a day at the latest.
- **The admin pages** show a bought plan and whether it renews, but can't end it: Google would go on charging.
- **Receipts:** Google emails the buyer. Whether a GST invoice is needed, and from whom, is a **PLACEHOLDER** (tax).

## Addresses, tables and settings

| Address | Who | Does |
|---|---|---|
| `POST /api/billing/play/purchases` | signed in | `{ purchaseToken }` → 200 the student's plan; 409 `purchase_other_account`; 422 `purchase_not_active` or `unknown_product`; 429; 502 `play_unreachable`; 503 `billing_off` |
| `POST /api/billing/play/notifications` | Google Pub/Sub | 204; 401 when it isn't from Google; 500 to have it sent again; 503 `billing_off` |
| `GET /api/plans` | anyone | each paid plan has `play: { productId, monthly, yearly }` while billing is on, and no `play` while it is off |
| `GET /api/plans/mine` | signed in | a bought plan has `source: 'play'`, `renews` and `period`; `playAccountId` while billing is on |

- **Table:** `play_purchases` (migration `0022_play_billing`), one row per purchase token, as Google last described
  it. Test purchases are marked (`test_purchase`).
- **Settings** (`.env.example`): `BILLING_PLAY` (off), `GOOGLE_PLAY_PACKAGE_NAME`, `GOOGLE_PLAY_SERVICE_ACCOUNT` (a
  secret), `GOOGLE_PLAY_PUBSUB_AUDIENCE` and `GOOGLE_PLAY_PUBSUB_SENDER`. Switched on with one missing, the server
  doesn't start: half set up, it would take money it can't match to a student.

### Where this differs from the first design (2026-12-09)

- No table of handled notifications: handling one twice changes nothing, so there is nothing to remember.
- No call to Google's list of refunded purchases: each live purchase is asked about daily instead.
- A deleted account's purchase loses its user id, instead of keeping it, and its renewal is stopped, instead of the
  app only warning that Google goes on charging.
- A refund ends the subscription (`ends_at`) instead of revoking it, so what the student had until then stays true.

## Switching it on

Only the owner can do steps 1 to 6.

1. **Play Console account**, with a payments profile linked to it
   ([getting ready](https://developer.android.com/google/play/billing/getting-ready)).
2. **An app build with the Play Billing Library**, published to any track (the internal test track will do): the
   Console offers subscriptions only after that. So the app's part (step 7) has to be built first. The app's id is
   `com.revisionflashcards.app` (`mobile/app.json`).
3. **The four products**, with the IDs, base plans and prices in the table above.
4. **A service account** ([steps](https://developers.google.com/android-publisher/getting_started)): in a Google
   Cloud project, enable the Google Play Developer API, make a service account and a JSON key. In the Play Console,
   Users & Permissions → *Invite new users* with its email address, and give it *View financial data, orders, and
   cancellation survey responses* and *Manage orders and subscriptions*.
5. **Notifications** (the "getting ready" page above; [push](https://docs.cloud.google.com/pubsub/docs/create-push-subscription)):
   - in the same Cloud project, make a Pub/Sub topic, and give
     `google-play-developer-notifications@system.gserviceaccount.com` the role *Pub/Sub Publisher* on it;
   - make a push subscription to `https://api.studymeai.com/api/billing/play/notifications`, with *Enable
     authentication*, a service account of the same project, and an audience typed in (use that same address). The
     project's Pub/Sub service agent needs *Service Account Token Creator* on that account;
   - in the Play Console, Monetize → Monetization setup: enable real-time notifications, enter the topic's full name
     (`projects/…/topics/…`), and choose *Get notifications for subscriptions and all voided purchases*.
6. **Settings on Railway**: the five above, with the audience and the push subscription's service account from step 5.
   Then *Send Test Message* in the Play Console: the server's log says "Google Play's test notification arrived".
7. **The app's part (not built):**
   - a billing library: Google takes only Play Billing Library 8 or newer now
     ([dates](https://developer.android.com/google/play/billing/deprecation-faq)); `expo-iap` uses version 9 and works
     with Expo through a config plugin and a new build ([setup](https://www.openiap.dev/docs/setup/expo));
   - Buy buttons on Plans, only on Android and only for a plan with `play`, with Play's price and the `playAccountId`;
   - offers at a lower price on Plans: each from `GET /api/offers` with `play` (`basePlanId`, `offerId`), bought with
     the `offerToken` that Play's product details give that offer, showing Play's price for it (see "Offers");
   - sending purchases to the server, also ones found when Plans opens; "Manage in Google Play" on the plan card;
   - a "keep this plan" button in the trial's reminder emails (`trialReminderEmail`).
8. **The terms, the privacy policy and the tax answers** ([legal/README.md](legal/README.md)), and the Data safety
   form ([legal/data-inventory.md](legal/data-inventory.md)).

To switch it off again, set `BILLING_PLAY=off`. Plans already bought then run to the end of their paid period here,
but **Google goes on charging and renewals aren't seen**, so stop selling in the Play Console instead once someone
has bought.

### Still to check with real test purchases

Google's pages don't say these, and the tests only assume them. Licence testers pay nothing, a test month lasts 5
minutes and a year 30, and a subscription renews 6 times
([testing](https://developer.android.com/google/play/billing/test)). Google also wants to be told about a test
purchase within 3 minutes, not 3 days.

- [ ] What Google says about the old purchase after an upgrade.
- [ ] What a purchase looks like while a smaller plan waits for the renewal (`deferredItemReplacement`).
- [ ] A refund **without** revoking: the student probably keeps the plan, since Google may still call it active.
- [ ] That both permissions in step 4 are enough to stop a renewal.
- [ ] Whether the app belongs in Google's Families programme, and what that asks.

## The free trial (decided 2026-12-09)

**Today's trial stays, and Play plans are sold without a Play free trial.**

- The no-card 7-day Starter trial stays as built. Students aren't asked for payment details to try the app, and
  nobody is charged automatically when a trial ends, which matters with many students under 18 (the rules for
  minors are still to check).
- There is never more than one trial per StudyMe account. Play's own trials go by the Google account, so they can't
  enforce that limit.
- Rejected: replacing our trial with a Play free-trial offer on Starter. It needs payment details, renews into paid
  Starter unless cancelled, and would mean reworking the trial at sign-up, the reminders and the launch backfill.

## Offers (built 2026-12-17, the Google Play part off with the rest)

Offers are made on the admin pages and shown on Plans to the accounts each is for (README "Offers"). Free days of a
plan need nothing from Google. **An offer at a lower price is a Google Play offer**, because Google charges the price:

- **In the Play Console**, on the plan's product and base plan (monthly or yearly), make an offer with its phases (a
  lower price for some periods, then the base plan's), and give it an id (lower-case letters, digits and hyphens).
  Choose **"Developer determined"** eligibility, so Google offers it only when the app asks for it, and the app asks
  only for the offers the server lists for that account. Not a free-trial phase: see "The free trial".
- **On the admin pages**, make an offer with "a Google Play offer", the same plan, base plan and offer id, and who sees
  it (a first purchase, a code, a share of accounts, places, dates). Nothing compares the two: an id typed wrong is
  an offer nobody can buy.
- **Selling it**: `GET /api/offers` lists it with `play` = `{ productId, basePlanId, offerId }` while `BILLING_PLAY` is
  on. The app finds that offer in Play's product details and launches the billing flow with its `offerToken`
  (step 7 below).
- **Counting it**: Google's purchase says which offer it was bought with (`lineItems[].offerDetails.offerId`,
  `readPurchase`). When the purchase is saved, the buyer takes a place on our offer with that plan, base plan and id,
  once. Google already charged, so it counts even past the places or for an account the offer wasn't shown to.
- **Ending it**: end it on the admin pages and stop it in the Play Console. Purchases already made keep the price
  Google gave them, for the phases the offer had.
- **Still to check with real test purchases:** that `offerDetails.offerId` is there on every renewal, and what a
  plan change from an offer's price looks like.

## Country and currency on the AI request log (not built)

`ai_requests` has `country` and `currency` columns (migration `0019_ai_request_country`, `src/ai/log.ts`), so AI
cost can be set against revenue by country. `currency` is the currency every plan is priced in (`INR`) and
`country` is empty: nothing else tells the server where a student is, and no new location data is collected for it
(decided 2026-12-10). `play_purchases` now keeps each purchase's `region_code` and `currency`. Once plans are sold,
`logRequest` is to fill both from the student's current purchase; a student on Free, a trial or a given plan keeps
an empty `country` and the plan's currency. Rows logged before then aren't filled in afterwards.

## The AI ceiling once there is revenue (PLACEHOLDER)

Today the AI ceiling is a monthly budget set by hand, `AI_MONTHLY_BUDGET_USD` (README "AI ceiling",
`src/ai/ceiling.ts`). The first plan was a ceiling of **40% of last month's kept revenue (revenue × 0.72)**. That
needs real sales, so it waits. To decide then:

- What the 0.72 stands for. Google keeps 15%, so the rest would be GST: one for the accountant.
- Where revenue is read: `play_purchases` has no amounts; Google's monthly reports do.
- Revenue is in rupees and AI spend in US dollars: which exchange rate, and how often it is read.
- What the ceiling is in a month with no revenue last month (the first month, or a bad one): the budget set by hand,
  or nothing.
- Whether `AI_MONTHLY_BUDGET_USD` stays as a hard cap above the revenue rule.
