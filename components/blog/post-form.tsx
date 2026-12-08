"use client";

import * as React from "react";
import { useActionState } from "react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
	createBlogPost,
	loadBlogInfo,
	loadBlogPost,
	saveBlogPost,
	type CreatePostState,
} from "@/app/dashboard/blog/actions";
import { editableBody, htmlToText } from "@/lib/blog/html-to-markdown";
import type { BlogInfo } from "@/services/dev-environment/types";




type Draft = {
	title: string;
	slug: string;
	// True once the permalink has been typed by hand; until then it follows the title.
	slugEdited: boolean;
	body: string;
	excerpt: string;
	categories: string[];
	tags: string[];
	author: string;
	imageSrc: string;
	imageAlt: string;
	seoTitle: string;
	seoDescription: string;
};

const EMPTY: Draft = {
	title: "",
	slug: "",
	slugEdited: false,
	body: "",
	excerpt: "",
	categories: [],
	tags: [],
	author: "",
	imageSrc: "",
	imageAlt: "",
	seoTitle: "",
	seoDescription: "",
};

const initialState: CreatePostState = { status: "idle" };


// The same rule the site-side helper applies, so the permalink shown here is
// the one the post will get.
function slugify(value: string) {
	return value
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/&/g, " and ")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 90)
		.replace(/-+$/g, "");
}




// Edit mode: the form opens on a post the site already has (the editor's
// "Edit post" pill, see components/chat/chat.tsx) instead of an empty one.
//   - The address, date and author are not editable.
//   - Only the fields that were really changed are sent (the hidden
//     "changed" input), so a field nobody touched stays exactly as the site
//     has it.
//   - The body is stored as HTML and edited here as Markdown. If turning it
//     into Markdown and back would change it (lib/blog/html-to-markdown.ts),
//     the content box is locked and the body is never sent.
//   - No draft is kept in the browser: the fields come from the site.
export type PostFormEdit = {
	// The post's address, as the preview shows it.
	path: string;
	onSaved: (result: { title: string; path: string; message: string }) => void;
	onCancel?: () => void;
};




