CREATE TABLE IF NOT EXISTS "Repo" (
	"name" text PRIMARY KEY NOT NULL,
	"userId" uuid NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "Document" ALTER COLUMN "text" SET DEFAULT 'code';--> statement-breakpoint
ALTER TABLE "Chat" ADD COLUMN "repoName" text;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "Repo" ADD CONSTRAINT "Repo_userId_User_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "Chat" ADD CONSTRAINT "Chat_repoName_Repo_name_fk" FOREIGN KEY ("repoName") REFERENCES "public"."Repo"("name") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
