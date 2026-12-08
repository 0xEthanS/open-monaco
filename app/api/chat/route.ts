import { lookup } from "node:dns/promises";
import { geolocation } from "@vercel/functions";
import {
	convertToModelMessages,
	createUIMessageStream,
	createUIMessageStreamResponse,
	generateId,
	stepCountIs,
	streamText,
} from "ai";
import { after } from "next/server";
import { createResumableStreamContext } from "resumable-stream";
import { auth, type UserType } from "@/lib/auth/auth";
import { entitlementsByUserType } from "@/ai/entitlements";
import { type RequestHints, systemPrompt } from "@/ai/prompts";
import { getLanguageModel } from "@/ai/providers";


import { createDocument } from "@/ai/tools/create-document";
//import { getWeather } from "@/lib/ai/tools/get-weather";
import { requestSuggestions } from "@/ai/tools/request-suggestions";
import { updateDocument } from "@/ai/tools/update-document";
import { harnessInterface } from "@/ai/tools/harness-interface";


import { isProductionEnvironment } from "@/lib/constants";
import {
	createStreamId,
	deleteChatById,
	getChatById,
	getMessageCountByUserId,
	getMessagesByChatId,
	saveChat,
	saveMessages,
	updateChatTitleById,
	updateMessage,
	userOwnsRepo,
} from "@/lib/db/queries";
import type { DBMessage } from "@/lib/db/schema";
import { ChatSDKError } from "@/lib/errors";
import { isAdmin } from "@/lib/auth/admin";
import type { ChatMessage } from "@/lib/types";
import { convertToUIMessages, generateUUID } from "@/lib/utils";
import { generateTitleFromUserMessage } from "@/lib/chat/actions";
import { type PostRequestBody, postRequestBodySchema } from "@/app/api/chat/schema";






//export const maxDuration = 60;
// A harness run (agent edit inside the dev environment) regularly takes
// longer than 60s. Needs Fluid compute on Pro for values above 300.
export const maxDuration = 300;






// What the user is shown when the response stream fails (chat.tsx toasts
// it). The provider's own wording is never passed on: it can name our
// billing or keys. A problem with our account at the model provider (out of
// credit, bad key) is not something the user can fix, so it says the
// assistant is down, and the log flags it for us.
function userFacingStreamError(error: unknown) {
	const text = error instanceof Error ? error.message : String(error);
	if (/credit balance is too low|billing|invalid x-api-key|authentication_error|permission_error/i.test(text)) {
		console.log("---------- Chat Model Unavailable (provider account): ", text.slice(0, 300));
		return "The assistant is unavailable right now. Please try again later.";
	}
	return "Something went wrong and the assistant could not answer. Please try again.";
}






function getStreamContext() {
	try {
		return createResumableStreamContext({ waitUntil: after });
	} catch (_) {
		return null;
	}
}


// Resumable streams need Redis (REDIS_URL). When that host is gone (a
// deleted Upstash database still named in the environment), every request
// opened new connections to it and each one failed outside any try/catch:
// the log filled with "unhandledRejection: getaddrinfo ENOTFOUND". So check
// that the host resolves before using it, and remember the answer for a
// while. An unreachable Redis just means streams are not resumable, which
// nothing depends on (GET /api/chat/[id]/stream always answers 204).
const REDIS_CHECK_TTL_MS = 5 * 60 * 1000;
let redisCheck: { at: number; ok: boolean } | null = null;

async function redisIsReachable() {
	if (!process.env.REDIS_URL) {
		return false;
	}
	if (redisCheck && Date.now() - redisCheck.at < REDIS_CHECK_TTL_MS) {
		return redisCheck.ok;
	}
	let ok = false;
	try {
		await lookup(new URL(process.env.REDIS_URL).hostname);
		ok = true;
	} catch (error) {
		console.log("---------- Resumable Streams Off (REDIS_URL host does not resolve): ", (error as { code?: string })?.code ?? error);
	}
	redisCheck = { at: Date.now(), ok };
	return ok;
}






export { getStreamContext };






// ============================================
// Images attached for the website
// ============================================
// Each "file" part of a message becomes a line of text for the chat model.
// The message itself (what is saved and shown) keeps its file parts.
function withAttachedImagesAsText(messages: ChatMessage[]): ChatMessage[] {
	return messages.map((message) => {
		if (message.role !== "user" || !message.parts.some((part) => part.type === "file")) {
			return message;
		}
		return {
			...message,
			parts: message.parts.map((part) => {
				if (part.type !== "file") {
					return part;
				}
				const address = String((part as { name?: string }).name ?? "");
				return {
					type: "text" as const,
					text: address.startsWith("/")
						? `[The user attached an image for their website. It is already saved in the site at ${address}. Putting it on a page is a change to the website: use the website editing tool, and say what should be done with the image.]`
						: "[The user attached an image.]",
				};
			}),
		} as ChatMessage;
	});
}






