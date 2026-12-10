// @/services/harness/extras/media-guard/enforce.ts
//
// The server half of the media-guard extra: runs helper.ts in a site's
// sandbox and turns what it found into notes for the chat and the Publish
// message. Not called by anything until you add it to a flow; README.md
// says where.

import "server-only";

import type { DevSandbox } from "../../providers/types";
import { runHelper } from "../../steps/run-helper";
import { MEDIA_GUARD_HELPER } from "./helper";






// The host the media bucket is served at ("media.example.com"), for telling
// the storage's address apart from any other when a page is checked. Read
// from MEDIA_BASE_URL; "" when it is not set. (It used to come from
// services/media-storage, which also held the bucket's upload keys; the
// check only needs the host.)
export function mediaStorageHost(): string {
	const baseUrl = (process.env.MEDIA_BASE_URL ?? "").replace(/\/+$/, "");
	if (!baseUrl) {
		return "";
	}
	try {
		return new URL(baseUrl).host.toLowerCase();
	} catch {
		return "";
	}
}


// The image rules, for a site whose media is kept in the shared bucket and
// not in its repository (it has content/media-stored.json). Such a site has
// no image file in its folders and refers to an image only by its own
// address. The upload path keeps to that by construction; the coding agent is
// only told to. This is the check that it did, and the same check stands in
// front of every Publish, whatever made the change.
//
// The injected helper (helpers/media-guard.ts) does the looking, inside the
// sandbox. What can be put right is put right there and then: an image file
// in the working copy is removed (git ignores it on such a site, so it
// would show in the preview and never be published), and the storage's
// address written into a file is turned into the site's own address. What
// cannot be put right (image data pasted into code, an address in another
// site's storage) is returned as `blocked`: Publish refuses while there is
// any. `notes` says all of it in plain words, for the chat and for the
// Publish message.
//
// A site that keeps its images in its own folders answers mode "repo" and
// nothing is enforced.
export type MediaRulesResult = {
	mode: "repo" | "bucket";
	removed: string[];
	blocked: { file: string; what: string }[];
	notes: string[];
};

export async function enforceMediaRules(sandbox: DevSandbox): Promise<MediaRulesResult> {


	const result = await runHelper<{
		mode: "repo" | "bucket";
		removed?: string[];
		rewritten?: { file: string; count: number }[];
		blocked?: { file: string; what: string }[];
		warnings?: { file: string; what: string }[];
	}>(sandbox, MEDIA_GUARD_HELPER, "check", { fix: true, mediaHost: mediaStorageHost() });

	if (!result.ok) {
		throw new Error(`The site's images could not be checked: ${result.error}`.slice(0, 2000));
	}

	if (result.mode !== "bucket") {
		return { mode: "repo", removed: [], blocked: [], notes: [] };
	}


	const removed = result.removed ?? [];
	const rewritten = result.rewritten ?? [];
	const blocked = result.blocked ?? [];
	const warnings = result.warnings ?? [];

	const notes: string[] = [];
	if (removed.length > 0) {
		notes.push(`Removed ${removed.length === 1 ? "an image file" : `${removed.length} image files`} that had been added to the site's folders (${removed.slice(0, 6).join(", ")}${removed.length > 6 ? "…" : ""}). This site's images are kept in its photo library, not in its folders: add a picture with the Photos page or by attaching it in the chat, then use it by its address.`);
	}
	for (const item of rewritten) {
		notes.push(`In ${item.file}, ${item.count === 1 ? "an image address" : `${item.count} image addresses`} pointed at the media storage directly; ${item.count === 1 ? "it was" : "they were"} changed to the site's own address for the same image.`);
	}
	for (const item of blocked) {
		notes.push(`${item.file} has ${item.what}. It cannot be published like this.`);
	}
	for (const item of warnings.slice(0, 8)) {
		notes.push(`${item.file} ${item.what}.`);
	}

	if (notes.length > 0) {
		console.log("---------- Media Rules (removed, rewritten, blocked, warnings): ", removed, rewritten, blocked, warnings);
	}

	return { mode: "bucket", removed, blocked, notes };


}
