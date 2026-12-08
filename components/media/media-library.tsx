"use client";

// @/components/media/media-library.tsx
//
// A site's photos, on the dashboard (/dashboard/media?site=): a grid of
// what the site has, newest first, with a search box, and a panel with a
// photo's details, and "Upload photo" (media-upload.tsx).
//
// Albums: the owner's own way of grouping photos (a photo can be in
// several). They are chips above the grid; choosing one shows its photos.
// Photos go into an album from "Select photos" (tick several, then "Add to
// album") or from a photo's details. An album change is an unpublished
// change and one undo step, like the rest (changeSiteAlbum).
//
// A photo uploaded here is an unpublished change: it is not on the live
// website yet, so for this visit the grid shows it from the copy the
// browser just sent, and marks it "New".
//
// Keeping it light:
//   - "On your site" (the default) is read once per visit, whole: a few
//     hundred trimmed entries, from the server's cache, so usually without
//     the sandbox. Searching it and "Show more" then happen here, with no
//     request at all. It is read again only after an upload or an undo.
//   - "All from your old site" is thousands of entries, so that view is
//     read a page at a time and searched where the record is. The record
//     itself is megabytes long and never comes here whole.
//   - The grid shows the small version of each photo the site already has
//     (about 300px), lazily, so only what is on screen is fetched.
//   - Images load from the customer's live website. One that is not there
//     (added since the last publish, or the site is not live yet) is tried
//     again from the site's preview, and failing that shows a plain tile.
//
// "On your site" or everything: the site's record lists every file its old
// media library had, but only the files the site uses were brought across.
// The rest only show while the old website still serves them, and one of
// those on a page would be a broken image. So the grid starts on the photos
// whose file the site has; the other view shows the whole record, with the
// ones the site lacks marked.

import * as React from "react";
import { Check, CheckSquare, Copy, FolderPlus, ImageOff, MoreHorizontal, Search, Upload } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { changeSiteAlbum, loadSiteMedia } from "@/app/dashboard/media/actions";
import { MediaUpload, type UploadedPhoto } from "@/components/media/media-upload";
import type { SiteMediaAlbum, SiteMediaAlbumChange, SiteMediaItem } from "@/services/dev-environment/types";






// How long typing has to pause before the search is sent.
const SEARCH_PAUSE_MS = 300;

// How many photos show before "Show more".
const PAGE_SIZE = 60;

// Long enough to read the toast and reach Undo.
const UNDO_TOAST_MS = 8000;




function fileName(address: string) {
	try {
		return decodeURIComponent(address.split("/").pop() ?? address);
	} catch {
		return address.split("/").pop() ?? address;
	}
}


// The same rule the server uses for the full record (helpers/media.ts):
// every word typed has to be in the file's name, title or description.
function matches(item: SiteMediaItem, search: string) {
	const words = search.toLowerCase().split(/\s+/).filter(Boolean);
	if (words.length === 0) return true;
	const haystack = `${fileName(item.path)} ${item.title} ${item.alt}`.toLowerCase();
	return words.every((word) => haystack.includes(word));
}


function fileSize(bytes: number | null) {
	if (!bytes) return "";
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}






// ============================================
// One image, with its fallbacks
// ============================================
// Tried from the site's media bucket first (when it keeps its media there),
// then from the live site, then from the site's preview. When none has it, a
// plain tile says so.
function SiteImage({
	address,
	alt,
	sources,
	className,
	local,
}: {
	address: string;
	alt: string;
	// The addresses to try it under, in order (media bucket, live site, preview).
	sources: string[];
	className?: string;
	// A copy already in the browser (a photo just uploaded): shown as it is.
	local?: string;
}) {

	const [attempt, setAttempt] = React.useState(0);

	// A different image, or different places to look: start over.
	// biome-ignore lint/correctness/useExhaustiveDependencies: restarting is the point
	React.useEffect(() => {
		setAttempt(0);
	}, [address, sources.join("|")]);

	if (local) {
		return (
			// biome-ignore lint/performance/noImgElement: a copy the browser already holds
			<img alt={alt} className={className} decoding="async" src={local} />
		);
	}

	if (attempt >= sources.length) {
		return (
			<div className={cn("flex flex-col items-center justify-center gap-1 bg-muted text-muted-foreground", className)} data-testid="media-missing">
				<ImageOff className="size-5" />
				<span className="text-[10px]">Can't be shown</span>
			</div>
		);
	}

	return (
		// biome-ignore lint/performance/noImgElement: the site's own images, already sized; not ones this app should re-process
		<img
			alt={alt}
			className={className}
			decoding="async"
			loading="lazy"
			onError={() => setAttempt((count) => count + 1)}
			referrerPolicy="no-referrer"
			src={`${sources[attempt]}${address}`}
		/>
	);

}






