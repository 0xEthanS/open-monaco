// @/app/api/devenv/seo/route.ts
//
// One page's title tag and meta description, with no agent run (see "A
// page's title and description" in services/dev-environment). Used by the
// "SEO" dialog in the editor's action bar.
//   GET  ?site=<repo>&path=</page/>              -> { ok: true, path, kind, title, description, hidden }
//   POST { repoName, path, title, description, hidden? }  -> the same, plus `also`: the copies kept in step
//
// `hidden` is whether search engines are asked not to list the page, which
// also takes it out of the site's sitemap. Left out, it stays as it is.
//     -> { ok: false, reason, error }   nothing was read or changed
//
// `reason` is "not-found" or "special" for a page whose title and
// description are not kept in the site's content (the page offers the
// assistant instead), "unchanged", "busy" or "invalid".
// Neither wakes a stopped sandbox, and neither costs credits.

import type { NextRequest } from "next/server";
import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { getPageSeo, setPageSeo } from "@/services/dev-environment";






export const maxDuration = 60;


// The limits the helper applies, checked here first.
const MAX_CHARS = { path: 500, title: 300, description: 1000 };


function usablePath(path: unknown): path is string {
	return typeof path === "string" && path.startsWith("/") && path.length <= MAX_CHARS.path;
}






export async function GET(request: NextRequest) {


	const authorized = await authorizeRepo(request.nextUrl.searchParams.get("site"));
	if ("error" in authorized) {
		return authorized.error;
	}


	const path = request.nextUrl.searchParams.get("path");
	if (!usablePath(path)) {
		return Response.json({ ok: false, reason: "invalid", error: "Which page is not clear." });
	}


	try {
		return Response.json(await getPageSeo(authorized.repoName, path));
	} catch (error) {
		return errorResponse(error);
	}


}






export async function POST(request: Request) {


	const { repoName, path, title, description, hidden } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	const declined = (error: string) => Response.json({ ok: false, reason: "invalid", error });


	if (!usablePath(path)) {
		return declined("Which page is not clear.");
	}
	if (typeof title !== "string" || !title.trim() || title.length > MAX_CHARS.title) {
		return declined(`The title must be between 1 and ${MAX_CHARS.title} characters.`);
	}
	if (typeof description !== "string" || description.length > MAX_CHARS.description) {
		return declined(`The description must be at most ${MAX_CHARS.description} characters.`);
	}

	if (hidden !== undefined && typeof hidden !== "boolean") {
		return declined("Whether the page is hidden from search engines must be yes or no.");
	}


	try {
		return Response.json(await setPageSeo({ repoName: authorized.repoName, path, title, description, hidden }));
	} catch (error) {
		return errorResponse(error);
	}


}
