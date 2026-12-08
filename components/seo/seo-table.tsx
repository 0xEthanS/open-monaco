// @/components/seo/seo-table.tsx
//
// The site-wide SEO page (/dashboard/seo): every page of a site with its
// title tag and meta description, searchable, and a dialog to change one.
//
// The list is read from the site when the page opens (loadSiteSeo), which
// wakes the site's environment the way the blog form does. Saving a row is
// the same direct edit the editor's "SEO" dialog makes (savePageSeo): no
// agent run, no credits, one undo step per page, listed under Changes and
// live on Publish.

"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { loadSiteSeo, savePageSeo } from "@/app/dashboard/seo/actions";
import type { SiteSeoPage } from "@/services/dev-environment/types";






// Roughly what a search result shows before it cuts the text off. A guide,
// not a rule: longer values are saved as they are.
const TITLE_GUIDE = 60;
const DESCRIPTION_GUIDE = 160;

// What the server accepts.
const TITLE_MOST = 300;
const DESCRIPTION_MOST = 1000;

// Rows shown at first, and added by "Show more".
const PAGE_SIZE = 50;


type Status = "loading" | "ready" | "unavailable";

// Which pages to show: by kind, or the ones worth a look.
type Filter = "all" | "pages" | "posts" | "archives" | "attention";


// A page is worth a look when a search result would show it badly: no
// description, or a title or description that will be cut off.
function needsAttention(page: SiteSeoPage) {
	return !page.description || page.title.length > TITLE_GUIDE || page.description.length > DESCRIPTION_GUIDE;
}


function matchesFilter(page: SiteSeoPage, filter: Filter) {
	if (filter === "pages") return page.kind === "entry" && page.type === "page";
	if (filter === "posts") return page.kind === "entry" && page.type !== "page";
	if (filter === "archives") return page.kind === "listing";
	if (filter === "attention") return needsAttention(page);
	return true;
}


function Count({ length, guide }: { length: number; guide: number }) {
	return (
		<span className={cn("text-xs tabular-nums text-muted-foreground", length > guide && "text-amber-600 dark:text-amber-500")}>
			{length} / {guide}
		</span>
	);
}






