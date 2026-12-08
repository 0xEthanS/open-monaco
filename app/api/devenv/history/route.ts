// @/app/api/devenv/history/route.ts
//
// Undo and redo for a site's unpublished work (see "History" in
// services/dev-environment).
//   GET  ?site=<repo>                          -> { canUndo, canRedo, undoLabel, redoLabel, undoneRefs, steps }
//   POST { repoName, action: "undo" | "redo" } -> one step back or forward; the same shape
//
// Neither wakes a stopped sandbox. Nothing is committed or pushed, and no
// agent runs, so a step costs no credits.

import type { NextRequest } from "next/server";

import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { getHistory, stepHistory } from "@/services/dev-environment";






// A step restores a few files; reinstalling packages (rare) takes longer.
export const maxDuration = 120;






export async function GET(request: NextRequest) {


	const authorized = await authorizeRepo(request.nextUrl.searchParams.get("site"));
	if ("error" in authorized) {
		return authorized.error;
	}


	try {
		return Response.json(await getHistory(authorized.repoName));
	} catch (error) {
		return errorResponse(error);
	}


}






export async function POST(request: Request) {


	const { repoName, action } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	if (action !== "undo" && action !== "redo") {
		return Response.json({ error: "Unknown action" }, { status: 400 });
	}


	try {
		return Response.json(await stepHistory(authorized.repoName, action));
	} catch (error) {
		return errorResponse(error);
	}


}
