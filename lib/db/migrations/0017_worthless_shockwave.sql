CREATE TABLE IF NOT EXISTS "SandboxEvent" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repoName" text NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"kind" varchar(40) NOT NULL,
	"source" varchar(120) NOT NULL,
	"message" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"firstSeenAt" timestamp DEFAULT now() NOT NULL,
	"lastSeenAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "SandboxEvent_repo_fingerprint" ON "SandboxEvent" USING btree ("repoName","fingerprint");