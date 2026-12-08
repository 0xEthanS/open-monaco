// @/app/api/devenv/authorize.ts
//
// Shared gate for every /api/devenv route: the caller must be signed in and
// own the repo (or be an admin). repoName comes from the client, so it is
// never trusted on its own.

import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { userOwnsRepo } from "@/lib/db/queries";
import { ChatSDKError } from "@/lib/errors";




export async function authorizeRepo(repoName: unknown): Promise<{ repoName: string; userId: string } | { error: Response }> {


	if (typeof repoName !== "string" || repoName.length === 0) {
		return { error: new ChatSDKError("bad_request:api", "A repoName is required.").toResponse() };
	}


	const session = await auth();


	if (!session?.user) {
		return { error: new ChatSDKError("unauthorized:chat").toResponse() };
	}


	if (!isAdmin(session) && !(await userOwnsRepo({ userId: session.user.id, repoName }))) {
		return { error: new ChatSDKError("forbidden:chat").toResponse() };
	}


	return { repoName, userId: session.user.id };


}


export function errorResponse(error: unknown) {
	console.log("---------- Dev Env Error: ", error);
	return Response.json(
		{ error: error instanceof Error ? error.message : "Unknown error" },
		{ status: 500 }
	);
}
