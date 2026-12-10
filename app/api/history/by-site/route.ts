// @/app/api/history/by-site/route.ts
//
// Repo-scoped parallel of /api/history. Lives alongside the original route so
// the existing global sidebar keeps working unchanged. There is no sign-in, so
// it lists every chat on the site.

import type { NextRequest } from "next/server";
import { getLocalSession } from "@/lib/auth/local-user";
import {
	deleteAllChatsByUserIdAndRepo,
	getChatsByUserIdAndRepo 
} from "@/lib/db/queries";
import { ChatSDKError } from "@/lib/errors";


export async function GET(request: NextRequest) {

	const { searchParams } = request.nextUrl;


	const repoName = searchParams.get("site");


	const limit = Number.parseInt(searchParams.get("limit") || "10", 10);


	const startingAfter = searchParams.get("starting_after");


	const endingBefore = searchParams.get("ending_before");


	if (!repoName) {
		return new ChatSDKError(
			"bad_request:api",
			"A 'site' query parameter is required."
		).toResponse();
	}


	if (startingAfter && endingBefore) {
		return new ChatSDKError(
			"bad_request:api",
			"Only one of starting_after or ending_before can be provided."
		).toResponse();
	}


	const session = await getLocalSession();



	const chats = await getChatsByUserIdAndRepo({
		id: session.user.id,
		repoName,
		limit,
		startingAfter,
		endingBefore,
		// There is no sign-in, so every chat on the site is shown.
		allUsers: true,
	});


	return Response.json(chats);

}


