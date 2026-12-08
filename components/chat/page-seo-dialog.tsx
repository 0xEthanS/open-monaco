// @/components/chat/page-seo-dialog.tsx
//
// The "SEO" button in the editor's action bar and the dialog it opens: the
// title tag and meta description of the page showing in the preview, the
// two parts of a page's SEO that are not on the page to click, and whether
// the page is hidden from search engines (which also takes it out of the
// site's sitemap).
//
// When it opens it asks the preview which page it is on
// (HARNESS_PAGE_REQUEST, answered by the bridge with HARNESS_PAGE), then
// reads that page's title and description from the site
// (GET /api/devenv/seo). The address can also be typed, to edit a page
// without going to it.
//
// Saving is a direct edit (POST /api/devenv/seo): no agent run, no credits.
// It is an unpublished change like any other: one undo step, listed under
// Changes, live on Publish.

"use client";

import * as React from "react";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { RobotsTxtDialog } from "@/components/seo/robots-txt-dialog";
import { SitemapDialog } from "@/components/seo/sitemap-dialog";
import { cn } from "@/lib/utils";






// Roughly what a search result shows before it cuts the text off. A guide,
// not a rule: longer values are saved as they are.
const TITLE_GUIDE = 60;
const DESCRIPTION_GUIDE = 160;

// What the server accepts.
const TITLE_MOST = 300;
const DESCRIPTION_MOST = 1000;


type Status = "loading" | "ready" | "saving" | "unavailable";


// Ask the preview which page it is showing. The editor has one preview
// frame; the question goes to every frame on the page and only an answer
// from one of them counts. Answers null when none replies (the preview is
// not open, or it is still loading).
function askPreviewForPath(): Promise<string | null> {

	return new Promise((resolve) => {

		const frames = Array.from(document.querySelectorAll("iframe"));
		const id = Math.random().toString(36).slice(2);

		const done = (path: string | null) => {
			window.removeEventListener("message", onMessage);
			window.clearTimeout(timer);
			resolve(path);
		};

		const onMessage = (event: MessageEvent) => {
			if (!frames.some((frame) => frame.contentWindow === event.source)) return;
			if (event.data?.type !== "HARNESS_PAGE" || event.data.value?.id !== id) return;
			const path = event.data.value?.path;
			done(typeof path === "string" && path.startsWith("/") ? path.slice(0, 500) : null);
		};

		const timer = window.setTimeout(() => done(null), 1500);
		window.addEventListener("message", onMessage);

		for (const frame of frames) {
			frame.contentWindow?.postMessage({ type: "HARNESS_PAGE_REQUEST", value: { id } }, "*");
		}

	});

}






