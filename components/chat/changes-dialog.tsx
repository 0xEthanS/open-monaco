"use client";

// @/components/chat/changes-dialog.tsx
//
// The dev environment's unpublished work -- the browser equivalent of looking
// at `git status` / `git diff` before `git push`. Publish commits and pushes
// to main (Vercel CI/CD takes it live); Discard resets the working copy.

import { GitMerge } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useRunStatus } from "@/hooks/use-run-status";
import { useSiteHistory } from "@/hooks/use-site-history";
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






export function ChangesDialog(
	{ 
		repoName 
	}:{ 
		repoName: string | undefined 
	}
) {




	const [busyAction, setBusyAction] = useState<"publish" | "discard" | null>(null);
	const { busy: siteBusy, refresh: refreshRunStatus } = useRunStatus(repoName);
	const { refresh: refreshHistory } = useSiteHistory(repoName);
	const [message, setMessage] = useState("");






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


		} catch (err) {
			toast.error(err instanceof Error ? err.message : `${action} failed`);
		} finally {
			setBusyAction(null);
			refreshRunStatus();
			// A discard is a step that can be undone; a publish moves the
			// "published" mark.
			refreshHistory();
		}

	};






	return (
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
		</HoverCard>
	);
}







