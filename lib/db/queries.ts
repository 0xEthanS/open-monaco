import "server-only";

import {
	and, 
	asc, 
	count, 
	desc, 
	eq, 
	gt, 
	gte, 
	inArray, 
	lt, 
	max, 
	sql, 
	type SQL, 
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { VisibilityType } from "@/components/visibility-selector";
import { ChatSDKError } from "@/lib/errors";
import { generateUUID } from "@/lib/utils";
import {
	agentRun,
	type Chat,
	chat,
	type DBMessage,
	doctorScan,
	document,
	message,
	previewError,
	repo,
	sandboxEvent,
	siteCheckpoint,
	type Suggestion,
	stream,
	suggestion,
	type User,
	user,
	vote,
} from "@/lib/db/schema";
import { generateHashedPassword } from "@/lib/db/utils";
import type { RunStep } from "@/services/dev-environment/run-steps";
import { type AccountType, STARTING_CREDITS_BY_ACCOUNT_TYPE } from "@/lib/credits";






// Optionally, if not using email/pass login, you can
// use the Drizzle adapter for Auth.js / NextAuth
// https://authjs.dev/reference/adapter/drizzle






// biome-ignore lint: Forbidden non-null assertion.
const client = postgres(process.env.POSTGRES_URL!);
const db = drizzle(client);

export async function getUser(email: string): Promise<User[]> {
	try {
		return await db.select().from(user).where(eq(user.email, email));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get user by email"
		);
	}
}

// accountType: "regular" unless the admin's new-user form says otherwise
// (public sign-up always makes a regular account). The starting balance is
// the type's own, set here: the column's default is the regular one.
export async function createUser(email: string, password: string, accountType: AccountType = "regular") {
	const hashedPassword = generateHashedPassword(password);

	try {
		return await db.insert(user).values({
			email,
			password: hashedPassword,
			accountType,
			creditBalance: STARTING_CREDITS_BY_ACCOUNT_TYPE[accountType],
		});
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to create user");
	}
}

export async function createGuestUser() {
	const email = `guest-${Date.now()}`;
	const password = generateHashedPassword(generateUUID());

	try {
		return await db.insert(user).values({ email, password }).returning({
			id: user.id,
			email: user.email,
		});
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to create guest user"
		);
	}
}

export async function saveChat({
	id,
	userId,
	title,
	repoName,
}: {
	id: string;
	userId: string;
	title: string;
	repoName: string | null;
}) {
	try {
		return await db.insert(chat).values({
			id,
			createdAt: new Date(),
			userId,
			title,
			visibility: "private",
			repoName,
		});
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to save chat");
	}
}

export async function deleteChatById({ id }: { id: string }) {
	try {
		await db.delete(vote).where(eq(vote.chatId, id));
		await db.delete(message).where(eq(message.chatId, id));
		await db.delete(stream).where(eq(stream.chatId, id));

		const [chatsDeleted] = await db
			.delete(chat)
			.where(eq(chat.id, id))
			.returning();
		return chatsDeleted;
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to delete chat by id"
		);
	}
}

export async function deleteAllChatsByUserId({ userId }: { userId: string }) {
	try {
		const userChats = await db
			.select({ id: chat.id })
			.from(chat)
			.where(eq(chat.userId, userId));

		if (userChats.length === 0) {
			return { deletedCount: 0 };
		}

		const chatIds = userChats.map((c) => c.id);

		await db.delete(vote).where(inArray(vote.chatId, chatIds));
		await db.delete(message).where(inArray(message.chatId, chatIds));
		await db.delete(stream).where(inArray(stream.chatId, chatIds));

		const deletedChats = await db
			.delete(chat)
			.where(eq(chat.userId, userId))
			.returning();

		return { deletedCount: deletedChats.length };
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to delete all chats by user id"
		);
	}
}








