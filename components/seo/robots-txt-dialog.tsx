// @/components/seo/robots-txt-dialog.tsx
//
// The "robots.txt" button and the dialog it opens: the rules a site gives
// search engines' crawlers. It sits where the rest of a site's SEO is
// edited: in the editor's SEO dialog and on the dashboard's SEO page.
//
// A migrated site keeps these rules as text in its own content, not as a
// file (see services/dev-environment/helpers/robots-txt.ts). The site adds
// the "Sitemap:" line itself, so that line is shown under the box and
// cannot be edited here.
//
// Saving is a direct edit: no agent run, no credits. It is an unpublished
// change like any other: one undo step, listed under Changes, live on
// Publish.
//
// `source` says how it reaches the site. In the editor the preview is
// already running, so it uses /api/devenv/robots, which never starts a
// stopped environment. On the dashboard nothing is open, so it uses the SEO
// page's server actions, which do.
"use client";

import * as React from "react";
import { FileText } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { loadRobotsTxt, saveRobotsTxt } from "@/app/dashboard/seo/actions";
import type { RobotsTxtResult } from "@/services/dev-environment/types";






// What the server accepts.
const TEXT_MOST = 20000;


type Status = "loading" | "ready" | "saving" | "unavailable";

type Change = { text: string; confirmBlockAll?: boolean } | { restore: true };






