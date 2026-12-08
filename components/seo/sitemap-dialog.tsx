// @/components/seo/sitemap-dialog.tsx
//
// The "Sitemap" button and the dialog it opens: the pages in a site's
// sitemap, to look at. Nothing here can be changed. It sits beside the
// robots.txt button: in the editor's SEO dialog and on the dashboard's SEO
// page.
//
// It replaced the one way there was to change a sitemap (a switch that hid
// a page from search engines, which also took it out of the sitemap): the
// people using this needed to see the sitemap, not edit it (2026-11-27).
//
// What is listed is the site's own /sitemap.xml as the editor's copy of the
// site produces it, so a page added or removed since the last publish is
// already reflected. The link at the foot opens the sitemap on the live
// site, which shows what is published.
//
// `source` says how it reaches the site, as for the robots.txt dialog: in
// the editor the preview is already running, so it uses /api/devenv/sitemap,
// which never starts a stopped environment. On the dashboard nothing is
// open, so it uses the SEO page's server action, which does.
"use client";

import * as React from "react";
import { ExternalLink, Network } from "lucide-react";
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
import { Skeleton } from "@/components/ui/skeleton";
import { loadSitemap } from "@/app/dashboard/seo/actions";
import type { SitemapPage, SitemapResult } from "@/services/dev-environment/types";






type Status = "loading" | "ready" | "unavailable";






export function SitemapDialog({
	repoName,
	source,
	disabled,
}: {
	repoName: string;
	source: "editor" | "dashboard";
	// While a change, publish or discard is running.
	disabled?: boolean;
}) {


	const [open, setOpen] = React.useState(false);
	const [status, setStatus] = React.useState<Status>("loading");
	const [pages, setPages] = React.useState<SitemapPage[]>([]);
	const [address, setAddress] = React.useState("");
	const [error, setError] = React.useState<string | null>(null);




	const read = React.useCallback(async (): Promise<SitemapResult> => {
		if (source === "dashboard") {
			return loadSitemap(repoName);
		}
		const response = await fetch(`/api/devenv/sitemap?site=${encodeURIComponent(repoName)}`);
		const result = await response.json().catch(() => ({}));
		return result.ok !== undefined ? result : { ok: false, reason: "invalid", error: result.error || "The sitemap could not be read." };
	}, [repoName, source]);




	// On open: read what the site has now.
	React.useEffect(() => {

		if (!open) {
			return;
		}

		let cancelled = false;
		setStatus("loading");
		setError(null);

		read()
			.then((result) => {
				if (cancelled) {
					return;
				}
				if (!result.ok) {
					setError(result.error);
					setStatus("unavailable");
					return;
				}
				setPages(result.pages);
				setAddress(result.address);
				setStatus("ready");
			})
			.catch(() => {
				if (cancelled) {
					return;
				}
				setError("The sitemap could not be read.");
				setStatus("unavailable");
			});

		return () => {
			cancelled = true;
		};

	}, [open, read]);




	return (
		<Dialog open={open} onOpenChange={setOpen}>

			<DialogTrigger asChild>
				<Button variant="outline" disabled={disabled} data-testid="sitemap-button">
					<Network className="size-4" />
					Sitemap
				</Button>
			</DialogTrigger>

			<DialogContent className="max-w-2xl">

				<DialogHeader>
					<DialogTitle>Sitemap</DialogTitle>
					<DialogDescription>
						The pages your site tells search engines about. Your site keeps this list up to date itself, so there is nothing to change here.
					</DialogDescription>
				</DialogHeader>


				{status === "loading" && (
					<div className="space-y-3">
						<Skeleton className="h-5 w-1/3" />
						<Skeleton className="h-64 w-full" />
					</div>
				)}


				{status === "unavailable" && (
					<p className="text-sm text-muted-foreground" data-testid="sitemap-unavailable">
						{error}
					</p>
				)}


				{status === "ready" && (
					// min-w-0: the dialog is a grid, and without it a long address
					// widens this past the dialog and nothing is cut short.
					<div className="min-w-0 space-y-3">

						<p className="text-sm text-muted-foreground" data-testid="sitemap-count">
							<span className="font-medium text-foreground">{pages.length.toLocaleString()}</span> {pages.length === 1 ? "page" : "pages"}, including any changes you have not published yet.
						</p>

						<div className="max-h-[50vh] overflow-y-auto rounded-md border" data-testid="sitemap-list">
							<ul className="divide-y">
								{pages.map((page, index) => (
									<li className="flex items-baseline justify-between gap-4 px-3 py-1.5" key={`${page.loc}-${index}`}>
										<span className="min-w-0 truncate font-mono text-xs" title={page.loc}>{page.path}</span>
										{page.lastModified && (
											<span className="shrink-0 text-xs tabular-nums text-muted-foreground" title="Last changed">{page.lastModified}</span>
										)}
									</li>
								))}
							</ul>
						</div>

					</div>
				)}


				<DialogFooter className="sm:justify-between">
					{/* The real file, on the live site: what is published. */}
					{status === "ready" && address ? (
						<Button asChild variant="outline">
							<a data-testid="sitemap-open" href={address} rel="noreferrer" target="_blank">
								<ExternalLink className="size-4" />
								Open sitemap.xml
							</a>
						</Button>
					) : <span />}
					<Button variant="outline" onClick={() => setOpen(false)}>
						Close
					</Button>
				</DialogFooter>

			</DialogContent>

		</Dialog>
	);


}