export function PageSeoDialog({
	repoName,
	disabled,
	className,
	onSaved,
}: {
	repoName: string;
	// While a change, publish or discard is running.
	disabled?: boolean;
	className?: string;
	// After a save: the editor refreshes its undo button and the preview.
	onSaved?: () => void;
}) {


	const [open, setOpen] = React.useState(false);
	const [status, setStatus] = React.useState<Status>("loading");
	// The address in the field, and the page that was loaded for it.
	const [pathDraft, setPathDraft] = React.useState("/");
	const [path, setPath] = React.useState<string | null>(null);
	const [title, setTitle] = React.useState("");
	const [description, setDescription] = React.useState("");
	const [hidden, setHidden] = React.useState(false);
	const [stored, setStored] = React.useState({ title: "", description: "", hidden: false });
	const [error, setError] = React.useState<string | null>(null);
	const [saved, setSaved] = React.useState<string | null>(null);


	const changed = title !== stored.title || description !== stored.description || hidden !== stored.hidden;
	const busy = status === "saving";




	const load = React.useCallback(async (wanted: string) => {

		setStatus("loading");
		setError(null);
		setSaved(null);

		try {
			const response = await fetch(`/api/devenv/seo?site=${encodeURIComponent(repoName)}&path=${encodeURIComponent(wanted)}`);
			const result = await response.json().catch(() => ({}));
			if (!response.ok || !result.ok) {
				setPath(null);
				setError(result.error || "This page's title and description could not be read.");
				setStatus("unavailable");
				return;
			}
			setPath(result.path);
			setPathDraft(result.path);
			setTitle(result.title);
			setDescription(result.description);
			setHidden(result.hidden === true);
			setStored({ title: result.title, description: result.description, hidden: result.hidden === true });
			setStatus("ready");
		} catch {
			setPath(null);
			setError("This page's title and description could not be read.");
			setStatus("unavailable");
		}

	}, [repoName]);




	// On open: find out which page the preview is on, then load it.
	React.useEffect(() => {

		if (!open) {
			return;
		}

		let cancelled = false;
		setStatus("loading");
		setError(null);
		setSaved(null);

		askPreviewForPath().then((found) => {
			if (cancelled) {
				return;
			}
			const wanted = found ?? "/";
			setPathDraft(wanted);
			load(wanted);
		});

		return () => {
			cancelled = true;
		};

	}, [open, load]);




	async function save() {

		if (!path) {
			return;
		}

		setStatus("saving");
		setError(null);
		setSaved(null);

		try {
			const response = await fetch("/api/devenv/seo", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ repoName, path, title, description, hidden }),
			});
			const result = await response.json().catch(() => ({}));
			if (!response.ok || !result.ok) {
				setError(result.error || "The change could not be saved.");
				setStatus("ready");
				return;
			}
			setTitle(result.title);
			setDescription(result.description);
			setHidden(result.hidden === true);
			setStored({ title: result.title, description: result.description, hidden: result.hidden === true });
			setSaved("Saved. It goes live when you publish your changes.");
			setStatus("ready");
			toast.success("Page SEO saved");
			onSaved?.();
		} catch {
			setError("The change could not be saved.");
			setStatus("ready");
		}

	}




	return (
		<Dialog open={open} onOpenChange={setOpen}>

			<DialogTrigger asChild>
				<button
					className={className}
					data-testid="page-seo-button"
					disabled={disabled}
					type="button"
				>
					<Search className="size-3.5" />
					SEO
				</button>
			</DialogTrigger>

			<DialogContent>

				<DialogHeader>
					<DialogTitle>Page SEO</DialogTitle>
					<DialogDescription>
						The title and description search engines show for this page. None of this appears on the page itself.
					</DialogDescription>
				</DialogHeader>


				{/* Which page: the one in the preview, or one typed here. */}
				<form
					className="space-y-2"
					onSubmit={(event) => {
						event.preventDefault();
						if (pathDraft.trim().startsWith("/")) {
							load(pathDraft.trim());
						}
					}}
				>
					<Label htmlFor="page-seo-path">Page</Label>
					<div className="flex gap-2">
						<Input
							id="page-seo-path"
							value={pathDraft}
							className="font-mono text-sm"
							autoComplete="off"
							spellCheck={false}
							maxLength={500}
							disabled={busy}
							onChange={(event) => setPathDraft(event.target.value)}
						/>
						<Button
							type="submit"
							variant="outline"
							disabled={busy || status === "loading" || !pathDraft.trim().startsWith("/") || pathDraft.trim() === path}
						>
							Load
						</Button>
					</div>
				</form>


				{status === "loading" && (
					<div className="space-y-3">
						<Skeleton className="h-9 w-full" />
						<Skeleton className="h-20 w-full" />
					</div>
				)}


				{status === "unavailable" && (
					<p className="text-sm text-muted-foreground" data-testid="page-seo-unavailable">
						{error} You can ask the assistant in the chat to change it instead.
					</p>
				)}


				{(status === "ready" || status === "saving") && (
					<div className="space-y-4">

						<div className="space-y-2">
							<div className="flex items-baseline justify-between">
								<Label htmlFor="page-seo-title">Title tag</Label>
								<span
									className={cn("text-xs tabular-nums text-muted-foreground", title.length > TITLE_GUIDE && "text-amber-600 dark:text-amber-500")}
								>
									{title.length} / {TITLE_GUIDE}
								</span>
							</div>
							<Input
								id="page-seo-title"
								value={title}
								maxLength={TITLE_MOST}
								disabled={busy}
								onChange={(event) => {
									setTitle(event.target.value);
									setError(null);
									setSaved(null);
								}}
							/>
						</div>

						<div className="space-y-2">
							<div className="flex items-baseline justify-between">
								<Label htmlFor="page-seo-description">Meta description</Label>
								<span
									className={cn("text-xs tabular-nums text-muted-foreground", description.length > DESCRIPTION_GUIDE && "text-amber-600 dark:text-amber-500")}
								>
									{description.length} / {DESCRIPTION_GUIDE}
								</span>
							</div>
							<Textarea
								id="page-seo-description"
								value={description}
								rows={4}
								maxLength={DESCRIPTION_MOST}
								disabled={busy}
								onChange={(event) => {
									setDescription(event.target.value);
									setError(null);
									setSaved(null);
								}}
							/>
							<p className="text-xs text-muted-foreground">
								Search results usually cut a title near {TITLE_GUIDE} characters and a description near {DESCRIPTION_GUIDE}. Longer ones are saved as written.
							</p>
						</div>

						{/* Hiding a page (which also took it out of the sitemap) is no
						    longer offered: seeing the sitemap turned out to be
						    enough (2026-11-27; the "Sitemap" button below shows
						    it). The switch is still drawn for a page that is
						    hidden now, so that it can be listed again; once that
						    is saved the switch is gone for that page too. The
						    server still understands `hidden`. */}
						{stored.hidden && (
						<div className="space-y-2">
							<div className="flex items-center justify-between gap-4">
								<Label htmlFor="page-seo-hidden">Hide this page from search engines</Label>
								<Switch
									id="page-seo-hidden"
									checked={hidden}
									disabled={busy || (path === "/" && !hidden)}
									data-testid="page-seo-hidden"
									onCheckedChange={(next) => {
										setHidden(next);
										setError(null);
										setSaved(null);
									}}
								/>
							</div>
							<p className="text-xs text-muted-foreground">
								{path === "/"
									? "The home page cannot be hidden."
									: "This page is hidden: it is left out of the sitemap, and search engines are asked not to list it. Turn this off to list it again."}
							</p>
						</div>
						)}


						{error && (
							<p className="text-sm text-destructive" role="alert">
								{error}
							</p>
						)}

						{saved && !changed && (
							<p className="text-sm text-muted-foreground" role="status">
								{saved}
							</p>
						)}

					</div>
				)}


				<DialogFooter className="sm:justify-between">
					{/* Site-wide, not this page's: the rules for search engines' crawlers. */}
					<div className="flex gap-2">
					<RobotsTxtDialog repoName={repoName} source="editor" disabled={busy} onSaved={onSaved} />
					{/* Site-wide too, and read-only: the pages in the site's sitemap. */}
					<SitemapDialog repoName={repoName} source="editor" disabled={busy} />
					</div>
					<div className="flex gap-2">
					<Button variant="outline" onClick={() => setOpen(false)}>
						Close
					</Button>
					{(status === "ready" || status === "saving") && (
						<Button
							onClick={save}
							disabled={busy || !changed || !title.trim()}
							data-testid="page-seo-save"
						>
							{busy ? "Saving…" : "Save"}
						</Button>
					)}
					</div>
				</DialogFooter>

			</DialogContent>

		</Dialog>
	);


}
