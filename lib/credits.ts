// @/lib/credits.ts
//
// User credits. 1 credit = $0.01. Users pay a flat fee per harness run so the
// price is predictable; what a run really cost is recorded separately on the
// user row (usageCostUsd) for the admin. Client-safe: constants only.






// Deducted from the user's balance for every harness run that completes.
export const HARNESS_RUN_FEE_CREDITS = 20;


// Account types stored on the user row. Admin is not one of them: it is
// granted by ADMIN_EMAIL (lib/auth/admin.ts) on top of whatever type the
// account has, and admins are never blocked or charged.
export const ACCOUNT_TYPES = ["regular", "preview"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];


// What each account type starts with: regular $200, preview $20.
export const STARTING_CREDITS_BY_ACCOUNT_TYPE: Record<AccountType, number> = {
	regular: 20_000,
	preview: 2_000,
};


// What a new account starts with. New accounts are regular; this is also the
// column default in lib/db/schema.ts, so changing it needs `pnpm db:generate`.
export const STARTING_CREDIT_BALANCE = STARTING_CREDITS_BY_ACCOUNT_TYPE.regular;


// The most one account's agent runs may really cost in any 24 hours, in USD
// (what the model charged, from the run records; not credits). Credits limit
// how many changes an account can make; this limits what those changes can
// cost us, so one account can't run up the bill with long or repeated runs.
// A typical change costs between one and ten cents. Admins are exempt.
export const DAILY_AGENT_SPEND_LIMIT_USD = 5;

