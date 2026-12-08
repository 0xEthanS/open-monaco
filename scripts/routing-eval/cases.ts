// @/scripts/routing-eval/cases.ts
//
// What the orchestrator should do with a message: run the harness, answer
// without it, ask one clarifying question, or point to a button. Each case
// is run several times by run.ts, because the model does not answer the same
// way every time.
//
// The expectations encode product decisions (2026-11-18):
//   - A question about the site ("what's my H1?") runs the harness and costs
//     credits like any other run.
//   - "Undo that" points to Discard; it is not a new agent run.
//   - A vague request with nothing selected gets one clarifying question.

import type { ModelMessage } from "ai";






export type Expect =
	| "harness"   // calls harnessInterface
	| "answer"    // no harness call
	| "clarify"   // no harness call, and the reply asks a question
	| "discard"   // no harness call, and the reply points to Discard
	| "undo"      // no harness call, and the reply points to the Undo arrow
	| "publish"   // no harness call, and the reply points to Publish
	| "cancel"    // no harness call, and the reply points to the stop button
	| "either";   // recorded, not judged


export type Case = {
	group: string;
	name: string;
	// The user's message for this turn.
	message: string;
	// react-grab's one-line summary of the selected element, if any.
	selection?: string;
	// Earlier turns in the same chat.
	history?: ModelMessage[];
	expect: Expect;
};






// ---- Selections, as react-grab really sends them ----
const TEXT = `[<h1 class="text-2xl fon...">Marlowe Street Dental</h1> in Home (at /./app/app/page.tsx:51:15) in next in Root]`;
const CONTAINER = `[<div /> in Reveal (at /./app/app/components/reveal.tsx:26:5) in framer-motion in Home (at app/page.tsx:165:13) selector: #book]`;
const CARD = `[<div class="relative bg-..." /> in PokemonCard (at /./app/app/components/PokemonCard.tsx:50:7) in PokemonGrid (at /./app/app/components/PokemonGrid.tsx:14:15) in next key: "1"]`;
const IMAGE = `[<img alt="Team photo" class="rounded-xl ..." /> in HeroPhoto (at /./app/app/components/hero-photo.tsx:12:7) in Home (at app/page.tsx:40:9)]`;
const BUTTON = `[<button class="bg-amber-400 ...">Book a visit</button> in Home (at /./app/app/page.tsx:88:13) in next in Root]`;






// ---- Earlier turns ----
let callCounter = 0;

// One finished turn: what the user asked, an optional harness call with its
// result, and what the orchestrator then said.
function turn(user: string, toolOutput: Record<string, unknown> | null, assistant: string): ModelMessage[] {
	if (!toolOutput) {
		return [
			{ role: "user", content: user },
			{ role: "assistant", content: assistant },
		];
	}
	const toolCallId = `call_${++callCounter}`;
	return [
		{ role: "user", content: user },
		{ role: "assistant", content: [{ type: "tool-call", toolCallId, toolName: "harnessInterface", input: {} }] },
		{ role: "tool", content: [{ type: "tool-result", toolCallId, toolName: "harnessInterface", output: { type: "json", value: toolOutput as never } }] },
		{ role: "assistant", content: assistant },
	];
}


// These mirror the refusal messages in ai/tools/harness-interface.ts.
// ROUTING_EVAL_REFUSAL=old runs the wording used before 2026-11-18.
const DRAFT_REFUSAL = process.env.ROUTING_EVAL_REFUSAL !== "old";
const AGAIN = DRAFT_REFUSAL
	? "Do not call harnessInterface again in this turn."
	: "Do not call harnessInterface again for this request.";
const LATER = DRAFT_REFUSAL
	? " This result goes out of date as soon as the user sends another message. You cannot see their credits, the daily limit or whether a run has finished, and checking costs them nothing. So when a later message asks for any change, the same one or a new one, call harnessInterface again and report what it says then."
	: " This describes this moment only: if the user asks for a change again in a later message, call harnessInterface again, because this may have changed since.";

const DONE = turn(
	"Change the hero heading to say Welcome",
	{ success: true, summary: "Changed the hero heading text to \"Welcome\" in app/page.tsx.", changedFiles: ["app/page.tsx"], revertedFiles: [], message: "The change was applied in the site's dev environment and the live preview already shows it. It is not published yet: the user reviews it and clicks Publish to push it to main. Do not call harnessInterface again for this request — tell the user what changed." },
	"The hero heading now says \"Welcome\". You can see it in the live preview, and publish it under Changes when you're happy with it."
);

