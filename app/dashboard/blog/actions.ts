// @/app/dashboard/blog/actions.ts
"use server";

import { z } from "zod";
import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { userOwnsRepo } from "@/lib/db/queries";
import { markdownToStandardBody } from "@/lib/blog/standard-body";
import { addBlogPost, getBlogInfo, getBlogPost, listBlogPosts, updateBlogPost } from "@/services/dev-environment";
import type { BlogInfo, BlogPostDetails, BlogPostListItem, BlogResult } from "@/services/dev-environment/types";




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




// What the form needs before it can be filled in: the site's categories, tags
// and authors. Answers { ok: false } for a site that has no blog set up.
export async function loadBlogInfo(repoName: string): Promise<BlogResult<BlogInfo>> {
	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, error: "You don't have access to this site." };
	}

	try {
		return await getBlogInfo(authorized.repoName);
	} catch (error) {
		console.log("---------- Blog Info Error: ", error);
		return { ok: false, error: "Couldn't reach the site's environment. Try again in a moment." };
	}
}




const postSchema = z.object({
	repoName: z.string().min(1),
	title: z.string().trim().min(1, "The post needs a title.").max(200),
	slug: z.string().trim().max(120).optional(),
	// Written in Markdown; converted to HTML here before it goes to the site.
	body: z.string().trim().min(1, "The post needs some content.").max(200_000),
	excerpt: z.string().trim().max(1000).optional(),
	categories: z.array(z.string()).max(20),
	tags: z.array(z.string()).max(40),
	author: z.string().trim().max(120).optional(),
	imageSrc: z.string().trim().max(600).optional(),
	imageAlt: z.string().trim().max(300).optional(),
	seoTitle: z.string().trim().max(200).optional(),
	seoDescription: z.string().trim().max(400).optional(),
});


export type CreatePostState = {
	status: "idle" | "success" | "error";
	message?: string;
	// The form field the message is about, when there is one.
	field?: string | null;
	path?: string;
	url?: string;
};


// (toStandardBody, which turns the Markdown converter's HTML into the shape
// a site stores, now lives in lib/blog/standard-body.ts: the edit form uses
// it in the browser too.)




function list(value: FormDataEntryValue | null): string[] {
	try {
		const parsed: unknown = JSON.parse(String(value ?? "[]"));
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
	} catch {
		return [];
	}
}


// Add a post to the site's working copy. It lands as an unpublished change,
// exactly like an edit made through chat: Publish is what puts it live.
export async function createBlogPost(
	_prev: CreatePostState,
	formData: FormData
): Promise<CreatePostState> {
	const authorized = await authorize(formData.get("repoName"));
	if (!authorized) {
		return { status: "error", message: "You don't have access to this site." };
	}

	const parsed = postSchema.safeParse({
		repoName: authorized.repoName,
		title: formData.get("title") ?? "",
		slug: formData.get("slug") ?? undefined,
		body: formData.get("body") ?? "",
		excerpt: formData.get("excerpt") ?? undefined,
		categories: list(formData.get("categories")),
		tags: list(formData.get("tags")),
		author: formData.get("author") ?? undefined,
		imageSrc: formData.get("imageSrc") ?? undefined,
		imageAlt: formData.get("imageAlt") ?? undefined,
		seoTitle: formData.get("seoTitle") ?? undefined,
		seoDescription: formData.get("seoDescription") ?? undefined,
	});
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return { status: "error", message: issue.message, field: String(issue.path[0] ?? "") };
	}
	const post = parsed.data;

	try {
		const html = await markdownToStandardBody(post.body);

		const result = await addBlogPost({
			repoName: authorized.repoName,
			owner: authorized.userId,
			post: {
				title: post.title,
				slug: post.slug || undefined,
				html,
				excerpt: post.excerpt || undefined,
				categories: post.categories,
				tags: post.tags,
				author: post.author || undefined,
				featuredImage: post.imageSrc ? { src: post.imageSrc, alt: post.imageAlt ?? "" } : null,
				seoTitle: post.seoTitle || undefined,
				seoDescription: post.seoDescription || undefined,
			},
		});

		if (!result.ok) {
			return { status: "error", message: result.error, field: result.field ?? null };
		}

		return {
			status: "success",
			message: `"${result.title}" was added to the site as an unpublished change.`,
			path: result.path,
			url: result.url,
		};
	} catch (error) {
		console.log("---------- Blog Post Error: ", error);
		return { status: "error", message: "The post could not be added. Nothing was changed on the site." };
	}
}






// ============================================
// Editing a post the site already has
// ============================================
// The editor's "Edit post" pill opens the same form on an existing post.

// Every post the site has, for the dashboard's list (/dashboard/blog).
// Answers { ok: false } for a site that has no blog set up.
export async function loadBlogPosts(repoName: string): Promise<BlogResult<{ posts: BlogPostListItem[] }>> {
	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, error: "You don't have access to this site." };
	}

	try {
		return await listBlogPosts(authorized.repoName);
	} catch (error) {
		console.log("---------- Blog Posts Load Error: ", error);
		return { ok: false, error: "Couldn't reach the site's environment. Try again in a moment." };
	}
}




