// A user a main account added to its plan (services/members-api.ts) has no email: the server gives it a
// stand-in (backend src/members/household.ts) that is never shown. Kept apart from the API, so a screen can
// check it without loading the sign-in client.

/** Whether an email is the stand-in of a user a main account added to its plan. The profile's `addedBy` says the same, once it has loaded. */
export const isAddedUserEmail = (email: string | null | undefined) => !!email && email.toLowerCase().endsWith('@users.studymeai.invalid');
