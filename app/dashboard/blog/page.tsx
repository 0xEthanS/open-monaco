// @/app/dashboard/blog/page.tsx

import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { userOwnsRepo } from "@/lib/db/queries";
import { PostForm } from "@/components/blog/post-form";
import { PostEdit } from "@/components/blog/post-edit";
import { PostList } from "@/components/blog/post-list";






// Adding a post wakes the site's environment and writes into it, which can
// take a while on a cold start.
export const maxDuration = 120;






export default async function Page({
	searchParams,
}:{
	searchParams: Promise<{ [key: string]: string }>;
}) {


	const repoName = (await searchParams).site;

	const session = await auth();

	if (!session?.user || !repoName) {
		notFound();
	}

	if (
		!isAdmin(session) &&
		!(await userOwnsRepo({ userId: session.user.id, repoName }))
	) {
		notFound();
	}




	// Three views at one address:
	//   ?site=X                 the list of the site's posts
	//   ?site=X&new=1           the form, empty: a new post
	//   ?site=X&post=/address/  the form on a post the site already has
	const params = await searchParams;
	const postPath = typeof params.post === "string" && params.post.startsWith("/") && params.post.length <= 500 ? params.post : null;
	const view: "list" | "new" | "edit" = postPath ? "edit" : params.new ? "new" : "list";

	const siteHref = `/dashboard/pages?site=${encodeURIComponent(repoName)}`;
	const listHref = `/dashboard/blog?site=${encodeURIComponent(repoName)}`;




	return (
		<div>




			<div className="mb-6">

				{/* The list goes back to the site; the two forms go back to the list */}
				<Link
					href={view === "list" ? siteHref : listHref}
					className="text-sm text-muted-foreground transition-colors hover:text-foreground"
				>
					← {view === "list" ? repoName : "All posts"}
				</Link>

				<h1 className="mt-2 text-2xl font-medium">
					{view === "list" ? "Blog posts" : view === "new" ? "Add a blog post" : "Edit blog post"}
				</h1>

				<p className="text-muted-foreground">
					{view === "list" && "Find a post to edit, or write a new one. Changes stay unpublished until you publish them."}
					{view === "new" && "Write a post and add it to your site. It stays unpublished until you publish your changes."}
					{view === "edit" && "Change the post and save. Your live website only changes when you publish."}
				</p>

			</div>




			{view === "list" && <PostList repoName={repoName} />}

			{view === "new" && <PostForm repoName={repoName} />}

			{view === "edit" && postPath && <PostEdit path={postPath} repoName={repoName} />}




		</div>
	);
}
