// @/app/api/devenv/media/route.ts
//
// Upload a photo to a site, from the "Photos" page on a site's dashboard.
//   POST multipart: repoName, alt, title?, width, height, file, thumb?,
//        thumbWidth?, thumbHeight?  -> { ok: true, id, path } | { ok: false, error, field? }
//
// The browser sizes the photo down and makes its small version before
// sending (components/media/media-upload.tsx), so what arrives is small.
// It is still treated as untrusted: the kind of image is read from the
// file's own first bytes, not from what the browser says, and both files
// have a size limit. Listing photos is a server action
// (app/dashboard/media/actions.ts); this is a route because a server
// action's request is limited to 1 MB.
//
// The upload is an unpublished change and one undo step (uploadSiteMedia).

import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { uploadSiteMedia } from "@/services/dev-environment";
import type { SiteMediaUpload } from "@/services/dev-environment/types";






// Waking the site's environment and writing into it can take a while on a
// cold start.
export const maxDuration = 120;

// After the browser has sized the photo down. (Vercel refuses a request
// over 4.5 MB before it gets here.)
const MOST_PHOTO_BYTES = 4 * 1024 * 1024;
const MOST_THUMB_BYTES = 300 * 1024;




// What kind of image a file really is, from its first bytes.
function imageKind(bytes: Uint8Array): SiteMediaUpload["mime"] | null {
	if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return "image/jpeg";
	}
	if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
		return "image/png";
	}
	if (
		bytes.length > 12
		&& bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
		&& bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
	) {
		return "image/webp";
	}
	return null;
}


function refuse(error: string, field: string | null = null, status = 400) {
	return Response.json({ ok: false, error, field }, { status });
}






export async function POST(request: Request) {


	const form = await request.formData().catch(() => null);
	if (!form) {
		return refuse("The photo could not be read.", "file");
	}


	const authorized = await authorizeRepo(form.get("repoName"));
	if ("error" in authorized) {
		return authorized.error;
	}


	const file = form.get("file");
	if (!(file instanceof File) || file.size === 0) {
		return refuse("Choose a photo to upload.", "file");
	}
	if (file.size > MOST_PHOTO_BYTES) {
		return refuse("That photo is too large to upload, even after it was made smaller.", "file");
	}
	const content = new Uint8Array(await file.arrayBuffer());
	const mime = imageKind(content);
	if (!mime) {
		return refuse("Photos have to be JPEG, PNG or WebP images.", "file");
	}


	const alt = String(form.get("alt") ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
	if (!alt) {
		return refuse("Describe the photo (alt text).", "alt");
	}
	const width = Math.round(Number(form.get("width")));
	const height = Math.round(Number(form.get("height")));
	if (!(width > 0 && width <= 20000 && height > 0 && height <= 20000)) {
		return refuse("The photo's size could not be read.", "file");
	}


	// The small version, when the browser made one. One that is not an
	// image of the same kind, or is too big to be small, is left out: the
	// grid then shows the photo itself.
	let thumb: SiteMediaUpload["thumb"] = null;
	const small = form.get("thumb");
	if (small instanceof File && small.size > 0 && small.size <= MOST_THUMB_BYTES) {
		const smallContent = new Uint8Array(await small.arrayBuffer());
		const smallWidth = Math.round(Number(form.get("thumbWidth")));
		const smallHeight = Math.round(Number(form.get("thumbHeight")));
		if (imageKind(smallContent) === mime && smallWidth > 0 && smallWidth <= 2000 && smallHeight > 0 && smallHeight <= 2000) {
			thumb = { width: smallWidth, height: smallHeight, content: smallContent };
		}
	}


	try {
		const result = await uploadSiteMedia({
			repoName: authorized.repoName,
			owner: authorized.userId,
			photo: {
				name: file.name.slice(0, 200),
				mime,
				alt,
				title: String(form.get("title") ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
				width,
				height,
				content,
				thumb,
			},
		});
		return Response.json(result, { status: result.ok ? 200 : result.busy ? 409 : 400 });
	} catch (error) {
		return errorResponse(error);
	}


}
