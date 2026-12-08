// @/services/media-storage/index.ts
//
// The shared media bucket (Cloudflare R2), for sites whose images are not in
// their repository. citrus-graft puts a migrated site's media there
// (`migrate media-upload`); this is how the Harness adds one more photo to it
// (the Photos page, and an image attached in the chat).
//
// A site that keeps its media there says so in its own files:
// content/media-stored.json, { base, prefixes, files }. The site serves each
// file at its own address (/wp-content/uploads/x.jpg) by rewriting it to
// <base>/wp-content/uploads/x.jpg, so an object's key is always
// <the site's folder>/<the address>, and the site's folder is its repo name.
//
// The bucket's keys stay here, on the Harness server. They are never sent
// into a sandbox: a sandbox runs the coding agent and the site's own code.
//
// Settings (.env.local, and the deployment's environment):
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY   an R2 API token with object read and write
//   R2_BUCKET                                               the bucket's name
//   MEDIA_BASE_URL                                          the address the bucket is served at

import "server-only";
import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";






export type MediaStorageResult = { ok: true } | { ok: false; error: string };


// A year, and never revalidated: an upload's address is never reused for a
// different file (the Photos helper picks a free one). Same as citrus-graft.
const CACHE_CONTROL = "public, max-age=31536000, immutable";


type Settings = {
	accountId: string;
	accessKeyId: string;
	secretAccessKey: string;
	bucket: string;
	baseUrl: string;
};


// The only place the bucket's settings are read.
function settings(): Settings | null {


	const read = {
		accountId: process.env.R2_ACCOUNT_ID ?? "",
		accessKeyId: process.env.R2_ACCESS_KEY_ID ?? "",
		secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? "",
		bucket: process.env.R2_BUCKET ?? "",
		baseUrl: (process.env.MEDIA_BASE_URL ?? "").replace(/\/+$/, ""),
	};

	if (!read.accountId || !read.accessKeyId || !read.secretAccessKey || !read.bucket || !read.baseUrl) {
		return null;
	}

	return read;


}


let client: S3Client | null = null;

function bucketClient(config: Settings): S3Client {
	client ??= new S3Client({
		region: "auto",
		endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
		credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
	});
	return client;
}


const NOT_SET_UP = "Photo storage is not set up on this server, so the photo was not added.";


// Whether this server can put a photo in the bucket at all.
export function mediaStorageReady(): boolean {
	return settings() !== null;
}


// The host the bucket is served at ("media.example.com"), for telling the
// storage's address apart from any other when a page is checked. "" when the
// bucket is not set up here.
export function mediaStorageHost(): string {
	const config = settings();
	if (!config) {
		return "";
	}
	try {
		return new URL(config.baseUrl).host.toLowerCase();
	} catch {
		return "";
	}
}


// Where a site's media is served from: "<the bucket's address>/<its folder>".
// What a site's own content/media-stored.json must name as its `base` before
// anything is uploaded for it.
export function siteMediaBase(repoName: string): string | null {
	const config = settings();
	return config ? `${config.baseUrl}/${repoName}` : null;
}


// An object's key: the site's folder, then the address the site serves the
// file at. Both are checked here as well as by the caller, since together
// they decide where in a shared bucket a file lands.
function keyFor(repoName: string, address: string): string | null {


	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(repoName)) {
		return null;
	}

	if (!/^\/[\w./-]+$/.test(address) || address.includes("..") || address.includes("//")) {
		return null;
	}

	return `${repoName}${address}`;


}






// Put one file of a site's in the bucket, at the address the site will serve
// it from.
export async function putSiteMedia(
	{
		repoName,
		address,
		content,
		mime,
	}: {
		repoName: string;
		address: string;
		content: Uint8Array;
		mime: string;
	}
): Promise<MediaStorageResult> {


	const config = settings();
	if (!config) {
		return { ok: false, error: NOT_SET_UP };
	}

	const key = keyFor(repoName, address);
	if (!key) {
		return { ok: false, error: "That is not somewhere a photo can be added." };
	}


	try {

		await bucketClient(config).send(new PutObjectCommand({
			Bucket: config.bucket,
			Key: key,
			Body: content,
			ContentType: mime,
			CacheControl: CACHE_CONTROL,
		}));

		return { ok: true };

	} catch (error) {
		console.log("---------- Media Storage Put Error (key): ", key, error);
		return { ok: false, error: "The photo could not be stored. Try again." };
	}


}


// Take a file back out: only for an upload that could not then be recorded,
// so nothing is left in the bucket that no site knows about. A failure here
// is logged and otherwise ignored (the object is unreferenced either way).
export async function removeSiteMedia({ repoName, address }: { repoName: string; address: string }): Promise<void> {


	const config = settings();
	const key = keyFor(repoName, address);
	if (!config || !key) {
		return;
	}


	try {
		await bucketClient(config).send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
	} catch (error) {
		console.log("---------- Media Storage Remove Error (key): ", key, error);
	}


}
