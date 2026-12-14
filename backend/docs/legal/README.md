# Legal and tax placeholders

Nothing in this folder is legal text, and none of it may be published. By the project's rules, the
privacy policy, the terms and anything to do with tax are written by the owner with a lawyer or
accountant. The code and these files only mark where they go.

| File | What it is |
|---|---|
| [data-inventory.md](data-inventory.md) | Facts from the code: what personal data is kept, where it goes, how long. For the privacy policy and Google Play's Data safety form. |
| [privacy-policy.PLACEHOLDER.md](privacy-policy.PLACEHOLDER.md) | What the privacy policy must cover. Not written. |
| [terms.PLACEHOLDER.md](terms.PLACEHOLDER.md) | What the terms must cover, and how the product works, so they match. Not written. |
| [../billing-design.md](../billing-design.md) | How plans are bought through Google Play. The server's side is built and switched off; the app's isn't built. |

## Every placeholder

Search the code for `PLACEHOLDER (Gate 4` to find them all.

| # | Placeholder | Where | Needs |
|---|---|---|---|
| 1 | Privacy policy | privacy-policy.PLACEHOLDER.md | written by the owner and a lawyer, published at a public address |
| 2 | Terms of service | terms.PLACEHOLDER.md | the same |
| 3 | Links to the terms and policy at sign-up, and what signing up says about them | `mobile/src/app/account.tsx` | 1 and 2, and how students agree (a lawyer's call) |
| 4 | Links to the terms and policy in Account settings | `mobile/src/components/account/settings-links.tsx` | 1 and 2 |
| 5 | Buying a plan, and what the prices say about tax | `mobile/src/app/plans.tsx`, `mobile/src/services/plans-api.ts` | Play Console, the steps in billing-design.md ("Switching it on"), and the GST answer (6) |
| 6 | GST: Google charges and pays it on Play sales in India, and prices must include it (read 2026-12-14). Still open: the owner's own registration, tax on Google's fee, and who issues tax invoices | billing-design.md, "Products" and "Receipts" | an accountant; no tax logic is written |
| 7 | How long payment records are kept. Today: for good, without whose they were once the account is deleted | billing-design.md, "Account deletion" | an accountant or lawyer |
| 8 | ~~Warning on the delete-account screen that Google Play keeps charging~~ Done 2026-12-14: the server stops the renewal, and the screen says so | `backend/src/account/deletion.ts` | none |
| 9 | How to keep the plan, in the trial reminder email | `backend/src/plans/trial.ts` (`trialReminderEmail`) | the app's Buy buttons |
| 10 | AI credit prices | `backend/src/ai/credit-prices.ts` | the production `npm run ai:caps` output (Gate 2, not legal) |