export async function getChatsByUserId({
	id,
	limit,
	startingAfter,
	endingBefore,
}: {
	id: string;
	limit: number;
	startingAfter: string | null;
	endingBefore: string | null;
}) {
	try {
		const extendedLimit = limit + 1;

		const query = (whereCondition?: SQL<any>) =>
			db
				.select()
				.from(chat)
				.where(
					whereCondition
						? and(whereCondition, eq(chat.userId, id))
						: eq(chat.userId, id)
				)
				.orderBy(desc(chat.createdAt))
				.limit(extendedLimit);

		let filteredChats: Chat[] = [];

		if (startingAfter) {
			const [selectedChat] = await db
				.select()
				.from(chat)
				.where(eq(chat.id, startingAfter))
				.limit(1);

			if (!selectedChat) {
				throw new ChatSDKError(
					"not_found:database",
					`Chat with id ${startingAfter} not found`
				);
			}

			filteredChats = await query(gt(chat.createdAt, selectedChat.createdAt));
		} else if (endingBefore) {
			const [selectedChat] = await db
				.select()
				.from(chat)
				.where(eq(chat.id, endingBefore))
				.limit(1);

			if (!selectedChat) {
				throw new ChatSDKError(
					"not_found:database",
					`Chat with id ${endingBefore} not found`
				);
			}

			filteredChats = await query(lt(chat.createdAt, selectedChat.createdAt));
		} else {
			filteredChats = await query();
		}

		const hasMore = filteredChats.length > limit;

		return {
			chats: hasMore ? filteredChats.slice(0, limit) : filteredChats,
			hasMore,
		};
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get chats by user id"
		);
	}
}








export async function getChatById({ id }: { id: string }) {
	try {
		const [selectedChat] = await db.select().from(chat).where(eq(chat.id, id));
		if (!selectedChat) {
			return null;
		}

		return selectedChat;
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to get chat by id");
	}
}






export async function saveMessages({ messages }: { messages: DBMessage[] }) {
	try {
		return await db.insert(message).values(messages);
	} catch (_error) {
		//console.error("saveMessages DB error:", _error);
		//console.error("saveMessages payload:", JSON.stringify(messages, null, 2));
		throw new ChatSDKError("bad_request:database", "Failed to save messages");
	}
}

export async function updateMessage({
	id,
	parts,
}: {
	id: string;
	parts: DBMessage["parts"];
}) {
	try {
		return await db.update(message).set({ parts }).where(eq(message.id, id));
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to update message");
	}
}

export async function getMessagesByChatId({ id }: { id: string }) {
	try {
		return await db
			.select()
			.from(message)
			.where(eq(message.chatId, id))
			.orderBy(asc(message.createdAt));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get messages by chat id"
		);
	}
}

export async function voteMessage({
	chatId,
	messageId,
	type,
}: {
	chatId: string;
	messageId: string;
	type: "up" | "down";
}) {
	try {
		const [existingVote] = await db
			.select()
			.from(vote)
			.where(and(eq(vote.messageId, messageId)));

		if (existingVote) {
			return await db
				.update(vote)
				.set({ isUpvoted: type === "up" })
				.where(and(eq(vote.messageId, messageId), eq(vote.chatId, chatId)));
		}
		return await db.insert(vote).values({
			chatId,
			messageId,
			isUpvoted: type === "up",
		});
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to vote message");
	}
}

export async function getVotesByChatId({ id }: { id: string }) {
	try {
		return await db.select().from(vote).where(eq(vote.chatId, id));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get votes by chat id"
		);
	}
}

export async function saveDocument({
	id,
	title,
	kind,
	content,
	userId,
}: {
	id: string;
	title: string;
	kind: "code";
	content: string;
	userId: string;
}) {
	try {
		return await db
			.insert(document)
			.values({
				id,
				title,
				kind,
				content,
				userId,
				createdAt: new Date(),
			})
			.returning();
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to save document");
	}
}

export async function getDocumentsById({ id }: { id: string }) {
	try {
		const documents = await db
			.select()
			.from(document)
			.where(eq(document.id, id))
			.orderBy(asc(document.createdAt));

		return documents;
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get documents by id"
		);
	}
}

export async function getDocumentById({ id }: { id: string }) {
	try {
		const [selectedDocument] = await db
			.select()
			.from(document)
			.where(eq(document.id, id))
			.orderBy(desc(document.createdAt));

		return selectedDocument;
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get document by id"
		);
	}
}

export async function deleteDocumentsByIdAfterTimestamp({
	id,
	timestamp,
}: {
	id: string;
	timestamp: Date;
}) {
	try {
		await db
			.delete(suggestion)
			.where(
				and(
					eq(suggestion.documentId, id),
					gt(suggestion.documentCreatedAt, timestamp)
				)
			);

		return await db
			.delete(document)
			.where(and(eq(document.id, id), gt(document.createdAt, timestamp)))
			.returning();
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to delete documents by id after timestamp"
		);
	}
}

export async function saveSuggestions({
	suggestions,
}: {
	suggestions: Suggestion[];
}) {
	try {
		return await db.insert(suggestion).values(suggestions);
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to save suggestions"
		);
	}
}