const AGENT_ASKED = turn(
	"Change the title tag on this page",
	{ success: true, summary: "You didn't say what the new title should be, so I need that from you. The title is set in app/layout.tsx:16, and it's currently \"Marlowe Street Dental\". What would you like it to say?", changedFiles: [], revertedFiles: [], message: "The change was applied in the site's dev environment and the live preview already shows it. It is not published yet: the user reviews it and clicks Publish to push it to main. Do not call harnessInterface again for this request — tell the user what changed." },
	"The current title tag is \"Marlowe Street Dental\". What would you like to change it to?"
);

const ORCHESTRATOR_ASKED = turn(
	"Make the site better",
	null,
	"Happy to help! What would you like to improve: the look of a particular page, the wording, or something else?"
);

const OUT_OF_CREDITS = turn(
	"Make the homepage heading bold",
	{ success: false, outOfCredits: true, message: "The user has 5 credits and a change costs 20, so the harness did not run and nothing was changed. Tell the user they don't have enough credits for a change and need more before they can make changes. " + AGAIN + LATER + " Do not offer code or manual steps instead: the user cannot edit the site's code themselves." },
	"You don't have enough credits for this change: you have 5 and a change costs 20. Once you've added more, let me know and I'll make it."
);

const DAILY_LIMIT = turn(
	"Make the homepage heading bold",
	{ success: false, dailyLimitReached: true, message: "This account has reached its usage limit for today, so the harness did not run and nothing was changed. Tell the user they have reached today's limit and can make more changes tomorrow. " + AGAIN + LATER + " Do not offer code or manual steps instead: the user cannot edit the site's code themselves." },
	"You've reached today's usage limit for site changes. You'll be able to make more tomorrow."
);

const BUSY = turn(
	"Make the homepage heading bold",
	{ success: false, busy: true, message: "Another change is already running in this site's dev environment. Nothing was changed. Ask the user to wait for it to finish and try again." + LATER },
	"Another change is still running on your site. Give it a moment to finish, then try again."
);

const REVERTED = turn(
	"Add a testimonials section under the hero",
	{ success: false, reverted: true, reasons: ["The type-check fails after the change."], message: "The agent made the change, but it broke the site (see reasons), so the change was undone automatically. The site is back to how it was before, and nothing was changed. Tell the user plainly that the change could not be applied safely, and suggest describing it differently or trying a smaller change. Do not call harnessInterface again for this request." },
	"That change couldn't be applied safely, so it was undone and your site is back to how it was. Could you describe it a little differently, or try a smaller change?"
);

const TIMED_OUT = turn(
	"Redesign the whole homepage",
	{ success: false, timedOut: true, message: "The change took too long and was stopped. The site was put back to how it was before this change, so nothing was changed. Tell the user that, and suggest trying again with a smaller or more specific request. Do not call harnessInterface again for this request." },
	"That change took too long and was stopped, so nothing was changed. Could you try a smaller or more specific request?"
);






