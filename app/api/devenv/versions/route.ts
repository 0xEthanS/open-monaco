// @/app/api/devenv/versions/route.ts
//
// A site's version history: every publish to main, and loading one of them
// back into the editor.
//   GET  ?site=<repo>&from=<n> -> { versions: [{ sha, title, date, current }], next }
//        (from: omitted for the newest, or the `next` of the answer before)
//   POST { repoName, sha, timeZone? } -> { loaded, files, day }: the editor now shows that version
//
// The list is read from GitHub (services/ci-cd/lib/site-history.ts) and
// needs no sandbox. Loading changes the working copy only: nothing is
// committed or pushed, no agent runs, and it is one step on the undo
// timeline (loadSiteVersion in services/dev-environment).

import type { NextRequest } from "next/server";

import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { listSiteVersions } from "@/services/ci-cd/lib/site-history";
import { loadSiteVersion } from "@/services/dev-environment";
import { isCommitSha } from "@/services/dev-environment/versions";






// Loading syncs with main and restores files; reinstalling packages after
// a sync (rare) takes longer.
export const maxDuration = 120;






export async function GET(request: NextRequest) {


	const authorized = await authorizeRepo(request.nextUrl.searchParams.get("site"));
	if ("error" in authorized) {
		return authorized.error;
	}


	const wanted = Number(request.nextUrl.searchParams.get("from") ?? "1");
	const from = Number.isInteger(wanted) && wanted >= 1 && wanted <= 500 ? wanted : 1;


	try {
		return Response.json(await listSiteVersions(authorized.repoName, from));
	} catch (error) {
		return errorResponse(error);
	}


}






export async function POST(request: Request) {


	const { repoName, sha, timeZone } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	// A full commit id only. Whether it is one of this site's own versions
	// is checked in the working copy, against main.
	if (!isCommitSha(sha)) {
		return Response.json({ error: "Unknown version" }, { status: 400 });
	}


	try {
		return Response.json(await loadSiteVersion(authorized.repoName, sha, timeZone));
	} catch (error) {
		return errorResponse(error);
	}


}