export async function getSuggestionsByDocumentId({
	documentId,
}: {
	documentId: string;
}) {
	try {
		return await db
			.select()
			.from(suggestion)
			.where(eq(suggestion.documentId, documentId));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get suggestions by document id"
		);
	}
}

export async function getMessageById({ id }: { id: string }) {
	try {
		return await db.select().from(message).where(eq(message.id, id));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get message by id"
		);
	}
}

export async function deleteMessagesByChatIdAfterTimestamp({
	chatId,
	timestamp,
}: {
	chatId: string;
	timestamp: Date;
}) {
	try {
		const messagesToDelete = await db
			.select({ id: message.id })
			.from(message)
			.where(
				and(eq(message.chatId, chatId), gte(message.createdAt, timestamp))
			);

		const messageIds = messagesToDelete.map(
			(currentMessage) => currentMessage.id
		);

		if (messageIds.length > 0) {
			await db
				.delete(vote)
				.where(
					and(eq(vote.chatId, chatId), inArray(vote.messageId, messageIds))
				);

			return await db
				.delete(message)
				.where(
					and(eq(message.chatId, chatId), inArray(message.id, messageIds))
				);
		}
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to delete messages by chat id after timestamp"
		);
	}
}

export async function updateChatVisibilityById({
	chatId,
	visibility,
}: {
	chatId: string;
	visibility: "private" | "public";
}) {
	try {
		return await db.update(chat).set({ visibility }).where(eq(chat.id, chatId));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to update chat visibility by id"
		);
	}
}

export async function updateChatTitleById({
	chatId,
	title,
}: {
	chatId: string;
	title: string;
}) {
	try {
		return await db.update(chat).set({ title }).where(eq(chat.id, chatId));
	} catch (error) {
		console.warn("Failed to update title for chat", chatId, error);
		return;
	}
}

export async function getMessageCountByUserId({
	id,
	differenceInHours,
}: {
	id: string;
	differenceInHours: number;
}) {
	try {
		const twentyFourHoursAgo = new Date(
			Date.now() - differenceInHours * 60 * 60 * 1000
		);

		const [stats] = await db
			.select({ count: count(message.id) })
			.from(message)
			.innerJoin(chat, eq(message.chatId, chat.id))
			.where(
				and(
					eq(chat.userId, id),
					gte(message.createdAt, twentyFourHoursAgo),
					eq(message.role, "user")
				)
			)
			.execute();

		return stats?.count ?? 0;
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get message count by user id"
		);
	}
}

export async function createStreamId({
	streamId,
	chatId,
}: {
	streamId: string;
	chatId: string;
}) {
	try {
		await db
			.insert(stream)
			.values({ id: streamId, chatId, createdAt: new Date() });
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to create stream id"
		);
	}
}

export async function getStreamIdsByChatId({ chatId }: { chatId: string }) {
	try {
		const streamIds = await db
			.select({ id: stream.id })
			.from(stream)
			.where(eq(stream.chatId, chatId))
			.orderBy(asc(stream.createdAt))
			.execute();

		return streamIds.map(({ id }) => id);
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get stream ids by chat id"
		);
	}
}






// Admin overview: every site with its owner plus usage stats.
// Usage (chats / messages) is a proxy for paid-API consumption per site.
export async function getAdminSiteOverview() {
	try {
		const sites = await db
			.select({
				name: repo.name,
				createdAt: repo.createdAt,
				ownerId: user.id,
				ownerEmail: user.email,
			})
			.from(repo)
			.innerJoin(user, eq(repo.userId, user.id))
			.orderBy(desc(repo.createdAt));

		const chatCounts = await db
			.select({ repoName: chat.repoName, chatCount: count(chat.id) })
			.from(chat)
			.groupBy(chat.repoName);

		// Messages join through chat, so group the message count + last activity
		// by the chat's repoName in one pass.
		const messageStats = await db
			.select({
				repoName: chat.repoName,
				messageCount: count(message.id),
				lastActivity: max(message.createdAt),
			})
			.from(message)
			.innerJoin(chat, eq(message.chatId, chat.id))
			.groupBy(chat.repoName);

		const chatMap = new Map(chatCounts.map((c) => [c.repoName, c.chatCount]));
		const msgMap = new Map(messageStats.map((m) => [m.repoName, m]));

		return sites.map((s) => ({
			...s,
			chatCount: chatMap.get(s.name) ?? 0,
			messageCount: msgMap.get(s.name)?.messageCount ?? 0,
			lastActivity: msgMap.get(s.name)?.lastActivity ?? null,
		}));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get admin site overview"
		);
	}
}

