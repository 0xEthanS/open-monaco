import { type Dispatch, memo, type SetStateAction, useState } from "react";
import { Separator } from "@/components/ui/separator";
import { 
	Ellipsis, 
	History, 
	MousePointer, 
	RotateCw, 
} from "lucide-react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { RedoIcon, UndoIcon } from "@/components/icons";
import { toast } from "sonner";
import { ChangesDialog } from "@/components/chat/changes-dialog";
import { VersionHistoryDialog } from "@/components/chat/version-history-dialog";
import { cn } from "@/lib/utils";
import { useRunStatus } from "@/hooks/use-run-status";
import { useSiteHistory } from "@/hooks/use-site-history";





// Custom ease-out curve with more punch than the CSS default.
// See: https://easing.dev — cubic-bezier(0.23, 1, 0.32, 1)
const EASE_OUT = "cubic-bezier(0.23,1,0.32,1)";

const actionButtonClass = cn(
	"inline-flex items-center gap-1.5 rounded-md",
	"text-xs font-medium",
	"transition-[transform,background-color,color,opacity] duration-150",
	"active:scale-[0.97]",
	"disabled:pointer-events-none disabled:opacity-40",
	"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
	"text-muted-foreground hover:bg-muted hover:text-foreground"
);






function PureArtifactActions({
	reactGrabActive,
	setReactGrabActive,
	setRefreshToken,
	branchValue,
	repoName
}: {
	reactGrabActive: boolean;
	setReactGrabActive: Dispatch<SetStateAction<boolean>>;
	setRefreshToken: Dispatch<SetStateAction<number>>;
	branchValue: string;
	repoName: string | undefined;
}) {




	// Undo / redo: one step back or forward through the site's changes
	// (POST /api/devenv/history). Paused while a change, publish or discard
	// is running: the server would refuse it.
	const { history, set: setHistory, refresh: refreshHistory } = useSiteHistory(repoName);
	const { busy: siteBusy, refresh: refreshRunStatus } = useRunStatus(repoName);
	const [stepping, setStepping] = useState<"undo" | "redo" | null>(null);

	// The card under the two arrows names the one the mouse is on, and holds
	// the button that opens the version history (every publish, with a way
	// to load one back into the editor).

	const [versionsOpen, setVersionsOpen] = useState(false);

	const stepHistory = async (action: "undo" | "redo") => {

		if (!repoName || stepping) return;

		setStepping(action);

		try {

			const response = await fetch("/api/devenv/history", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ repoName, action }),
			});

			const result = await response.json().catch(() => ({}));

			if (!response.ok) throw new Error(result.error || `Could not ${action}`);

			setHistory(result);

		} catch (err) {
			toast.error(err instanceof Error ? err.message : `Could not ${action}`);
			refreshHistory();
		} finally {
			setStepping(null);
			refreshRunStatus();
		}

	};






	return (
		<div
			className="flex flex-row items-center gap-1"
			style={{ ["--ease-out" as string]: EASE_OUT }}
		>









			<ChangesDialog repoName={repoName} />




			{/* Select toggle — only when on latest version in web mode.
			Hovering it opens a small card (it was a plain tooltip) that says
			what the button does and offers SEO mode. Clicking the button
			while either mode is on turns the picker off, which also ends SEO
			mode. */}
			<HoverCard closeDelay={150} openDelay={150}>
				<HoverCardTrigger asChild>
					<button
						className={cn(
							actionButtonClass,
							"px-2.5 py-1.5",
							(reactGrabActive) &&
								"bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary"
						)}
						data-testid="select-button"
						// While Sections mode is on, the button turns that off.
						onClick={() => {
							setReactGrabActive(!reactGrabActive);
						}}
						style={{ transitionTimingFunction: "var(--ease-out)" }}
						type="button"
					>
						<MousePointer className="size-3.5" />
						Select
					</button>
				</HoverCardTrigger>
			</HoverCard>










			<Separator
				className="mx-1 data-[orientation=vertical]:h-4"
				orientation="vertical"
			/>




			{/* The menu at the far right of the bar. It holds undo, redo and the
			    version history (they were two arrows with a card under them, kept
			    below in a comment), and is where the page tools go next.
			    Undo and redo leave the menu open, so several steps can be taken
			    one after another; the version history closes it. */}
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<button
						aria-label="More"
						className={cn(actionButtonClass, "p-1.5", "data-[state=open]:bg-muted data-[state=open]:text-foreground")}
						data-testid="more-menu-button"
						style={{ transitionTimingFunction: "var(--ease-out)" }}
						title="More"
						type="button"
					>
						<Ellipsis className="size-4" />
					</button>
				</DropdownMenuTrigger>

				<DropdownMenuContent align="end" className="w-48" data-testid="more-menu" sideOffset={6}>
					<DropdownMenuGroup data-testid="undo-redo">

						{/* Undo: back one change */}
						<DropdownMenuItem
							// Steady while a step is in flight: extra clicks are ignored
							// by stepHistory; the cursor shows it is working.
							className={cn("gap-2 text-xs", stepping !== null && "cursor-progress")}
							data-testid="undo-button"
							disabled={!history?.canUndo || siteBusy}
							onSelect={(event) => {
								event.preventDefault();
								stepHistory("undo");
							}}
						>
							<UndoIcon size={14} />
							Undo
						</DropdownMenuItem>

						{/* Redo: forward one change */}
						<DropdownMenuItem
							className={cn("gap-2 text-xs", stepping !== null && "cursor-progress")}
							data-testid="redo-button"
							disabled={!history?.canRedo || siteBusy}
							onSelect={(event) => {
								event.preventDefault();
								stepHistory("redo");
							}}
						>
							<RedoIcon size={14} />
							Redo
						</DropdownMenuItem>

					</DropdownMenuGroup>

					{repoName && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								className="gap-2 text-xs"
								data-testid="version-history-button"
								onSelect={() => setVersionsOpen(true)}
							>
								<History className="size-3.5" />
								Version history
							</DropdownMenuItem>
						</>
					)}

					{/* New page and Reload preview. They were a card under the
					    site's name and a button in the bar. */}

					<DropdownMenuSeparator />
					<DropdownMenuGroup>
						<DropdownMenuItem
							className="gap-2 text-xs"
							data-testid="more-menu-reload"
							onSelect={() => setRefreshToken((t) => t + 1)}
							title="Reload the preview if it looks stuck or out of date. Nothing on your site changes."
						>
							<RotateCw className="size-3.5" />
							Reload preview
						</DropdownMenuItem>

					</DropdownMenuGroup>
				</DropdownMenuContent>
			</DropdownMenu>




			{/* Every publish, with a way to load one back into the editor.
			    Loading is a step on the undo timeline, so the arrows and the
			    preview are refreshed after it. */}
			<VersionHistoryDialog
				busy={siteBusy || stepping !== null}
				onLoaded={() => {
					refreshHistory();
					refreshRunStatus();
					setRefreshToken((t) => t + 1);
				}}
				onOpenChange={setVersionsOpen}
				onUndo={() => stepHistory("undo")}
				open={versionsOpen}
				repoName={repoName}
			/>




		</div>
	);
}






export const ArtifactActions = memo(
	PureArtifactActions,
	(prevProps, nextProps) => {
		if (prevProps.reactGrabActive !== nextProps.reactGrabActive) {
			return false;
		}
		if (prevProps.branchValue !== nextProps.branchValue) {
			return false;
		}
		if (prevProps.repoName !== nextProps.repoName) {
			return false;
		}
		return true;
	}
);