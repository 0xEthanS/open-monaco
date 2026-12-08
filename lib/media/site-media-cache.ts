// @/lib/media/site-media-cache.ts
//
// The photos a site has, from a server cache.
//
// Reading the list means waking the site's sandbox and running a script in
// it over a file that is megabytes long. The list only changes when the
// site's files do, so it is kept in the server's cache per site and cleared
// when they change (invalidateSiteMedia, lib/media/site-media-tag.ts). A
// visit to the "Photos" page is then usually one cached answer and no
// sandbox at all.
//
// Only the "On your site" list is cached: the whole of it, a few hundred
// entries, which the page searches and pages through in the browser. The
// "All from your old site" view is thousands of entries and stays a page at
// a time from the sandbox.
//
// A failed read is not cached: it throws, and the caller reads directly to
// get the reason to show.

import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { siteMediaTag } from "@/lib/media/site-media-tag";
import { listSiteMedia } from "@/services/dev-environment";
import type { SiteMediaPage } from "@/services/dev-environment/types";




// The caller has already checked who is asking: nothing here may depend on
// the request (a cached answer is the same for everyone allowed to ask).
export async function cachedOnSiteMedia(repoName: string): Promise<SiteMediaPage> {
	"use cache";

	cacheTag(siteMediaTag(repoName));
	// A backstop for changes nothing reports (a push to main from outside
	// the app): rebuilt after an hour of use, dropped after a day unused.
	cacheLife("hours");

	const result = await listSiteMedia(repoName, { scope: "site", everything: true });
	if (!result.ok) {
		throw new Error(result.error);
	}

	const { ok: _ok, ...page } = result;
	return page;
}
