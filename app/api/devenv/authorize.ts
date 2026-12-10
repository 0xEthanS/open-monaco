// @/app/api/devenv/authorize.ts
//
// Shared check for every /api/devenv route. There is no sign-in: every request
// is made as the built-in local user (lib/auth/local-user.ts), so this only
// checks that a repoName was sent and returns that user's id with it.

import { getLocalSession } from "@/lib/auth/local-user";
import { ChatSDKError } from "@/lib/errors";




export async function authorizeRepo(repoName: unknown): Promise<{ repoName: string; userId: string } | { error: Response }> {


	if (typeof repoName !== "string" || repoName.length === 0) {
		return { error: new ChatSDKError("bad_request:api", "A repoName is required.").toResponse() };
	}


	const session = await getLocalSession();


	return { repoName, userId: session.user.id };


}


export function errorResponse(error: unknown) {
	console.log("---------- Dev Env Error: ", error);
	return Response.json(
		{ error: error instanceof Error ? error.message : "Unknown error" },
		{ status: 500 }
	);
}
