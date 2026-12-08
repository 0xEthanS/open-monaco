// @/app/api/devenv/blog/route.ts
//
// Is the page the preview is showing a blog post?
//   GET ?site=<repo>&path=</address/> -> { blog, post: { path, title } | null }
//
// The editor asks this for every page the preview lands on, to show its
// "Edit post" pill on blog posts. `blog: false` is a site with no blog set
// up. It never wakes a stopped sandbox. Reading a post's fields and saving
// an edit are server actions (app/dashboard/blog/actions.ts).

import type { NextRequest } from "next/server";

import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import { findBlogPost } from "@/services/dev-environment";






export async function GET(request: NextRequest) {


	const authorized = await authorizeRepo(request.nextUrl.searchParams.get("site"));
	if ("error" in authorized) {
		return authorized.error;
	}


	// An address on the site, and nothing else: it is looked up in the
	// site's route table, never opened.
	const path = request.nextUrl.searchParams.get("path") ?? "";
	if (!path.startsWith("/") || path.length > 500) {
		return Response.json({ blog: true, post: null });
	}


	try {
		return Response.json(await findBlogPost(authorized.repoName, path));
	} catch (error) {
		return errorResponse(error);
	}


}
