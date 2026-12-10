import { streamObject, tool, type UIMessageStreamWriter } from "ai";
import type { Session } from "@/lib/auth/local-user";
import { z } from "zod";

import { getDocumentById, saveDocument } from "@/lib/db/queries";
import { updateDocumentPrompt } from "@/ai/prompts";
import { getArtifactModel } from "@/ai/providers";
import type { ChatMessage } from "@/lib/types";






type UpdateDocumentProps = {
	session: Session;
	writer: UIMessageStreamWriter<ChatMessage>;
};






export const updateDocument = ({ session, writer }: UpdateDocumentProps) =>
	tool({




		description: "Update a document with the given description.",




		inputSchema: z.object({
			id: z.string().describe("The ID of the document to update"),
			description: z
				.string()
				.describe("The description of changes that need to be made"),
		}),




		execute: async ({ id, description }) => {
			const document = await getDocumentById({ id });

			if (!document) {
				return { error: "Document not found" };
			}

			writer.write({ type: "data-clear", data: null, transient: true });

			let draftContent = "";

			const { fullStream } = streamObject({
				model: getArtifactModel(),
				system: updateDocumentPrompt(document.content, "code"),
				prompt: description,
				schema: z.object({ code: z.string() }),
			});

			for await (const delta of fullStream) {
				if (delta.type === "object" && delta.object.code) {
					writer.write({
						type: "data-codeDelta",
						data: delta.object.code,
						transient: true,
					});
					draftContent = delta.object.code;
				}
			}

			if (session?.user?.id) {
				await saveDocument({
					id: document.id,
					title: document.title,
					content: draftContent,
					kind: "code",
					userId: session.user.id,
				});
			}

			writer.write({ type: "data-finish", data: null, transient: true });

			return {
				id,
				title: document.title,
				kind: document.kind,
				content: "The document has been updated successfully.",
			};
		},




	});