export function SeoTable({ repoName }: { repoName: string }) {


	const [status, setStatus] = React.useState<Status>("loading");
	const [pages, setPages] = React.useState<SiteSeoPage[]>([]);
	const [loadError, setLoadError] = React.useState<string | null>(null);

	const [search, setSearch] = React.useState("");
	const [filter, setFilter] = React.useState<Filter>("all");
	const [shown, setShown] = React.useState(PAGE_SIZE);

	// The row being edited, and what has been typed for it.
	const [editing, setEditing] = React.useState<SiteSeoPage | null>(null);
	const [title, setTitle] = React.useState("");
	const [description, setDescription] = React.useState("");
	const [hidden, setHidden] = React.useState(false);
	const [saving, setSaving] = React.useState(false);
	const [saveError, setSaveError] = React.useState<string | null>(null);
	// Whether anything has been saved on this visit: the reminder to publish.
	const [savedAny, setSavedAny] = React.useState(false);




	React.useEffect(() => {

		let cancelled = false;
		setStatus("loading");

		loadSiteSeo(repoName).then((result) => {
			if (cancelled) {
				return;
			}
			if (!result.ok) {
				setLoadError(result.error);
				setStatus("unavailable");
				return;
			}
			// The home page first, then by address.
			setPages([...result.pages].sort((a, b) => a.path.localeCompare(b.path)));
			setStatus("ready");
		});

		return () => {
			cancelled = true;
		};

	}, [repoName]);




	const visible = React.useMemo(() => {
		const words = search.trim().toLowerCase();
		return pages.filter((page) =>
			matchesFilter(page, filter) &&
			(!words || page.path.toLowerCase().includes(words) || page.title.toLowerCase().includes(words) || page.description.toLowerCase().includes(words))
		);
	}, [pages, search, filter]);

	const attention = React.useMemo(() => pages.filter(needsAttention).length, [pages]);




	function open(page: SiteSeoPage) {
		setEditing(page);
		setTitle(page.title);
		setDescription(page.description);
		setHidden(page.hidden);
		setSaveError(null);
	}


	async function save() {

		if (!editing) {
			return;
		}

		setSaving(true);
		setSaveError(null);

		const result = await savePageSeo(repoName, { path: editing.path, title, description, hidden });

		setSaving(false);

		if (!result.ok) {
			setSaveError(result.error);
			return;
		}

		setPages((current) => current.map((page) => page.path === result.path
			? { ...page, title: result.title, description: result.description, hidden: result.hidden, edited: true }
			: page
		));
		setSavedAny(true);
		setEditing(null);
		toast.success(`Saved ${result.path}`);

	}




	if (status === "loading") {
		return (
			<div className="space-y-3" data-testid="seo-table-loading">
				<Skeleton className="h-9 w-full max-w-md" />
				<Skeleton className="h-12 w-full" />
				<Skeleton className="h-12 w-full" />
				<Skeleton className="h-12 w-full" />
				<p className="text-sm text-muted-foreground">
					Reading your site’s pages. This can take a minute if the site has not been opened for a while.
				</p>
			</div>
		);
	}


	if (status === "unavailable") {
		return (
			<p className="text-sm text-muted-foreground" data-testid="seo-table-unavailable">
				{loadError}
			</p>
		);
	}




	const changed = editing !== null && (title !== editing.title || description !== editing.description || hidden !== editing.hidden);




	return (
		<div className="space-y-4">


			{/* Find a page */}
			<div className="flex flex-wrap items-center gap-2">

				<Input
					value={search}
					placeholder="Search by address, title or description"
					className="max-w-md"
					onChange={(event) => {
						setSearch(event.target.value);
						setShown(PAGE_SIZE);
					}}
				/>

				<Select
					value={filter}
					onValueChange={(value) => {
						setFilter(value as Filter);
						setShown(PAGE_SIZE);
					}}
				>
					<SelectTrigger className="w-56" data-testid="seo-table-filter">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">All pages ({pages.length})</SelectItem>
						<SelectItem value="pages">Pages</SelectItem>
						<SelectItem value="posts">Posts</SelectItem>
						<SelectItem value="archives">Archive pages</SelectItem>
						<SelectItem value="attention">Needs attention ({attention})</SelectItem>
					</SelectContent>
				</Select>

				<span className="text-sm text-muted-foreground">
					{visible.length} shown
				</span>

			</div>


			{savedAny && (
				<p className="text-sm text-muted-foreground" role="status">
					Your changes are saved but not published.{" "}
					<Link
						href={`/dashboard/chat?site=${encodeURIComponent(repoName)}`}
						className="underline underline-offset-4 hover:text-foreground"
					>
						Open a chat to review and publish them.
					</Link>
				</p>
			)}


			{/* min-w: on a phone the table scrolls sideways inside its panel, not squeezed to four slivers. */}
			<div className="overflow-hidden rounded-md border">
				<Table className="min-w-[720px] table-fixed">

					<TableHeader>
						<TableRow>
							<TableHead className="w-[26%]">Page</TableHead>
							<TableHead className="w-[30%]">Title tag</TableHead>
							<TableHead>Meta description</TableHead>
							<TableHead className="w-20" />
						</TableRow>
					</TableHeader>

					<TableBody>

						{visible.length === 0 && (
							<TableRow>
								<TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
									No pages match.
								</TableCell>
							</TableRow>
						)}

						{visible.slice(0, shown).map((page) => (
							<TableRow key={page.path} data-testid="seo-table-row">

								<TableCell className="align-top">
									<span className="block break-all font-mono text-xs">{page.path}</span>
									<span className="mt-1 flex flex-wrap gap-1">
										<Badge variant="outline" className="font-normal">
											{page.kind === "listing" ? "archive" : page.type || "page"}
										</Badge>
										{page.edited && (
											<Badge variant="secondary" className="font-normal">edited</Badge>
										)}
										{page.hidden && (
											<Badge variant="secondary" className="font-normal" data-testid="seo-table-hidden">hidden from search</Badge>
										)}
									</span>
								</TableCell>

								<TableCell className="align-top">
									<span className="block break-words text-sm">{page.title}</span>
									<Count length={page.title.length} guide={TITLE_GUIDE} />
								</TableCell>

								<TableCell className="align-top">
									{page.description
										? <span className="block break-words text-sm">{page.description}</span>
										: <span className="block text-sm text-amber-600 dark:text-amber-500">No description</span>}
									<Count length={page.description.length} guide={DESCRIPTION_GUIDE} />
								</TableCell>

								<TableCell className="align-top text-right">
									<Button variant="outline" size="sm" onClick={() => open(page)}>
										Edit
									</Button>
								</TableCell>

							</TableRow>
						))}

					</TableBody>

				</Table>
			</div>


			{visible.length > shown && (
				<div className="flex justify-center">
					<Button variant="outline" onClick={() => setShown(shown + PAGE_SIZE)}>
						Show more ({visible.length - shown} left)
					</Button>
				</div>
			)}




			{/* Edit one page */}
			<Dialog
				open={editing !== null}
				onOpenChange={(next) => {
					if (!next && !saving) {
						setEditing(null);
					}
				}}
			>
				<DialogContent>

					<DialogHeader>
						<DialogTitle>Page SEO</DialogTitle>
						<DialogDescription className="break-all font-mono">
							{editing?.path}
						</DialogDescription>
					</DialogHeader>

					<div className="space-y-4">

						<div className="space-y-2">
							<div className="flex items-baseline justify-between">
								<Label htmlFor="seo-table-title">Title tag</Label>
								<Count length={title.length} guide={TITLE_GUIDE} />
							</div>
							<Input
								id="seo-table-title"
								value={title}
								maxLength={TITLE_MOST}
								disabled={saving}
								onChange={(event) => {
									setTitle(event.target.value);
									setSaveError(null);
								}}
							/>
						</div>

						<div className="space-y-2">
							<div className="flex items-baseline justify-between">
								<Label htmlFor="seo-table-description">Meta description</Label>
								<Count length={description.length} guide={DESCRIPTION_GUIDE} />
							</div>
							<Textarea
								id="seo-table-description"
								value={description}
								rows={4}
								maxLength={DESCRIPTION_MOST}
								disabled={saving}
								onChange={(event) => {
									setDescription(event.target.value);
									setSaveError(null);
								}}
							/>
							<p className="text-xs text-muted-foreground">
								Search results usually cut a title near {TITLE_GUIDE} characters and a description near {DESCRIPTION_GUIDE}. Longer ones are saved as written.
							</p>
						</div>

						{/* Only for a page that is hidden now, so it can be listed
						    again (see the same switch in page-seo-dialog.tsx). */}
						{editing?.hidden && (
						<div className="space-y-2">
							<div className="flex items-center justify-between gap-4">
								<Label htmlFor="seo-table-hidden-switch">Hide this page from search engines</Label>
								<Switch
									id="seo-table-hidden-switch"
									checked={hidden}
									disabled={saving || (editing?.path === "/" && !hidden)}
									data-testid="seo-table-hidden-switch"
									onCheckedChange={(next) => {
										setHidden(next);
										setSaveError(null);
									}}
								/>
							</div>
							<p className="text-xs text-muted-foreground">
								{editing?.path === "/"
									? "The home page cannot be hidden."
									: "This page is hidden: it is left out of the sitemap, and search engines are asked not to list it. Turn this off to list it again."}
							</p>
						</div>
						)}


						{saveError && (
							<p className="text-sm text-destructive" role="alert">
								{saveError}
							</p>
						)}

					</div>

					<DialogFooter>
						<Button variant="outline" disabled={saving} onClick={() => setEditing(null)}>
							Cancel
						</Button>
						<Button onClick={save} disabled={saving || !changed || !title.trim()} data-testid="seo-table-save">
							{saving ? "Saving…" : "Save"}
						</Button>
					</DialogFooter>

				</DialogContent>
			</Dialog>


		</div>
	);


}
