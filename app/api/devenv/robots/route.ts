// @/app/api/devenv/robots/route.ts
//
// A site's robots.txt, with no agent run (see "The site's robots.txt" in
// services/dev-environment). Used by the "robots.txt" dialog when it is
// opened from the editor's SEO dialog.
//   GET  ?site=<repo>                                   -> { ok: true, text, sitemapLine, edited, blocksAll }
//   POST { repoName, text, confirmBlockAll? }           -> the same, after saving
//   POST { repoName, restore: true }                    -> the same, with the site's original put back
//     -> { ok: false, reason, error }   nothing was read or changed
//
// `reason` is "special" for a site whose robots.txt the Harness cannot edit,
// "unchanged", "busy", "invalid", or "blocks-all": the text shuts every
// search engine out of the whole site and `confirmBlockAll` was not sent.
// Neither wakes a stopped sandbox, and neither costs credits.
import type { NextRequest } from "next/server";
import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { getRobotsTxt, setRobotsTxt } from "@/services/dev-environment";
import { ROBOTS_TXT_MOST } from "@/services/dev-environment/helpers/robots-txt";

export const maxDuration = 60;






export async function GET(request: NextRequest) {


	const authorized = await authorizeRepo(request.nextUrl.searchParams.get("site"));
	if ("error" in authorized) {
		return authorized.error;
	}


	try {
		return Response.json(await getRobotsTxt(authorized.repoName));
	} catch (error) {
		return errorResponse(error);
	}


}






export async function POST(request: Request) {


	const { repoName, text, confirmBlockAll, restore } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	const declined = (error: string) => Response.json({ ok: false, reason: "invalid", error });

	if (restore !== true && (typeof text !== "string" || text.length > ROBOTS_TXT_MOST)) {
		return declined(`The text must be at most ${ROBOTS_TXT_MOST} characters.`);
	}


	try {
		return Response.json(await setRobotsTxt({
			repoName: authorized.repoName,
			text,
			confirmBlockAll: confirmBlockAll === true,
			restore: restore === true,
		}));
	} catch (error) {
		return errorResponse(error);
	}


}
