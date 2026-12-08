CREATE TABLE IF NOT EXISTS "SiteCheckpoint" (
	"repoName" text PRIMARY KEY NOT NULL,
	"imageId" text,
	"expectFresh" boolean DEFAULT false NOT NULL,
	"savedAt" timestamp DEFAULT now() NOT NULL
);
