// @/lib/media/prepare-photo.ts
//
// Making a photo ready to add to a site, in the browser, before anything is
// sent. Used by the Photos page's upload dialog (components/media/
// media-upload.tsx) and by the chat's message box, where an attached image
// is added to the site when the message is sent (components/chat/
// multimodal-input.tsx). Browser only.
//
//   - sized down so its longer side is at most LONGEST_SIDE (a phone photo
//     is two or three times that, and megabytes);
//   - a small version made for grids (THUMB_SIDE), named the way a site's
//     other small versions are;
//   - turned the right way up (a phone stores "which way is up" beside the
//     picture; the browser applies it when it reads the file).
// So an upload is a few hundred KB, no server resizes anything, and the
// request stays under what a deployment accepts (POST /api/devenv/media).
//
// A photo that is already small enough is sent exactly as it is, so it is
// not compressed a second time.






// The longest side of a photo as it is stored, and of its small version.
const LONGEST_SIDE = 2000;
const THUMB_SIDE = 300;

// A photo this small and no bigger than LONGEST_SIDE is sent as it is.
const KEEP_AS_IS_BYTES = 1.5 * 1024 * 1024;

// What the server accepts for the photo after sizing (route.ts).
const MOST_PHOTO_BYTES = 4 * 1024 * 1024;

export const PHOTO_KINDS = ["image/jpeg", "image/png", "image/webp"];
const JPEG_QUALITY = 0.86;




export type ReadyPhoto = {
	name: string;
	mime: string;
	blob: Blob;
	width: number;
	height: number;
	thumb: { blob: Blob; width: number; height: number } | null;
	// For the note under the preview.
	originalBytes: number;
	previewUrl: string;
	thumbUrl: string;
};


// The picture drawn at a size, as a file of the kind asked for. A browser
// that cannot write that kind (WebP, in some) writes a PNG instead; the
// caller checks.
function draw(bitmap: ImageBitmap, width: number, height: number, mime: string): Promise<Blob | null> {
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext("2d");
	if (!context) {
		return Promise.resolve(null);
	}
	context.imageSmoothingQuality = "high";
	context.drawImage(bitmap, 0, 0, width, height);
	return new Promise((resolve) => canvas.toBlob(resolve, mime, JPEG_QUALITY));
}


// Make a chosen file ready to send. Throws an Error with words for the user.
export async function makeReady(file: File): Promise<ReadyPhoto> {

	if (!PHOTO_KINDS.includes(file.type)) {
		throw new Error("Photos have to be JPEG, PNG or WebP images.");
	}

	let bitmap: ImageBitmap;
	try {
		bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
	} catch {
		throw new Error("That file could not be read as a photo.");
	}

	try {

		const longest = Math.max(bitmap.width, bitmap.height);
		const scale = Math.min(1, LONGEST_SIDE / longest);
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));

		let mime = file.type;
		let blob: Blob | null = scale === 1 && file.size <= KEEP_AS_IS_BYTES ? file : await draw(bitmap, width, height, mime);
		// The browser could not write that kind: a JPEG it always can.
		if (blob && blob !== file && blob.type !== mime) {
			mime = "image/jpeg";
			blob = await draw(bitmap, width, height, mime);
		}
		if (!blob) {
			throw new Error("That photo could not be made ready to upload.");
		}
		if (blob.size > MOST_PHOTO_BYTES) {
			throw new Error(
				mime === "image/png"
					? "That image is too large to upload as a PNG. Save it as a JPEG and try again."
					: "That photo is too large to upload."
			);
		}

		// The small version, only when it would really be smaller.
		let thumb: ReadyPhoto["thumb"] = null;
		if (longest > THUMB_SIDE) {
			const small = THUMB_SIDE / longest;
			const smallWidth = Math.max(1, Math.round(bitmap.width * small));
			const smallHeight = Math.max(1, Math.round(bitmap.height * small));
			const smallBlob = await draw(bitmap, smallWidth, smallHeight, mime);
			if (smallBlob && smallBlob.type === mime) {
				thumb = { blob: smallBlob, width: smallWidth, height: smallHeight };
			}
		}

		const previewUrl = URL.createObjectURL(blob);
		return {
			name: file.name,
			mime,
			blob,
			width,
			height,
			thumb,
			originalBytes: file.size,
			previewUrl,
			thumbUrl: thumb ? URL.createObjectURL(thumb.blob) : previewUrl,
		};

	} finally {
		bitmap.close();
	}

}






// Send a photo that is ready to the site (POST /api/devenv/media). It lands
// in the site's photo library as an unpublished change; the file itself goes
// to the site's uploads folder, or, for a site that keeps its media in the
// shared bucket, to the bucket (no file is written into the site then).
// Answers the photo's address on the site, or the reason it was refused.
export async function sendPhoto(
	repoName: string,
	ready: ReadyPhoto,
	alt: string
): Promise<{ ok: true; id: number; path: string; previewUrl: string | null; mediaUrl: string | null } | { ok: false; error: string; field: string | null }> {

	const form = new FormData();
	form.set("repoName", repoName);
	form.set("alt", alt);
	form.set("width", String(ready.width));
	form.set("height", String(ready.height));
	form.set("file", new File([ready.blob], ready.name, { type: ready.mime }));
	if (ready.thumb) {
		form.set("thumb", new File([ready.thumb.blob], ready.name, { type: ready.mime }));
		form.set("thumbWidth", String(ready.thumb.width));
		form.set("thumbHeight", String(ready.thumb.height));
	}

	try {
		const response = await fetch("/api/devenv/media", { method: "POST", body: form });
		const result = await response.json().catch(() => ({}));
		if (!response.ok || !result.ok) {
			return { ok: false, error: result.error || "The photo could not be uploaded. Nothing was changed.", field: result.field ?? null };
		}
		// mediaUrl: the photo's own address in the media bucket, when the site
		// keeps its media there (it has no file in the site's folders then).
		return { ok: true, id: result.id, path: result.path, previewUrl: result.previewUrl ?? null, mediaUrl: result.mediaUrl ?? null };
	} catch {
		return { ok: false, error: "The photo could not be uploaded. Nothing was changed.", field: null };
	}

}




// A description to start a photo with, from its file's name:
// "kitchen_after-2.JPG" -> "Kitchen after 2". Something a person can read
// until a better one is written.
export function altFromFileName(name: string) {
	const words = name.replace(/\.[A-Za-z0-9]+$/, "").replace(/[-_.]+/g, " ").replace(/\s+/g, " ").trim();
	if (!words || !/[A-Za-z]/.test(words)) {
		return "Uploaded image";
	}
	return (words[0].toUpperCase() + words.slice(1)).slice(0, 300);
}
