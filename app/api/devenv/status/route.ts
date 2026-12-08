// @/app/api/devenv/status/route.ts
//
// Is a change, publish or discard in flight on this site?
//   GET ?site=<repo> -> { busy, activity?, seconds? }
//
// The chat page uses it to pause the message box and Publish / Discard
// while the site is busy. It never wakes a stopped sandbox.

import type { NextRequest } from "next/server";

import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { getRunStatus } from "@/services/dev-environment";






export const maxDuration = 30;






export async function GET(request: NextRequest) {


	const authorized = await authorizeRepo(request.nextUrl.searchParams.get("site"));
	if ("error" in authorized) {
		return authorized.error;
	}


	try {
		return Response.json(await getRunStatus(authorized.repoName));
	} catch (error) {
		return errorResponse(error);
	}


}