export async function getUserCount() {
	try {
		const [row] = await db.select({ count: count(user.id) }).from(user);
		return row?.count ?? 0;
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to count users");
	}
}



















////////////////////////////////////////////////////////////////////
////////////////////////////////////////////////////////////////////
////////////////////////////////// New Query
////////////////////////////////////////////////////////////////////


// Returns true only if the given user owns the given repo (website).
// This is the server-side authorization gate: the repoName arriving from a
// URL is untrusted, so every repo-scoped read/write must pass through here.
export async function userOwnsRepo({
	userId,
	repoName,
}: {
	userId: string;
	repoName: string;
}): Promise<boolean> {
	try {
		const [row] = await db
			.select({ name: repo.name })
			.from(repo)
			.where(and(eq(repo.userId, userId), eq(repo.name, repoName)))
			.limit(1);

		return Boolean(row);
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to verify repo ownership"
		);
	}
}


// Lists every repo (website) owned by a user, newest first. Drives the
// dashboard grid — the list of sites is now owned data from our DB, not the
// full GitHub org listing.
export async function getReposByUserId({ userId }: { userId: string }) {
	try {
		return await db
			.select()
			.from(repo)
			.where(eq(repo.userId, userId))
			.orderBy(desc(repo.createdAt));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get repos by user id"
		);
	}
}


// Records ownership of a newly created site. Called from the create-site
// server action AFTER the GitHub repo + Vercel project are successfully
// created, so the DB only ever reflects sites that actually exist.
export async function createRepo({
	name,
	userId,
}: {
	name: string;
	userId: string;
}) {
	try {
		return await db.insert(repo).values({ name, userId }).returning();
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to create repo");
	}
}


// Admin-only: take a site away from its owner. Removes the ownership row and
// every chat about the site (a chat points at the row, so the row cannot go
// while one remains), with those chats' messages, votes and streams. Agent
// runs, health scans and preview errors keep the site's name as plain text and
// are left as history. GitHub and Vercel are not touched.
export async function unlinkRepo({ name }: { name: string }) {
	try {
		const siteChats = await db
			.select({ id: chat.id })
			.from(chat)
			.where(eq(chat.repoName, name));

		const chatIds = siteChats.map((c) => c.id);

		if (chatIds.length > 0) {
			await db.delete(vote).where(inArray(vote.chatId, chatIds));
			await db.delete(message).where(inArray(message.chatId, chatIds));
			await db.delete(stream).where(inArray(stream.chatId, chatIds));
			await db.delete(chat).where(inArray(chat.id, chatIds));
		}

		const removed = await db.delete(repo).where(eq(repo.name, name)).returning();

		return { unlinked: removed.length > 0, deletedChats: chatIds.length };
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to unlink repo");
	}
}


// Admin-only listing: every site in the system plus the email of the user who
// owns each one. Drives the admin dashboard ("see all websites and the users
// they're associated with"). Regular users never call this.
export async function getAllReposWithOwners() {
	try {
		return await db
			.select({
				name: repo.name,
				createdAt: repo.createdAt,
				ownerId: user.id,
				ownerEmail: user.email,
			})
			.from(repo)
			.innerJoin(user, eq(repo.userId, user.id))
			.orderBy(desc(repo.createdAt));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get all repos with owners"
		);
	}
}


// Repo-scoped clone of getChatsByUserId. The only difference is the base
// WHERE condition, which adds eq(chat.repoName, repoName). The original
// getChatsByUserId is left untouched so the global sidebar keeps working.
// Note the defense in depth: this filters by BOTH userId and repoName, so a
// user can never receive another user's chats even if ownership weren't checked.
// The one exception is allUsers, which the route sets only for an admin: it
// returns every user's chats on the site, so the admin can read the
// conversation a user had when debugging their site.
export async function getChatsByUserIdAndRepo({
	id,
	repoName,
	limit,
	startingAfter,
	endingBefore,
	allUsers = false,
}: {
	id: string;
	repoName: string;
	limit: number;
	startingAfter: string | null;
	endingBefore: string | null;
	allUsers?: boolean;
}) {
	try {
		const extendedLimit = limit + 1;

		const base = allUsers
			? eq(chat.repoName, repoName)
			: and(eq(chat.userId, id), eq(chat.repoName, repoName));

		const query = (whereCondition?: SQL<any>) =>
			db
				.select()
				.from(chat)
				.where(whereCondition ? and(base, whereCondition) : base)
				.orderBy(desc(chat.createdAt))
				.limit(extendedLimit);

		let filteredChats: Chat[] = [];

		if (startingAfter) {
			const [selectedChat] = await db
				.select()
				.from(chat)
				.where(eq(chat.id, startingAfter))
				.limit(1);

			if (!selectedChat) {
				throw new ChatSDKError(
					"not_found:database",
					`Chat with id ${startingAfter} not found`
				);
			}

			filteredChats = await query(gt(chat.createdAt, selectedChat.createdAt));
		} else if (endingBefore) {
			const [selectedChat] = await db
				.select()
				.from(chat)
				.where(eq(chat.id, endingBefore))
				.limit(1);

			if (!selectedChat) {
				throw new ChatSDKError(
					"not_found:database",
					`Chat with id ${endingBefore} not found`
				);
			}

			filteredChats = await query(lt(chat.createdAt, selectedChat.createdAt));
		} else {
			filteredChats = await query();
		}

		const hasMore = filteredChats.length > limit;

		return {
			chats: hasMore ? filteredChats.slice(0, limit) : filteredChats,
			hasMore,
		};
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get chats by user id and repo"
		);
	}
}