export function MediaLibrary({ repoName }: { repoName: string }) {


	// "All from your old site": the pages read so far, and what the server
	// said about the rest.
	const [pagedItems, setPagedItems] = React.useState<SiteMediaItem[]>([]);
	const [pagedTotal, setPagedTotal] = React.useState(0);
	const [pagedHasMore, setPagedHasMore] = React.useState(false);

	// "On your site": the whole list, read once, and how much of it shows.
	const [siteItems, setSiteItems] = React.useState<SiteMediaItem[] | null>(null);
	const [showing, setShowing] = React.useState(PAGE_SIZE);
	const [sources, setSources] = React.useState<string[]>([]);
	const [loadError, setLoadError] = React.useState<string | null>(null);
	const [loaded, setLoaded] = React.useState(false);
	const [isLoading, setIsLoading] = React.useState(true);

	// "site": only photos whose file is in the site. "all": the whole record.
	const [scope, setScope] = React.useState<"site" | "all">("site");
	const [counts, setCounts] = React.useState<{ site: number; all: number } | null>(null);

	const [typed, setTyped] = React.useState("");
	const [search, setSearch] = React.useState("");
	const [selected, setSelected] = React.useState<SiteMediaItem | null>(null);
	const [copied, setCopied] = React.useState(false);

	// Only the newest request's answer is used.
	const asked = React.useRef(0);

	// Albums: the site's albums, the one whose photos are showing (null: all
	// photos), and whether a change to them is on its way.
	const [albums, setAlbums] = React.useState<SiteMediaAlbum[]>([]);
	const [albumId, setAlbumId] = React.useState<string | null>(null);
	const [albumBusy, setAlbumBusy] = React.useState(false);
	// Naming an album: a new one (with photos to put in it, when it was
	// started from "Add to album") or an existing one being renamed.
	const [naming, setNaming] = React.useState<{ id: string | null; name: string; photos: string[] } | null>(null);
	const [namingError, setNamingError] = React.useState<string | null>(null);
	// "Select photos": ticking several photos to put them in an album.
	const [picking, setPicking] = React.useState(false);
	const [picked, setPicked] = React.useState<string[]>([]);

	// Uploading, and the photos uploaded in this visit: their address, and
	// the copies the browser still holds of them.
	const [uploadOpen, setUploadOpen] = React.useState(false);
	const [uploaded, setUploaded] = React.useState<Record<string, { previewUrl: string; thumbUrl: string }>>({});




	// ============================================
	// Read
	// ============================================
	// which = "site": the whole on-site list (search and offset unused).
	// which = "all": one page of the full record.
	const read = React.useCallback(async (wanted: string, offset: number, which: "site" | "all") => {

		const mine = ++asked.current;
		setIsLoading(true);

		try {
			const result = await loadSiteMedia(repoName, wanted, offset, which);
			if (mine !== asked.current) return;
			if (!result.ok) {
				setLoadError(result.error);
				return;
			}
			setLoadError(null);
			if (which === "site") {
				setSiteItems(result.items);
			} else {
				setPagedItems((current) => (offset === 0 ? result.items : [...current, ...result.items]));
				setPagedTotal(result.total);
				setPagedHasMore(result.hasMore);
			}
			setCounts(result.counts ?? null);
			setAlbums(result.albums ?? []);
			// A site that keeps its media in the shared bucket is asked there
			// first: every photo the site has is in it, published or not.
			setSources([result.mediaBase, result.origin, result.previewUrl].filter((source): source is string => Boolean(source)).map((source) => source.replace(/\/+$/, "")));
			setLoaded(true);
		} catch {
			if (mine === asked.current) setLoadError("Couldn't load this site's photos.");
		} finally {
			if (mine === asked.current) setIsLoading(false);
		}

	}, [repoName]);


	// The search is applied once typing pauses.
	React.useEffect(() => {
		const timer = window.setTimeout(() => setSearch(typed.trim()), SEARCH_PAUSE_MS);
		return () => window.clearTimeout(timer);
	}, [typed]);

	// The on-site list: once, the first time that view shows.
	const haveSiteItems = siteItems !== null;
	React.useEffect(() => {
		if (scope === "site" && !haveSiteItems) {
			read("", 0, "site");
		}
	}, [read, scope, haveSiteItems]);

	// The full record: a first page for each search.
	React.useEffect(() => {
		if (scope === "all") {
			read(search, 0, "all");
		}
	}, [read, scope, search]);

	// A new search starts from the top of the on-site list.
	// biome-ignore lint/correctness/useExhaustiveDependencies: resetting on a new search or view is the point
	React.useEffect(() => {
		setShowing(PAGE_SIZE);
	}, [search, scope, albumId]);


	// The album showing, if it still exists (it may just have been deleted).
	const album = albums.find((candidate) => candidate.id === albumId) ?? null;

	// What the grid shows, whichever view is on. An album narrows the
	// on-site list to its photos.
	const siteMatching = React.useMemo(() => {
		const inAlbum = album ? new Set(album.photos) : null;
		return (siteItems ?? []).filter((item) => matches(item, search) && (!inAlbum || inAlbum.has(item.path)));
	}, [siteItems, search, album]);
	const items = scope === "site" ? siteMatching.slice(0, showing) : pagedItems;
	const total = scope === "site" ? siteMatching.length : pagedTotal;
	const hasMore = scope === "site" ? siteMatching.length > showing : pagedHasMore;
	const showMore = () => {
		if (scope === "site") {
			setShowing((count) => count + PAGE_SIZE);
		} else {
			read(search, pagedItems.length, "all");
		}
	};
	// The on-site list changed on the site (an upload, an undo): read it again.
	const rereadSite = () => read("", 0, "site");




	// A photo was uploaded: show the photos the site has, from the top,
	// where the new one is. Undo takes it back out.
	const undoUpload = async () => {
		try {
			const response = await fetch("/api/devenv/history", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ repoName, action: "undo" }),
			});
			const result = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error(result.error || "Could not undo");
			toast.success("The upload was undone");
			rereadSite();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Could not undo");
		}
	};

	const onUploaded = (photo: UploadedPhoto) => {
		setUploaded((current) => ({ ...current, [photo.path]: { previewUrl: photo.previewUrl, thumbUrl: photo.thumbUrl } }));
		setTyped("");
		setSearch("");
		setScope("site");
		rereadSite();
		toast.success("Photo uploaded", {
			description: "Not live until you publish.",
			duration: UNDO_TOAST_MS,
			action: { label: "Undo", onClick: undoUpload },
		});
	};


	// ============================================
	// Albums
	// ============================================
	const undoLast = async (done: string) => {
		try {
			const response = await fetch("/api/devenv/history", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ repoName, action: "undo" }),
			});
			const result = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error(result.error || "Could not undo");
			toast.success(done);
			rereadSite();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Could not undo");
		}
	};

	// One change to the albums. The answer is the albums as they now are.
	// Answers the error's words when it was refused, null when it went through.
	const changeAlbum = async (change: SiteMediaAlbumChange): Promise<{ error: string | null; albums: SiteMediaAlbum[] }> => {
		setAlbumBusy(true);
		try {
			const result = await changeSiteAlbum(repoName, change);
			if (!result.ok) {
				return { error: result.error, albums };
			}
			setAlbums(result.albums);
			return { error: null, albums: result.albums };
		} catch {
			return { error: "The album could not be changed. Nothing was changed on the site.", albums };
		} finally {
			setAlbumBusy(false);
		}
	};

	const addToAlbum = async (id: string, photos: string[]) => {
		const result = await changeAlbum({ action: "add", id, photos });
		if (result.error) {
			toast.error(result.error);
			return;
		}
		// From the answer: an album made a moment ago is not in `albums` yet.
		const target = result.albums.find((candidate) => candidate.id === id);
		toast.success(`Added to ${target?.name ?? "the album"}`);
		setPicking(false);
		setPicked([]);
	};

	const removeFromAlbum = async (id: string, photos: string[]) => {
		const result = await changeAlbum({ action: "remove", id, photos });
		if (result.error) {
			toast.error(result.error);
			return;
		}
		setPicking(false);
		setPicked([]);
	};

	const deleteAlbum = async (target: SiteMediaAlbum) => {
		const result = await changeAlbum({ action: "delete", id: target.id });
		if (result.error) {
			toast.error(result.error);
			return;
		}
		if (albumId === target.id) setAlbumId(null);
		toast.success(`Deleted the album ${target.name}`, {
			description: "Its photos are still in your library.",
			duration: UNDO_TOAST_MS,
			action: { label: "Undo", onClick: () => undoLast("The album is back") },
		});
	};

	// Save the name being typed: a new album (then its photos), or a rename.
	const saveName = async () => {
		if (!naming || albumBusy) return;
		setNamingError(null);
		const result = await changeAlbum(naming.id ? { action: "rename", id: naming.id, name: naming.name } : { action: "create", name: naming.name });
		if (result.error) {
			setNamingError(result.error);
			return;
		}
		const wantedPhotos = naming.photos;
		const wasNew = !naming.id;
		setNaming(null);
		if (wasNew) {
			// The album just made is the newest one.
			const made = result.albums.at(-1);
			if (made && wantedPhotos.length > 0) {
				await addToAlbum(made.id, wantedPhotos);
			} else if (made) {
				setScope("site");
				setAlbumId(made.id);
			}
		}
	};

	const togglePicked = (address: string) =>
		setPicked((current) => (current.includes(address) ? current.filter((item) => item !== address) : [...current, address]));


	const copyAddress = async (address: string) => {
		try {
			await navigator.clipboard.writeText(address);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1500);
		} catch {
			// The address is on screen to copy by hand.
		}
	};




	if (loadError && !loaded) {
		return (
			<Card className="shadow-none">
				<CardContent className="py-10 text-center">
					<p className="font-medium">Photos aren't available for this site.</p>
					<p className="mt-1 text-sm text-muted-foreground">{loadError}</p>
				</CardContent>
			</Card>
		);
	}

	if (!loaded) {
		return (
			<div className="flex flex-col gap-4">
				<Skeleton className="h-10 w-full max-w-sm" />
				<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
					{Array.from({ length: 12 }, (_, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: placeholders
						<Skeleton className="aspect-square w-full" key={index} />
					))}
				</div>
				<p className="text-sm text-muted-foreground">Opening your site's environment…</p>
			</div>
		);
	}


	return (
		<div className="flex flex-col gap-4">


			{/* Search and the count */}
			<div className="flex flex-wrap items-center gap-3">

				<div className="relative min-w-0 flex-1 basis-64">
					<Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
					<Input
						aria-label="Search photos"
						className="pl-9"
						data-testid="media-search"
						onChange={(event) => setTyped(event.target.value)}
						placeholder="Search by name or description"
						value={typed}
					/>
				</div>

				<span className="text-sm tabular-nums text-muted-foreground" data-testid="media-count">
					{total.toLocaleString()} {total === 1 ? "photo" : "photos"}
				</span>

				<Button
					aria-pressed={picking}
					data-testid="media-select-button"
					onClick={() => {
						setPicking((on) => !on);
						setPicked([]);
					}}
					variant={picking ? "secondary" : "outline"}
				>
					<CheckSquare className="size-4" />
					{picking ? "Done selecting" : "Select photos"}
				</Button>

				<Button data-testid="media-upload-button" onClick={() => setUploadOpen(true)}>
					<Upload className="size-4" />
					Upload photo
				</Button>

			</div>

			<MediaUpload onOpenChange={setUploadOpen} onUploaded={onUploaded} open={uploadOpen} repoName={repoName} />


			{/* Which photos: the ones the site has, or the whole record. Only
			    offered when the two differ. */}
			{counts && counts.all > counts.site && (
				<div className="flex flex-col gap-2">
					<div className="inline-flex self-start rounded-md border p-0.5" data-testid="media-scope">
						{([
							["site", "On your site", counts.site],
							["all", "All from your old site", counts.all],
						] as const).map(([value, label, count]) => (
							<button
								aria-pressed={scope === value}
								className={cn(
									"rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150",
									"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
									scope === value ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground"
								)}
								data-testid={`media-scope-${value}`}
								key={value}
								onClick={() => setScope(value)}
								type="button"
							>
								{label} <span className="tabular-nums text-muted-foreground">({count.toLocaleString()})</span>
							</button>
						))}
					</div>
					{scope === "all" && (
						<p className="text-xs text-muted-foreground" data-testid="media-scope-note">
							Photos marked "Not on your site" were in your old website's library but weren't brought across. They only show here while your old website is online, and won't work on a page or post.
						</p>
					)}
				</div>
			)}


			{/* Albums: all photos, each album, and a way to make one. Choosing
			    an album shows its photos (from the photos the site has). */}
			<div className="flex flex-wrap items-center gap-1.5" data-testid="media-albums">

				<button
					aria-pressed={album === null}
					className={cn(
						"rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
						album === null ? "border-transparent bg-foreground text-background" : "text-muted-foreground hover:text-foreground"
					)}
					data-testid="media-album-all"
					onClick={() => setAlbumId(null)}
					type="button"
				>
					All photos
				</button>

				{albums.map((item) => (
					<span
						className={cn(
							"inline-flex items-center rounded-full border text-xs font-medium transition-colors duration-150",
							album?.id === item.id ? "border-transparent bg-foreground text-background" : "text-muted-foreground hover:text-foreground"
						)}
						data-testid="media-album"
						key={item.id}
					>
						<button
							aria-pressed={album?.id === item.id}
							className="rounded-l-full py-1 pl-3 pr-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							onClick={() => {
								setScope("site");
								setAlbumId(item.id);
							}}
							type="button"
						>
							{item.name} <span className="tabular-nums opacity-70">({item.photos.length})</span>
						</button>
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<button
									aria-label={`Actions for the album ${item.name}`}
									className="rounded-r-full py-1 pl-1 pr-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									data-testid="media-album-menu"
									type="button"
								>
									<MoreHorizontal className="size-3.5" />
								</button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="start">
								<DropdownMenuItem
									onSelect={() => {
										setNamingError(null);
										setNaming({ id: item.id, name: item.name, photos: [] });
									}}
								>
									Rename
								</DropdownMenuItem>
								<DropdownMenuItem data-testid="media-album-delete" disabled={albumBusy} onSelect={() => deleteAlbum(item)}>
									Delete album
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</span>
				))}

				<button
					className="inline-flex items-center gap-1 rounded-full border border-dashed px-3 py-1 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					data-testid="media-album-new"
					onClick={() => {
						setNamingError(null);
						setNaming({ id: null, name: "", photos: [] });
					}}
					type="button"
				>
					<FolderPlus className="size-3.5" />
					New album
				</button>

			</div>


			{/* Selecting: what is ticked, and where it can go */}
			{picking && (
				<div className="sticky top-2 z-10 flex flex-wrap items-center gap-3 rounded-md border bg-card px-4 py-2 text-sm" data-testid="media-selection">
					<span className="tabular-nums">
						{picked.length === 0 ? "Click photos to select them" : `${picked.length} selected`}
					</span>
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button data-testid="media-add-to-album" disabled={picked.length === 0 || albumBusy} size="sm" variant="outline">
								{albumBusy ? "Saving…" : "Add to album"}
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start">
							{albums.map((item) => (
								<DropdownMenuItem key={item.id} onSelect={() => addToAlbum(item.id, picked)}>
									{item.name}
								</DropdownMenuItem>
							))}
							{albums.length > 0 && <DropdownMenuSeparator />}
							<DropdownMenuItem
								data-testid="media-add-to-new-album"
								onSelect={() => {
									setNamingError(null);
									setNaming({ id: null, name: "", photos: picked });
								}}
							>
								New album…
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
					{album && (
						<Button
							data-testid="media-remove-from-album"
							disabled={picked.length === 0 || albumBusy}
							onClick={() => removeFromAlbum(album.id, picked)}
							size="sm"
							variant="outline"
						>
							Remove from {album.name}
						</Button>
					)}
				</div>
			)}


			{loadError && (
				<p className="text-sm text-destructive" role="alert">{loadError}</p>
			)}

			{items.length === 0 && !isLoading && (
				<p className="py-10 text-center text-sm text-muted-foreground">
					{search
						? `No photo matches "${search}"${album ? ` in ${album.name}` : scope === "site" && counts && counts.all > counts.site ? " on your site" : ""}.`
						: album
							? `${album.name} has no photos yet. Use "Select photos" to add some.`
							: "This site has no photos yet."}
				</p>
			)}


			{items.length > 0 && (
				<ul
					className={cn("grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6", isLoading && scope === "all" && "opacity-60")}
					data-testid="media-grid"
				>
					{items.map((item) => (
						<li key={`${item.id}-${item.path}`}>
							<button
								className="group flex w-full flex-col gap-1.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
								data-testid="media-tile"
								aria-pressed={picking ? picked.includes(item.path) : undefined}
								// A photo the site does not have cannot go in an album.
								disabled={picking && item.missing}
								onClick={() => {
									if (picking) {
										togglePicked(item.path);
										return;
									}
									setCopied(false);
									setSelected(item);
								}}
								type="button"
							>
								<span className="relative block w-full">
									<SiteImage
										address={item.thumb}
										alt={item.alt}
										className={cn("aspect-square w-full rounded-md border bg-muted object-cover transition-opacity duration-150 group-hover:opacity-90", item.missing && "opacity-70")}
										local={uploaded[item.path]?.thumbUrl}
										sources={sources}
									/>
									{item.change === "added" && (
										<span
											className="absolute left-1.5 top-1.5 rounded bg-[var(--signal)] px-1.5 text-[10px] font-medium leading-4 text-background"
											data-testid="media-new"
											title="Added since the last publish: not on your live website yet"
										>
											New
										</span>
									)}
									{item.missing && (
										<span className="absolute left-1.5 top-1.5 rounded bg-background/90 px-1.5 text-[10px] font-medium leading-4 text-muted-foreground" data-testid="media-not-on-site">
											Not on your site
										</span>
									)}
									{picking && !item.missing && (
										<span
											className={cn(
												"absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded border shadow-sm",
												picked.includes(item.path) ? "border-primary bg-primary text-primary-foreground" : "bg-background/90 text-transparent"
											)}
											data-testid="media-tick"
										>
											<Check className="size-3.5" />
										</span>
									)}
									{picking && picked.includes(item.path) && (
										<span className="pointer-events-none absolute inset-0 rounded-md ring-2 ring-[var(--signal)]" />
									)}
								</span>
								<span className="w-full truncate text-xs text-muted-foreground" title={fileName(item.path)}>
									{fileName(item.path)}
								</span>
							</button>
						</li>
					))}
				</ul>
			)}


			{hasMore && (
				<Button
					className="self-center"
					data-testid="media-show-more"
					disabled={isLoading && scope === "all"}
					onClick={showMore}
					variant="outline"
				>
					{isLoading && scope === "all" ? "Loading…" : `Show more (${(total - items.length).toLocaleString()} left)`}
				</Button>
			)}




			{/* One photo's details */}
			<Dialog onOpenChange={(open) => !open && setSelected(null)} open={selected !== null}>
				<DialogContent className="flex max-h-[90vh] max-w-2xl flex-col gap-4 overflow-y-auto" data-testid="media-detail">
					{selected && (
						<>
							<DialogTitle className="truncate pr-8">{selected.title || fileName(selected.path)}</DialogTitle>
							<DialogDescription className="sr-only">Details of this photo</DialogDescription>

							<SiteImage
								address={selected.path}
								alt={selected.alt}
								className="max-h-[50vh] min-h-40 w-full rounded-md border bg-muted object-contain"
								local={uploaded[selected.path]?.previewUrl}
								sources={sources}
							/>

							<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
								<dt className="text-muted-foreground">Description</dt>
								<dd>{selected.alt || <span className="text-muted-foreground">None</span>}</dd>
								<dt className="text-muted-foreground">File</dt>
								<dd className="truncate">{fileName(selected.path)}</dd>
								<dt className="text-muted-foreground">Size</dt>
								<dd className="tabular-nums">
									{[selected.width && selected.height ? `${selected.width} × ${selected.height}` : "", fileSize(selected.bytes)].filter(Boolean).join(" · ") || "Unknown"}
								</dd>
								<dt className="text-muted-foreground">Address</dt>
								<dd className="break-all font-mono text-xs" data-testid="media-address">{selected.path}</dd>
							</dl>

							{selected.change === "added" && (
								<p className="text-xs text-muted-foreground">
									Uploaded since your last publish. It will be on your live website once you publish.
								</p>
							)}

							{selected.missing && (
								<p className="text-xs text-muted-foreground">
									This photo was in your old website's library but wasn't brought across to your site, so its address won't work on a page or post.
								</p>
							)}

							{/* Which albums this photo is in */}
							{!selected.missing && albums.length > 0 && (
								<div className="flex flex-col gap-1.5" data-testid="media-detail-albums">
									<span className="text-sm text-muted-foreground">Albums</span>
									<ul className="flex flex-wrap gap-x-4 gap-y-1">
										{albums.map((item) => {
											const inIt = item.photos.includes(selected.path);
											return (
												<li key={item.id}>
													<label className="flex cursor-pointer items-center gap-2 text-sm">
														<input
															checked={inIt}
															className="size-4 accent-primary"
															disabled={albumBusy}
															onChange={async () => {
																const result = await changeAlbum({ action: inIt ? "remove" : "add", id: item.id, photos: [selected.path] });
																if (result.error) toast.error(result.error);
															}}
															type="checkbox"
														/>
														{item.name}
													</label>
												</li>
											);
										})}
									</ul>
								</div>
							)}

							<Button
								className="self-start"
								data-testid="media-copy-address"
								onClick={() => copyAddress(selected.path)}
								variant="outline"
							>
								{copied ? <Check className="size-4" /> : <Copy className="size-4" />}
								{copied ? "Copied" : "Copy address"}
							</Button>
						</>
					)}
				</DialogContent>
			</Dialog>




			{/* Naming an album: a new one, or a rename */}
			<Dialog onOpenChange={(open) => !open && !albumBusy && setNaming(null)} open={naming !== null}>
				<DialogContent className="flex max-w-sm flex-col gap-4" data-testid="media-album-name-dialog">
					{naming && (
						<form
							className="flex flex-col gap-4"
							onSubmit={(event) => {
								event.preventDefault();
								saveName();
							}}
						>
							<DialogTitle>{naming.id ? "Rename album" : "New album"}</DialogTitle>
							<DialogDescription>
								{naming.id
									? "Its photos stay in it."
									: naming.photos.length > 0
										? `The ${naming.photos.length === 1 ? "photo" : `${naming.photos.length} photos`} you selected will go in it.`
										: "A way to group your photos. A photo can be in more than one album."}
							</DialogDescription>
							<Input
								aria-invalid={Boolean(namingError)}
								aria-label="Album name"
								autoComplete="off"
								autoFocus
								data-testid="media-album-name"
								maxLength={60}
								onChange={(event) => setNaming({ ...naming, name: event.target.value })}
								placeholder="Kitchens, Before and after…"
								value={naming.name}
							/>
							{namingError && (
								<p className="text-sm text-destructive" role="alert">{namingError}</p>
							)}
							<div className="flex justify-end gap-2">
								<Button disabled={albumBusy} onClick={() => setNaming(null)} type="button" variant="ghost">
									Cancel
								</Button>
								<Button data-testid="media-album-save" disabled={!naming.name.trim() || albumBusy} type="submit">
									{albumBusy ? "Saving…" : naming.id ? "Rename" : "Create album"}
								</Button>
							</div>
						</form>
					)}
				</DialogContent>
			</Dialog>


		</div>
	);
}
