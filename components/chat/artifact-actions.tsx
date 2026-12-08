import { type Dispatch, memo, type SetStateAction, useState } from "react";
import { Separator } from "@/components/ui/separator";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { Accessibility, Coins, Ellipsis, FilePlus2, GitMerge, Move, Share2, Globe, History, LayoutList, MousePointer, PenLine, RotateCw, Search } from "lucide-react";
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
import useSWR from "swr";
import { CopyIcon, CrossIcon, RedoIcon, UndoIcon } from "@/components/icons";
import { toast } from "sonner";
import { ChangesDialog } from "@/components/chat/changes-dialog";
import { PageSeoDialog } from "@/components/chat/page-seo-dialog";
import { PAGE_TOOLS, type PageTool } from "@/components/chat/page-tools";
import { VersionHistoryDialog } from "@/components/chat/version-history-dialog";
import type { UIArtifact } from "@/hooks/use-artifact";
import { cn, fetcher } from "@/lib/utils";
import { HARNESS_RUN_FEE_CREDITS } from "@/lib/credits";
import { useRunStatus } from "@/hooks/use-run-status";
import { useSiteHistory } from "@/hooks/use-site-history";





import { deployAction, publishAction } from "@/services/ci-cd/actions";
import { FILES } from "@/services/ci-cd/files";
const fileName = "pokemon-website";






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




type ArtifactCloseButtonProps = {
	onClose: () => void;
};




function PureArtifactCloseButton({ onClose }: ArtifactCloseButtonProps) {
	return (
		<button
			className={cn(
				"inline-flex items-center justify-center rounded-md p-1.5",
				"text-xs font-medium",
				"transition-[transform,background-color,color,opacity] duration-150",
				"active:scale-[0.97]",
				"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
				"text-muted-foreground hover:bg-muted hover:text-foreground"
			)}
			data-testid="artifact-close-button"
			onClick={onClose}
			style={{ transitionTimingFunction: EASE_OUT }}
			type="button"
		>
			<CrossIcon size={16} />
		</button>
	);
}






const ArtifactCloseButton = memo(PureArtifactCloseButton);