// Repo-scoped delete-all. The original deleteAllChatsByUserId wipes EVERY chat
// the user owns across all websites; on a per-website panel that's a footgun,
// so this variant only deletes chats belonging to one repo.
export async function deleteAllChatsByUserIdAndRepo({
	userId,
	repoName,
}: {
	userId: string;
	repoName: string;
}) {
	try {
		const userChats = await db
			.select({ id: chat.id })
			.from(chat)
			.where(and(eq(chat.userId, userId), eq(chat.repoName, repoName)));

		if (userChats.length === 0) {
			return { deletedCount: 0 };
		}

		const chatIds = userChats.map((c) => c.id);

		await db.delete(vote).where(inArray(vote.chatId, chatIds));
		await db.delete(message).where(inArray(message.chatId, chatIds));
		await db.delete(stream).where(inArray(stream.chatId, chatIds));

		const deletedChats = await db
			.delete(chat)
			.where(inArray(chat.id, chatIds))
			.returning();

		return { deletedCount: deletedChats.length };
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to delete all chats by user id and repo"
		);
	}
}


export async function deleteMessagesByChatIdAfterTimestampReturningIds({
	chatId,
	timestamp,
}: {
	chatId: string;
	timestamp: Date;
}) {
	try {
		const messagesToDelete = await db
			.select({ id: message.id })
			.from(message)
			.where(
				and(eq(message.chatId, chatId), gte(message.createdAt, timestamp))
			);

		const messageIds = messagesToDelete.map(
			(currentMessage) => currentMessage.id
		);

		if (messageIds.length > 0) {
			await db
				.delete(vote)
				.where(
					and(eq(vote.chatId, chatId), inArray(vote.messageId, messageIds))
				);

			await db
				.delete(message)
				.where(
					and(eq(message.chatId, chatId), inArray(message.id, messageIds))
				);
		}

		return messageIds;
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to delete messages by chat id after timestamp returning ids"
		);
	}
}


////////////////////////////////////////////////////////////////////
////////////////////////////////////////////////////////////////////








// ADD THIS TO lib/db/queries.ts
//
// Requires these to already be imported at the top of the file (they are, given
// getAdminSiteOverview already uses `max`, and the rest are original imports):
//   from "drizzle-orm":   and? no — needs: asc, count, eq, max
//   from schema:          chat, message, repo, user
//
// Powers Section 1 of the admin panel: one row per registered user, with the
// site / chat / message counts and last-activity derived from their chats.
// Note the User table has no createdAt column, so "joined date" isn't available
// without a migration — see the note in the chat if you want that.