export async function POST(request: Request) {


	let requestBody: PostRequestBody;


	try {
		const json = await request.json();
		requestBody = postRequestBodySchema.parse(json);
	} catch (_) {
		return new ChatSDKError("bad_request:api").toResponse();
	}

 






	try {




		const { 
			id, 
			message, 
			messages, 
			// selectedChatModel, 
			// selectedVisibilityType, 
			selectedCodeSnippet, 
			selectedSourceLocation, 
			repoName
		} = requestBody;


		// console.log("---------- ID: ", id);
		// console.log("---------- Messsage: ", message);
		// console.log("---------- Messages: ", messages);
		// console.log("---------- Selected Chat Model: ", selectedChatModel);
		// console.log("---------- Seleted Visibility Type: ", selectedVisibilityType);
		console.log("---------- Selected Code Snippet: ", selectedCodeSnippet);
		console.log("---------- Selected Soure Location: ", selectedSourceLocation);


		const selectedChatModel = "claude-sonnet-4-6";







		const session = await auth();
		if (!session?.user) {
			return new ChatSDKError("unauthorized:chat").toResponse();
		}
		const userType: UserType = session.user.type;
		const messageCount = await getMessageCountByUserId({
			id: session.user.id,
			differenceInHours: 24,
		});
		if (messageCount > entitlementsByUserType[userType].maxMessagesPerDay) {
			return new ChatSDKError("rate_limit:chat").toResponse();
		}

		const isToolApprovalFlow = Boolean(messages);




		const chat = await getChatById({ id });




		let messagesFromDb: DBMessage[] = [];

		let titlePromise: Promise<string> | null = null;




		if (chat) {
			if (chat.userId !== session.user.id) {
				return new ChatSDKError("forbidden:chat").toResponse();
			}
			if (!isToolApprovalFlow) {
				messagesFromDb = await getMessagesByChatId({ id });
			}
		} else if (message?.role === "user") {
			// New chat. Every chat now belongs to a website, so a repo is required,
			// and the user must own it — this blocks a forged request body from
			// creating a chat against someone else's repo (the URL/body is untrusted).
			if (!repoName) {
				return new ChatSDKError(
					"bad_request:api",
					"A repoName is required to start a chat."
				).toResponse();
			}

			const owns = await userOwnsRepo({
				userId: session.user.id,
				repoName,
			});

			if (!owns && !isAdmin(session)) {
				return new ChatSDKError("forbidden:chat").toResponse();
			}

			await saveChat({
				id,
				userId: session.user.id,
				title: "New chat",
				repoName,
				//visibility: selectedVisibilityType,
			});
			titlePromise = generateTitleFromUserMessage({ message });
		}




		const uiMessages = isToolApprovalFlow
			? (messages as ChatMessage[])
			: [...convertToUIMessages(messagesFromDb), message as ChatMessage];




		const { 
			longitude, 
			latitude, 
			city, 
			country 
		} = geolocation(request);




		const requestHints: RequestHints = {
			longitude,
			latitude,
			city,
			country,
		};




		if (message?.role === "user") {
			await saveMessages({
				messages: [
					{
						chatId: id,
						id: message.id,
						role: "user",
						parts: message.parts,
						attachments: [],
						createdAt: new Date(),
					},
				],
			});
		}




		const isReasoningModel = selectedChatModel.includes("reasoning") || selectedChatModel.includes("thinking");


		// An image the user attached is for their website, and is already in
		// the site by now (see filePartSchema). The chat model is not sent the
		// picture: its address may not be reachable from outside (the site's
		// preview sleeps), and a file that cannot be fetched fails the whole
		// reply. It gets a line saying the image is there, and where.
		const modelMessages = await convertToModelMessages(withAttachedImagesAsText(uiMessages));




		const stream = createUIMessageStream({




			originalMessages: uiMessages,




			execute: async ({ writer }) => {

				
				const result = streamText({

					model: getLanguageModel(selectedChatModel),





					////////////////////////////////////////////////////////////////////////////
					////////////////////////////////////////////////////////////////////////////
					////////////////////////////////////////////////////////////////////////////
					////////////////////////////////////////////////////////////////////////////
					//////////////////////////////////////
					//////////////////////////////////////
					///////////////////
					system: systemPrompt({ 
						selectedChatModel, 
						requestHints,
						selectedCodeSnippet,
					}),
					///////////////////
					//////////////////////////////////////
					//////////////////////////////////////
					////////////////////////////////////////////////////////////////////////////
					////////////////////////////////////////////////////////////////////////////
					////////////////////////////////////////////////////////////////////////////
					////////////////////////////////////////////////////////////////////////////





					messages: modelMessages,

					stopWhen: stepCountIs(5),


					experimental_activeTools: isReasoningModel ? []: [
						//"getWeather",
						//"createDocument",
						//"updateDocument",

						"requestSuggestions",

						"harnessInterface",

					],


					providerOptions: isReasoningModel ? {
						anthropic: {
							thinking: { 
								type: "enabled", 
								budgetTokens: 10_000 
							},
						},
					}: undefined,




					tools: {

						//getWeather,
						//createDocument: createDocument({ session, writer }),
						//updateDocument: updateDocument({ session, writer }),

						requestSuggestions: requestSuggestions({ 
							session, 
							writer 
						}),

						harnessInterface: harnessInterface({
							writer,
							userId: session.user.id,
							unlimitedCredits: isAdmin(session),
							chatId: id,
							repoName,
							message, 
							selectedChatModel, 
							selectedCodeSnippet, 
							selectedSourceLocation, 
						}),

					},




					experimental_telemetry: {
						isEnabled: isProductionEnvironment,
						functionId: "stream-text",
					},

				});


				result.consumeStream();

				if (titlePromise) {
					titlePromise.then(async (title) => {
						writer.write({ type: "data-chat-title", data: title });
						updateChatTitleById({ chatId: id, title });
					});
				}

				writer.merge(
					result.toUIMessageStream({ 
						// Without this the provider's own error text is sent to the
						// user as-is ("Your credit balance is too low...").
						onError: userFacingStreamError,
						sendReasoning: true,
						sendStart: false,
						messageMetadata: () => ({
							createdAt: new Date().toISOString(),
						}),
					})
				);


			},




			generateId: generateUUID,




			onFinish: async ({ messages: finishedMessages }) => {
				if (isToolApprovalFlow) {
					for (const finishedMsg of finishedMessages) {
						const existingMsg = uiMessages.find((m) => m.id === finishedMsg.id);
						if (existingMsg) {
							await updateMessage({
								id: finishedMsg.id,
								parts: finishedMsg.parts,
							});
						} else {
							await saveMessages({
								messages: [
									{
										id: finishedMsg.id,
										role: finishedMsg.role,
										parts: finishedMsg.parts,
										createdAt: new Date(),
										attachments: [],
										chatId: id,
									},
								],
							});
						}
					}
				} else if (finishedMessages.length > 0) {
					const existingIds = new Set(uiMessages.map((m) => m.id));
					const newMessages = finishedMessages.filter((m) => !existingIds.has(m.id));

					if (newMessages.length > 0) {
						await saveMessages({
							messages: newMessages.map((currentMessage) => ({
								id: currentMessage.id,
								role: currentMessage.role,
								parts: currentMessage.parts,
								createdAt: new Date(),
								attachments: [],
								chatId: id,
							})),
						});
					}
				}
			},




			onError: (error) => {
				console.error("UIMessageStream error:", error);
				return userFacingStreamError(error);
			},




		});




		return createUIMessageStreamResponse({


			stream,


			async consumeSseStream({ stream: sseStream }) {
				if (!(await redisIsReachable())) {
					return;
				}
				try {
					const streamContext = getStreamContext();
					if (streamContext) {
						const streamId = generateId();
						await createStreamId({ streamId, chatId: id });
						await streamContext.createNewResumableStream(
							streamId,
							() => sseStream
						);
					}
				} catch (_) {
					// ignore redis errors
				}
			},


		});




	} catch (error) {
		const vercelId = request.headers.get("x-vercel-id");

		if (error instanceof ChatSDKError) {
			return error.toResponse();
		}

		if (
			error instanceof Error &&
			error.message?.includes(
				"AI Gateway requires a valid credit card on file to service requests"
			)
		) {
			return new ChatSDKError("bad_request:activate_gateway").toResponse();
		}

		console.error("Unhandled error in chat API:", error, { vercelId });
		return new ChatSDKError("offline:chat").toResponse();
	}








}








export async function DELETE(request: Request) {


	const { searchParams } = new URL(request.url);


	const id = searchParams.get("id");


	if (!id) {
		return new ChatSDKError("bad_request:api").toResponse();
	}


	const session = await auth();


	if (!session?.user) {
		return new ChatSDKError("unauthorized:chat").toResponse();
	}


	const chat = await getChatById({ id });


	if (chat?.userId !== session.user.id) {
		return new ChatSDKError("forbidden:chat").toResponse();
	}


	const deletedChat = await deleteChatById({ id });


	return Response.json(deletedChat, { status: 200 });


}







