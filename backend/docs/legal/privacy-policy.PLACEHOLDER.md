# PLACEHOLDER: privacy policy (not written)

> **NOT LEGAL TEXT. DO NOT PUBLISH OR LINK TO THIS FILE.**
> The privacy policy must be written or approved by the owner and a lawyer. This file lists only what it
> has to cover and where the facts are. Nothing in the app links to a privacy policy yet; the places that
> will are marked `PLACEHOLDER (Gate 4, legal)` in the code (see [README.md](README.md)).

## Facts to draw on

- What is collected, where it goes and how long it is kept: [data-inventory.md](data-inventory.md).
- What the app already tells students (the policy must agree with it):
  - Account → Privacy & notifications (`mobile/src/app/account/privacy.tsx`): no public profiles; shared
    notes show only the note; connected AI apps see name and email.
  - The delete-account screen (`mobile/src/app/account/manage.tsx`): what deletion removes.

## Topics it must cover: TO BE WRITTEN by the owner and a lawyer

1. Who runs StudyMeAI, and how to contact them. **[TO FILL]**
2. What data is collected, and why. Facts: data-inventory.md.
3. The services that receive data, and in which countries. Facts: data-inventory.md, "Data sent to other
   services", with its verify items resolved.
4. AI processing: what is sent to the AI providers, and whether they keep it or train on it. **[VERIFY
   with OpenRouter and the model makers]**
5. Connected AI apps (ChatGPT, Claude): what they can see and change, and how to disconnect.
6. How long each kind of data is kept, and what remains after the account is deleted (the security log
   and photo-check records). Facts: data-inventory.md.
7. Students' rights (access, correction, deletion, grievances), and how to use them. **[Which law applies:
   India's Digital Personal Data Protection Act, 2023 and its rules, and any other countries' laws if the
   app is offered there. VERIFY with a lawyer]**
8. Children and students under 18: consent from a parent, and what is off for them. **[VERIFY: the legal
   age and parental-consent rules that apply, and Google Play's Families rules]**
9. Payments, once plans are sold: Google handles payment details, and StudyMe gets only the purchase
   record (data-inventory.md, `play_purchases`). **[TO FILL before billing is switched on]**
10. Ads: none today. **[TO FILL only if ads are added]**
11. Security measures, and what happens after a breach. **[TO FILL]**
12. How changes to the policy are announced. **[TO FILL]**

## Where it must appear (once written)

- A public web address, for the Google Play listing and the Data safety form (the website is served from
  `mobile/worker`; the address is **[TO FILL]**).
- In the app: the sign-up screen and Account settings (marked PLACEHOLDER in the code).
- Possibly the footer of emails. **[VERIFY whether required]**
