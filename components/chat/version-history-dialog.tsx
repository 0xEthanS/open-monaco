"use client";

// @/components/chat/version-history-dialog.tsx
//
// The site's version history: every publish to the live website, newest
// first, with its date. Opened from the card under the undo / redo arrows
// (artifact-actions.tsx).
//
// "Load into editor" puts that version in the preview as a change that is
// not live yet (POST /api/devenv/versions). The live site only changes when
// the user publishes, and Undo brings back what was in the editor before.
// The list comes from GitHub (GET /api/devenv/versions), a page at a time.

import { useCallback, useEffect, useState } from "react";
import { History } from "lucide-react";
import { toast } from "sonner";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";






// Custom ease-out curve with more punch than the CSS default.
const EASE_OUT = "cubic-bezier(0.23,1,0.32,1)";

const buttonClass = cn(
	"inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5",
	"text-xs font-medium",
	"transition-[transform,background-color,color,opacity] duration-150",
	"active:scale-[0.97]",
	"disabled:pointer-events-none disabled:opacity-40",
	"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
);

// Long enough to read the toast and reach Undo.
const UNDO_TOAST_MS = 8000;




type Version = {
	sha: string;
	title: string;
	date: string;
	current: boolean;
};

type VersionsPage = {
	versions: Version[];
	// What to ask for to get older versions; null when there are none.
	next: number | null;
};




// "12 Nov 2026, 3:42 PM" in the user's own time zone.
function versionDate(date: string) {
	const when = new Date(date);
	if (Number.isNaN(when.getTime())) {
		return "Unknown date";
	}
	return when.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}






