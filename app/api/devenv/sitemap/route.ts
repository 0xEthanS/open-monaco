// @/app/api/devenv/sitemap/route.ts
//
// A site's sitemap, read-only (see "The site's sitemap" in
// services/dev-environment). Used by the "Sitemap" dialog when it is opened
// from the editor's SEO dialog.
//   GET  ?site=<repo>   -> { ok: true, address, pages: [{ loc, path, lastModified }] }
//     -> { ok: false, reason, error }   "none": the site has no sitemap
//
// It does not wake a stopped sandbox, changes nothing and costs no credits.
import type { NextRequest } from "next/server";
import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { getSitemap } from "@/services/dev-environment";

export const maxDuration = 120;






export async function GET(request: NextRequest) {


	const authorized = await authorizeRepo(request.nextUrl.searchParams.get("site"));
	if ("error" in authorized) {
		return authorized.error;
	}


	try {
		return Response.json(await getSitemap(authorized.repoName));
	} catch (error) {
		return errorResponse(error);
	}


}
