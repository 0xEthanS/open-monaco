// @/app/api/devenv/changes/route.ts
//
// The dev environment's unpublished work, like `git status` + `git diff` on a laptop.
//   GET  ?site=<repo>                       -> { files, diff }
//   POST { repoName, action: "publish", message } -> commit + push to main
//   POST { repoName, action: "discard" }          -> reset the working copy

import type { NextRequest } from "next/server";

import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { discard, getChanges, publish } from "@/services/dev-environment";






// Publish type-checks and builds the site before pushing, which can take a
// couple of minutes.
export const maxDuration = 300;






export async function GET(request: NextRequest) {


	const authorized = await authorizeRepo(request.nextUrl.searchParams.get("site"));
	if ("error" in authorized) {
		return authorized.error;
	}


	try {
		return Response.json(await getChanges(authorized.repoName));
	} catch (error) {
		return errorResponse(error);
	}


}






export async function POST(request: Request) {


	const { repoName, action, message } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	try {

		if (action === "publish") {
			return Response.json(await publish(authorized.repoName, typeof message === "string" ? message : ""));
		}

		if (action === "discard") {
			return Response.json(await discard(authorized.repoName));
		}

		return Response.json({ error: "Unknown action" }, { status: 400 });

	} catch (error) {
		return errorResponse(error);
	}


}
