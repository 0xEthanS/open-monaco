import { readFileSync } from "node:fs";
import type { Session } from "@/lib/auth/local-user";
import type { ChatMessage } from "@/lib/types";
import type { 
	UIMessageStreamWriter, 
	UIMessage 
} from 'ai'
import { tool } from 'ai'
import { z } from "zod";
import description from "./harness-interface.md"


import { runAgent } from "@/services/dev-environment";
import { buildHarnessPrompt, type HarnessSourceLocation } from "@/ai/tools/harness-prompt";






const dataPartSchema = z.object({
	"harness-interface": z.object({
		status: z.enum(["loading", "done", "error"]),
		// Legacy (e2b) path: the branch the run pushed. Always "" in the dev
		// environment, which has no per-run branches. Kept so older saved
		// messages still parse.
		branchValue: z.string(),
		// Dev environment: files with unpublished changes after the run.
		changedFiles: z.array(z.string()).optional(),
		// Dev environment: false when the run finished without changing any
		// file (the agent declined, or had nothing to do). The chat then
		// says "No change made" instead of "Change made".
		changed: z.boolean().optional(),
	}),
})


export type HarnessInterfaceDataTypes = z.infer<typeof dataPartSchema>;


// Said to the chat model with imageNotes, when the image rules had something
// to do or to say after a run (services/dev-environment: enforceMediaRules).
const IMAGE_NOTICE = "The site's image rules were applied after the change, and what they did or found is listed in imageNotes. Tell the user each one plainly, in your own words: what was removed or changed and why, and what they can do instead (add a picture on the Photos page or attach it in the chat, then ask for it to be used). Anything said to be unpublishable has to be fixed before Publish will work.";


type HarnessRunResult = {
	branch: string;
	summary: string;
	changedFiles?: string[];
	// Dev environment: false when the run changed no file.
	changed?: boolean;
	// Dev environment: changes under protected folders that were put back.
	revertedFiles?: string[];
	// Dev environment: what the image rules did or found after the run.
	busy?: boolean;
	// The run did not finish and the site was put back to how it was before it.
	stopped?: "timeout" | "cancelled" | "reverted";
	// For "reverted": what the change broke.
	reasons?: string[];
};


// (HarnessSourceLocation moved to ai/tools/harness-prompt.ts with the prompt.)


interface Params {
	writer: UIMessageStreamWriter<UIMessage<never, HarnessInterfaceDataTypes>>;
	// The built-in local user (lib/auth/local-user.ts), recorded on the run.
	userId: string;
	chatId: string;
	repoName: string | undefined;
	message: any; 
	selectedChatModel: string; 
	selectedCodeSnippet: string | undefined; 
	selectedSourceLocation: any;
}






