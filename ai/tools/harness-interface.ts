import { readFileSync } from "node:fs";
import type { Session } from "next-auth";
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
import { DAILY_AGENT_SPEND_LIMIT_USD, HARNESS_RUN_FEE_CREDITS } from "@/lib/credits";
import { chargeHarnessRun, getAgentSpendLastDay, getCreditBalanceByUserId } from "@/lib/db/queries";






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
	mediaNotes?: string[];
	busy?: boolean;
	// The run did not finish and the site was put back to how it was before it.
	stopped?: "timeout" | "cancelled" | "reverted";
	// For "reverted": what the change broke.
	reasons?: string[];
};


// (HarnessSourceLocation moved to ai/tools/harness-prompt.ts with the prompt.)


interface Params {
	writer: UIMessageStreamWriter<UIMessage<never, HarnessInterfaceDataTypes>>;
	// The signed-in user, who is charged for the run.
	userId: string;
	// Admin accounts: never blocked and never charged credits. What their
	// runs really cost is still recorded.
	unlimitedCredits: boolean;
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
		unlimitedCredits,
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


				// Not enough credits for one change: refuse before anything runs
				// (no sandbox, no agent, no charge). The bar is the price of a
				// change, not zero: with "balance <= 0" a balance of 5 still
				// bought a 20-credit change and went to -15. Admins have
				// unlimited usage.
				if (!unlimitedCredits) {

					const balance = await getCreditBalanceByUserId({ userId });

					if (balance < HARNESS_RUN_FEE_CREDITS) {

						console.log("---------- Harness Blocked (No Credits): ", balance);

						return {
							success: false,
							outOfCredits: true,
							message: `The user has ${Math.max(balance, 0)} credits and a change costs ${HARNESS_RUN_FEE_CREDITS}, so the harness did not run and nothing was changed. Tell the user they don't have enough credits for a change and need more before they can make changes. Do not call harnessInterface again in this turn. This result goes out of date as soon as the user sends another message. You cannot see their credits, the daily limit or whether a run has finished, and checking costs them nothing. So when a later message asks for any change, the same one or a new one, call harnessInterface again and report what it says then. Do not offer code or manual steps instead: the user cannot edit the site's code themselves.`,
						};

					}

				}


				// Daily spend limit: what this account's runs have really cost
				// over the last 24 hours. Checked before anything runs. If the
				// total can't be read, the run goes ahead: a logging problem
				// must not lock users out.
				if (!unlimitedCredits) {
					const spent = await getAgentSpendLastDay({ userId }).catch((error) => {
						console.log("---------- Harness Spend Check Error: ", error);
						return 0;
					});
					if (spent >= DAILY_AGENT_SPEND_LIMIT_USD) {
						console.log("---------- Harness Blocked (Daily Spend Limit): ", spent);
						return {
							success: false,
							dailyLimitReached: true,
							message: "This account has reached its usage limit for today, so the harness did not run and nothing was changed. Tell the user they have reached today's limit and can make more changes tomorrow. Do not call harnessInterface again in this turn. This result goes out of date as soon as the user sends another message. You cannot see their credits, the daily limit or whether a run has finished, and checking costs them nothing. So when a later message asks for any change, the same one or a new one, call harnessInterface again and report what it says then. Do not offer code or manual steps instead: the user cannot edit the site's code themselves.",
						};
					}
				}


				harnessRun = runHarnessOnce({ toolCallId });


				const result = await harnessRun;


				if (result.busy) {
					return {
						success: false,
						busy: true,
						message: "Another change is already running in this site's dev environment. Nothing was changed. Ask the user to wait for it to finish and try again. This result goes out of date as soon as the user sends another message. You cannot see their credits, the daily limit or whether a run has finished, and checking costs them nothing. So when a later message asks for any change, the same one or a new one, call harnessInterface again and report what it says then.",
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
						...(result.mediaNotes?.length ? { imageNotice: IMAGE_NOTICE, imageNotes: result.mediaNotes } : {}),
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
					...(result.mediaNotes?.length ? { imageNotice: IMAGE_NOTICE, imageNotes: result.mediaNotes } : {}),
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
		let mediaNotes: string[] | undefined;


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
			// site: the working copy is already back to how it was. Nothing is charged, but what the agent
			// spent before it stopped still goes onto the usage total.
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

				if (run.cost) {
					await chargeHarnessRun({ userId, credits: 0, usageCostUsd: run.cost })
						.catch((error) => console.log("---------- Harness Charge Error: ", error));
				}

				return { branch: "", summary: "", stopped: run.status, reasons: run.reasons, changedFiles: run.changedFiles };

			}


			text = run.summary;
			changedFiles = run.changedFiles;
			changed = run.changed;
			revertedFiles = run.revertedFiles;
			mediaNotes = run.mediaNotes;
			console.log("---------- Harness Changed Files: ", changedFiles);


			// Charge the run: a flat fee off the user's credits (nothing for
			// admins), and what it really cost onto their usage total (admin
			// tracking). The change is already applied, so a failed charge is
			// logged, not thrown.
			await chargeHarnessRun({
				userId,
				credits: unlimitedCredits ? 0 : HARNESS_RUN_FEE_CREDITS,
				usageCostUsd: run.cost ?? 0,
			})
				.then((charged) => console.log("---------- Harness Charge: ", charged))
				.catch((error) => console.log("---------- Harness Charge Error: ", error));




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
			mediaNotes,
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
