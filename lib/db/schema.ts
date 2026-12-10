import type { InferSelectModel } from "drizzle-orm";
import {
	boolean,
	doublePrecision,
	foreignKey,
	integer,
	json,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
// Relative, not "@/": drizzle-kit loads this file without the path alias.


const ACCOUNT_TYPES = ["regular", "preview"] as const;
// The creditBalance column's default. Nothing reads or spends it any more.
// It is also the column default in lib/db/schema.ts, so changing it needs
// `pnpm db:generate`.
const STARTING_CREDIT_BALANCE = 20_000;




export const user = pgTable("User", {
	id: uuid("id").primaryKey().notNull().defaultRandom(),
	email: varchar("email", { length: 64 }).notNull(),
	password: varchar("password", { length: 64 }),
	// "regular" or "preview". Preview accounts start with fewer credits (see
	// lib/credits.ts). Admin is separate: it comes from ADMIN_EMAIL.
	accountType: varchar("accountType", { enum: ACCOUNT_TYPES })
		.notNull()
		.default("regular"),
	// What the user has left to spend, in credits (1 credit = $0.01). Each
	// harness run deducts a flat fee (see lib/credits.ts). The default is the
	// balance a new account starts with.
	creditBalance: integer("creditBalance").notNull().default(STARTING_CREDIT_BALANCE),
	// Admin-only: the running total of what this user's harness runs actually
	// cost us in agent (Anthropic) usage, in US dollars. Never shown to users.
	usageCostUsd: doublePrecision("usageCostUsd").notNull().default(0),
});




export type User = InferSelectModel<typeof user>;




export const chat = pgTable("Chat", {
	id: uuid("id").primaryKey().notNull().defaultRandom(),
	createdAt: timestamp("createdAt").notNull(),
	title: text("title").notNull(),
	userId: uuid("userId")
		.notNull()
		.references(() => user.id),
	visibility: varchar("visibility", { enum: ["public", "private"] })
		.notNull()
		.default("private"),
	// The GitHub repo (website) this chat belongs to. Nullable so any chats
	// created before this migration survive as "unassigned" (repoName = null).
	repoName: text("repoName").references(() => repo.name),
});




export type Chat = InferSelectModel<typeof chat>;




// Ownership map: which user owns which GitHub repo (website).
// GitHub is the source of truth for repo *contents*, but it has no idea which
// app user is allowed to touch a repo — that authorization lives here.
// `name` is the GitHub repo name and is the primary key, which also enforces
// the current "one owner per repo" rule. If a repo ever needs multiple owners,
// this becomes a join table instead.
export const repo = pgTable("Repo", {
	name: text("name").primaryKey().notNull(),
	userId: uuid("userId")
		.notNull()
		.references(() => user.id),
	createdAt: timestamp("createdAt").notNull().defaultNow(),
});




export type Repo = InferSelectModel<typeof repo>;




// The second copy of a site's unpublished work: the image id of the last
// filesystem snapshot the dev environment took of the site's sandbox itself
// (services/dev-environment, "The recorded copy"). The first copy is the one
// the sandbox service saves when a sandbox ends; this row is what an open
// falls back on when that one is not there.
// `imageId` is null after a Rebuild, which throws both copies away on
// purpose: `expectFresh` then says the next start from nothing is expected,
// so it is not reported as lost work.
// `repoName` has no foreign key: a site an admin opens need not be linked.
export const siteCheckpoint = pgTable("SiteCheckpoint", {
	repoName: text("repoName").primaryKey().notNull(),
	imageId: text("imageId"),
	expectFresh: boolean("expectFresh").notNull().default(false),
	savedAt: timestamp("savedAt").notNull().defaultNow(),
});




export type SiteCheckpoint = InferSelectModel<typeof siteCheckpoint>;




// An error the previewed site raised in someone's browser (reported by the
// bridge inside the preview, see /api/devenv/errors). One row per distinct
// error per site: seeing it again bumps `count` and `lastSeenAt` instead of
// adding a row. `fingerprint` is a hash of kind + path + message.
// `repoName` has no foreign key so the history survives a site being unlinked.
export const previewError = pgTable(
	"PreviewError",
	{
		id: uuid("id").primaryKey().notNull().defaultRandom(),
		repoName: text("repoName").notNull(),
		fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
		// "error", "unhandledrejection" or "console.error".
		kind: varchar("kind", { length: 40 }).notNull(),
		// The page inside the site, e.g. "/" or "/contact".
		path: text("path").notNull(),
		message: text("message").notNull(),
		count: integer("count").notNull().default(1),
		// Who was looking at the preview the last time it happened.
		lastUserId: uuid("lastUserId").references(() => user.id),
		firstSeenAt: timestamp("firstSeenAt").notNull().defaultNow(),
		lastSeenAt: timestamp("lastSeenAt").notNull().defaultNow(),
	},
	(table) => ({
		repoFingerprint: uniqueIndex("PreviewError_repo_fingerprint").on(
			table.repoName,
			table.fingerprint
		),
	})
);




export type PreviewError = InferSelectModel<typeof previewError>;




// Something that went wrong in or around a site's sandbox, which the
// harness noticed and carried on from (services/dev-environment/
// sandbox-events.ts). Like PreviewError, one row per distinct event per
// site: seeing it again bumps `count` and `lastSeenAt`. `fingerprint` is a
// hash of kind + source + the message with its ids and numbers levelled out.
// `repoName` has no foreign key so the history survives a site being unlinked.
export const sandboxEvent = pgTable(
	"SandboxEvent",
	{
		id: uuid("id").primaryKey().notNull().defaultRandom(),
		repoName: text("repoName").notNull(),
		fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
		// "setup", "copy", "agent", "publish" or "harness".
		kind: varchar("kind", { length: 40 }).notNull(),
		// What happened, in the harness's words: "Copy not recorded".
		source: varchar("source", { length: 120 }).notNull(),
		// The detail, as it was the last time.
		message: text("message").notNull(),
		count: integer("count").notNull().default(1),
		firstSeenAt: timestamp("firstSeenAt").notNull().defaultNow(),
		lastSeenAt: timestamp("lastSeenAt").notNull().defaultNow(),
	},
	(table) => ({
		repoFingerprint: uniqueIndex("SandboxEvent_repo_fingerprint").on(
			table.repoName,
			table.fingerprint
		),
	})
);




export type SandboxEventRow = InferSelectModel<typeof sandboxEvent>;




// One React Doctor scan of a site's working copy (see runDoctorScan). Every
// scan is kept, so a site's findings can be compared over time; the admin
// dashboard shows the latest one per site. `findings` is the list of
// DoctorFinding objects from services/dev-environment/types.ts.
export const doctorScan = pgTable("DoctorScan", {
	id: uuid("id").primaryKey().notNull().defaultRandom(),
	repoName: text("repoName").notNull(),
	createdAt: timestamp("createdAt").notNull().defaultNow(),
	version: varchar("version", { length: 32 }).notNull(),
	sourceRevision: varchar("sourceRevision", { length: 64 }),
	// false when React Doctor skipped part of the scan; `skipped` says why.
	complete: boolean("complete").notNull(),
	skipped: text("skipped"),
	scannedFileCount: integer("scannedFileCount").notNull(),
	analyzedFileCount: integer("analyzedFileCount").notNull(),
	errorCount: integer("errorCount").notNull(),
	warningCount: integer("warningCount").notNull(),
	findings: json("findings").notNull(),
});




export type DoctorScan = InferSelectModel<typeof doctorScan>;




// One attempt to run the coding agent on a site (see runAgent). A row is
// written when the run starts and closed when it ends, so a row that stays
// "running" is a run whose request died. Attempts refused because the site
// was busy are recorded too, with who held the lock.
//   outcome: running | done | busy | timeout | cancelled | failed | abandoned
// `chatId` is text, not a foreign key: fix runs use ids like "doctor-<time>".
export const agentRun = pgTable("AgentRun", {
	id: uuid("id").primaryKey().notNull().defaultRandom(),
	repoName: text("repoName").notNull(),
	chatId: text("chatId").notNull(),
	userId: uuid("userId").references(() => user.id),
	outcome: varchar("outcome", { length: 20 }).notNull(),
	// Why it ended that way: the error, the lock holder, "Stopped by the user".
	detail: text("detail"),
	costUsd: doublePrecision("costUsd"),
	changedFiles: json("changedFiles"),
	// The run's longest tool call: { tool, seconds, what, steps, toolSeconds }
	// (services/dev-environment/run-steps.ts). Says where a slow run's time
	// went. Null for a run that called no tool, and for runs from before.
	slowestStep: json("slowestStep"),
	startedAt: timestamp("startedAt").notNull().defaultNow(),
	endedAt: timestamp("endedAt"),
});




export type AgentRun = InferSelectModel<typeof agentRun>;




// DEPRECATED: The following schema is deprecated and will be removed in the future.
// Read the migration guide at https://chat-sdk.dev/docs/migration-guides/message-parts
export const messageDeprecated = pgTable("Message", {
	id: uuid("id").primaryKey().notNull().defaultRandom(),
	chatId: uuid("chatId")
		.notNull()
		.references(() => chat.id),
	role: varchar("role").notNull(),
	content: json("content").notNull(),
	createdAt: timestamp("createdAt").notNull(),
});




export type MessageDeprecated = InferSelectModel<typeof messageDeprecated>;




export const message = pgTable("Message_v2", {
	id: uuid("id").primaryKey().notNull().defaultRandom(),
	chatId: uuid("chatId")
		.notNull()
		.references(() => chat.id),
	role: varchar("role").notNull(),
	parts: json("parts").notNull(),
	attachments: json("attachments").notNull(),
	createdAt: timestamp("createdAt").notNull(),
});




export type DBMessage = InferSelectModel<typeof message>;




// DEPRECATED: The following schema is deprecated and will be removed in the future.
// Read the migration guide at https://chat-sdk.dev/docs/migration-guides/message-parts
export const voteDeprecated = pgTable(
	"Vote",
	{
		chatId: uuid("chatId")
			.notNull()
			.references(() => chat.id),
		messageId: uuid("messageId")
			.notNull()
			.references(() => messageDeprecated.id),
		isUpvoted: boolean("isUpvoted").notNull(),
	},
	(table) => {
		return {
			pk: primaryKey({ columns: [table.chatId, table.messageId] }),
		};
	}
);




export type VoteDeprecated = InferSelectModel<typeof voteDeprecated>;




export const vote = pgTable(
	"Vote_v2",
	{
		chatId: uuid("chatId")
			.notNull()
			.references(() => chat.id),
		messageId: uuid("messageId")
			.notNull()
			.references(() => message.id),
		isUpvoted: boolean("isUpvoted").notNull(),
	},
	(table) => {
		return {
			pk: primaryKey({ columns: [table.chatId, table.messageId] }),
		};
	}
);




export type Vote = InferSelectModel<typeof vote>;




export const document = pgTable(
	"Document",
	{
		id: uuid("id").notNull().defaultRandom(),
		createdAt: timestamp("createdAt").notNull(),
		title: text("title").notNull(),
		content: text("content"),
		kind: varchar("text", { enum: ["code"] })
			.notNull()
			.default("code"),
		userId: uuid("userId")
			.notNull()
			.references(() => user.id),
	},
	(table) => {
		return {
			pk: primaryKey({ columns: [table.id, table.createdAt] }),
		};
	}
);




export type Document = InferSelectModel<typeof document>;




export const suggestion = pgTable(
	"Suggestion",
	{
		id: uuid("id").notNull().defaultRandom(),
		documentId: uuid("documentId").notNull(),
		documentCreatedAt: timestamp("documentCreatedAt").notNull(),
		originalText: text("originalText").notNull(),
		suggestedText: text("suggestedText").notNull(),
		description: text("description"),
		isResolved: boolean("isResolved").notNull().default(false),
		userId: uuid("userId")
			.notNull()
			.references(() => user.id),
		createdAt: timestamp("createdAt").notNull(),
	},
	(table) => ({
		pk: primaryKey({ columns: [table.id] }),
		documentRef: foreignKey({
			columns: [table.documentId, table.documentCreatedAt],
			foreignColumns: [document.id, document.createdAt],
		}),
	})
);




export type Suggestion = InferSelectModel<typeof suggestion>;




export const stream = pgTable(
	"Stream",
	{
		id: uuid("id").notNull().defaultRandom(),
		chatId: uuid("chatId").notNull(),
		createdAt: timestamp("createdAt").notNull(),
	},
	(table) => ({
		pk: primaryKey({ columns: [table.id] }),
		chatRef: foreignKey({
			columns: [table.chatId],
			foreignColumns: [chat.id],
		}),
	})
);




export type Stream = InferSelectModel<typeof stream>;