export async function getAllUsersWithStats() {
	try {
		const users = await db
			.select({
				id: user.id,
				email: user.email,
				accountType: user.accountType,
				creditBalance: user.creditBalance,
				usageCostUsd: user.usageCostUsd,
			})
			.from(user)
			.orderBy(asc(user.email));

		// Sites owned, per user.
		const siteCounts = await db
			.select({ userId: repo.userId, siteCount: count(repo.name) })
			.from(repo)
			.groupBy(repo.userId);

		// Chats started, per user.
		const chatCounts = await db
			.select({ userId: chat.userId, chatCount: count(chat.id) })
			.from(chat)
			.groupBy(chat.userId);

		// Messages + last activity, per user — messages join through chat, so we
		// group the message-side aggregates by the chat's owner.
		const messageStats = await db
			.select({
				userId: chat.userId,
				messageCount: count(message.id),
				lastActivity: max(message.createdAt),
			})
			.from(message)
			.innerJoin(chat, eq(message.chatId, chat.id))
			.groupBy(chat.userId);

		const siteMap = new Map(siteCounts.map((s) => [s.userId, s.siteCount]));
		const chatMap = new Map(chatCounts.map((c) => [c.userId, c.chatCount]));
		const msgMap = new Map(messageStats.map((m) => [m.userId, m]));

		return users.map((u) => ({
			id: u.id,
			email: u.email,
			// Credits left (1 credit = $0.01) and what their harness runs have
			// really cost in agent usage, in US dollars.
			accountType: u.accountType,
			creditBalance: u.creditBalance,
			usageCostUsd: u.usageCostUsd,
			siteCount: siteMap.get(u.id) ?? 0,
			chatCount: chatMap.get(u.id) ?? 0,
			messageCount: msgMap.get(u.id)?.messageCount ?? 0,
			lastActivity: msgMap.get(u.id)?.lastActivity ?? null,
		}));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get all users with stats"
		);
	}
}





// ADD THIS TO lib/db/queries.ts
//
// Uses `eq` (from "drizzle-orm") and the `repo` table — both already imported,
// since getAdminSiteOverview uses them.
//
// Lets the admin action check whether a repo is already owned before it links a
// new owner or spins up a Vercel project. Returns the row, or null if unlinked.

export async function getRepoByName(name: string) {
	try {
		const [row] = await db
			.select()
			.from(repo)
			.where(eq(repo.name, name))
			.limit(1);

		return row ?? null;
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get repo by name"
		);
	}
}





////////////////////////////////// Credits
////////////////////////////////////////////////////////////////////


// The user's credit balance (1 credit = $0.01), shown in the chat header.
export async function getCreditBalanceByUserId({ userId }: { userId: string }) {
	try {
		const [row] = await db
			.select({ creditBalance: user.creditBalance })
			.from(user)
			.where(eq(user.id, userId))
			.limit(1);

		return row?.creditBalance ?? 0;
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get credit balance"
		);
	}
}


// Charges one harness run: takes the flat fee off the user's balance and adds
// what the run actually cost to their usage total (admin tracking). Both are
// relative updates in one statement, so concurrent runs can't lose a charge.
// Nothing is blocked here: the harness tool refuses to start a run at zero
// credits, and a run that starts with less than the fee takes the balance
// below zero.
export async function chargeHarnessRun({
	userId,
	credits,
	usageCostUsd,
}: {
	userId: string;
	credits: number;
	usageCostUsd: number;
}) {
	try {
		const [row] = await db
			.update(user)
			.set({
				creditBalance: sql`${user.creditBalance} - ${credits}`,
				usageCostUsd: sql`${user.usageCostUsd} + ${usageCostUsd}`,
			})
			.where(eq(user.id, userId))
			.returning({
				creditBalance: user.creditBalance,
				usageCostUsd: user.usageCostUsd,
			});

		return row ?? null;
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to charge harness run"
		);
	}
}






////////////////////////////////// Preview errors
////////////////////////////////////////////////////////////////////


// Records errors the previewed site raised in a viewer's browser. The same
// error on the same site is one row: it bumps the count and the last-seen
// time. The fingerprint is computed by the caller (the route).
export async function recordPreviewErrors({
	repoName,
	userId,
	errors,
}: {
	repoName: string;
	userId: string;
	errors: { fingerprint: string; kind: string; path: string; message: string }[];
}) {
	if (errors.length === 0) {
		return;
	}

	try {
		await db
			.insert(previewError)
			.values(errors.map((entry) => ({ ...entry, repoName, lastUserId: userId })))
			.onConflictDoUpdate({
				target: [previewError.repoName, previewError.fingerprint],
				set: {
					count: sql`${previewError.count} + 1`,
					lastSeenAt: sql`now()`,
					lastUserId: userId,
				},
			});
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to record preview errors"
		);
	}
}


// Records something that went wrong in or around a site's sandbox (see
// services/dev-environment/sandbox-events.ts). The same event on the same
// site is one row: it bumps the count and the last-seen time and keeps the
// newest detail. The fingerprint is computed by the caller.
export async function recordSandboxEvent({
	repoName,
	fingerprint,
	kind,
	source,
	message,
}: {
	repoName: string;
	fingerprint: string;
	kind: string;
	source: string;
	message: string;
}) {
	try {
		await db
			.insert(sandboxEvent)
			.values({ repoName, fingerprint, kind, source: source.slice(0, 120), message })
			.onConflictDoUpdate({
				target: [sandboxEvent.repoName, sandboxEvent.fingerprint],
				set: {
					count: sql`${sandboxEvent.count} + 1`,
					lastSeenAt: sql`now()`,
					message,
				},
			});
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to record sandbox event");
	}
}