// The post's fields, to fill the form in.
export async function loadBlogPost(repoName: string, path: string): Promise<BlogResult<{ post: BlogPostDetails }>> {
	const authorized = await authorize(repoName);
	if (!authorized) {
		return { ok: false, error: "You don't have access to this site." };
	}
	if (typeof path !== "string" || !path.startsWith("/") || path.length > 500) {
		return { ok: false, error: "That is not a post's address." };
	}

	try {
		return await getBlogPost(authorized.repoName, path);
	} catch (error) {
		console.log("---------- Blog Post Load Error: ", error);
		return { ok: false, error: "Couldn't reach the site's environment. Try again in a moment." };
	}
}




// The form sends every field, plus which of the optional ones were really
// changed ("changed", a JSON list of field names). Only those are passed on,
// so a field nobody touched is kept on the site exactly as it is. The body
// matters most: it is stored as HTML and edited as Markdown, and a body that
// was not edited must never be rewritten by that round trip.
//
// The optional fields have no length limit here on purpose. The form sends
// them all, and a migrated post can already hold more than a new post is
// allowed (a 230-character search title, on the test site): a limit here
// refused the whole save over a field nobody had touched. The limits a new
// post has are applied below, only to the fields that were changed.
const updateSchema = z.object({
	path: z.string().startsWith("/").max(500),
	title: z.string().trim().min(1, "The post needs a title.").max(200, "The title is too long (200 characters at most)."),
	body: z.string().trim().max(200_000, "The post is too long."),
	excerpt: z.string().trim().max(20_000),
	categories: z.array(z.string()).max(20),
	tags: z.array(z.string()).max(40),
	imageSrc: z.string().trim().max(5000),
	imageAlt: z.string().trim().max(5000),
	seoTitle: z.string().trim().max(5000),
	seoDescription: z.string().trim().max(20_000),
	changed: z.array(z.string()).max(20),
});

// The same limits a new post has (postSchema), by form field.
const CHANGED_FIELD_LIMITS: { field: string; key: "excerpt" | "seoTitle" | "seoDescription" | "imageSrc" | "imageAlt"; max: number; name: string }[] = [
	{ field: "excerpt", key: "excerpt", max: 1000, name: "The excerpt" },
	{ field: "seoTitle", key: "seoTitle", max: 200, name: "The search title" },
	{ field: "seoDescription", key: "seoDescription", max: 400, name: "The search description" },
	{ field: "image", key: "imageSrc", max: 600, name: "The image address" },
	{ field: "image", key: "imageAlt", max: 300, name: "The image description" },
];


// Save an edit to a post. It lands as an unpublished change and one undo
// step, like every other edit: Publish is what puts it live.
export async function saveBlogPost(
	_prev: CreatePostState,
	formData: FormData
): Promise<CreatePostState> {
	const authorized = await authorize(formData.get("repoName"));
	if (!authorized) {
		return { status: "error", message: "You don't have access to this site." };
	}

	const parsed = updateSchema.safeParse({
		path: formData.get("path") ?? "",
		title: formData.get("title") ?? "",
		body: formData.get("body") ?? "",
		excerpt: formData.get("excerpt") ?? "",
		categories: list(formData.get("categories")),
		tags: list(formData.get("tags")),
		imageSrc: formData.get("imageSrc") ?? "",
		imageAlt: formData.get("imageAlt") ?? "",
		seoTitle: formData.get("seoTitle") ?? "",
		seoDescription: formData.get("seoDescription") ?? "",
		changed: list(formData.get("changed")),
	});
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return { status: "error", message: issue.message, field: String(issue.path[0] ?? "") };
	}
	const post = parsed.data;
	const changed = (field: string) => post.changed.includes(field);

	if (changed("body") && !post.body) {
		return { status: "error", message: "The post needs some content.", field: "body" };
	}
	for (const limit of CHANGED_FIELD_LIMITS) {
		if (changed(limit.field) && post[limit.key].length > limit.max) {
			return { status: "error", message: `${limit.name} is too long (${limit.max} characters at most).`, field: limit.field === "image" ? "featuredImage" : limit.key };
		}
	}

	try {
		const result = await updateBlogPost({
			repoName: authorized.repoName,
			owner: authorized.userId,
			post: {
				path: post.path,
				title: post.title,
				categories: post.categories,
				tags: post.tags,
				html: changed("body") ? await markdownToStandardBody(post.body) : undefined,
				excerpt: changed("excerpt") ? post.excerpt : undefined,
				seoTitle: changed("seoTitle") ? post.seoTitle : undefined,
				seoDescription: changed("seoDescription") ? post.seoDescription : undefined,
				featuredImage: changed("image")
					? (post.imageSrc ? { src: post.imageSrc, alt: post.imageAlt } : null)
					: undefined,
			},
		});

		if (!result.ok) {
			return { status: "error", message: result.error, field: result.field ?? null };
		}

		return {
			status: "success",
			message: result.unchanged
				? "Nothing was changed, so nothing was saved."
				: `"${result.title}" was saved as an unpublished change.`,
			path: result.path,
			url: result.url,
		};
	} catch (error) {
		console.log("---------- Blog Post Update Error: ", error);
		return { status: "error", message: "The post could not be saved. Nothing was changed on the site." };
	}
}