export function VersionHistoryDialog({
	repoName,
	open,
	onOpenChange,
	busy,
	onLoaded,
	onUndo,
}: {
	repoName: string | undefined;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	// A change, publish or discard is running: loading has to wait.
	busy: boolean;
	// A version was loaded into the editor: refresh what shows it.
	onLoaded: () => void;
	// The toast's Undo.
	onUndo: () => void;
}) {


	const [versions, setVersions] = useState<Version[]>([]);
	// Whether the list has been read at least once, and where the older
	// versions continue (null: there are none).
	const [hasRead, setHasRead] = useState(false);
	const [next, setNext] = useState<number | null>(null);
	// What the last read asked for, for "Try again".
	const [lastFrom, setLastFrom] = useState(1);
	const [isLoading, setIsLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// The version waiting for its second click, and the one being loaded.
	const [confirmSha, setConfirmSha] = useState<string | null>(null);
	const [loadingSha, setLoadingSha] = useState<string | null>(null);




	// ============================================
	// Read a page of the list
	// ============================================
	const readPage = useCallback(async (from: number) => {

		if (!repoName) return;

		setIsLoading(true);
		setError(null);
		setLastFrom(from);

		try {

			const response = await fetch(`/api/devenv/versions?site=${encodeURIComponent(repoName)}&from=${from}`);
			const result = await response.json().catch(() => ({}));

			if (!response.ok) throw new Error(result.error || "Could not load the version history");

			const read = result as VersionsPage;
			setVersions((current) => (from === 1 ? read.versions : [...current, ...read.versions]));
			setNext(read.next);
			setHasRead(true);

		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load the version history");
		} finally {
			setIsLoading(false);
		}

	}, [repoName]);


	// Read afresh each time the dialog opens: a publish adds a version.
	useEffect(() => {
		if (open) {
			setConfirmSha(null);
			readPage(1);
		}
	}, [open, readPage]);




	// ============================================
	// Load a version into the editor
	// ============================================
	const load = async (version: Version) => {

		if (!repoName || loadingSha) return;

		setLoadingSha(version.sha);

		try {

			const response = await fetch("/api/devenv/versions", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				// The time zone is for the day in the undo step's name.
				body: JSON.stringify({ repoName, sha: version.sha, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
			});

			const result = await response.json().catch(() => ({}));

			if (!response.ok) throw new Error(result.error || "Could not load that version");

			onLoaded();
			onOpenChange(false);

			if (result.files === 0) {
				toast.success("That version is the same as your live website", {
					description: "The editor now shows your live website.",
					duration: UNDO_TOAST_MS,
					action: { label: "Undo", onClick: onUndo },
				});
			} else {
				toast.success(`Loaded the version from ${versionDate(version.date)}`, {
					description: "Not live until you publish.",
					duration: UNDO_TOAST_MS,
					action: { label: "Undo", onClick: onUndo },
				});
			}

		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Could not load that version");
		} finally {
			setLoadingSha(null);
			setConfirmSha(null);
		}

	};




	return (
		<Dialog onOpenChange={onOpenChange} open={open}>
			<DialogContent className="flex max-h-[85vh] max-w-lg flex-col gap-4" data-testid="version-history-dialog">


				<DialogHeader>

					<DialogTitle>
						Version history
					</DialogTitle>

					<DialogDescription>
						Every version you have published to your live website. Loading one puts it in the editor; your live website only changes when you publish.
					</DialogDescription>

				</DialogHeader>


				{error && (
					<div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
						<span className="min-w-0">{error}</span>
						<button
							className={cn(buttonClass, "text-foreground hover:bg-muted")}
							onClick={() => readPage(lastFrom)}
							style={{ transitionTimingFunction: EASE_OUT }}
							type="button"
						>
							Try again
						</button>
					</div>
				)}


				{isLoading && versions.length === 0 && (
					<p className="text-sm text-muted-foreground">
						Loading…
					</p>
				)}


				{!isLoading && !error && hasRead && versions.length === 0 && next === null && (
					<p className="text-sm text-muted-foreground">
						No published versions yet. Each time you publish, a version is saved here.
					</p>
				)}


				{/* Also drawn with no versions yet but more of main to look
				    through, for its "Show older versions" button. */}
				{(versions.length > 0 || next !== null) && (
					<ul
						className="-mx-2 flex min-h-0 flex-col overflow-y-auto"
						data-testid="version-history-list"
					>
						{versions.map((version) => {
							const confirming = confirmSha === version.sha;
							const loading = loadingSha === version.sha;
							return (
								<li
									className={cn(
										"flex flex-col gap-2 rounded-md px-2 py-2.5",
										confirming && "bg-muted/60"
									)}
									data-testid="version-row"
									key={version.sha}
								>

									<div className="flex items-center gap-3">

										<History className="size-4 shrink-0 text-muted-foreground" />

										<div className="flex min-w-0 flex-1 flex-col">
											<span className="flex items-center gap-2 text-sm font-medium tabular-nums">
												{versionDate(version.date)}
												{version.current && (
													<span
														className="rounded bg-primary/10 px-1.5 text-[10px] font-medium leading-4 text-primary"
														data-testid="version-current"
													>
														Live now
													</span>
												)}
											</span>
											{version.title && (
												<span className="truncate text-xs text-muted-foreground" title={version.title}>
													{version.title}
												</span>
											)}
										</div>

										{!confirming && (
											<button
												className={cn(buttonClass, "border text-foreground hover:bg-muted")}
												data-testid="version-load"
												disabled={busy || loadingSha !== null}
												onClick={() => setConfirmSha(version.sha)}
												style={{ transitionTimingFunction: EASE_OUT }}
												type="button"
											>
												Load into editor
											</button>
										)}

									</div>

									{/* The second step: says what loading does before it does it */}
									{confirming && (
										<div className="flex flex-col gap-2 pl-7">
											<p className="text-xs text-muted-foreground">
												{version.current
													? "The editor will show your live website. Changes you have not published are replaced. You can undo this."
													: "The editor will show this version. Changes you have not published are replaced, and nothing goes live until you publish. You can undo this."}
											</p>
											<div className="flex items-center gap-2">
												<button
													className={cn(buttonClass, "bg-primary text-primary-foreground hover:bg-primary/90")}
													data-testid="version-load-confirm"
													disabled={busy || loadingSha !== null}
													onClick={() => load(version)}
													style={{ transitionTimingFunction: EASE_OUT }}
													type="button"
												>
													{loading ? "Loading…" : "Load this version"}
												</button>
												<button
													className={cn(buttonClass, "text-muted-foreground hover:bg-muted hover:text-foreground")}
													disabled={loadingSha !== null}
													onClick={() => setConfirmSha(null)}
													style={{ transitionTimingFunction: EASE_OUT }}
													type="button"
												>
													Cancel
												</button>
											</div>
										</div>
									)}

								</li>
							);
						})}

						{next !== null && (
							<li className="px-2 py-2">
								<button
									className={cn(buttonClass, "w-full border text-foreground hover:bg-muted")}
									data-testid="version-load-more"
									disabled={isLoading}
									onClick={() => next !== null && readPage(next)}
									style={{ transitionTimingFunction: EASE_OUT }}
									type="button"
								>
									{isLoading ? "Loading…" : "Show older versions"}
								</button>
							</li>
						)}
					</ul>
				)}


			</DialogContent>
		</Dialog>
	);
}
