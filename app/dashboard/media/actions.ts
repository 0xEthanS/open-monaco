// @/app/dashboard/media/actions.ts
"use server";

import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { userOwnsRepo } from "@/lib/db/queries";
import { cachedOnSiteMedia } from "@/lib/media/site-media-cache";
import { changeSiteAlbums, listSiteMedia } from "@/services/dev-environment";
import type { BlogResult, SiteMediaAlbumChange, SiteMediaAlbumResult, SiteMediaPage } from "@/services/dev-environment/types";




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




// The site's photos, for the "Photos" page. Answers { ok: false } for a
// site that keeps no list of its photos.
//
// scope "site" (the photos the site has): the whole list in one answer,
// from the server's cache (lib/media/site-media-cache.ts), so it usually
// needs no sandbox. `search` and `offset` are not used: the page searches
// and pages that list itself. scope "all" (everything the old library had):
// one page at a time, read from the sandbox.
export async function loadSiteMedia(
	repoName: string,
	search: string,
	offset: number,
	// "site": only photos whose file is in the site. "all": every photo the
	// old media library's record lists.
	scope: "site" | "all" = "site"
): Promise<BlogResult<SiteMediaPage>> {
	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, error: "You don't have access to this site." };
	}

	if (scope !== "all") {
		try {
			return { ok: true, ...(await cachedOnSiteMedia(authorized.repoName)) };
		} catch (error) {
			// Not cached when it fails. Read directly, for the reason to show
			// (a site with no photo list, say).
			console.log("---------- Site Media Cache Miss With Error: ", error);
		}
	}

	try {
		return await listSiteMedia(authorized.repoName, {
			search: typeof search === "string" ? search.slice(0, 200) : "",
			offset: Number.isInteger(offset) && offset >= 0 ? offset : 0,
			scope: scope === "all" ? "all" : "site",
			everything: scope !== "all",
		});
	} catch (error) {
		console.log("---------- Site Media Load Error: ", error);
		return { ok: false, error: "Couldn't reach the site's environment. Try again in a moment." };
	}
}




// Change the site's photo albums (create, rename, delete, add photos, take
// photos out). An unpublished change and one undo step, like the rest.
// What arrives is checked for shape here; the helper in the site checks it
// against the site (the album exists, the photos are the site's own).
export async function changeSiteAlbum(repoName: string, change: SiteMediaAlbumChange): Promise<SiteMediaAlbumResult> {
	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, error: "You don't have access to this site." };
	}

	const text = (value: unknown, most: number) => (typeof value === "string" ? value.slice(0, most) : "");

	// Read as loose fields, not as the typed change: it came from the
	// browser, and which fields a change has depends on its action.
	const sent: Record<string, unknown> = change && typeof change === "object" ? (change as Record<string, unknown>) : {};
	const action = sent.action;

	let clean: SiteMediaAlbumChange;
	if (action === "create") {
		clean = { action, name: text(sent.name, 200) };
	} else if (action === "rename") {
		clean = { action, id: text(sent.id, 40), name: text(sent.name, 200) };
	} else if (action === "delete") {
		clean = { action, id: text(sent.id, 40) };
	} else if (action === "add" || action === "remove") {
		const photos = Array.isArray(sent.photos)
			? sent.photos.filter((address): address is string => typeof address === "string" && address.length <= 600).slice(0, 2000)
			: [];
		clean = { action, id: text(sent.id, 40), photos };
	} else {
		return { ok: false, error: "That is not something an album can do." };
	}

	try {
		return await changeSiteAlbums({ repoName: authorized.repoName, owner: authorized.userId, change: clean });
	} catch (error) {
		console.log("---------- Site Album Change Error: ", error);
		return { ok: false, error: "The album could not be changed. Nothing was changed on the site." };
	}
}
