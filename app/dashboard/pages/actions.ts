// @/app/dashboard/pages/actions.ts

"use server";

import { z } from "zod";
import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { userOwnsRepo } from "@/lib/db/queries";
import { addSitePage, getTrackingInfo, listSitePages, moveSitePage, removeSitePage, setTracking } from "@/services/dev-environment";
import type { AddPageResult, BlogResult, MovePageInput, MovePageResult, RemovePageResult, SiteMenu, SitePage, TrackingInfo } from "@/services/dev-environment/types";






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






// The site's own pages (no posts or archives), for the page tree. Answers
// { ok: false } for a site whose settings name no route table.
//
// mode: "full" (the default: the panel opening, or its Reload button) starts
// the environment if needed and syncs with main; "after" (the panel's own
// change just made) skips the sync; "quiet" (back on the tab) also never
// starts a stopped environment.
export async function loadSitePages(
	repoName: string,
	mode: "full" | "after" | "quiet" = "full"
): Promise<BlogResult<{ pages: SitePage[]; menus: SiteMenu[]; unpublished: string[] }>> {


	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, error: "You don't have access to this site." };
	}


	try {
		return await listSitePages(authorized.repoName, { wake: mode !== "quiet", sync: mode !== "after" && mode !== "quiet" });
	} catch (error) {
		console.log("---------- Site Pages Load Error: ", error);
		return { ok: false, error: "Couldn't reach the site's environment. Try again in a moment." };
	}


}






// The limits the helper applies, checked here first.
const newPageSchema = z.object({
	title: z.string().trim().min(1, "A page needs a name.").max(120, "A page name must be at most 120 characters."),
	parent: z.string().startsWith("/").max(500).nullable(),
	menu: z.object({
		location: z.string().max(200),
		trail: z.array(z.number().int().min(0).max(1000)).min(1).max(8),
		label: z.string().max(300),
		mode: z.enum(["inside", "after"]),
	}).nullable(),
	// From the editor, which opens its preview at the new page at once.
	waitUntilServed: z.boolean().optional(),
});


// A new, empty page from the page tree. The result is an unpublished
// change: one undo step, listed under Changes, live on Publish.
export async function createSitePage(
	repoName: string,
	page: { title: string; parent: string | null; menu: { location: string; trail: number[]; label: string; mode: "inside" | "after" } | null; waitUntilServed?: boolean }
): Promise<AddPageResult> {


	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, reason: "invalid", error: "You don't have access to this site." };
	}


	const parsed = newPageSchema.safeParse(page);
	if (!parsed.success) {
		return { ok: false, reason: "invalid", error: parsed.error.issues[0]?.message ?? "That page could not be added." };
	}


	try {
		return await addSitePage({ repoName: authorized.repoName, ...parsed.data });
	} catch (error) {
		console.log("---------- Add Page Error: ", error);
		return { ok: false, reason: "invalid", error: "Couldn't reach the site's environment. Try again in a moment." };
	}


}






// The limits the helper applies, checked here first.
const menuPlaceSchema = z.object({
	location: z.string().max(200),
	trail: z.array(z.number().int().min(0).max(1000)).min(1).max(8),
	label: z.string().max(300),
});
const moveSchema = z.object({
	from: menuPlaceSchema.nullable(),
	path: z.string().startsWith("/").max(500),
	to: menuPlaceSchema.extend({ mode: z.enum(["inside", "before", "after"]) }).nullable(),
});


// Move a page in the site's menu (dragging it in the page tree). Only the
// menu changes, never an address. One undo step.
export async function moveSitePageInMenu(repoName: string, move: MovePageInput): Promise<MovePageResult> {


	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, reason: "invalid", error: "You don't have access to this site." };
	}


	const parsed = moveSchema.safeParse(move);
	if (!parsed.success || (!parsed.data.from && !parsed.data.to)) {
		return { ok: false, reason: "invalid", error: "That move could not be made." };
	}


	try {
		return await moveSitePage({ repoName: authorized.repoName, ...parsed.data });
	} catch (error) {
		console.log("---------- Move Page Error: ", error);
		return { ok: false, reason: "invalid", error: "Couldn't reach the site's environment. Try again in a moment." };
	}


}






// Take out a page added since the last publish (a page the live site has is
// refused). One undo step.
export async function deleteNewSitePage(repoName: string, path: string): Promise<RemovePageResult> {


	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, reason: "invalid", error: "You don't have access to this site." };
	}


	if (typeof path !== "string" || !path.startsWith("/") || path.length > 500) {
		return { ok: false, reason: "invalid", error: "That page could not be found." };
	}


	try {
		return await removeSitePage({ repoName: authorized.repoName, path });
	} catch (error) {
		console.log("---------- Remove Page Error: ", error);
		return { ok: false, reason: "invalid", error: "Couldn't reach the site's environment. Try again in a moment." };
	}


}






// The Google tags the site loads now, and its Search Console verification
// codes. Answers { ok: false } for a site that is not set up for them.
export async function loadTracking(repoName: string): Promise<BlogResult<TrackingInfo>> {


	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, error: "You don't have access to this site." };
	}


	try {
		return await getTrackingInfo(authorized.repoName);
	} catch (error) {
		console.log("---------- Tracking Info Error: ", error);
		return { ok: false, error: "Couldn't reach the site's environment. Try again in a moment." };
	}


}






// Only IDs, in the shapes Google gives out. The same shapes are checked
// again by the helper that writes the file and by the site that reads it.
const trackingSchema = z.object({
	googleTags: z.array(z.string().regex(/^(G|GT|AW|DC)-[A-Z0-9]{4,20}$/)).max(10),
	tagManagers: z.array(z.string().regex(/^GTM-[A-Z0-9]{4,12}$/)).max(10),
	// Search Console verification codes: the content of Google's meta tag.
	siteVerification: z.array(z.string().regex(/^[A-Za-z0-9_-]{20,100}$/)).max(10),
});


// Replace the site's Google tags and verification codes. The result is an
// unpublished change.
export async function saveTracking(
	repoName: string,
	tags: { googleTags: string[]; tagManagers: string[]; siteVerification: string[] }
): Promise<BlogResult<TrackingInfo>> {


	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, error: "You don't have access to this site." };
	}


	const parsed = trackingSchema.safeParse(tags);
	if (!parsed.success) {
		return { ok: false, error: "One of those is not a Google tag ID or a verification code." };
	}


	try {
		return await setTracking({ repoName: authorized.repoName, ...parsed.data });
	} catch (error) {
		console.log("---------- Tracking Save Error: ", error);
		return { ok: false, error: "Couldn't reach the site's environment. Try again in a moment." };
	}


}
