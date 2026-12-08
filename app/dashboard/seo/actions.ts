// @/app/dashboard/seo/actions.ts

"use server";

import { z } from "zod";
import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { userOwnsRepo } from "@/lib/db/queries";
import { getRobotsTxt, getSitemap, listSiteSeo, setPageSeo, setRobotsTxt } from "@/services/dev-environment";
import { ROBOTS_TXT_MOST } from "@/services/dev-environment/helpers/robots-txt";
import type { BlogResult, PageSeoResult, RobotsTxtResult, SitemapResult, SiteSeoPage } from "@/services/dev-environment/types";






// Server Actions are POST endpoints that run whatever the UI shows, so each one
// checks the caller itself: signed in, and owner of the site (or an admin).
// repoName comes from the browser and is never trusted on its own.
//
// NOT exported on purpose: a "use server" file turns every export into a
// callable endpoint, and this is an internal helper, not an action.
async function authorize(repoName: unknown) {


	if (typeof repoName !== "string" || repoName.length === 0) {
		return null;
	}

	const session = await auth();
	if (!session?.user) {
		return null;
	}

	if (!isAdmin(session) && !(await userOwnsRepo({ userId: session.user.id, repoName }))) {
		return null;
	}

	return { repoName, userId: session.user.id };


}






// Every page's title tag and meta description. Answers { ok: false } for a
// site that is not set up for editing them.
export async function loadSiteSeo(repoName: string): Promise<BlogResult<{ pages: SiteSeoPage[] }>> {


	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, error: "You don't have access to this site." };
	}


	try {
		return await listSiteSeo(authorized.repoName);
	} catch (error) {
		console.log("---------- Site SEO Load Error: ", error);
		return { ok: false, error: "Couldn't reach the site's environment. Try again in a moment." };
	}


}






// The limits the helper applies, checked here first.
const pageSchema = z.object({
	path: z.string().startsWith("/").max(500),
	title: z.string().trim().min(1, "A page needs a title.").max(300, "The title must be at most 300 characters."),
	description: z.string().max(1000, "The description must be at most 1000 characters."),
	// Whether search engines are asked not to list the page. Left out, it stays as it is.
	hidden: z.boolean().optional(),
});


// Change one page's title and description. The result is an unpublished
// change: one undo step, listed under Changes, live on Publish.
export async function savePageSeo(
	repoName: string,
	page: { path: string; title: string; description: string; hidden?: boolean }
): Promise<PageSeoResult> {


	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, reason: "invalid", error: "You don't have access to this site." };
	}


	const parsed = pageSchema.safeParse(page);
	if (!parsed.success) {
		return { ok: false, reason: "invalid", error: parsed.error.issues[0]?.message ?? "That could not be saved." };
	}


	try {
		return await setPageSeo({ repoName: authorized.repoName, ...parsed.data, wake: true });
	} catch (error) {
		console.log("---------- Site SEO Save Error: ", error);
		return { ok: false, reason: "invalid", error: "Couldn't reach the site's environment. Try again in a moment." };
	}


}






// The site's robots.txt, for the "robots.txt" dialog on the SEO page. This
// page has no preview open, so both start the site's environment if it has
// stopped, as the table's own actions do.
export async function loadRobotsTxt(repoName: string): Promise<RobotsTxtResult> {

	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, reason: "invalid", error: "You don't have access to this site." };
	}

	try {
		return await getRobotsTxt(authorized.repoName, { wake: true });
	} catch (error) {
		console.log("---------- Robots Txt Load Error: ", error);
		return { ok: false, reason: "invalid", error: "Couldn't reach the site's environment. Try again in a moment." };
	}

}


const robotsSchema = z.union([
	z.object({ restore: z.literal(true) }),
	z.object({ text: z.string().max(ROBOTS_TXT_MOST), confirmBlockAll: z.boolean().optional() }),
]);


// Change the site's robots.txt, or put its original back. An unpublished
// change like any other: one undo step, live on Publish.
export async function saveRobotsTxt(
	repoName: string,
	change: { text: string; confirmBlockAll?: boolean } | { restore: true }
): Promise<RobotsTxtResult> {

	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, reason: "invalid", error: "You don't have access to this site." };
	}

	const parsed = robotsSchema.safeParse(change);
	if (!parsed.success) {
		return { ok: false, reason: "invalid", error: `The text must be at most ${ROBOTS_TXT_MOST} characters.` };
	}

	try {
		return await setRobotsTxt({ repoName: authorized.repoName, ...parsed.data, wake: true });
	} catch (error) {
		console.log("---------- Robots Txt Save Error: ", error);
		return { ok: false, reason: "invalid", error: "Couldn't reach the site's environment. Try again in a moment." };
	}

}






// The site's sitemap, for the read-only "Sitemap" dialog on the SEO page.
// Like the robots.txt dialog here, it starts the site's environment if it
// has stopped. Nothing is changed.
export async function loadSitemap(repoName: string): Promise<SitemapResult> {

	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, reason: "invalid", error: "You don't have access to this site." };
	}

	try {
		return await getSitemap(authorized.repoName, { wake: true });
	} catch (error) {
		console.log("---------- Sitemap Load Error: ", error);
		return { ok: false, reason: "invalid", error: "Couldn't reach the site's environment. Try again in a moment." };
	}

}
