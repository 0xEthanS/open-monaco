CREATE TABLE IF NOT EXISTS "DoctorScan" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repoName" text NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"version" varchar(32) NOT NULL,
	"sourceRevision" varchar(64),
	"complete" boolean NOT NULL,
	"skipped" text,
	"scannedFileCount" integer NOT NULL,
	"analyzedFileCount" integer NOT NULL,
	"errorCount" integer NOT NULL,
	"warningCount" integer NOT NULL,
	"findings" json NOT NULL
);
