ALTER TABLE "User" ADD COLUMN "creditBalance" integer DEFAULT 1000 NOT NULL;--> statement-breakpoint
ALTER TABLE "User" ADD COLUMN "usageCostUsd" double precision DEFAULT 0 NOT NULL;