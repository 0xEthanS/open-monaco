// @/app/api/devenv/errors/route.ts
//
// Errors the previewed site raised in a user's browser, sent by RendererV2
// (the bridge inside the preview reports them with PREVIEW_ERROR).
//   POST { repoName, errors: [{ kind, message, path }] } -> { ok: true }
//
// They are saved to the PreviewError table (one row per distinct error per
// site, with a count) and shown on the admin dashboard. This is the signal a
// self-healing step would act on. Hydration warnings that are about
// something outside the site are left out (lib/preview-errors.ts).

import { createHash } from "node:crypto";

import { authorizeRepo } from "@/app/api/devenv/authorize";
import { recordPreviewErrors } from "@/lib/db/queries";
import { addedFromOutsideTheSite } from "@/lib/preview-errors";






const MAX_ERRORS_PER_REQUEST = 20;






export async function POST(request: Request) {


	const { repoName, errors } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	const list = Array.isArray(errors) ? errors.slice(0, MAX_ERRORS_PER_REQUEST) : [];


	// One entry per fingerprint: a single insert can't update the same row twice.
	const unique = new Map<string, { fingerprint: string; kind: string; path: string; message: string }>();
	for (const entry of list) {
		const kind = String(entry?.kind ?? "").slice(0, 40);
		const path = String(entry?.path ?? "").slice(0, 300);
		const message = String(entry?.message ?? "").slice(0, 2000);
		if (!message) {
			continue;
		}

		// Not the site's: React finding attributes on <html> or <body> that a
		// browser extension or the editor's own picker put there before the
		// page hydrated (lib/preview-errors.ts). Never recorded.
		if (addedFromOutsideTheSite(message)) {
			continue;
		}
		//console.log("---------- Preview Error: ", { repoName: authorized.repoName, kind, path, message });
		const fingerprint = createHash("sha256").update([kind, path, message].join("\n")).digest("hex");
		unique.set(fingerprint, { fingerprint, kind, path, message });
	}


	try {
		await recordPreviewErrors({
			repoName: authorized.repoName,
			userId: authorized.userId,
			errors: [...unique.values()],
		});
	} catch (error) {
		// Reporting must never break the preview for the viewer.
		console.log("---------- Preview Error Save Failed: ", error);
		return Response.json({ ok: false });
	}


	return Response.json({ ok: true });


}
