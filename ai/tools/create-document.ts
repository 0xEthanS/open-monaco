import { streamObject, tool, type UIMessageStreamWriter } from "ai";
import type { Session } from "@/lib/auth/local-user";
import { z } from "zod";

import { saveDocument } from "@/lib/db/queries";
import { codePrompt } from "@/ai/prompts";
import { getArtifactModel } from "@/ai/providers";
import type { ChatMessage } from "@/lib/types";
import { generateUUID } from "@/lib/utils";






type CreateDocumentProps = {
	session: Session;
	writer: UIMessageStreamWriter<ChatMessage>;
};






export const createDocument = (
	{ 
		session, 
		writer 
	}: CreateDocumentProps
) =>
	tool({




		description:
			"Create a document for a writing or content creation activities. This tool will call other functions that will generate the contents of the document based on the title and kind.",




		inputSchema: z.object({
			title: z.string(),
		}),




		execute: async ({ title }) => {
			const id = generateUUID();

			writer.write({ type: "data-kind", data: "code", transient: true });
			writer.write({ type: "data-id", data: id, transient: true });
			writer.write({ type: "data-title", data: title, transient: true });
			writer.write({ type: "data-clear", data: null, transient: true });

			let draftContent = "";

			const { fullStream } = streamObject({
				model: getArtifactModel(),
				system: codePrompt,
				prompt: title,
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
					id,
					title,
					content: draftContent,
					kind: "code",
					userId: session.user.id,
				});
			}

			writer.write({ 
				type: "data-finish", 
				data: null, transient: true 
			});

			return {
				id,
				title,
				kind: "code",
				content: "A document was created and is now visible to the user.",
			};
		},




	});







