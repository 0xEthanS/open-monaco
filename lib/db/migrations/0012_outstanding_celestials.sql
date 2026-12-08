CREATE TABLE IF NOT EXISTS "PreviewError" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repoName" text NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"kind" varchar(40) NOT NULL,
	"path" text NOT NULL,
	"message" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"lastUserId" uuid,
	"firstSeenAt" timestamp DEFAULT now() NOT NULL,
	"lastSeenAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "PreviewError" ADD CONSTRAINT "PreviewError_lastUserId_User_id_fk" FOREIGN KEY ("lastUserId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "PreviewError_repo_fingerprint" ON "PreviewError" USING btree ("repoName","fingerprint");