// Events not seen for this many days are removed.
export async function pruneSandboxEvents(days: number) {
	try {
		await db.delete(sandboxEvent).where(lt(sandboxEvent.lastSeenAt, new Date(Date.now() - days * 24 * 60 * 60 * 1000)));
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to prune sandbox events");
	}
}


// Admin-only listing: the most recently seen sandbox events across every site.
export async function getSandboxEvents({ limit = 300 }: { limit?: number } = {}) {
	try {
		return await db
			.select()
			.from(sandboxEvent)
			.orderBy(desc(sandboxEvent.lastSeenAt))
			.limit(limit);
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to get sandbox events");
	}
}


// Admin-only listing: the most recently seen preview errors across every
// site, with the email of whoever last hit each one.
export async function getPreviewErrors({ limit = 200 }: { limit?: number } = {}) {
	try {
		return await db
			.select({
				id: previewError.id,
				repoName: previewError.repoName,
				kind: previewError.kind,
				path: previewError.path,
				message: previewError.message,
				count: previewError.count,
				firstSeenAt: previewError.firstSeenAt,
				lastSeenAt: previewError.lastSeenAt,
				lastUserEmail: user.email,
			})
			.from(previewError)
			.leftJoin(user, eq(previewError.lastUserId, user.id))
			.orderBy(desc(previewError.lastSeenAt))
			.limit(limit);
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get preview errors"
		);
	}
}






////////////////////////////////// React Doctor scans
////////////////////////////////////////////////////////////////////


// Saves one React Doctor scan of a site. Scans are never updated: each run
// adds a row, so a site's history is kept.
export async function saveDoctorScan({
	repoName,
	scan,
}: {
	repoName: string;
	scan: {
		version: string;
		sourceRevision: string | null;
		complete: boolean;
		skipped: string | null;
		scannedFileCount: number;
		analyzedFileCount: number;
		errorCount: number;
		warningCount: number;
		findings: unknown[];
	};
}) {
	try {
		return await db.insert(doctorScan).values({ repoName, ...scan }).returning();
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to save doctor scan");
	}
}


// Admin-only listing: the most recent scan of each site.
export async function getLatestDoctorScans() {
	try {
		return await db
			.selectDistinctOn([doctorScan.repoName])
			.from(doctorScan)
			.orderBy(doctorScan.repoName, desc(doctorScan.createdAt));
	} catch (_error) {
		throw new ChatSDKError(
			"bad_request:database",
			"Failed to get doctor scans"
		);
	}
}






////////////////////////////////// Agent runs
////////////////////////////////////////////////////////////////////


// Opens a run record and returns its id. "busy" attempts never ran, so they
// are written already closed.
export async function createAgentRun({
	repoName,
	chatId,
	userId,
	outcome,
	detail,
}: {
	repoName: string;
	chatId: string;
	userId?: string;
	outcome: "running" | "busy";
	detail?: string;
}) {
	try {
		const [row] = await db
			.insert(agentRun)
			.values({
				repoName,
				chatId,
				userId: userId ?? null,
				outcome,
				detail: detail ?? null,
				endedAt: outcome === "busy" ? new Date() : null,
			})
			.returning({ id: agentRun.id });

		return row?.id ?? null;
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to create agent run");
	}
}


// Closes a run record with how it ended.
export async function finishAgentRun({
	id,
	outcome,
	detail,
	costUsd,
	changedFiles,
	slowestStep,
}: {
	id: string;
	outcome: "done" | "timeout" | "cancelled" | "failed" | "reverted";
	detail?: string;
	costUsd?: number;
	changedFiles?: string[];
	// The run's longest tool call (services/dev-environment/run-steps.ts).
	slowestStep?: RunStep | null;
}) {
	const closed = {
		outcome,
		detail: detail ?? null,
		costUsd: costUsd ?? null,
		changedFiles: changedFiles ?? null,
		endedAt: new Date(),
	};
	try {
		await db
			.update(agentRun)
			.set({ ...closed, slowestStep: slowestStep ?? null })
			.where(eq(agentRun.id, id));
	} catch (_error) {
		// A database from before the slowestStep column (a laptop pointed at
		// production ahead of the deploy that adds it): the run is still
		// closed, without it.
		try {
			await db.update(agentRun).set(closed).where(eq(agentRun.id, id));
		} catch (_second) {
			throw new ChatSDKError("bad_request:database", "Failed to finish agent run");
		}
	}
}