export const harnessInterface = (
	{
		writer,
		userId,
		chatId,
		repoName,
		message,
		selectedChatModel,
		selectedCodeSnippet, 
		selectedSourceLocation,
	}: Params
) => {


	// One harness run per chat request. The factory is called once per
	// /api/chat request, so this closure is request-scoped. Holding the
	// promise (not a boolean) also covers parallel tool calls in one step.
	let harnessRun: Promise<HarnessRunResult> | null = null;


	return (
		tool({


			//description: "Test tool desription",
			description,


			inputSchema: z.object({}),


			execute: async ({}, { toolCallId }) => {


				if (harnessRun) {

					console.log("---------- Harness Duplicate Call Skipped ----------");

					const previous = await harnessRun.catch(() => null);

					return {
						success: Boolean(previous),
						alreadyRan: true,
						branch: previous?.branch ?? "",
						message: "The harness already ran for this request; its result is the earlier harnessInterface call. Do not call harnessInterface again — report that result to the user.",
					};

				}


				harnessRun = runHarnessOnce({ toolCallId });


				const result = await harnessRun;


				if (result.busy) {
					return {
						success: false,
						busy: true,
						message: "Another change is already running in this site's dev environment. Nothing was changed. Ask the user to wait for it to finish and try again. This result goes out of date as soon as the user sends another message. You cannot see whether a run has finished, and checking costs nothing. So when a later message asks for any change, the same one or a new one, call harnessInterface again and report what it says then.",
					};
				}


				if (result.stopped === "timeout") {
					return {
						success: false,
						timedOut: true,
						message: "The change took too long and was stopped. The site was put back to how it was before this change, so nothing was changed. Tell the user that, and suggest trying again with a smaller or more specific request. Do not call harnessInterface again for this request.",
					};
				}


				if (result.stopped === "reverted") {
					return {
						success: false,
						reverted: true,
						reasons: result.reasons ?? [],
						message: "The agent made the change, but it broke the site (see reasons), so the change was undone automatically. The site is back to how it was before, and nothing was changed. Tell the user plainly that the change could not be applied safely, and suggest describing it differently or trying a smaller change. Do not call harnessInterface again for this request.",
					};
				}


				if (result.stopped === "cancelled") {
					return {
						success: false,
						cancelled: true,
						message: "The user stopped this change before it finished. The site was put back to how it was before it, so nothing was changed. Do not call harnessInterface again for this request.",
					};
				}



				// The agent finished without changing any file: it declined (the
				// request was outside what it may edit) or there was nothing to do.
				if (result.changed === false) {
					return {
						success: true,
						changed: false,
						summary: result.summary,
						revertedFiles: result.revertedFiles ?? [],
						...({}),
						message: "The harness ran but changed nothing on the site: the agent declined or found nothing to do (its own account is in summary). Tell the user plainly that no change was made and why. Do not call harnessInterface again for this request.",
					};
				}


				return {
					success: true,
					summary: result.summary,
					changedFiles: result.changedFiles ?? [],
					revertedFiles: result.revertedFiles ?? [],
					...(result.revertedFiles?.length
						? { protectedNotice: "Some of the agent's changes were outside the part of the site that can be edited here (pages, components, styles, content and images) and were undone; they are listed in revertedFiles. Tell the user those files cannot be changed from here." }
						: {}),
					...({}),
					message: "The change was applied in the site's dev environment and the live preview already shows it. It is not published yet: the user reviews it and clicks Publish to push it to main. Do not call harnessInterface again for this request — tell the user what changed.",
				};


			}


		})
	);






	async function runHarnessOnce({ toolCallId }: { toolCallId: string }): Promise<HarnessRunResult> {


		console.log("---------- Harness Interface Ran ----------")


		console.log("---------- Repo Name: ", repoName);
		console.log("---------- Message: ", message);
		console.log("---------- Selected Chat Model: ", selectedChatModel);
		console.log("---------- Selected Code Snippet: ", selectedCodeSnippet);
		console.log("---------- Selected Source Location: ", selectedSourceLocation);




		writer.write({
			id: toolCallId, 
			type: "data-harness-interface", 
			data: {
				status: "loading",
				branchValue: ""
			}
		});




		repoName = String(repoName);
		const repo = `https://github.com/${process.env.GITHUB_ORGANIZATION || "PawPawLabs"}/${repoName}.git`;
		const base = "main";
		//const promptMessage = `${message} Here is the file where the change needs to be made: ${selectedCodeBlock} and here is the the code snippet the requested change relates to: ${selectedCodeSnippet}`;
		//const promptMessage = "Please add a line to the readme that says Hello Donald"
		const promptMessage = buildHarnessPrompt({
			message,
			selectedCodeSnippet,
			selectedSourceLocation,
		});
		console.log("---------- Harness Prompt: ", promptMessage);


		let branch = "";
		let text: string | undefined;
		let changedFiles: string[] | undefined;
		let changed: boolean | undefined;
		let revertedFiles: string[] | undefined;


		try {


			// The agent edits the dev environment's working copy in place;
			// the preview hot-reloads. Nothing is committed or pushed.
			const run = await runAgent({
				repoName,
				chatId,
				prompt: promptMessage,
				userId,
				// The undo step this change becomes, named after the request.
				history: { label: userRequestText(message) || "Change", ref: toolCallId },
			});


			if (run.status === "busy") {

				writer.write({
					id: toolCallId,
					type: "data-harness-interface",
					data: {
						status: "error",
						branchValue: "",
						changedFiles: run.changedFiles,
					}
				});

				return { branch: "", summary: "", busy: true, changedFiles: run.changedFiles };

			}


			// Timed out, stopped by the user, or undone because it broke the
			// site: the working copy is already back to how it was.
			if (run.status === "timeout" || run.status === "cancelled" || run.status === "reverted") {

				writer.write({
					id: toolCallId,
					type: "data-harness-interface",
					data: {
						status: "error",
						branchValue: "",
						changedFiles: run.changedFiles,
					}
				});

				return { branch: "", summary: "", stopped: run.status, reasons: run.reasons, changedFiles: run.changedFiles };

			}


			text = run.summary;
			changedFiles = run.changedFiles;
			changed = run.changed;
			revertedFiles = run.revertedFiles;
			console.log("---------- Harness Changed Files: ", changedFiles);




		} catch (error) {

			// Surface the failure instead of leaving the UI on "loading"
			// and letting the model guess at what went wrong.
			console.log("---------- Harness Error: ", error);

			writer.write({
				id: toolCallId,
				type: "data-harness-interface",
				data: {
					status: "error",
					branchValue: "",
				}
			});

			throw error;

		}




		writer.write({
			id: toolCallId,
			type: "data-harness-interface",
			data: {
				status: "done",
				branchValue: branch,
				changedFiles,
				changed,
			}
		});


		return {
			branch,
			// opencode's own account of what it changed, trimmed so a
			// verbose run can't flood the chat model's context.
			summary: (text ?? "").slice(0, 2000),
			changedFiles,
			changed,
			revertedFiles,
		};


	}
}






// The words the user typed. Names the change on the undo timeline.
function userRequestText(message: any) {
	return (message?.parts ?? [])
		.filter((part: any) => part?.type === "text" && typeof part.text === "string")
		.map((part: any) => part.text)
		.join(" ")
		.trim();
}


// buildHarnessPrompt and HARNESS_SCOPE (what the assistant is told with
// every request) now live in ai/tools/harness-prompt.ts, a file with no
// other dependencies, so tests/unit/harness-prompt.test.ts can load them.
