// @/app/api/devenv/stop/route.ts
//
// The user's way out when a change is stuck or going wrong.
//   POST { repoName } -> { running, stopped, restored, busyWith? }
//
// Stops the agent, puts the working copy back to how it was before the
// unfinished change, and frees the site for new changes. Changes that
// already finished are kept. It never wakes a stopped sandbox.

import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { stopAndRestore } from "@/services/dev-environment";






export const maxDuration = 60;






export async function POST(request: Request) {


	const { repoName } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	try {
		return Response.json(await stopAndRestore(authorized.repoName));
	} catch (error) {
		return errorResponse(error);
	}


}