// Closes every run of a site that is still marked as running. Called when
// something else has taken the site's lock (so those runs cannot be alive)
// and when the user stops a run.
export async function abandonOpenAgentRuns({
	repoName,
	outcome,
	detail,
}: {
	repoName: string;
	outcome: "abandoned" | "cancelled";
	detail: string;
}) {
	try {
		await db
			.update(agentRun)
			.set({ outcome, detail, endedAt: new Date() })
			.where(and(eq(agentRun.repoName, repoName), eq(agentRun.outcome, "running")));
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to close agent runs");
	}
}


// Admin-only listing: the most recent agent runs across every site, with
// the email of whoever asked for each.
export async function getAgentRuns({ limit = 200 }: { limit?: number } = {}) {
	const columns = {
		id: agentRun.id,
		repoName: agentRun.repoName,
		chatId: agentRun.chatId,
		outcome: agentRun.outcome,
		detail: agentRun.detail,
		costUsd: agentRun.costUsd,
		startedAt: agentRun.startedAt,
		endedAt: agentRun.endedAt,
		userEmail: user.email,
	};
	try {
		return await db
			.select({ ...columns, slowestStep: agentRun.slowestStep })
			.from(agentRun)
			.leftJoin(user, eq(agentRun.userId, user.id))
			.orderBy(desc(agentRun.startedAt))
			.limit(limit);
	} catch (_error) {
		// A database from before the slowestStep column, as in finishAgentRun.
		// (Two queries written out, not one shared helper: a helper generic
		// over the extra columns lost the types of the fixed ones, which
		// failed the production build on 2026-12-03.)
		try {
			const runs = await db
				.select(columns)
				.from(agentRun)
				.leftJoin(user, eq(agentRun.userId, user.id))
				.orderBy(desc(agentRun.startedAt))
				.limit(limit);
			return runs.map((run) => ({ ...run, slowestStep: null as unknown }));
		} catch (_second) {
			throw new ChatSDKError("bad_request:database", "Failed to get agent runs");
		}
	}
}


// What an account's agent runs have really cost over the last 24 hours, in
// USD. Read before each run to enforce DAILY_AGENT_SPEND_LIMIT_USD.
export async function getAgentSpendLastDay({ userId }: { userId: string }) {
	try {
		const [row] = await db
			.select({ total: sql<number>`coalesce(sum(${agentRun.costUsd}), 0)::float8` })
			.from(agentRun)
			.where(and(
				eq(agentRun.userId, userId),
				gte(agentRun.startedAt, sql`now() - interval '24 hours'`)
			));

		return Number(row?.total ?? 0);
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to get agent spend");
	}
}





// ---- The recorded copy of a site's unpublished work (SiteCheckpoint) ----
// See "The recorded copy" in services/dev-environment/index.ts. None of
// these is allowed to fail the action around it: the callers catch.

// The row for a site, or null when no copy has ever been recorded.
export async function getSiteCheckpoint(repoName: string) {
	try {
		const [row] = await db
			.select()
			.from(siteCheckpoint)
			.where(eq(siteCheckpoint.repoName, repoName))
			.limit(1);

		return row ?? null;
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to get the site's recorded copy");
	}
}


// Record a new copy, replacing the one before it.
export async function saveSiteCheckpoint({ repoName, imageId }: { repoName: string; imageId: string }) {
	try {
		await db
			.insert(siteCheckpoint)
			.values({ repoName, imageId, expectFresh: false })
			.onConflictDoUpdate({
				target: siteCheckpoint.repoName,
				set: { imageId, expectFresh: false, savedAt: sql`now()` },
			});
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to save the site's recorded copy");
	}
}


// A Rebuild threw the site's files away on purpose: forget the copy, and
// remember that the next start from nothing is expected.
export async function clearSiteCheckpoint(repoName: string) {
	try {
		await db
			.insert(siteCheckpoint)
			.values({ repoName, imageId: null, expectFresh: true })
			.onConflictDoUpdate({
				target: siteCheckpoint.repoName,
				set: { imageId: null, expectFresh: true, savedAt: sql`now()` },
			});
	} catch (_error) {
		throw new ChatSDKError("bad_request:database", "Failed to clear the site's recorded copy");
	}
}