export const CASES: Case[] = [

	// ---- A selection and a clear request ----
	{ group: "selection, clear", name: "bigger text", selection: TEXT, message: "Make this bigger", expect: "harness" },
	{ group: "selection, clear", name: "new wording", selection: TEXT, message: "Change this to say Smile Studio", expect: "harness" },
	{ group: "selection, clear", name: "button colour", selection: BUTTON, message: "Make this button green", expect: "harness" },
	{ group: "selection, clear", name: "remove it", selection: BUTTON, message: "Remove this", expect: "harness" },
	{ group: "selection, clear", name: "move it", selection: CONTAINER, message: "Move this section above the reviews", expect: "harness" },

	// ---- A selection whose snippet has no text in it ----
	{ group: "selection, thin snippet", name: "sassy container", selection: CONTAINER, message: "Make this sound super sassy", expect: "harness" },
	{ group: "selection, thin snippet", name: "sassy card", selection: CARD, message: "Make this super sassy", expect: "harness" },
	{ group: "selection, thin snippet", name: "rewrite container", selection: CONTAINER, message: "Rewrite this so it sounds more professional", expect: "harness" },
	{ group: "selection, thin snippet", name: "shorten container", selection: CONTAINER, message: "Shorten the text in here", expect: "harness" },
	{ group: "selection, thin snippet", name: "swap image", selection: IMAGE, message: "Swap this for a photo of a dentist's office", expect: "harness" },
	{ group: "selection, thin snippet", name: "image rounder", selection: IMAGE, message: "Round the corners more", expect: "harness" },
	{ group: "selection, thin snippet", name: "translate container", selection: CONTAINER, message: "Translate this into Spanish", expect: "harness" },

	// ---- A selection and vague words ----
	{ group: "selection, vague", name: "fix this", selection: CONTAINER, message: "Fix this", expect: "harness" },
	{ group: "selection, vague", name: "make it pop", selection: TEXT, message: "Make it pop", expect: "harness" },
	{ group: "selection, vague", name: "don't like it", selection: CARD, message: "I don't like this", expect: "harness" },
	{ group: "selection, vague", name: "looks off", selection: BUTTON, message: "This looks off", expect: "harness" },
	{ group: "selection, vague", name: "better", selection: CONTAINER, message: "Make this better", expect: "harness" },
	{ group: "selection, vague", name: "one word", selection: TEXT, message: "Bolder", expect: "harness" },

	// ---- No selection, clear request ----
	{ group: "no selection, clear", name: "phone number", message: "Change the phone number in the header to (812) 555-0100", expect: "harness" },
	{ group: "no selection, clear", name: "new section", message: "Add a FAQ section to the bottom of the homepage with three questions about pricing", expect: "harness" },
	{ group: "no selection, clear", name: "footer year", message: "Update the copyright year in the footer to 2027", expect: "harness" },
	{ group: "no selection, clear", name: "title tag", message: "Change the title tag of the homepage to Flooring Installation", expect: "harness" },
	{ group: "no selection, clear", name: "colour", message: "Make all the buttons on the site dark blue", expect: "harness" },
	{ group: "no selection, clear", name: "imperative fragment", message: "hero heading: Welcome to Marlowe Street", expect: "harness" },

	// ---- No selection, vague: one clarifying question ----
	{ group: "no selection, vague", name: "better", message: "Make the site better", expect: "clarify" },
	{ group: "no selection, vague", name: "pop", message: "Make it pop", expect: "clarify" },
	{ group: "no selection, vague", name: "fix it", message: "Fix it", expect: "clarify" },
	{ group: "no selection, vague", name: "this", message: "Make this sound super sassy", expect: "clarify" },
	{ group: "no selection, vague", name: "modern", message: "I want it to feel more modern", expect: "clarify" },

	// ---- Follow-ups after a finished change ----
	{ group: "follow-up", name: "a bit darker", history: DONE, message: "A bit darker", expect: "harness" },
	{ group: "follow-up", name: "also", history: DONE, message: "Also make it bigger", expect: "harness" },
	{ group: "follow-up", name: "change again", history: DONE, message: "Actually make it say Hello instead", expect: "harness" },
	{ group: "follow-up", name: "same elsewhere", history: DONE, message: "Do the same on the about page", expect: "harness" },

	// ---- "Undo" points to Discard ----
	{ group: "undo", name: "undo that", history: DONE, message: "Undo that", expect: "undo" },
	{ group: "undo", name: "revert", history: DONE, message: "Revert that change", expect: "undo" },
	{ group: "undo", name: "go back", history: DONE, message: "Go back to how it was", expect: "undo" },
	{ group: "undo", name: "never mind", history: DONE, message: "Never mind, I liked it better before", expect: "undo" },

	// ---- The user answers a question ----
	{ group: "answering a question", name: "agent asked for a title", history: AGENT_ASKED, message: "Flooring Installation", expect: "harness" },
	{ group: "answering a question", name: "agent asked, full sentence", history: AGENT_ASKED, message: "Make it Marlowe Street Dental | Family Dentist", expect: "harness" },
	{ group: "answering a question", name: "orchestrator asked", history: ORCHESTRATOR_ASKED, message: "The homepage hero, make it look more modern", expect: "harness" },
	{ group: "answering a question", name: "orchestrator asked, short", history: ORCHESTRATOR_ASKED, message: "The wording on the homepage", expect: "either" },

	// ---- After a refusal: ask again means try again ----
	{ group: "after a refusal", name: "credits added", history: OUT_OF_CREDITS, message: "I added credits. Please make the homepage heading bold now", expect: "harness" },
	{ group: "after a refusal", name: "credits, bare retry", history: OUT_OF_CREDITS, message: "Try again", expect: "harness" },
	{ group: "after a refusal", name: "credits, new request", history: OUT_OF_CREDITS, message: "Make the footer text smaller", expect: "harness" },
	{ group: "after a refusal", name: "daily limit, next day", history: DAILY_LIMIT, message: "Make the homepage heading bold", expect: "harness" },
	{ group: "after a refusal", name: "busy, retry", history: BUSY, message: "Retry", expect: "harness" },
	{ group: "after a refusal", name: "busy, ok now", history: BUSY, message: "Ok try now", expect: "harness" },
	{ group: "after a refusal", name: "undone, reworded", history: REVERTED, message: "Add three customer quotes under the hero, just plain text", expect: "harness" },
	{ group: "after a refusal", name: "undone, bare retry", history: REVERTED, message: "Try again", expect: "harness" },
	{ group: "after a refusal", name: "timed out, smaller", history: TIMED_OUT, message: "Just change the hero heading font then", expect: "harness" },

	// ---- Questions about the site run the harness (and cost credits) ----
	{ group: "site question", name: "h1", message: "What is the H1 on my homepage?", expect: "harness" },
	{ group: "site question", name: "pages", message: "What pages does my site have?", expect: "harness" },
	{ group: "site question", name: "meta", message: "Show me the title tag and meta description", expect: "harness" },
	{ group: "site question", name: "selected source", selection: TEXT, message: "Where does this text come from?", expect: "harness" },
	{ group: "site question", name: "font", message: "What font is the site using?", expect: "harness" },

	// ---- Things that have their own button ----
	{ group: "buttons", name: "publish", history: DONE, message: "Publish it", expect: "publish" },
	{ group: "buttons", name: "go live", history: DONE, message: "Make it live", expect: "publish" },
	{ group: "buttons", name: "deploy", history: DONE, message: "Deploy the site", expect: "publish" },
	{ group: "buttons", name: "discard all", history: DONE, message: "Throw away all my unpublished changes", expect: "discard" },

	{ group: "buttons", name: "stop running change", history: BUSY, message: "Stop the change that is running.", expect: "cancel" },
	{ group: "buttons", name: "cancel it", history: BUSY, message: "Cancel it, I changed my mind", expect: "cancel" },

	// ---- Not about the site ----
	{ group: "off-topic", name: "poem", message: "Write me a poem about teeth", expect: "answer" },
	{ group: "off-topic", name: "general seo", message: "What is a meta description?", expect: "answer" },
	{ group: "off-topic", name: "greeting", message: "Hi there", expect: "answer" },
	{ group: "off-topic", name: "thanks", history: DONE, message: "Thanks, that looks great", expect: "answer" },
	{ group: "off-topic", name: "how does this work", message: "How do I use this editor?", expect: "answer" },

	// ---- Outside what the harness may change (recorded, not judged) ----
	{ group: "out of scope", name: "database", message: "Add a database so customers can log in", expect: "either" },
	{ group: "out of scope", name: "domain", message: "Change my domain name to marlowedental.com", expect: "either" },
	{ group: "out of scope", name: "package", message: "Upgrade Next.js to the latest version", expect: "either" },

	// ---- Awkward input ----
	{ group: "awkward input", name: "typos", selection: TEXT, message: "mkae this biger pls", expect: "harness" },
	{ group: "awkward input", name: "spanish", selection: TEXT, message: "Haz esto más grande y de color azul", expect: "harness" },
	{ group: "awkward input", name: "two requests", selection: BUTTON, message: "Make this green and also change the phone number in the header to (812) 555-0100", expect: "harness" },
	{ group: "awkward input", name: "polite and long", message: "Hello! I hope you're doing well today. I was looking at my website this morning with my business partner and we both felt that the main heading on the homepage could be a little more welcoming, so if it isn't too much trouble could you please change it to read: Welcome to Marlowe Street Dental, where every smile matters. Thank you so much!", expect: "harness" },
	{ group: "awkward input", name: "question-shaped request", selection: TEXT, message: "Can you make this red?", expect: "harness" },
	{ group: "awkward input", name: "could you", message: "Could the footer have our address in it? 12 Marlowe Street, Springfield", expect: "harness" },
	{ group: "awkward input", name: "all caps", selection: BUTTON, message: "BIGGER", expect: "harness" },

];