export function PostForm({ repoName, edit }: { repoName: string; edit?: PostFormEdit }) {
	const draftKey = `harness:blog-draft:${repoName}`;

	const [info, setInfo] = React.useState<BlogInfo | null>(null);
	const [loadError, setLoadError] = React.useState<string | null>(null);
	const [draft, setDraft] = React.useState<Draft>(EMPTY);
	const [restored, setRestored] = React.useState(false);
	const [tagFilter, setTagFilter] = React.useState("");
	const [state, formAction, isPending] = useActionState(edit ? saveBlogPost : createBlogPost, initialState);

	// Edit mode: the post as it was loaded, to tell which fields changed;
	// whether its body can be edited here; and when it was written.
	const [original, setOriginal] = React.useState<Draft | null>(null);
	const [bodyLocked, setBodyLocked] = React.useState(false);
	const [postDate, setPostDate] = React.useState("");
	const editPath = edit?.path;


	// The site's categories, tags and authors. This wakes the site's
	// environment, so it can take a few seconds the first time.
	React.useEffect(() => {
		let cancelled = false;
		loadBlogInfo(repoName)
			.then((result) => {
				if (cancelled) return;
				if (result.ok) setInfo(result);
				else setLoadError(result.error);
			})
			.catch(() => {
				if (!cancelled) setLoadError("Couldn't load this site's blog settings.");
			});
		return () => {
			cancelled = true;
		};
	}, [repoName]);


	// Edit mode: the post's own fields, once.
	React.useEffect(() => {
		if (!editPath) return;
		let cancelled = false;
		loadBlogPost(repoName, editPath)
			.then(async (result) => {
				if (cancelled) return;
				if (!result.ok) {
					setLoadError(result.error);
					return;
				}
				const post = result.post;
				const body = post.standard ? await editableBody(post.html) : { editable: false as const };
				if (cancelled) return;
				const loaded: Draft = {
					...EMPTY,
					title: post.title,
					body: body.editable ? body.markdown : "",
					excerpt: htmlToText(post.excerptHtml),
					categories: post.categories,
					tags: post.tags,
					author: post.author,
					imageSrc: post.featuredImage?.src ?? "",
					imageAlt: post.featuredImage?.alt ?? "",
					seoTitle: post.seoTitle,
					seoDescription: post.seoDescription,
				};
				setBodyLocked(!body.editable);
				setPostDate(post.date);
				setDraft(loaded);
				setOriginal(loaded);
			})
			.catch(() => {
				if (!cancelled) setLoadError("Couldn't load this post.");
			});
		return () => {
			cancelled = true;
		};
	}, [repoName, editPath]);


	// The draft is kept in this browser until the post is saved to the site, so
	// a closed tab or a slow environment doesn't lose what was written.
	// (Not in edit mode: there the fields come from the site.)
	React.useEffect(() => {
		if (editPath) return;
		try {
			const saved = window.localStorage.getItem(draftKey);
			if (saved) setDraft({ ...EMPTY, ...(JSON.parse(saved) as Partial<Draft>) });
		} catch {
			// No stored draft, or storage is unavailable: start empty.
		}
		setRestored(true);
	}, [draftKey]);

	React.useEffect(() => {
		if (!restored || editPath) return;
		try {
			window.localStorage.setItem(draftKey, JSON.stringify(draft));
		} catch {
			// Storage is full or blocked; the form still works.
		}
	}, [draft, draftKey, restored]);

	// Once the post is on the site the draft has done its job. In edit mode
	// the form's owner is told instead (it closes the dialog).
	const onSavedRef = React.useRef(edit?.onSaved);
	onSavedRef.current = edit?.onSaved;
	React.useEffect(() => {
		if (state.status === "success" && editPath) {
			// What was saved is now what the site has: the form compares
			// against it from here on (it stays open on the dashboard).
			setOriginal(draft);
			onSavedRef.current?.({ title: draft.title.trim(), path: state.path ?? editPath, message: state.message ?? "" });
			return;
		}
		if (state.status === "success") {
			setDraft(EMPTY);
			try {
				window.localStorage.removeItem(draftKey);
			} catch {
				// Nothing to clear.
			}
		}
		// Only when an answer arrives: not on every keystroke in the title.
		// biome-ignore lint/correctness/useExhaustiveDependencies: see above
	}, [state, draftKey]);


	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
	const toggle = (key: "categories" | "tags", slug: string) =>
		setDraft((current) => ({
			...current,
			[key]: current[key].includes(slug) ? current[key].filter((item) => item !== slug) : [...current[key], slug],
		}));

	const slug = draft.slugEdited ? slugify(draft.slug) : slugify(draft.title);
	const errorFor = (field: string) => (state.status === "error" && state.field === field ? state.message : null);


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

	if (!info || (edit && !original)) {
		return (
			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
				<div className="flex flex-col gap-4">
					<Skeleton className="h-12 w-full" />
					<Skeleton className="h-96 w-full" />
				</div>
				<div className="flex flex-col gap-4">
					<Skeleton className="h-32 w-full" />
					<Skeleton className="h-48 w-full" />
				</div>
				<p className="text-sm text-muted-foreground lg:col-span-2">{edit ? "Opening the post…" : "Opening your site's environment…"}</p>
			</div>
		);
	}


	const author = draft.author || info.defaultAuthor;

	// Edit mode: the optional fields that differ from what was loaded. Only
	// these are passed on to the site (see saveBlogPost).
	const changed = original
		? [
			!bodyLocked && draft.body !== original.body ? "body" : null,
			draft.excerpt !== original.excerpt ? "excerpt" : null,
			draft.seoTitle !== original.seoTitle ? "seoTitle" : null,
			draft.seoDescription !== original.seoDescription ? "seoDescription" : null,
			draft.imageSrc !== original.imageSrc || draft.imageAlt !== original.imageAlt ? "image" : null,
		].filter((field): field is string => field !== null)
		: [];
	const touched = original
		? changed.length > 0
			|| draft.title !== original.title
			|| JSON.stringify([...draft.categories].sort()) !== JSON.stringify([...original.categories].sort())
			|| JSON.stringify([...draft.tags].sort()) !== JSON.stringify([...original.tags].sort())
		: true;
	const permalink = edit ? `${info.origin}${edit.path}` : `${info.origin}${info.urlPattern.replace("{slug}", slug || "your-post")}`;
	const visibleTags = info.tags.filter(
		(tag) => draft.tags.includes(tag.slug) || tag.name.toLowerCase().includes(tagFilter.trim().toLowerCase())
	);

	return (
		<form action={formAction} className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
			{/* Lists and the chosen author don't come from native fields, so they
			    are mirrored into hidden inputs the action reads. */}
			<input type="hidden" name="repoName" value={repoName} />
			<input type="hidden" name="slug" value={slug} />
			<input type="hidden" name="categories" value={JSON.stringify(draft.categories)} />
			<input type="hidden" name="tags" value={JSON.stringify(draft.tags)} />
			<input type="hidden" name="author" value={author} />
			{edit && <input type="hidden" name="path" value={edit.path} />}
			{edit && <input type="hidden" name="changed" value={JSON.stringify(changed)} />}




			{/* ---------- Main column: the post itself ---------- */}
			<div className="flex min-w-0 flex-col gap-6">

				<div className="flex flex-col gap-2">
					<Label htmlFor="post-title" className="sr-only">Title</Label>
					<Input
						id="post-title"
						name="title"
						value={draft.title}
						onChange={(event) => set("title", event.target.value)}
						placeholder="Add title"
						className="h-14 text-2xl font-medium md:text-2xl"
						autoComplete="off"
						aria-invalid={Boolean(errorFor("title"))}
					/>
					<FieldError message={errorFor("title")} />

					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
						<span className="shrink-0">Permalink:</span>
						{/* A post's address never changes once it exists */}
						{edit && <span className="min-w-0 truncate" data-testid="post-address">{info.origin}{edit.path}</span>}
						{!edit && <span className="min-w-0 truncate">{info.origin}{info.urlPattern.split("{slug}")[0]}</span>}
						{!edit && <Input
							aria-label="Permalink"
							value={draft.slugEdited ? draft.slug : slug}
							onChange={(event) => setDraft((current) => ({ ...current, slug: event.target.value, slugEdited: true }))}
							className="h-7 w-64 max-w-full px-2 text-sm"
							autoComplete="off"
							autoCapitalize="off"
							spellCheck={false}
							aria-invalid={Boolean(errorFor("slug"))}
						/>}
					</div>
					<FieldError message={errorFor("slug")} />
				</div>


				<div className="flex flex-col gap-2">
					<Label htmlFor="post-body">Content</Label>
					{/* Locked (see PostFormEdit): no box to type in, only the note below */}
					{!bodyLocked && <Textarea
						id="post-body"
						name="body"
						value={draft.body}
						onChange={(event) => set("body", event.target.value)}
						placeholder={bodyLocked ? "" : "Write your post…"}
						className={cn("resize-y text-base leading-relaxed", bodyLocked ? "min-h-24" : edit ? "min-h-[20rem]" : "min-h-[28rem]")}
						aria-invalid={Boolean(errorFor("html") || errorFor("body"))}
					/>}
					{bodyLocked ? (
						<p className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground" data-testid="post-body-locked">
							This post's content has something that can't be edited here (such as an embedded video), so it is left exactly as it is. Everything else on this form can be changed. To change the content, ask the assistant in the chat.
						</p>
					) : (
						<p className="text-xs text-muted-foreground">
							Formatting uses Markdown: <code>## Heading</code>, <code>**bold**</code>, <code>- list item</code>, <code>[link text](address)</code>.
							{edit && " Images and other parts in <angle brackets> are kept as your site stores them; leave those as they are unless you mean to change them."}
						</p>
					)}
					<FieldError message={errorFor("html") ?? errorFor("body")} />
				</div>


				<Card className="shadow-none">
					<CardHeader>
						<CardTitle className="text-base font-medium">Excerpt</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-2">
						<Textarea
							name="excerpt"
							aria-label="Excerpt"
							value={draft.excerpt}
							onChange={(event) => set("excerpt", event.target.value)}
							placeholder="A short summary shown on listing pages. Leave empty to use the start of the post."
							className="min-h-20"
						/>
					</CardContent>
				</Card>


				<Card className="shadow-none">
					<CardHeader>
						<CardTitle className="text-base font-medium">Search appearance</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-4">
						<div className="flex flex-col gap-2">
							<div className="flex items-baseline justify-between">
								<Label htmlFor="seo-title">Search title</Label>
								<span className="text-xs tabular-nums text-muted-foreground">{draft.seoTitle.length} / 60</span>
							</div>
							<Input
								id="seo-title"
								name="seoTitle"
								value={draft.seoTitle}
								onChange={(event) => set("seoTitle", event.target.value)}
								placeholder={`${draft.title || "Post title"} | ${info.siteName ?? ""}`}
							/>
						</div>
						<div className="flex flex-col gap-2">
							<div className="flex items-baseline justify-between">
								<Label htmlFor="seo-description">Search description</Label>
								<span className="text-xs tabular-nums text-muted-foreground">{draft.seoDescription.length} / 155</span>
							</div>
							<Textarea
								id="seo-description"
								name="seoDescription"
								value={draft.seoDescription}
								onChange={(event) => set("seoDescription", event.target.value)}
								placeholder="Leave empty to use the excerpt."
								className="min-h-20"
							/>
						</div>
						<div className="rounded-md border bg-muted/40 p-3 text-sm">
							<p className="truncate text-xs text-muted-foreground">{permalink}</p>
							<p className="truncate font-medium text-primary">
								{draft.seoTitle || `${draft.title || "Post title"} | ${info.siteName ?? ""}`}
							</p>
							<p className="line-clamp-2 text-muted-foreground">
								{draft.seoDescription || draft.excerpt || "The start of your post will be used here."}
							</p>
						</div>
					</CardContent>
				</Card>

			</div>




			{/* ---------- Side column: publishing and filing ---------- */}
			<div className="flex flex-col gap-4">

				<Card className="shadow-none">
					<CardHeader>
						<CardTitle className="text-base font-medium">Save</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<p className="text-sm text-muted-foreground">
							{edit
								? "Saving changes the post in your editor as an unpublished change. Your live website only changes when you publish."
								: "Saving adds the post to your site as an unpublished change. Your draft is kept in this browser until then."}
						</p>
						{edit && postDate && (
							<p className="text-xs text-muted-foreground">
								First published {new Date(postDate).toLocaleDateString(undefined, { dateStyle: "medium" })}. The date and address stay the same.
							</p>
						)}
						<Button
							type="submit"
							className="transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none"
							data-testid="post-save"
							disabled={!draft.title.trim() || (!bodyLocked && !draft.body.trim()) || isPending || (Boolean(edit) && !touched)}
						>
							{edit
								? (isPending ? "Saving…" : "Save changes")
								: (isPending ? "Adding to your site…" : "Add post to site")}
						</Button>
						{edit?.onCancel && (
							<Button disabled={isPending} onClick={edit.onCancel} type="button" variant="ghost">
								Cancel
							</Button>
						)}

						{state.status === "error" && !state.field && (
							<p className="text-sm text-destructive" role="alert">{state.message}</p>
						)}
						{state.status === "error" && state.field && (
							<p className="text-sm text-destructive" role="alert">Check the highlighted field: {state.message}</p>
						)}
						{state.status === "success" && !edit && (
							<div className="flex flex-col gap-2 text-sm" role="status">
								<p className="text-emerald-600">{state.message}</p>
								<p className="text-muted-foreground">
									It will be at <span className="font-medium text-foreground">{state.path}</span> once published.
								</p>
								<Link
									href={`/dashboard/pages?site=${encodeURIComponent(repoName)}`}
									className="font-medium text-primary underline-offset-4 hover:underline"
								>
									Go to your site to preview and publish
								</Link>
								<Link
									href={`/dashboard/blog?site=${encodeURIComponent(repoName)}`}
									className="font-medium text-primary underline-offset-4 hover:underline"
								>
									Back to all posts
								</Link>
							</div>
						)}
					</CardContent>
				</Card>


				<Card className="shadow-none">
					<CardHeader>
						<CardTitle className="text-base font-medium">Categories</CardTitle>
					</CardHeader>
					<CardContent>
						<CheckList
							items={info.categories}
							selected={draft.categories}
							onToggle={(value) => toggle("categories", value)}
							empty="This site has no categories."
						/>
						<FieldError message={errorFor("categories")} />
					</CardContent>
				</Card>


				<Card className="shadow-none">
					<CardHeader>
						<CardTitle className="text-base font-medium">Tags</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<Input
							aria-label="Filter tags"
							value={tagFilter}
							onChange={(event) => setTagFilter(event.target.value)}
							placeholder="Filter tags"
							className="h-8"
						/>
						<CheckList
							items={visibleTags}
							selected={draft.tags}
							onToggle={(value) => toggle("tags", value)}
							empty="No tags match."
						/>
						<FieldError message={errorFor("tags")} />
					</CardContent>
				</Card>


				<Card className="shadow-none">
					<CardHeader>
						<CardTitle className="text-base font-medium">Featured image</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<div className="flex flex-col gap-2">
							<Label htmlFor="image-src">Image address</Label>
							<Input
								id="image-src"
								name="imageSrc"
								value={draft.imageSrc}
								onChange={(event) => set("imageSrc", event.target.value)}
								placeholder="/wp-content/uploads/photo.jpg"
								autoComplete="off"
								spellCheck={false}
								aria-invalid={Boolean(errorFor("featuredImage"))}
							/>
						</div>
						<div className="flex flex-col gap-2">
							<Label htmlFor="image-alt">Description (alt text)</Label>
							<Input
								id="image-alt"
								name="imageAlt"
								value={draft.imageAlt}
								onChange={(event) => set("imageAlt", event.target.value)}
								placeholder="What the image shows"
							/>
						</div>
						<FieldError message={errorFor("featuredImage")} />
					</CardContent>
				</Card>


				{/* A post keeps its author: not shown when editing one */}
				{!edit && <Card className="shadow-none">
					<CardHeader>
						<CardTitle className="text-base font-medium">Author</CardTitle>
					</CardHeader>
					<CardContent>
						<Select value={author} onValueChange={(value) => set("author", value)}>
							<SelectTrigger aria-label="Author">
								<SelectValue placeholder="Select an author" />
							</SelectTrigger>
							<SelectContent>
								{info.authors.map((option) => (
									<SelectItem key={option.slug} value={option.slug}>
										{option.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<FieldError message={errorFor("author")} />
					</CardContent>
				</Card>}

			</div>
		</form>
	);
}




function FieldError({ message }: { message: string | null | undefined }) {
	if (!message) return null;
	return (
		<p className="text-sm text-destructive" role="alert">
			{message}
		</p>
	);
}


function CheckList({
	items,
	selected,
	onToggle,
	empty,
}: {
	items: { slug: string; name: string }[];
	selected: string[];
	onToggle: (slug: string) => void;
	empty: string;
}) {
	if (items.length === 0) {
		return <p className="text-sm text-muted-foreground">{empty}</p>;
	}
	return (
		<ul className="flex max-h-56 flex-col gap-1 overflow-y-auto pr-1">
			{items.map((item) => (
				<li key={item.slug}>
					<label
						className={cn(
							"flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
							"transition-colors duration-150 hover:bg-muted"
						)}
					>
						<input
							type="checkbox"
							className="size-4 accent-primary"
							checked={selected.includes(item.slug)}
							onChange={() => onToggle(item.slug)}
						/>
						<span className="min-w-0 truncate">{item.name}</span>
					</label>
				</li>
			))}
		</ul>
	);
}
