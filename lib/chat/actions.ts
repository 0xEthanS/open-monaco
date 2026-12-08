"use server";

import { generateText, type UIMessage } from "ai";
import { cookies } from "next/headers";
import { auth } from "@/lib/auth/auth";
import type { VisibilityType } from "@/components/visibility-selector";
import { titlePrompt } from "@/ai/prompts";
import { getTitleModel } from "@/ai/providers";
import {
	deleteDocumentsByIdAfterTimestamp,
	deleteMessagesByChatIdAfterTimestamp,
	deleteMessagesByChatIdAfterTimestampReturningIds,
	getDocumentsById,
	getMessageById,
	getMessagesByChatId,
	saveDocument,
	updateChatVisibilityById,
} from "@/lib/db/queries";
import { getTextFromMessage } from "@/lib/utils";


export async function saveChatModelAsCookie(model: string) {
	const cookieStore = await cookies();
	cookieStore.set("chat-model", model);
}


export async function generateTitleFromUserMessage({
	message,
}: {
	message: UIMessage;
}) {
	const { text } = await generateText({
		model: getTitleModel(),
		system: titlePrompt,
		prompt: getTextFromMessage(message),
	});
	return text
		.replace(/^[#*"\s]+/, "")
		.replace(/["]+$/, "")
		.trim();
}


export async function deleteTrailingMessages({ id }: { id: string }) {
	const [message] = await getMessageById({ id });

	await deleteMessagesByChatIdAfterTimestamp({
		chatId: message.chatId,
		timestamp: message.createdAt,
	});
}


export async function deleteTrailingMessagesAndDocuments({ id }: { id: string }) {
	const [targetMessage] = await getMessageById({ id });

	// Get all messages that are about to be deleted (from this timestamp onward)
	const allMessages = await getMessagesByChatId({ id: targetMessage.chatId });

	const messagesToDelete = allMessages.filter(
		(m) =>
			new Date(m.createdAt).getTime() >=
			new Date(targetMessage.createdAt).getTime()
	);

	// Parse parts of the doomed messages to find document IDs.
	// The DB may store tool calls as "tool-invocation" with toolName
	// and result, while the client renders them as "tool-createDocument"
	// with output. We check for both formats.
	const documentIds = new Set<string>();
	for (const msg of messagesToDelete) {
		const parts = msg.parts as any[];
		if (!parts) continue;
		for (const part of parts) {
			// Client-side format
			if (
				(part.type === "tool-createDocument" || 
				 part.type === "tool-updateDocument") &&
				part.output?.id
			) {
				documentIds.add(part.output.id);
			}
			// DB storage format (AI SDK tool-invocation)
			if (
				part.type === "tool-invocation" &&
				(part.toolName === "createDocument" || 
				 part.toolName === "updateDocument") &&
				part.result?.id
			) {
				documentIds.add(part.result.id);
			}
		}
	}

	// Delete document versions created after the edited message's timestamp
	for (const docId of documentIds) {
		await deleteDocumentsByIdAfterTimestamp({
			id: docId,
			timestamp: targetMessage.createdAt,
		});
	}

	// Delete the messages
	await deleteMessagesByChatIdAfterTimestamp({
		chatId: targetMessage.chatId,
		timestamp: targetMessage.createdAt,
	});
}


export async function updateChatVisibility({
	chatId,
	visibility,
}: {
	chatId: string;
	visibility: VisibilityType;
}) {
	await updateChatVisibilityById({ chatId, visibility });
}


export async function manageDocumentVersion({
	mode,
	documentId,
	chatId,
	title,
	content,
	documentTimestamp,
}: {
	mode: "edit" | "restore";
	documentId: string;
	chatId: string;
	title?: string;
	content?: string;
	documentTimestamp?: string;
}) {
	const session = await auth();

	if (!session?.user?.id) {
		throw new Error("Unauthorized");
	}

	const documents = await getDocumentsById({ id: documentId });

	if (documents.length > 0) {
		const [doc] = documents;
		if (doc.userId !== session.user.id) {
			throw new Error("Forbidden");
		}
	}

	if (mode === "edit") {
		const savedDocument = await saveDocument({
			id: documentId,
			title: title!,
			content: content!,
			kind: "code",
			userId: session.user.id,
		});

		return {
			mode: "edit" as const,
			savedDocument,
		};
	}

	if (mode === "restore") {
		const restoredTimestamp = new Date(documentTimestamp!);

		// Delete documents after the restored version's timestamp
		await deleteDocumentsByIdAfterTimestamp({
			id: documentId,
			timestamp: restoredTimestamp,
		});

		// Find the assistant message that created the restored version,
		// then delete every message after it. This catches the user
		// message that prompted the next version, which sits between
		// the restored doc's timestamp and the next doc's timestamp.
		//
		// Timeline: doc_v2 saved → assistant msg saved → user msg → doc_v3 saved
		// We keep the assistant msg, delete the user msg and everything after.
		const allMessages = await getMessagesByChatId({ id: chatId });

		const messagesAfterRestore = allMessages.filter(
			(m) =>
				new Date(m.createdAt).getTime() >=
				restoredTimestamp.getTime()
		);

		// The first message after the restored doc timestamp is the
		// assistant message that created/updated it — skip it.
		// The second message is where deletion starts.
		let deletedMessageIds: string[] = [];
		if (messagesAfterRestore.length > 1) {
			const firstMessageToDelete = messagesAfterRestore[1];
			deletedMessageIds =
				await deleteMessagesByChatIdAfterTimestampReturningIds({
					chatId,
					timestamp: new Date(firstMessageToDelete.createdAt),
				});
		}

		const remainingDocuments = await getDocumentsById({ id: documentId });

		return {
			mode: "restore" as const,
			remainingDocuments,
			deletedMessageIds,
		};
	}

	throw new Error("Invalid mode");
}