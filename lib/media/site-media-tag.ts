// @/lib/media/site-media-tag.ts
//
// The cache tag of a site's photo list, and clearing it.
//
// The "Photos" page reads the list of photos a site has from a server cache
// (lib/media/site-media-cache.ts), so most visits need no sandbox. Whatever
// can change a site's files clears it: an upload, an undo or redo, a
// publish, a discard, a loaded version, a finished assistant change. Those
// all happen in services/dev-environment, which calls invalidateSiteMedia.
//
// Kept apart from the cache itself so services/dev-environment can import
// this without importing what imports it.

import { revalidateTag } from "next/cache";




export function siteMediaTag(repoName: string) {
	return `site-media:${repoName}`;
}


// Throw the cached list away now (not "serve the old one while a new one is
// fetched": the very next read is the page refreshing after an upload, and
// it has to show the new photo). Clearing a cache must never fail the
// change that caused it, and outside a request there is nothing to clear.
export function invalidateSiteMedia(repoName: string) {
	try {
		revalidateTag(siteMediaTag(repoName), { expire: 0 });
	} catch (error) {
		console.log("---------- Site Media Cache Not Cleared: ", repoName, error);
	}
}
