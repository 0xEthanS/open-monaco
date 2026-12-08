"use client";

// @/components/blog/post-list.tsx
//
// The site's blog posts, on the dashboard (/dashboard/blog?site=): newest
// first, with a search box, so a post can be found and opened for editing.
// The form a post opens in is components/blog/post-form.tsx (its edit mode),
// the same one the editor's "Edit post" button opens.
//
// The whole list is read once (loadBlogPosts, which wakes the site's
// environment, so the first read can take a few seconds) and searched here
// in the browser.

import * as React from "react";
import Link from "next/link";
import { MoreHorizontal, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { loadBlogPosts } from "@/app/dashboard/blog/actions";
import type { BlogPostListItem } from "@/services/dev-environment/types";






// How many rows show before "Show more". A search looks through every post,
// not only the ones showing.
const PAGE_SIZE = 30;

// The same words the page tree uses for a page with unpublished changes.
const CHANGE_LABEL = { added: "New", modified: "Edited" } as const;
const CHANGE_TITLE = {
	added: "Added since the last publish: not on your live website yet",
	modified: "Changed since the last publish",
} as const;




// "Mar 2, 2026". The site stores a post's date as local time with no zone,
// so only the day is shown and it is read as written.
function postDay(date: string) {
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
	if (!match) {
		return "";
	}
	return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(undefined, { dateStyle: "medium" });
}


// Where a post opens: the edit form, and the editor with the preview on it.
export function editPostHref(repoName: string, path: string) {
	return `/dashboard/blog?site=${encodeURIComponent(repoName)}&post=${encodeURIComponent(path)}`;
}

export function openInEditorHref(repoName: string, path: string) {
	return `/dashboard/chat?site=${encodeURIComponent(repoName)}&preview=${encodeURIComponent(path)}`;
}

export function newPostHref(repoName: string) {
	return `/dashboard/blog?site=${encodeURIComponent(repoName)}&new=1`;
}






export function PostList({ repoName }: { repoName: string }) {


	const [posts, setPosts] = React.useState<BlogPostListItem[] | null>(null);
	const [loadError, setLoadError] = React.useState<string | null>(null);
	const [search, setSearch] = React.useState("");
	const [showing, setShowing] = React.useState(PAGE_SIZE);


	React.useEffect(() => {
		let cancelled = false;
		loadBlogPosts(repoName)
			.then((result) => {
				if (cancelled) return;
				if (result.ok) setPosts(result.posts);
				else setLoadError(result.error);
			})
			.catch(() => {
				if (!cancelled) setLoadError("Couldn't load this site's blog posts.");
			});
		return () => {
			cancelled = true;
		};
	}, [repoName]);




	if (loadError) {
		return (
			<Card className="shadow-none">
				<CardContent className="py-10 text-center">
					<p className="font-medium">Blog posts aren't available for this site.</p>
					<p className="mt-1 text-sm text-muted-foreground">{loadError}</p>
				</CardContent>
			</Card>
		);
	}

	if (!posts) {
		return (
			<div className="flex flex-col gap-3">
				<Skeleton className="h-10 w-full max-w-sm" />
				<Skeleton className="h-14 w-full" />
				<Skeleton className="h-14 w-full" />
				<Skeleton className="h-14 w-full" />
				<p className="text-sm text-muted-foreground">Opening your site's environment…</p>
			</div>
		);
	}


	const wanted = search.trim().toLowerCase();
	const matching = wanted ? posts.filter((post) => post.title.toLowerCase().includes(wanted)) : posts;
	const visible = matching.slice(0, showing);


	return (
		<div className="flex flex-col gap-4">


			{/* Search, the count and New post */}
			<div className="flex flex-wrap items-center gap-3">

				<div className="relative min-w-0 flex-1 basis-64">
					<Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
					<Input
						aria-label="Search posts by title"
						className="pl-9"
						data-testid="post-search"
						onChange={(event) => {
							setSearch(event.target.value);
							setShowing(PAGE_SIZE);
						}}
						placeholder="Search posts by title"
						value={search}
					/>
				</div>

				<span className="text-sm tabular-nums text-muted-foreground" data-testid="post-count">
					{wanted ? `${matching.length} of ${posts.length}` : posts.length} {posts.length === 1 ? "post" : "posts"}
				</span>

				<Button asChild data-testid="new-post-button">
					<Link href={newPostHref(repoName)}>New post</Link>
				</Button>

			</div>


			{posts.length === 0 && (
				<Card className="shadow-none">
					<CardContent className="py-10 text-center">
						<p className="font-medium">No posts yet</p>
						<p className="mt-1 text-sm text-muted-foreground">Write your first one with New post.</p>
					</CardContent>
				</Card>
			)}

			{posts.length > 0 && matching.length === 0 && (
				<p className="py-6 text-center text-sm text-muted-foreground">
					No post's title matches "{search.trim()}".
				</p>
			)}


			{visible.length > 0 && (
				<ul className="flex flex-col divide-y overflow-hidden rounded-md border border-secondary bg-card dark:border-card" data-testid="post-list">
					{visible.map((post) => (
						<li className="group relative flex items-center gap-3 px-4 py-3 transition-colors duration-150 hover:bg-muted/50" data-testid="post-row" key={post.path}>

							{/* The whole row opens the post for editing */}
							<Link
								className="flex min-w-0 flex-1 flex-col gap-0.5 focus-visible:outline-none after:absolute after:inset-0 focus-visible:after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
								href={editPostHref(repoName, post.path)}
							>
								<span className="flex min-w-0 items-center gap-2">
									<span className="truncate font-medium">{post.title || post.path}</span>
									{post.change && (
										<span
											className={cn(
												"shrink-0 rounded px-1.5 text-[10px] font-medium leading-4",
												post.change === "added" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-amber-500/10 text-amber-700 dark:text-amber-400"
											)}
											data-testid="post-change"
											title={CHANGE_TITLE[post.change]}
										>
											{CHANGE_LABEL[post.change]}
										</span>
									)}
								</span>
								<span className="truncate text-xs text-muted-foreground">
									{[postDay(post.date), post.categories.join(", ")].filter(Boolean).join(" · ")}
								</span>
							</Link>

							{/* Above the row's link, so it gets its own clicks */}
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										aria-label={`Actions for ${post.title || post.path}`}
										className="relative z-10 size-8 shrink-0"
										data-testid="post-row-menu"
										size="icon"
										variant="ghost"
									>
										<MoreHorizontal className="size-4" />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem asChild>
										<Link href={editPostHref(repoName, post.path)}>Edit</Link>
									</DropdownMenuItem>
									<DropdownMenuItem asChild>
										<Link data-testid="post-open-in-editor" href={openInEditorHref(repoName, post.path)}>Open in editor</Link>
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>

						</li>
					))}
				</ul>
			)}


			{matching.length > showing && (
				<Button
					className="self-center"
					data-testid="post-show-more"
					onClick={() => setShowing((count) => count + PAGE_SIZE)}
					variant="outline"
				>
					Show more ({matching.length - showing} left)
				</Button>
			)}


		</div>
	);
}
