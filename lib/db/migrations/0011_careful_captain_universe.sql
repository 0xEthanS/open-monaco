ALTER TABLE "User" ALTER COLUMN "creditBalance" SET DEFAULT 20000;--> statement-breakpoint
ALTER TABLE "User" ADD COLUMN "accountType" varchar DEFAULT 'regular' NOT NULL;--> statement-breakpoint
-- Data: mark the preview account and give it the preview starting balance ($20).
UPDATE "User" SET "accountType" = 'preview', "creditBalance" = 2000 WHERE lower("email") = 'user@example.com';--> statement-breakpoint
-- Data: existing regular accounts move from 1,000 credits to the new starting balance ($200).
UPDATE "User" SET "creditBalance" = 20000 WHERE "accountType" = 'regular';
