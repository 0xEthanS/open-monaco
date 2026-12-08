"use client";

// @/components/chat/changes-dialog.tsx
//
// The dev environment's unpublished work -- the browser equivalent of looking
// at `git status` / `git diff` before `git push`. Publish commits and pushes
// to main (Vercel CI/CD takes it live); Discard resets the working copy.

import { Eye, GitMerge, Undo2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useRunStatus } from "@/hooks/use-run-status";
import { useSiteHistory } from "@/hooks/use-site-history";


import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "@/components/ui/hover-card";
import { cn } from "@/lib/utils";





const EASE_OUT = "cubic-bezier(0.23,1,0.32,1)";


const buttonClass = cn(
	"inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5",
	"text-xs font-medium",
	"transition-[transform,background-color,color,opacity] duration-150",
	"active:scale-[0.97]",
	"disabled:pointer-events-none disabled:opacity-40",
	"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
);




type Changes = { files: string[]; diff: string };






export function ChangesDialog({ repoName }: { repoName: string | undefined }) {


	const [open, setOpen] = useState(false);
	const [changes, setChanges] = useState<Changes | null>(null);
	const [isLoading, setIsLoading] = useState(false);
	const [busyAction, setBusyAction] = useState<"publish" | "discard" | null>(null);
	// A change in flight on this site: publishing or discarding now would
	// be refused by the lock, so the buttons are paused instead.
	const { busy: siteBusy, refresh: refreshRunStatus } = useRunStatus(repoName);
	const { refresh: refreshHistory } = useSiteHistory(repoName);
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const [message, setMessage] = useState("");




	const load = useCallback(async () => {
		if (!repoName) return;
		setIsLoading(true);
		try {
			const response = await fetch(`/api/devenv/changes?site=${encodeURIComponent(repoName)}`);
			const result = await response.json();
			if (!response.ok) throw new Error(result.error || "Could not load changes");
			setChanges(result);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Could not load changes");
		} finally {
			setIsLoading(false);
		}
	}, [repoName]);


	useEffect(() => {
		if (open) {
			setConfirmDiscard(false);
			load();
		}
	}, [open, load]);




	const run = async (action: "publish" | "discard") => {

		if (!repoName) return;

		setBusyAction(action);

		try {


			const response = await fetch("/api/devenv/changes", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ repoName, action, message }),
			});


			const result = await response.json();


			if (!response.ok) throw new Error(result.error || `${action} failed`);


			if (action === "publish") {
				// The server's message is written for us ("Published 2 file(s) to
				// main."). Say it in the user's terms, and keep any note it adds
				// about changes that were held back.
				//toast.success(result.published ? `${result.message} (${result.sha})` : result.message);
				const note = String(result.message ?? "").replace(/^(Published \d+ file\(s\) to main\.|Nothing to publish\.)/, "");
				toast.success(
					(result.published
						? "Published. Your live site will update in a minute or two."
						: "Nothing waiting to be published.") + note
				);
				setMessage("");
			} else {
				toast.success("Changes discarded.");
			}


			setOpen(false);


		} catch (err) {
			toast.error(err instanceof Error ? err.message : `${action} failed`);
		} finally {
			setBusyAction(null);
			setConfirmDiscard(false);
			refreshRunStatus();
			// A discard is a step that can be undone; a publish moves the
			// "published" mark.
			refreshHistory();
		}

	};




	const hasChanges = (changes?.files.length ?? 0) > 0;


	return (
		<Dialog onOpenChange={setOpen} open={open}>




			{/*
				"Publish" pushes straight away (the simple path). Hovering it drops
				down a "Preview changes" option that opens the diff dialog below
				(the technical path).
			*/}
			<HoverCard closeDelay={150} openDelay={150}>

				<HoverCardTrigger asChild>
					<button
						className={cn(buttonClass, "bg-slate-600 text-slate-100 hover:bg-slate-500 hover:text-slate-100")}
						disabled={!repoName || busyAction !== null || siteBusy}
						onClick={() => run("publish")}
						style={{ transitionTimingFunction: EASE_OUT }}
						type="button"
					>
						<GitMerge className="size-3.5" />
						{busyAction === "publish" ? "Publishing…" : "Publish"}
					</button>
				</HoverCardTrigger>

				<HoverCardContent align="end" className="w-auto p-1" side="bottom">
					<p className="px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground">
						Put your changes on your live website
					</p>
					<button
						className={cn(buttonClass, "w-full text-muted-foreground hover:bg-muted hover:text-foreground")}
						disabled={!repoName}
						onClick={() => setOpen(true)}
						style={{ transitionTimingFunction: EASE_OUT }}
						type="button"
					>
						<Eye className="size-3.5" />
						Review changes first
					</button>
				</HoverCardContent>

			</HoverCard>




			{/*
				Discard in the actions bar: removed. With the undo / redo arrows in
				the bar, Discard is the occasional "back to my live site" action
				and lives only in the dialog below. Kept for reference:

				Discard: throws away all unpublished changes. Takes two clicks, like
				the Discard in the dialog; moving away cancels the confirm.

			<Tooltip>
				<TooltipTrigger asChild>
					<button
						className={cn(
							buttonClass,
							confirmDiscard && !open
								? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
								: "text-muted-foreground hover:bg-muted hover:text-foreground"
						)}
						disabled={!repoName || busyAction !== null || siteBusy}
						onBlur={() => setConfirmDiscard(false)}
						onClick={() => (confirmDiscard ? run("discard") : setConfirmDiscard(true))}
						onMouseLeave={() => setConfirmDiscard(false)}
						style={{ transitionTimingFunction: EASE_OUT }}
						type="button"
					>
						<Undo2 className="size-3.5" />
						{busyAction === "discard" ? "Discarding…" : confirmDiscard && !open ? "Click again to discard" : "Discard changes"}
					</button>
				</TooltipTrigger>

				<TooltipContent className="text-xs" side="bottom">
					Throw away every change that isn't published yet. Your live website is not affected.
				</TooltipContent>
			</Tooltip>
			*/}




			<DialogContent className="max-w-3xl">


				<DialogHeader>

					<DialogTitle>
						Changes not live yet
					</DialogTitle>

					<DialogDescription>
						These edits are only in your preview. Publishing puts them on your live website.
					</DialogDescription>

				</DialogHeader>


				{isLoading && !changes && (
					<p className="text-sm text-muted-foreground">
						Loading…
					</p>
				)}


				{changes && !hasChanges && (
					<p className="text-sm text-muted-foreground">
						Nothing waiting to be published.
					</p>
				)}


				{changes && hasChanges && (
					<div className="flex min-w-0 flex-col gap-3">

						<ul className="flex flex-col gap-0.5 text-xs font-mono">
							{changes.files.map((file) => (
								<li className="truncate" key={file}>
									{file}
								</li>
							))}
						</ul>

						<pre className="max-h-[45vh] overflow-auto rounded-md bg-muted p-3 text-[11px] leading-relaxed">
							{changes.diff.split("\n").map((line, index) => (
								<span
									className={cn(
										"block",
										line.startsWith("+") && !line.startsWith("+++") && "text-emerald-600 dark:text-emerald-400",
										line.startsWith("-") && !line.startsWith("---") && "text-red-600 dark:text-red-400",
										line.startsWith("@@") && "text-muted-foreground"
									)}
									// biome-ignore lint/suspicious/noArrayIndexKey: diff lines are static
									key={index}
								>
									{line || " "}
								</span>
							))}
						</pre>

						<input
							className="w-full rounded-md border bg-background px-3 py-2 text-sm"
							onChange={(e) => setMessage(e.target.value)}
							placeholder="Describe what you changed (optional)"
							value={message}
						/>

					</div>
				)}


				<DialogFooter className="gap-2 sm:justify-between">

					<button
						className={cn(
							buttonClass,
							confirmDiscard
								? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
								: "text-muted-foreground hover:bg-muted hover:text-foreground"
						)}
						disabled={!hasChanges || busyAction !== null || siteBusy}
						onClick={() => (confirmDiscard ? run("discard") : setConfirmDiscard(true))}
						style={{ transitionTimingFunction: EASE_OUT }}
						type="button"
					>
						<Undo2 className="size-3.5" />
						{busyAction === "discard" ? "Discarding…" : confirmDiscard ? "Click again to discard" : "Discard changes"}
					</button>

					<button
						className={cn(buttonClass, "bg-primary text-primary-foreground hover:bg-primary/90")}
						disabled={!hasChanges || busyAction !== null || siteBusy}
						onClick={() => run("publish")}
						style={{ transitionTimingFunction: EASE_OUT }}
						type="button"
					>
						<GitMerge className="size-3.5" />
						{busyAction === "publish" ? "Publishing…" : "Publish to live site"}
					</button>

				</DialogFooter>


			</DialogContent>




		</Dialog>
	);
}







