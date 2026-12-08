// @/components/chat/page-tools.tsx
//
// The editor's page tools, opened from the "⋯" menu at the right of the bar
// above the preview (artifact-actions.tsx):
//
//   Open Graph           what a link to this page looks like when shared
//   Accessibility Audit  what stops people using the page, by how serious
//   Layout Shift         what moves by itself as the page loads
//
// Each one checks the page that is showing in the preview. The preview is
// another origin, so the check itself runs in there ("Page tools" in
// services/dev-environment/bridge-script.ts) and answers with data; what
// that data means is worked out in lib/page-tools/*.
//
// The panel takes the place of the conversation (not of the message box,
// and not of the preview), so the page stays in view while its findings
// are read. Every finding can be shown on the page, and can be put right
// from here: "Fix this" selects the element, as clicking it would, and
// writes the request into the message box. Nothing is sent and no credits
// are used until the person presses send. Two kinds have a shorter way: a
// missing image description opens the card on the image (a direct edit),
// and hard-to-read text opens the colour picker on it.

"use client";

import { Eye, Play, RotateCw, Wrench, XIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import {
	accessibilityWords,
	type AccessibilityFinding,
	type AccessibilityResult,
	groupAccessibility,
	IMPACT_LABELS,
	type Impact,
	readAccessibility,
} from "@/lib/page-tools/accessibility";
import {
	type LayoutShiftResult,
	layoutShiftRating,
	layoutShiftScore,
	readLayoutShift,
	SHIFT_CAUSES,
	SHIFT_RATING_LABELS,
	shiftedElements,
} from "@/lib/page-tools/layout-shift";
import {
	OG_IMAGE_HEIGHT,
	OG_IMAGE_WIDTH,
	openGraphCard,
	type OpenGraphData,
	openGraphFindings,
	readOpenGraph,
} from "@/lib/page-tools/open-graph";
import { cn } from "@/lib/utils";






export type PageTool = "open-graph" | "accessibility" | "layout-shift";

export const PAGE_TOOLS: { tool: PageTool; name: string; about: string }[] = [
	{ tool: "open-graph", name: "Open Graph", about: "How a link to this page looks when it is shared." },
	{ tool: "accessibility", name: "Accessibility Audit", about: "What makes this page hard for some people to use." },
	{ tool: "layout-shift", name: "Layout Shift", about: "What moves by itself as this page loads." },
];






// ============================================
// Talking to the preview
// ============================================


// The editor has one preview frame.
function previewWindow(): Window | null {
	return document.querySelector("iframe")?.contentWindow ?? null;
}

function tellPreview(type: string, value: unknown) {
	previewWindow()?.postMessage({ type, value }, "*");
}

// Run a tool in the preview. Null when the preview does not answer (it is
// not open, still loading, or was opened before the tools existed).
function runInPreview(tool: PageTool, waitMs: number): Promise<unknown | null> {
	return new Promise((resolve) => {
		const frame = previewWindow();
		if (!frame) {
			resolve(null);
			return;
		}
		const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const done = (result: unknown | null) => {
			window.removeEventListener("message", onMessage);
			window.clearTimeout(timer);
			resolve(result);
		};
		const onMessage = (event: MessageEvent) => {
			if (event.source !== frame) return;
			if (event.data?.type === "HARNESS_TOOL_RESULT" && event.data.value?.id === id) {
				done(event.data.value.result ?? null);
			}
		};
		const timer = window.setTimeout(() => done(null), waitMs);
		window.addEventListener("message", onMessage);
		frame.postMessage({ type: "HARNESS_TOOL_RUN", value: { id, tool } }, "*");
	});
}






// ============================================
// Small parts
// ============================================


const smallButton = cn(
	"inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium",
	"transition-[transform,background-color,color] duration-150 active:scale-[0.97]",
	"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
	"disabled:pointer-events-none disabled:opacity-40",
);


function Note({ children }: { children: ReactNode }) {
	return <p className="px-4 py-6 text-center text-xs text-muted-foreground">{children}</p>;
}


// What an element is, in a line: what it says, or a little of its HTML.
function ElementName({ label, html, tag }: { label: string; html: string; tag: string }) {
	return (
		<span className="block truncate text-xs text-foreground" title={html}>
			{label || (tag ? `<${tag}>` : "Part of the page")}
		</span>
	);
}


function FindingActions(
	{
		canShow,
		onShow,
		onFix,
		fixLabel = "Fix this",
		children,
	}: {
		// False when the element could not be found again on the page.
		canShow: boolean;
		onShow: () => void;
		onFix?: () => void;
		fixLabel?: string;
		children?: ReactNode;
	}
) {
	return (
		<div className="mt-1.5 flex flex-wrap items-center gap-1">
			{canShow && (
				<button className={cn(smallButton, "border text-foreground hover:bg-muted")} onClick={onShow} type="button">
					<Eye className="size-3" />
					Show me
				</button>
			)}
			{children}
			{onFix && (
				<button className={cn(smallButton, "bg-primary text-primary-foreground hover:bg-primary/90")} onClick={onFix} type="button">
					<Wrench className="size-3" />
					{fixLabel}
				</button>
			)}
		</div>
	);
}






// ============================================
// Open Graph
// ============================================


function OpenGraphView({ data, onAsk }: { data: OpenGraphData; onAsk: (text: string) => void }) {


	const card = openGraphCard(data);
	const findings = openGraphFindings(data);
	const problems = findings.filter((finding) => finding.level === "problem");
	const improvements = findings.filter((finding) => finding.level === "improve");


	return (
		<div className="flex flex-col gap-4 p-4">


			{/* The card, as most apps draw it: a wide picture, then the site,
			    the title and the description. */}
			<div>
				<div className="mb-1.5 text-[11px] font-medium text-muted-foreground">When this page is shared</div>
				<div className="overflow-hidden rounded-xl border bg-background" data-testid="og-card">
					{card.image ? (
						// The site's own picture, from its own address.
						// eslint-disable-next-line @next/next/no-img-element
						<img
							alt=""
							className="w-full bg-muted object-cover"
							src={card.image}
							style={{ aspectRatio: `${OG_IMAGE_WIDTH} / ${OG_IMAGE_HEIGHT}` }}
						/>
					) : (
						<div
							className="flex w-full items-center justify-center bg-muted text-xs text-muted-foreground"
							style={{ aspectRatio: `${OG_IMAGE_WIDTH} / ${OG_IMAGE_HEIGHT}` }}
						>
							No picture
						</div>
					)}
					<div className="px-3 py-2.5">
						<div className="truncate text-[11px] uppercase tracking-wide text-muted-foreground">Your website</div>
						<div className="mt-0.5 line-clamp-2 text-sm font-medium text-foreground">{card.title || "No title"}</div>
						{card.description && <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{card.description}</div>}
					</div>
				</div>
				{data.image?.ok && (
					<div className="mt-1 text-[11px] text-muted-foreground">
						The picture is {data.image.width} by {data.image.height} pixels.
					</div>
				)}
			</div>


			{findings.length === 0 && (
				<p className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-foreground" data-testid="og-clear">
					Nothing to fix. This page has a title, a description and a picture that apps can use.
				</p>
			)}


			{[{ title: "Problems", list: problems, tone: "border-amber-500/50 bg-amber-500/10" }, { title: "Could be better", list: improvements, tone: "border-border bg-muted/40" }].map((section) => section.list.length > 0 && (
				<div data-testid={`og-${section.title === "Problems" ? "problems" : "improvements"}`} key={section.title}>
					<div className="mb-1.5 text-[11px] font-medium text-muted-foreground">{section.title} ({section.list.length})</div>
					<div className="flex flex-col gap-1.5">
						{section.list.map((finding) => (
							<div className={cn("rounded-lg border px-3 py-2", section.tone)} key={finding.title}>
								<div className="text-xs font-medium text-foreground">{finding.title}</div>
								<div className="mt-0.5 text-xs text-muted-foreground">{finding.detail}</div>
								{finding.fix === "seo" ? (
									<div className="mt-1.5 text-xs text-muted-foreground">Change it with the <span className="font-medium text-foreground">SEO</span> button above the preview.</div>
								) : finding.ask && (
									<FindingActions canShow={false} onFix={() => onAsk(finding.ask as string)} onShow={() => undefined} />
								)}
							</div>
						))}
					</div>
				</div>
			))}


		</div>
	);


}






// ============================================
// Accessibility Audit
// ============================================


const IMPACT_TONES: Record<Impact, string> = {
	critical: "bg-red-500",
	serious: "bg-amber-500",
	moderate: "bg-yellow-400",
	minor: "bg-zinc-400",
};


function AccessibilityView(
	{
		result,
		onShow,
		onFix,
	}: {
		result: AccessibilityResult;
		onShow: (finding: AccessibilityFinding) => void;
		onFix: (finding: AccessibilityFinding) => void;
	}
) {


	const groups = groupAccessibility(result.findings);


	if (result.failed) {
		return <Note>The check could not finish on this page. Run it again.</Note>;
	}
	if (groups.length === 0) {
		return (
			<div className="p-4">
				<p className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-foreground" data-testid="a11y-clear">
					No problems found on this page. Automated checks find about a third of accessibility problems, so this is a good sign, not a guarantee.
				</p>
			</div>
		);
	}


	return (
		<div className="flex flex-col gap-4 p-4">


			{/* How many, by how serious. */}
			<div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" data-testid="a11y-summary">
				{groups.map((group) => (
					<span className="inline-flex items-center gap-1.5" key={group.impact}>
						<span className={cn("size-2 rounded-full", IMPACT_TONES[group.impact])} />
						<span className="font-medium text-foreground">{group.count}</span> {IMPACT_LABELS[group.impact].toLowerCase()}
					</span>
				))}
			</div>
			{result.total > result.findings.length && (
				<p className="text-[11px] text-muted-foreground">Showing the first {result.findings.length} of {result.total}.</p>
			)}


			{groups.map((group) => (
				<div data-testid={`a11y-group-${group.impact}`} key={group.impact}>
					<div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
						<span className={cn("size-2 rounded-full", IMPACT_TONES[group.impact])} />
						{IMPACT_LABELS[group.impact]} ({group.count})
					</div>
					<div className="flex flex-col gap-1.5">
						{group.rules.map((rule) => (
							<details className="group rounded-lg border bg-muted/40" data-testid={`a11y-rule-${rule.rule}`} key={rule.rule} open={group.rules.length === 1 && rule.findings.length <= 3}>
								<summary className="cursor-pointer list-none px-3 py-2 marker:hidden">
									<div className="flex items-start justify-between gap-2">
										<span className="text-xs font-medium text-foreground">{rule.words.title}</span>
										<span className="shrink-0 rounded bg-muted px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">{rule.findings.length}</span>
									</div>
									<div className="mt-0.5 text-xs text-muted-foreground">{rule.words.why}</div>
								</summary>
								<div className="flex flex-col divide-y border-t">
									{rule.findings.map((finding, i) => (
										<div className="px-3 py-2" key={`${finding.index}-${i}`}>
											<ElementName html={finding.html} label={finding.label} tag={finding.tag} />
											<FindingActions
												canShow={finding.index >= 0}
												fixLabel={rule.words.fix === "alt" ? "Write a description" : rule.words.fix === "colors" ? "Change the colour" : "Fix this"}
												onFix={() => onFix(finding)}
												onShow={() => onShow(finding)}
											/>
										</div>
									))}
								</div>
							</details>
						))}
					</div>
				</div>
			))}


		</div>
	);


}






// ============================================
// Layout Shift
// ============================================


function LayoutShiftView(
	{
		result,
		onShow,
		onReplay,
		onFix,
	}: {
		result: LayoutShiftResult;
		onShow: (index: number) => void;
		onReplay: (index: number, from: unknown, to: unknown) => void;
		onFix: (index: number, ask: string) => void;
	}
) {


	if (!result.supported) {
		return <Note>This browser does not report layout shifts. Open the editor in Chrome or Edge to use this tool.</Note>;
	}


	const score = layoutShiftScore(result.entries);
	const rating = layoutShiftRating(score);
	const elements = shiftedElements(result);


	return (
		<div className="flex flex-col gap-4 p-4">


			<div className="rounded-xl border bg-background px-3 py-2.5" data-testid="shift-score">
				<div className="flex items-baseline gap-2">
					{/* Three places for a score too small to show in two: something
					    moved, and "0.00" beside a list of what moved reads as a mistake. */}
					<span className="text-2xl font-semibold tabular-nums text-foreground">{score > 0 && score < 0.005 ? score.toFixed(3) : score.toFixed(2)}</span>
					<span
						className={cn(
							"rounded px-1.5 py-0.5 text-[11px] font-medium",
							rating === "good" ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
							: rating === "poor" ? "bg-red-500/15 text-red-600 dark:text-red-400"
							: "bg-amber-500/15 text-amber-600 dark:text-amber-500",
						)}
					>
						{SHIFT_RATING_LABELS[rating]}
					</span>
				</div>
				<div className="mt-1 text-xs text-muted-foreground">
					How much this page moved by itself while it loaded. Up to 0.10 is good; over 0.25 is poor. Measured in the editor's preview, so treat it as a guide to your live site.
				</div>
			</div>


			{elements.length === 0 ? (
				<p className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-foreground" data-testid="shift-clear">
					Nothing moved while this page loaded.
				</p>
			) : (
				<div data-testid="shift-elements">
					<div className="mb-1.5 text-[11px] font-medium text-muted-foreground">What moved ({elements.length})</div>
					<div className="flex flex-col gap-1.5">
						{elements.map((element) => (
							<div className="rounded-lg border bg-muted/40 px-3 py-2" key={element.index}>
								<div className="flex items-start justify-between gap-2">
									<ElementName html={element.html} label={element.label} tag={element.tag} />
									<span className="shrink-0 text-[11px] font-medium tabular-nums text-muted-foreground">{Math.round(element.share * 100)}%</span>
								</div>
								{/* Its share of the page's score. */}
								<div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
									<div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.max(Math.round(element.share * 100), 2)}%` }} />
								</div>
								<div className="mt-1.5 text-xs text-muted-foreground">{SHIFT_CAUSES[element.cause].title}</div>
								<FindingActions
									canShow
									onFix={() => onFix(element.index, SHIFT_CAUSES[element.cause].ask)}
									onShow={() => onShow(element.index)}
								>
									<button className={cn(smallButton, "border text-foreground hover:bg-muted")} onClick={() => onReplay(element.index, element.from, element.to)} type="button">
										<Play className="size-3" />
										Replay
									</button>
								</FindingActions>
							</div>
						))}
					</div>
				</div>
			)}


		</div>
	);


}






// ============================================
// The panel
// ============================================


type State =
	| { status: "running" }
	// The preview did not answer.
	| { status: "silent" }
	| { status: "done"; tool: "open-graph"; data: OpenGraphData }
	| { status: "done"; tool: "accessibility"; data: AccessibilityResult }
	| { status: "done"; tool: "layout-shift"; data: LayoutShiftResult };


export function PageToolsPanel(
	{
		tool,
		onClose,
		onAsk,
		onOpenColors,
		onReload,
	}: {
		tool: PageTool;
		onClose: () => void;
		// Write a request into the message box (it is not sent).
		onAsk: (text: string) => void;
		// The next selection should open the colour picker.
		onOpenColors: () => void;
		// Reload the preview (Layout Shift measures a page as it loads).
		onReload: () => void;
	}
) {


	const [state, setState] = useState<State>({ status: "running" });
	const info = PAGE_TOOLS.find((item) => item.tool === tool) ?? PAGE_TOOLS[0];
	// Only the latest run may set the state.
	const runRef = useRef(0);


	const run = useCallback(async (delayMs: number = 0) => {
		const mine = ++runRef.current;
		setState({ status: "running" });
		if (delayMs > 0) {
			await new Promise((resolve) => window.setTimeout(resolve, delayMs));
		}
		// The audit loads its checker and reads the whole page: give it time.
		const raw = await runInPreview(tool, tool === "accessibility" ? 30_000 : 8000);
		if (mine !== runRef.current) {
			return;
		}
		if (tool === "open-graph") {
			const data = readOpenGraph(raw);
			setState(data ? { status: "done", tool, data } : { status: "silent" });
		} else if (tool === "accessibility") {
			const data = readAccessibility(raw);
			if (data?.failed) {
				console.log("---------- Accessibility Audit Failed: ", (raw as { error?: unknown })?.error);
			}
			setState(data ? { status: "done", tool, data } : { status: "silent" });
		} else {
			const data = readLayoutShift(raw);
			setState(data ? { status: "done", tool, data } : { status: "silent" });
		}
	}, [tool]);


	// On opening, and again whenever the preview shows another page (or the
	// same one afresh): the findings are about what is on screen. A page
	// that has only just loaded is given a moment to settle first.
	useEffect(() => {
		run();
		const onMessage = (event: MessageEvent) => {
			if (event.source !== previewWindow()) return;
			const type = event.data?.type;
			if (type === "HARNESS_BRIDGE_READY" || type === "HARNESS_PAGE_CHANGED") {
				run(tool === "layout-shift" ? 3500 : 1500);
			}
			if (type === "HARNESS_TOOL_GONE") {
				toast.message("That part of the page has changed. Run the check again.");
			}
		};
		window.addEventListener("message", onMessage);
		return () => {
			window.removeEventListener("message", onMessage);
			// Stop a run in flight from answering into a closed panel.
			runRef.current += 1;
		};
	}, [run, tool]);


	const show = (index: number) => tellPreview("HARNESS_TOOL_SHOW", { tool, index });
	const select = (index: number, card: boolean = false) => tellPreview("HARNESS_TOOL_SELECT", { tool, index, card });


	const fixAccessibility = (finding: AccessibilityFinding) => {
		const words = accessibilityWords(finding);
		if (finding.index < 0) {
			// Nothing on the page to select: the request has to say it all.
			onAsk(`${words.ask} It is this element: ${finding.html}`);
			return;
		}
		if (words.fix === "alt") {
			select(finding.index, true);
			toast.message("Write the description in the card on the image, then save it.");
			return;
		}
		if (words.fix === "colors") {
			onOpenColors();
			select(finding.index);
			return;
		}
		select(finding.index);
		onAsk(words.ask);
	};


	const path = state.status === "done" ? state.data.path : null;
	const page = path === null ? "" : path === "/" ? "Home page" : path;


	return (
		<div className="absolute inset-0 z-20 flex flex-col bg-muted dark:bg-background animate-in fade-in duration-150" data-testid="page-tools-panel" data-tool={tool}>


			<div className="flex shrink-0 items-start justify-between gap-2 border-b px-4 py-3">
				<div className="min-w-0">
					<div className="text-sm font-medium text-foreground">{info.name}</div>
					<div className="truncate text-xs text-muted-foreground" data-testid="page-tools-page">{page || info.about}</div>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					<button
						className={cn(smallButton, "border text-foreground hover:bg-muted")}
						data-testid="page-tools-rerun"
						disabled={state.status === "running"}
						onClick={() => {
							if (tool === "layout-shift") {
								// It measures a page as it loads; the reload's
								// HARNESS_BRIDGE_READY starts the run.
								setState({ status: "running" });
								onReload();
							} else {
								run();
							}
						}}
						type="button"
					>
						<RotateCw className={cn("size-3", state.status === "running" && "animate-spin")} />
						{tool === "layout-shift" ? "Measure again" : "Check again"}
					</button>
					<button
						aria-label="Close"
						className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
						data-testid="page-tools-close"
						onClick={onClose}
						type="button"
					>
						<XIcon className="size-4" />
					</button>
				</div>
			</div>


			<div className="min-h-0 flex-1 overflow-y-auto">
				{state.status === "running" && <Note>{tool === "accessibility" ? "Checking this page…" : tool === "layout-shift" ? "Measuring this page…" : "Reading this page…"}</Note>}
				{state.status === "silent" && <Note>The preview did not answer. Wait for it to finish loading, or use Reload preview, then check again.</Note>}
				{state.status === "done" && state.tool === "open-graph" && <OpenGraphView data={state.data} onAsk={onAsk} />}
				{state.status === "done" && state.tool === "accessibility" && (
					state.data.ready
						? <AccessibilityView onFix={fixAccessibility} onShow={(finding) => show(finding.index)} result={state.data} />
						: <Note>The checker is still being set up for this site. Try again in a minute. If it is still not ready, close and reopen the editor.</Note>
				)}
				{state.status === "done" && state.tool === "layout-shift" && (
					<LayoutShiftView
						onFix={(index, ask) => {
							select(index);
							onAsk(ask);
						}}
						onReplay={(index, from, to) => tellPreview("HARNESS_TOOL_REPLAY", { tool, index, from, to })}
						onShow={show}
						result={state.data}
					/>
				)}
			</div>


		</div>
	);


}
