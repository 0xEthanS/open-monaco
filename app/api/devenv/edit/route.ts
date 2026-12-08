// @/app/api/devenv/edit/route.ts
//
// A direct edit to a site's text, with no agent run (see "Direct text edits"
// in services/dev-environment): an image's alt text ("alt") or the words an
// element shows ("text"), from the card that follows a selection in the
// preview.
//   POST { repoName, kind: "alt" | "text", current, next, sourceLocation? }
//     -> { ok: true, file, line }
//     -> { ok: false, reason, error, assistFee }   nothing was changed
//
// `reason` tells the page whether to offer the agent instead ("missing",
// "not-found", "ambiguous", "special"); `assistFee` is what that would cost.
// It never wakes a stopped sandbox, and costs no credits.

import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { HARNESS_RUN_FEE_CREDITS } from "@/lib/credits";
import { editSiteText } from "@/services/dev-environment";






export const maxDuration = 60;


const MAX_CHARS = { alt: 300, text: 1000 };






export async function POST(request: Request) {


	const { repoName, kind, current, next, sourceLocation } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	if (kind !== "alt" && kind !== "text") {
		return Response.json({ error: "Unknown kind" }, { status: 400 });
	}
	const what = kind === "alt" ? "Alt text" : "The text";
	const limit = MAX_CHARS[kind as "alt" | "text"];


	const declined = (reason: string, error: string) => Response.json({ ok: false, reason, error, assistFee: HARNESS_RUN_FEE_CREDITS });


	const wanted = typeof next === "string" ? next.replace(/\s+/g, " ").trim() : "";
	if (!wanted || wanted.length > limit) {
		return declined("invalid", `${what} must be between 1 and ${limit} characters.`);
	}


	// An image with no alt text (or an empty one) has nothing to find and
	// replace: adding the attribute is a code change, which is the agent's.
	// (An element with no words of its own never offers the text field.)
	if (typeof current !== "string" || !current.trim()) {
		return kind === "alt"
			? declined("missing", "This image has no alt text yet.")
			: declined("invalid", "There is no text to change here.");
	}
	if (current.length > 2000) {
		return declined("invalid", "The current text is too long to look up.");
	}


	try {

		const result = await editSiteText({
			repoName: authorized.repoName,
			kind,
			current,
			next: wanted,
			file: typeof sourceLocation?.fileName === "string" ? sourceLocation.fileName.slice(0, 500) : undefined,
			line: Number.isInteger(sourceLocation?.lineNumber) ? sourceLocation.lineNumber : undefined,
		});

		return Response.json(result.ok ? result : { ...result, assistFee: HARNESS_RUN_FEE_CREDITS });

	} catch (error) {
		return errorResponse(error);
	}


}