function PureArtifactActions({
	isWebMode,
	setIsWebMode,
	reactGrabActive,
	setReactGrabActive,
	seoMode,
	setSeoMode,
	sectionsMode,
	setSectionsMode,
	setRefreshToken,
	branchValue,
	repoName,
	editPost,
	onOpenTool,
	onNewPage,
}: {
	// "New page" in the menu at the right of the bar: opens the pages
	// dialog on a new page (the same as "New page" under the site's name).
	onNewPage?: () => void;
	// A page tool was chosen in the menu at the right of the bar: the
	// editor shows its panel (components/chat/page-tools.tsx).
	onOpenTool?: (tool: PageTool) => void;
	// The preview is on a blog post: an "Edit post" button shows at the
	// left end of the bar (see previewPost in chat.tsx).
	editPost?: { title: string; onEdit: () => void } | null;
	isWebMode: boolean;
	setIsWebMode: Dispatch<SetStateAction<boolean>>;
	reactGrabActive: boolean;
	setReactGrabActive: Dispatch<SetStateAction<boolean>>;
	// SEO mode: the picker plus a card of SEO details beside the mouse.
	seoMode: boolean;
	setSeoMode: Dispatch<SetStateAction<boolean>>;
	// Sections mode: whole page sections are outlined and a click selects
	// one. A mode of its own beside the picker (see chat.tsx).
	sectionsMode: boolean;
	setSectionsMode: Dispatch<SetStateAction<boolean>>;
	setRefreshToken: Dispatch<SetStateAction<number>>;
	branchValue: string;
	repoName: string | undefined;
}) {

	const [isPublishing, setIsPublishing] = useState(false);

	// The user's credit balance. Chat revalidates this key when a response
	// finishes, so it updates after a harness run is charged.
	const { data: credits } = useSWR<{ balance: number; unlimited?: boolean }>("/api/credits", fetcher);


	// Undo / redo: one step back or forward through the site's changes
	// (POST /api/devenv/history). Paused while a change, publish or discard
	// is running: the server would refuse it.
	const { history, set: setHistory, refresh: refreshHistory } = useSiteHistory(repoName);
	const { busy: siteBusy, refresh: refreshRunStatus } = useRunStatus(repoName);
	const [stepping, setStepping] = useState<"undo" | "redo" | null>(null);

	// The card under the two arrows names the one the mouse is on, and holds
	// the button that opens the version history (every publish, with a way
	// to load one back into the editor).
	const [hoveredStep, setHoveredStep] = useState<"undo" | "redo">("undo");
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
			



			{/* Close 
			<ArtifactCloseButton onClose={onClose} />
			



			<Separator
				className="mx-1 data-[orientation=vertical]:h-4"
				orientation="vertical"
			/>
			*/}




			{/* Edit post: only while the preview is on a blog post. It is the
			    first thing in the bar on purpose: the bar is held to the
			    right of the header, so something that comes and goes at its
			    left end never moves the buttons after it. */}
			{editPost && (
				<>
					<Tooltip>
						<TooltipTrigger asChild>
							<button
								className={cn(
									actionButtonClass,
									"px-2.5 py-1.5",
									"bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
									"animate-in fade-in slide-in-from-right-1 duration-200"
								)}
								data-testid="edit-post-header"
								onClick={editPost.onEdit}
								style={{ transitionTimingFunction: "var(--ease-out)" }}
								type="button"
							>
								<PenLine className="size-3.5" />
								Edit post
							</button>
						</TooltipTrigger>

						{/* Short, like the bar's other tooltips. (It named the post
						    and ran to three wrapped lines; that looked bad.) */}
						<TooltipContent className="text-xs" side="bottom">
							Edit this blog post
						</TooltipContent>
					</Tooltip>

					<Separator
						className="mx-1 data-[orientation=vertical]:h-4"
						orientation="vertical"
					/>
				</>
			)}




			{/* Credit balance */}
			{credits && (
				<Tooltip>
					<TooltipTrigger asChild>
						<span
							className={cn(
								"inline-flex items-center gap-1.5 px-2.5 py-1.5",
								"text-xs font-medium tabular-nums",
								credits.unlimited || credits.balance >= HARNESS_RUN_FEE_CREDITS ? "text-muted-foreground" : "text-destructive"
							)}
							data-testid="credit-balance"
						>
							<Coins className="size-3.5" />
							{credits.unlimited ? "Unlimited" : credits.balance.toLocaleString()} credits
						</span>
					</TooltipTrigger>

					<TooltipContent className="text-xs" side="bottom">
						{credits.unlimited
							? "Admin account: changes don't use credits"
							: credits.balance >= HARNESS_RUN_FEE_CREDITS
								? `Each change uses ${HARNESS_RUN_FEE_CREDITS} credits`
								: `Not enough credits: a change uses ${HARNESS_RUN_FEE_CREDITS}`}
					</TooltipContent>
				</Tooltip>
			)}




			{credits && (
				<Separator
					className="mx-1 data-[orientation=vertical]:h-4"
					orientation="vertical"
				/>
			)}




			<ChangesDialog repoName={repoName} />




			{/* Reload preview is in the menu at the right of the bar now
			    ("more-menu-reload" below). The button as it was here:

			{isWebMode && (
				<Tooltip>
					<TooltipTrigger asChild>
						<button
							className={cn(actionButtonClass, "px-2.5 py-1.5")}
							onClick={() => setRefreshToken((t) => t + 1)}
							style={{ transitionTimingFunction: "var(--ease-out)" }}
							type="button"
						>
							<RotateCw className="size-3.5" />
							Reload preview
						</button>
					</TooltipTrigger>

					<TooltipContent className="text-xs" side="bottom">
						Reload the preview if it looks stuck or out of date. Nothing on your site changes.
					</TooltipContent>
				</Tooltip>
			)}

			*/}




			{/* Web mode toggle 
			<Tooltip>
				<TooltipTrigger asChild>
					<button
						className={cn(
							actionButtonClass,
							"px-2.5 py-1.5",
							isWebMode &&
								"bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary"
						)}
						onClick={() => setIsWebMode(!isWebMode)}
						style={{ transitionTimingFunction: "var(--ease-out)" }}
						type="button"
					>
						<Globe className="size-3.5" />
						Web
					</button>
				</TooltipTrigger>

				<TooltipContent className="text-xs" side="bottom">
					{isWebMode ? "Disable" : "Enable"} web preview
				</TooltipContent>
			</Tooltip>
			*/}




			{/* Select toggle — only when on latest version in web mode.
			Hovering it opens a small card (it was a plain tooltip) that says
			what the button does and offers SEO mode. Clicking the button
			while either mode is on turns the picker off, which also ends SEO
			mode. */}
			{isWebMode && (
				<HoverCard closeDelay={150} openDelay={150}>
					<HoverCardTrigger asChild>
						<button
							className={cn(
								actionButtonClass,
								"px-2.5 py-1.5",
								(reactGrabActive || sectionsMode) &&
									"bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary"
							)}
							data-testid="select-button"
							// While Sections mode is on, the button turns that off.
							onClick={() => {
								if (sectionsMode) {
									setSectionsMode(false);
									return;
								}
								setReactGrabActive(!reactGrabActive);
							}}
							style={{ transitionTimingFunction: "var(--ease-out)" }}
							type="button"
						>
							<MousePointer className="size-3.5" />
							Select
							{seoMode && (
								<span className="rounded bg-primary/15 px-1 text-[10px] font-medium leading-4">
									SEO
								</span>
							)}
							{sectionsMode && (
								<span className="rounded bg-primary/15 px-1 text-[10px] font-medium leading-4" data-testid="sections-mode-badge">
									Sections
								</span>
							)}
						</button>
					</HoverCardTrigger>

					<HoverCardContent
						align="end"
						className="w-64 p-3 text-xs"
						side="bottom"
					>
						<p className="text-muted-foreground">
							{sectionsMode
								? "Move over your site to see its sections. Click a section to select it, or click the button again to exit."
								: seoMode
								? "Move over your site to see each part's SEO details. Click a part to select it, or click the button again to exit."
								: reactGrabActive
									? "Now click a part of your site, or click here to cancel"
									: "Click a part of your site to show the assistant what to change"}
						</p>
						{/* Sections: whole sections of the page, not single parts.
						    It replaces the picker while it is on. */}
						{!sectionsMode && (
							<button
								className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								data-testid="sections-mode-button"
								onClick={() => {
									setSeoMode(false);
									setReactGrabActive(false);
									setSectionsMode(true);
								}}
								type="button"
							>
								<LayoutList className="size-3.5" />
								Select a section
							</button>
						)}
						{!seoMode && !sectionsMode && (
							<button
								className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								data-testid="seo-mode-button"
								onClick={() => {
									setSeoMode(true);
									setReactGrabActive(true);
								}}
								type="button"
							>
								<Search className="size-3.5" />
								Inspect SEO
							</button>
						)}
					</HoverCardContent>
				</HoverCard>
			)}
			{/* The tooltip this replaced
			
			{isWebMode && (
				<Tooltip>
					<TooltipTrigger asChild>
						<button
							className={cn(
								actionButtonClass,
								"px-2.5 py-1.5",
								reactGrabActive &&
									"bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary"
							)}
							onClick={() => setReactGrabActive(!reactGrabActive)}
							style={{ transitionTimingFunction: "var(--ease-out)" }}
							type="button"
						>
							<MousePointer className="size-3.5" />
							Point at something
						</button>
					</TooltipTrigger>

					<TooltipContent className="text-xs" side="bottom">
						{reactGrabActive
							? "Now click a part of your site, or click here to cancel"
							: "Click a part of your site to show the assistant what to change"}
					</TooltipContent>
				</Tooltip>
			)}
			*/}




			{/* SEO: the title tag and meta description of the page in the
			    preview, the parts of a page's SEO that are not on the page to
			    click. Saving is a direct edit, so the undo button is refreshed. */}
			{isWebMode && repoName && (
				<PageSeoDialog
					className={cn(actionButtonClass, "px-2.5 py-1.5")}
					disabled={siteBusy}
					onSaved={() => {
						refreshHistory();
						refreshRunStatus();
					}}
					repoName={repoName}
				/>
			)}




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
					{(onNewPage || isWebMode) && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuGroup>
								{onNewPage && (
									<DropdownMenuItem
										className="gap-2 text-xs"
										data-testid="more-menu-new-page"
										onSelect={() => onNewPage()}
									>
										<FilePlus2 className="size-3.5" />
										New page
									</DropdownMenuItem>
								)}
								{isWebMode && (
									<DropdownMenuItem
										className="gap-2 text-xs"
										data-testid="more-menu-reload"
										onSelect={() => setRefreshToken((t) => t + 1)}
										title="Reload the preview if it looks stuck or out of date. Nothing on your site changes."
									>
										<RotateCw className="size-3.5" />
										Reload preview
									</DropdownMenuItem>
								)}
							</DropdownMenuGroup>
						</>
					)}

					{/* The page tools: each checks the page showing in the preview
					    and opens its panel where the conversation is. */}
					{isWebMode && onOpenTool && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuGroup data-testid="page-tools-menu">
								<DropdownMenuLabel className="px-2 py-1 text-[11px] font-medium text-muted-foreground">Page tools</DropdownMenuLabel>
								{PAGE_TOOLS.map((item) => (
									<DropdownMenuItem
										className="gap-2 text-xs"
										data-testid={`page-tool-${item.tool}`}
										key={item.tool}
										onSelect={() => onOpenTool(item.tool)}
										title={item.about}
									>
										{item.tool === "open-graph" ? <Share2 className="size-3.5" /> : item.tool === "accessibility" ? <Accessibility className="size-3.5" /> : <Move className="size-3.5" />}
										{item.name}
									</DropdownMenuItem>
								))}
							</DropdownMenuGroup>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>


			{/* The two arrows with a card under the pair, as they were before
			    the menu above:

			{/ * Undo and redo, with one card under the pair. The card names the
			    arrow the mouse is on (each had its own "Undo" / "Redo" tooltip;
			    a tooltip cannot hold a button) and offers the version history.
			    The spans are what the mouse is read from: a disabled button
			    takes no mouse events. * /}
			<HoverCard closeDelay={150} openDelay={150}>
				<HoverCardTrigger asChild>
					<div className="flex flex-row items-center gap-1" data-testid="undo-redo">

						{/ * Undo: back one change * /}
						<span
							className="inline-flex"
							onFocus={() => setHoveredStep("undo")}
							onPointerEnter={() => setHoveredStep("undo")}
						>
							<button
								aria-label="Undo"
								// Steady while a step is in flight: no pulse and no dimming
								// (that read as a flicker). Extra clicks are ignored by
								// stepHistory; the cursor shows it is working.
								className={cn(actionButtonClass, "p-1.5", stepping !== null && "cursor-progress")}
								data-testid="undo-button"
								disabled={!history?.canUndo || siteBusy}
								onClick={() => stepHistory("undo")}
								style={{ transitionTimingFunction: "var(--ease-out)" }}
								type="button"
							>
								<UndoIcon size={16} />
							</button>
						</span>

						{/ * Redo: forward one change * /}
						<span
							className="inline-flex"
							onFocus={() => setHoveredStep("redo")}
							onPointerEnter={() => setHoveredStep("redo")}
						>
							<button
								aria-label="Redo"
								// Steady while a step is in flight, as above.
								className={cn(actionButtonClass, "p-1.5", stepping !== null && "cursor-progress")}
								data-testid="redo-button"
								disabled={!history?.canRedo || siteBusy}
								onClick={() => stepHistory("redo")}
								style={{ transitionTimingFunction: "var(--ease-out)" }}
								type="button"
							>
								<RedoIcon size={16} />
							</button>
						</span>

					</div>
				</HoverCardTrigger>

				<HoverCardContent
					align="end"
					className="w-44 p-2 text-xs"
					side="bottom"
				>
					<p className="px-1 pb-1.5 font-medium" data-testid="undo-redo-label">
						{hoveredStep === "redo" ? "Redo" : "Undo"}
					</p>
					{repoName && (
						<button
							className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							data-testid="version-history-button"
							onClick={() => setVersionsOpen(true)}
							type="button"
						>
							<History className="size-3.5" />
							Version history
						</button>
					)}
				</HoverCardContent>
			</HoverCard>

			*/}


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




			{/* The two arrows as they were, each with its own tooltip:

			{/ * Undo: back one change * /}
			<Tooltip>
				<TooltipTrigger asChild>
					<button
						aria-label="Undo"
						// Steady while a step is in flight: no pulse and no dimming
						// (that read as a flicker). Extra clicks are ignored by
						// stepHistory; the cursor shows it is working.
						className={cn(actionButtonClass, "p-1.5", stepping !== null && "cursor-progress")}
						data-testid="undo-button"
						disabled={!history?.canUndo || siteBusy}
						onClick={() => stepHistory("undo")}
						style={{ transitionTimingFunction: "var(--ease-out)" }}
						type="button"
					>
						<UndoIcon size={16} />
					</button>
				</TooltipTrigger>

				<TooltipContent className="text-xs" side="bottom">
					Undo
					{/ * The tooltip used to name the step it would act on:
					Undo{history?.undoLabel ? `: ${history.undoLabel}` : ""}
					* /}
				</TooltipContent>
			</Tooltip>




			{/ * Redo: forward one change * /}
			<Tooltip>
				<TooltipTrigger asChild>
					<button
						aria-label="Redo"
						// Steady while a step is in flight: no pulse and no dimming
						// (that read as a flicker). Extra clicks are ignored by
						// stepHistory; the cursor shows it is working.
						className={cn(actionButtonClass, "p-1.5", stepping !== null && "cursor-progress")}
						data-testid="redo-button"
						disabled={!history?.canRedo || siteBusy}
						onClick={() => stepHistory("redo")}
						style={{ transitionTimingFunction: "var(--ease-out)" }}
						type="button"
					>
						<RedoIcon size={16} />
					</button>
				</TooltipTrigger>

				<TooltipContent className="text-xs" side="bottom">
					Redo
					{/ * The tooltip used to name the step it would act on:
					Redo{history?.redoLabel ? `: ${history.redoLabel}` : ""}
					* /}
				</TooltipContent>
			</Tooltip>

			*/}




			{/* Previous version 
			<Tooltip>
				<TooltipTrigger asChild>
					<button
						className={cn(actionButtonClass, "p-1.5")}
						disabled={isDisabled || versionCount === 0 || versionIndex <= 0}
						onClick={onPreviousVersion}
						style={{ transitionTimingFunction: "var(--ease-out)" }}
						type="button"
					>
						<UndoIcon size={16} />
					</button>
				</TooltipTrigger>

				<TooltipContent className="text-xs" side="bottom">
					Previous version
				</TooltipContent>
			</Tooltip>
			*/}




			{/* Next version 
			<Tooltip>
				<TooltipTrigger asChild>
					<button
						className={cn(actionButtonClass, "p-1.5")}
						disabled={isDisabled || isCurrentVersion}
						onClick={onNextVersion}
						style={{ transitionTimingFunction: "var(--ease-out)" }}
						type="button"
					>
						<RedoIcon size={16} />
					</button>
				</TooltipTrigger>

				<TooltipContent className="text-xs" side="bottom">
					Next version
				</TooltipContent>
			</Tooltip>
			*/}




			{/* Copy to clipboard 
			<Tooltip>
				<TooltipTrigger asChild>
					<button
						className={cn(actionButtonClass, "p-1.5")}
						disabled={isDisabled}
						onClick={() => {
							navigator.clipboard.writeText(selectedContent);
							toast.success("Copied to clipboard!");
						}}
						style={{ transitionTimingFunction: "var(--ease-out)" }}
						type="button"
					>
						<CopyIcon size={16} />
					</button>
				</TooltipTrigger>

				<TooltipContent className="text-xs" side="bottom">
					Copy to clipboard
				</TooltipContent>
			</Tooltip>
			*/}




		</div>
	);
}






export const ArtifactActions = memo(
	PureArtifactActions,
	(prevProps, nextProps) => {
		if (prevProps.isWebMode !== nextProps.isWebMode) {
			return false;
		}
		if (prevProps.reactGrabActive !== nextProps.reactGrabActive) {
			return false;
		}
		if (prevProps.seoMode !== nextProps.seoMode) {
			return false;
		}
		if (prevProps.sectionsMode !== nextProps.sectionsMode) {
			return false;
		}
		if (prevProps.branchValue !== nextProps.branchValue) {
			return false;
		}
		if (prevProps.repoName !== nextProps.repoName) {
			return false;
		}
		// The "Edit post" button, while the preview is on a blog post.
		if (prevProps.editPost?.title !== nextProps.editPost?.title) {
			return false;
		}
		return true;
	}
);