export function RobotsTxtDialog({
	repoName,
	source,
	disabled,
	onSaved,
}: {
	repoName: string;
	source: "editor" | "dashboard";
	// While a change, publish or discard is running.
	disabled?: boolean;
	// After a save: the editor refreshes its undo button and the preview.
	onSaved?: () => void;
}) {


	const [open, setOpen] = React.useState(false);
	const [status, setStatus] = React.useState<Status>("loading");

	const [text, setText] = React.useState("");
	const [stored, setStored] = React.useState("");
	const [sitemapLine, setSitemapLine] = React.useState("");
	const [edited, setEdited] = React.useState(false);

	const [error, setError] = React.useState<string | null>(null);
	const [saved, setSaved] = React.useState<string | null>(null);
	// The rules shut every search engine out: Save has to be pressed again.
	const [confirmBlockAll, setConfirmBlockAll] = React.useState(false);


	const changed = text !== stored;
	const busy = status === "saving";




	const read = React.useCallback(async (): Promise<RobotsTxtResult> => {
		if (source === "dashboard") {
			return loadRobotsTxt(repoName);
		}
		const response = await fetch(`/api/devenv/robots?site=${encodeURIComponent(repoName)}`);
		const result = await response.json().catch(() => ({}));
		return result.ok !== undefined ? result : { ok: false, reason: "invalid", error: result.error || "The robots.txt could not be read." };
	}, [repoName, source]);


	const write = React.useCallback(async (change: Change): Promise<RobotsTxtResult> => {
		if (source === "dashboard") {
			return saveRobotsTxt(repoName, change);
		}
		const response = await fetch("/api/devenv/robots", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ repoName, ...change }),
		});
		const result = await response.json().catch(() => ({}));
		return result.ok !== undefined ? result : { ok: false, reason: "invalid", error: result.error || "The change could not be saved." };
	}, [repoName, source]);




	// On open: read what the site has now.
	React.useEffect(() => {

		if (!open) {
			return;
		}

		let cancelled = false;
		setStatus("loading");
		setError(null);
		setSaved(null);
		setConfirmBlockAll(false);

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
				setText(result.text);
				setStored(result.text);
				setSitemapLine(result.sitemapLine);
				setEdited(result.edited);
				setStatus("ready");
			})
			.catch(() => {
				if (cancelled) {
					return;
				}
				setError("The robots.txt could not be read.");
				setStatus("unavailable");
			});

		return () => {
			cancelled = true;
		};

	}, [open, read]);




	async function apply(change: Change) {

		setStatus("saving");
		setError(null);
		setSaved(null);

		try {

			const result = await write(change);

			if (!result.ok) {
				if (result.reason === "blocks-all") {
					setConfirmBlockAll(true);
				} else {
					setError(result.error);
				}
				setStatus("ready");
				return;
			}

			setText(result.text);
			setStored(result.text);
			setSitemapLine(result.sitemapLine);
			setEdited(result.edited);
			setConfirmBlockAll(false);
			setSaved(
				"restore" in change
					? "The original is back. It goes live when you publish your changes."
					: result.removedSitemapLines
						? "Saved, without the Sitemap line: your site adds that itself. It goes live when you publish your changes."
						: "Saved. It goes live when you publish your changes."
			);
			setStatus("ready");
			toast.success("restore" in change ? "robots.txt restored" : "robots.txt saved");
			onSaved?.();

		} catch {
			setError("The change could not be saved.");
			setStatus("ready");
		}

	}




	return (
		<Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>

			<DialogTrigger asChild>
				<Button variant="outline" disabled={disabled} data-testid="robots-txt-button">
					<FileText className="size-4" />
					robots.txt
				</Button>
			</DialogTrigger>

			<DialogContent className="max-w-2xl">

				<DialogHeader>
					<DialogTitle>robots.txt</DialogTitle>
					<DialogDescription>
						The rules your site gives search engines’ crawlers: which parts they may read. Most sites never need to change these.
					</DialogDescription>
				</DialogHeader>


				{status === "loading" && (
					<div className="space-y-3">
						<Skeleton className="h-48 w-full" />
						<Skeleton className="h-5 w-2/3" />
					</div>
				)}


				{status === "unavailable" && (
					<p className="text-sm text-muted-foreground" data-testid="robots-txt-unavailable">
						{error}
					</p>
				)}


				{(status === "ready" || status === "saving") && (
					<div className="space-y-4">

						<div className="space-y-2">
							<Label htmlFor="robots-txt-text">Rules</Label>
							<Textarea
								id="robots-txt-text"
								value={text}
								rows={14}
								maxLength={TEXT_MOST}
								spellCheck={false}
								autoComplete="off"
								disabled={busy}
								className="font-mono text-xs leading-relaxed"
								placeholder={"User-agent: *\nDisallow: /private/"}
								onChange={(event) => {
									setText(event.target.value);
									setError(null);
									setSaved(null);
									setConfirmBlockAll(false);
								}}
							/>
							<p className="text-xs text-muted-foreground">
								One rule per line, like <span className="font-mono">Disallow: /private/</span>. A line starting with # is a note. Left empty, crawlers may read everything.
							</p>
						</div>

						{sitemapLine && (
							<div className="space-y-1">
								<p className="text-xs text-muted-foreground">Your site adds this line itself, so it always points at your current sitemap:</p>
								<p className="break-all rounded-md bg-muted px-3 py-2 font-mono text-xs" data-testid="robots-txt-sitemap-line">{sitemapLine}</p>
							</div>
						)}

						{confirmBlockAll && (
							<Alert variant="destructive" data-testid="robots-txt-blocks-all">
								<AlertTitle>This hides your whole site from search engines</AlertTitle>
								<AlertDescription>
									These rules tell every crawler to stay out of every page (<span className="font-mono">User-agent: *</span> with <span className="font-mono">Disallow: /</span>). If that is what you want, press “Save anyway”.
								</AlertDescription>
							</Alert>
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

					<div>
						{(status === "ready" || status === "saving") && edited && (
							<Button
								variant="ghost"
								disabled={busy}
								data-testid="robots-txt-restore"
								onClick={() => apply({ restore: true })}
							>
								Restore original
							</Button>
						)}
					</div>

					<div className="flex gap-2">
						<Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
							Close
						</Button>
						{(status === "ready" || status === "saving") && (
							<Button
								variant={confirmBlockAll ? "destructive" : "default"}
								disabled={busy || !changed}
								data-testid="robots-txt-save"
								onClick={() => apply({ text, confirmBlockAll })}
							>
								{busy ? "Saving…" : confirmBlockAll ? "Save anyway" : "Save"}
							</Button>
						)}
					</div>

				</DialogFooter>

			</DialogContent>

		</Dialog>
	);


}
