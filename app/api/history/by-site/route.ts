// @/app/api/history/by-site/route.ts
//
// Repo-scoped parallel of /api/history. Lives alongside the original route so
// the existing global sidebar keeps working unchanged. Every request here is
// gated by userOwnsRepo: the ?site= value comes from a user-controlled URL, so
// ownership is verified server-side before any chat data is read or deleted.

import type { NextRequest } from "next/server";
import { auth } from "@/lib/auth/auth";
import {
	deleteAllChatsByUserIdAndRepo,
	getChatsByUserIdAndRepo,
	userOwnsRepo,
} from "@/lib/db/queries";
import { isAdmin } from "@/lib/auth/admin";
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


	const session = await auth();


	if (!session?.user) {
		return new ChatSDKError("unauthorized:chat").toResponse();
	}


	// Server-side authorization gate. Do NOT trust the repoName from the URL.
	const owns = await userOwnsRepo({ userId: session.user.id, repoName });


	if (!owns && !isAdmin(session)) {
		// Authenticated but not an owner or admin for this repo's chats.
		return new ChatSDKError("forbidden:chat").toResponse();
	}


	const chats = await getChatsByUserIdAndRepo({
		id: session.user.id,
		repoName,
		limit,
		startingAfter,
		endingBefore,
		// An admin sees every user's chats on the site (read-only: sending to
		// or deleting someone else's chat is still refused in /api/chat).
		allUsers: isAdmin(session),
	});


	return Response.json(chats);

}


export async function DELETE(request: NextRequest) {

	const { searchParams } = request.nextUrl;


	const repoName = searchParams.get("site");


	if (!repoName) {
		return new ChatSDKError(
			"bad_request:api",
			"A 'site' query parameter is required."
		).toResponse();
	}


	const session = await auth();


	if (!session?.user) {
		return new ChatSDKError("unauthorized:chat").toResponse();
	}


	const owns = await userOwnsRepo({ userId: session.user.id, repoName });


	if (!owns && !isAdmin(session)) {
		// Authenticated but not an owner or admin for this repo's chats.
		return new ChatSDKError("forbidden:chat").toResponse();
	}


	const result = await deleteAllChatsByUserIdAndRepo({
		userId: session.user.id,
		repoName,
	});


	return Response.json(result, { status: 200 });

}