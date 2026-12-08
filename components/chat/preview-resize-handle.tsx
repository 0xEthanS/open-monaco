"use client";

// @/components/chat/preview-resize-handle.tsx
//
// The draggable divider between the chat and the live preview.
//
// Dragging it right widens the chat and narrows the preview, so the user can
// see their site at phone or tablet width without resizing the browser. The
// preview is an iframe, so its width is the site's real viewport width and
// the site's own breakpoints respond to it.
//
//   - The chat never gets narrower than CHAT_MIN_WIDTH (its normal size).
//   - The preview snaps to the widths in PREVIEW_SNAP_POINTS when the drag
//     comes close to one. Hovering (or focusing) the divider also shows a
//     button for each snap point; clicking the one that is on goes back to
//     the normal layout.
//   - A small grip tab sits in the dashboard header right above the divider,
//     so the divider reads as something to drag before it is ever hovered.
//     It follows the divider and can be dragged too.
//   - Nothing is saved. A page refresh (or opening another chat) goes back
//     to the normal layout. Double-click the handle to go back without one.

import { GripVertical, Smartphone, Tablet } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useDashboardHeaderAnchor } from "@/components/chat/dashboard-header-actions";
import { cn } from "@/lib/utils";






// ============================================
// Sizes
// ============================================
// The chat's normal width, and the narrowest it may be.
export const CHAT_MIN_WIDTH = 400;

// The preview is never squeezed below this.
export const PREVIEW_MIN_WIDTH = 320;

// Preview widths the drag snaps to.
export const PREVIEW_SNAP_POINTS = [
	{ width: 390, label: "Mobile" },
	{ width: 768, label: "Tablet" },
];

// The preview column draws a 1px border on its left and the renderer inside
// it draws another, so the site's viewport (the iframe) is this much narrower
// than the column. Snap points and the width label are about the viewport:
// "390" has to mean the site really is 390px wide.
const PREVIEW_CHROME = 2;

// The icon on each snap point's button.
const SNAP_ICONS: Record<string, typeof Smartphone> = {
	Mobile: Smartphone,
	Tablet: Tablet,
};

// How close (px) the preview has to come to a snap point to snap to it.
const SNAP_DISTANCE = 24;

// Arrow keys move the divider by this much (Shift: four times as far).
const KEY_STEP = 16;




// Where the divider is. `snap` is the preview width it is snapped to, or
// null when it sits freely at `chatWidth`. A snapped preview keeps its width
// when the browser window changes size; the chat takes up the difference.
export type PreviewSplit = {
	chatWidth: number;
	snap: number | null;
};


export const DEFAULT_PREVIEW_SPLIT: PreviewSplit = { chatWidth: CHAT_MIN_WIDTH, snap: null };




// The chat's real width for a split, given how wide the row (chat + preview)
// is right now. Before the row has been measured (0), it is the normal width.
export function resolveChatWidth(split: PreviewSplit, rowWidth: number) {
	if (!rowWidth) {
		return CHAT_MIN_WIDTH;
	}
	const widest = Math.max(CHAT_MIN_WIDTH, rowWidth - PREVIEW_MIN_WIDTH);
	const wanted = split.snap ? rowWidth - split.snap - PREVIEW_CHROME : split.chatWidth;
	return Math.round(Math.min(Math.max(wanted, CHAT_MIN_WIDTH), widest));
}


// The split for a chat width the user asked for, snapping the preview to a
// snap point when it is close to one. A snap point only counts if it fits:
// the chat must still be at least its normal width beside it.
// (Exported for tests/unit/preview-split.test.ts.)
export function splitFor(wantedChatWidth: number, rowWidth: number, snapping: boolean): PreviewSplit {
	if (snapping) {
		const previewWidth = rowWidth - wantedChatWidth - PREVIEW_CHROME;
		for (const point of PREVIEW_SNAP_POINTS) {
			const fits = rowWidth - point.width - PREVIEW_CHROME >= CHAT_MIN_WIDTH;
			if (fits && Math.abs(previewWidth - point.width) <= SNAP_DISTANCE) {
				return { chatWidth: rowWidth - point.width - PREVIEW_CHROME, snap: point.width };
			}
		}
	}
	return { chatWidth: wantedChatWidth, snap: null };
}




// The split that puts the preview at exactly one snap point's width (the
// buttons on the divider), or null when the row is too narrow for it: the
// chat must still be at least its normal width beside it.
// (Exported for tests/unit/preview-split.test.ts.)
export function snapSplit(width: number, rowWidth: number): PreviewSplit | null {
	const chatWidth = rowWidth - width - PREVIEW_CHROME;
	return chatWidth >= CHAT_MIN_WIDTH ? { chatWidth, snap: width } : null;
}






// ============================================
// The handle
// ============================================
export function PreviewResizeHandle({
	rowRef,
	chatRef,
	rowWidth,
	split,
	onSplitChange,
	onDraggingChange,
}: {
	// The row holding the chat and the preview: positions are measured from
	// its left edge.
	rowRef: RefObject<HTMLDivElement | null>;
	// The chat column. During a drag its width is written straight to it
	// (see "The drag" below).
	chatRef: RefObject<HTMLDivElement | null>;
	rowWidth: number;
	split: PreviewSplit;
	onSplitChange: (split: PreviewSplit) => void;
	// The preview covers its iframe while a drag is on (see chat.tsx).
	onDraggingChange?: (dragging: boolean) => void;
}) {


	const [dragging, setDragging] = useState(false);
	const [focused, setFocused] = useState(false);
	const [hovered, setHovered] = useState(false);
	const [tabHovered, setTabHovered] = useState(false);

	// The grip tab in the dashboard header: the layer over the header it is
	// drawn in, and how far the row's left edge is from the header's.
	const header = useDashboardHeaderAnchor();
	const [rowOffset, setRowOffset] = useState(0);


	// ============================================
	// The drag
	// ============================================
	// While a drag is on, the divider's position lives here and not in the
	// chat's state: `live` redraws only this small component, and the chat
	// column's width is written straight to its element. Setting the chat's
	// state on every mouse move re-rendered the whole editor (messages, input,
	// preview) each time, which is what made the drag stutter. The chat's
	// state gets the final position once, when the drag ends.
	const [live, setLive] = useState<PreviewSplit | null>(null);
	const liveRef = useRef<PreviewSplit | null>(null);

	// Measured once when the drag starts: the row's left edge and width, and
	// how far the cursor was from the divider (so the divider does not jump
	// to the cursor on the first move).
	const grabRef = useRef({ left: 0, width: 0, offset: 0 });


	const shown = live ?? split;
	const chatWidth = resolveChatWidth(shown, rowWidth);
	// The site's viewport width, which is what the label and snap points mean.
	const previewWidth = Math.max(rowWidth - chatWidth - PREVIEW_CHROME, 0);
	const snapPoint = PREVIEW_SNAP_POINTS.find((point) => point.width === previewWidth);
	const widestChat = Math.max(CHAT_MIN_WIDTH, rowWidth - PREVIEW_MIN_WIDTH);
	const resized = chatWidth !== CHAT_MIN_WIDTH;


	const moveTo = (clientX: number) => {
		const grab = grabRef.current;
		if (!grab.width) {
			return;
		}
		// Applied straight away. (Waiting for the next animation frame dropped
		// moves whenever frames were not being drawn, e.g. a background tab.)
		const next = splitFor(clientX - grab.offset - grab.left, grab.width, true);
		const last = liveRef.current;
		if (last && last.chatWidth === next.chatWidth && last.snap === next.snap) {
			return;
		}
		liveRef.current = next;
		if (chatRef.current) {
			chatRef.current.style.width = `${resolveChatWidth(next, grab.width)}px`;
		}
		setLive(next);
	};


	// A ref as well as state: the first mouse move can arrive before React
	// has re-rendered with dragging = true, and it must not be dropped.
	const draggingRef = useRef(false);
	const setDrag = (value: boolean) => {
		if (draggingRef.current === value) {
			return;
		}
		draggingRef.current = value;
		setDragging(value);
		onDraggingChange?.(value);
		if (!value) {
			// The drag is over: hand the final position to the chat. Its
			// width for that position is the one already on the element.
			const final = liveRef.current;
			liveRef.current = null;
			setLive(null);
			if (final) {
				onSplitChange(final);
			}
		}
	};




	// Measured again whenever the row changes size (the sidebar opening, the
	// window resizing).
	useEffect(() => {
		const row = rowRef.current;
		if (header && row) {
			setRowOffset(row.getBoundingClientRect().left - header.getBoundingClientRect().left);
		}
	}, [header, rowRef, rowWidth]);




	// Nothing to drag when the window is too narrow for the chat to grow.
	if (widestChat <= CHAT_MIN_WIDTH) {
		return null;
	}




	return (
		<div
			// Takes no room in the row: the layout is exactly as it was, and the
			// grab area straddles the border between the two columns.
			className="relative z-20 hidden h-full w-0 shrink-0 md:block"
		>
			<div
				aria-label="Resize the preview"
				aria-orientation="vertical"
				aria-valuemax={widestChat}
				aria-valuemin={CHAT_MIN_WIDTH}
				aria-valuenow={chatWidth}
				aria-valuetext={`Preview ${previewWidth} pixels wide${snapPoint ? `, ${snapPoint.label}` : ""}`}
				className={cn(
					"group absolute inset-y-0 -left-1.5 flex w-3 cursor-col-resize touch-none select-none justify-center outline-none",
				)}
				data-testid="preview-resize-handle"
				onBlur={() => setFocused(false)}
				onDoubleClick={() => onSplitChange(DEFAULT_PREVIEW_SPLIT)}
				// Keyboard focus only: a mouse click on the divider or on one of
				// its buttons must not leave the buttons showing after the mouse
				// has gone.
				onFocus={(event) => setFocused(event.target.matches(":focus-visible"))}
				onKeyDown={(event) => {
					const step = event.shiftKey ? KEY_STEP * 4 : KEY_STEP;
					if (event.key === "ArrowRight") {
						event.preventDefault();
						onSplitChange(splitFor(Math.min(chatWidth + step, widestChat), rowWidth, false));
					} else if (event.key === "ArrowLeft") {
						event.preventDefault();
						onSplitChange(splitFor(Math.max(chatWidth - step, CHAT_MIN_WIDTH), rowWidth, false));
					} else if (event.key === "Home" || event.key === "Escape") {
						event.preventDefault();
						onSplitChange(DEFAULT_PREVIEW_SPLIT);
					}
				}}
				onPointerDown={(event) => {
					if (event.button !== 0) {
						return;
					}
					event.preventDefault();
					const row = rowRef.current;
					if (!row) {
						return;
					}
					const rect = row.getBoundingClientRect();
					grabRef.current = {
						left: rect.left,
						width: rect.width,
						offset: event.clientX - (rect.left + chatWidth),
					};
					// Keeps the drag alive when the cursor crosses the preview:
					// an iframe otherwise swallows the mouse.
					try {
						event.currentTarget.setPointerCapture(event.pointerId);
					} catch {
						// No capture: the cover over the preview (chat.tsx) still
						// keeps the iframe from taking the mouse.
					}
					setDrag(true);
				}}
				onPointerEnter={() => setHovered(true)}
				onPointerLeave={() => setHovered(false)}
				onPointerMove={(event) => {
					if (draggingRef.current) {
						moveTo(event.clientX);
					}
				}}
				onPointerUp={(event) => {
					if (event.currentTarget.hasPointerCapture(event.pointerId)) {
						event.currentTarget.releasePointerCapture(event.pointerId);
					}
					setDrag(false);
				}}
				onPointerCancel={() => setDrag(false)}
				// However the drag ends (mouse released outside the window, the
				// tab losing focus), it must not stay "on".
				onLostPointerCapture={() => setDrag(false)}
				role="separator"
				tabIndex={0}
				title="Drag to resize the preview. Double-click to reset."
			>


				{/* The visible line */}
				<div
					className={cn(
						"h-full w-px bg-transparent transition-[background-color,width] duration-150",
						"group-hover:w-0.5 group-hover:bg-foreground/30",
						"group-focus-visible:w-0.5 group-focus-visible:bg-ring",
						dragging && "w-0.5 bg-foreground/50 group-hover:bg-foreground/50",
					)}
				/>


				{/* The grip, so the divider reads as something to drag */}
				<div
					className={cn(
						"pointer-events-none absolute top-1/2 h-10 w-1 -translate-y-1/2 rounded-full bg-border transition-colors duration-150",
						"group-hover:bg-foreground/40",
						dragging && "bg-foreground/60",
					)}
				/>


				{/* A button per snap point, while the divider is hovered or focused */}
				{(hovered || focused) && !dragging && (
					<div
						// The padding bridges the gap to the divider, so the mouse
						// can cross to the buttons without them going away.
						className="absolute left-full top-1/2 -translate-y-1/2 cursor-default pl-1.5"
						onDoubleClick={(event) => event.stopPropagation()}
						// Not the start of a drag.
						onPointerDown={(event) => event.stopPropagation()}
					>
						<div
							className="flex flex-col gap-0.5 rounded-md border bg-card p-0.5"
							data-testid="preview-snap-buttons"
						>
							{PREVIEW_SNAP_POINTS.map((point) => {
								const Icon = SNAP_ICONS[point.label] ?? Smartphone;
								const target = snapSplit(point.width, rowWidth);
								const active = shown.snap === point.width && previewWidth === point.width;
								return (
									<button
										aria-pressed={active}
										className={cn(
											"flex items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 text-xs text-muted-foreground transition-colors duration-150",
											"hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
											"disabled:pointer-events-none disabled:opacity-40",
											active && "bg-muted text-foreground",
										)}
										data-testid={`preview-snap-${point.label.toLowerCase()}`}
										disabled={!target}
										key={point.width}
										onClick={() => onSplitChange(active || !target ? DEFAULT_PREVIEW_SPLIT : target)}
										title={
											!target
												? `The window is too narrow for ${point.label.toLowerCase()} width`
												: active
													? "Back to full width"
													: `${point.label} width (${point.width} px)`
										}
										type="button"
									>
										<Icon className="size-3.5" />
										{point.label}
									</button>
								);
							})}
						</div>
					</div>
				)}


				{/* How wide the preview is, while it matters */}
				{(dragging || ((hovered || focused) && resized)) && (
					<div
						className="pointer-events-none absolute left-4 top-3 whitespace-nowrap rounded-md border bg-background px-2 py-1 text-xs tabular-nums text-foreground"
						data-testid="preview-width-label"
					>
						{previewWidth} px
						{snapPoint && (
							<span className="text-muted-foreground">
								{" · "}{snapPoint.label}
							</span>
						)}
					</div>
				)}


				{/* The grip tab in the dashboard header, right above the divider.
				    Drawn in the header, but still a child of the handle here: a
				    press on it starts the same drag, a double-click the same reset. */}
				{header && createPortal(
					<div
						aria-hidden="true"
						className={cn(
							"pointer-events-auto absolute -bottom-px z-10 hidden h-4 w-3.5 -translate-x-1/2 cursor-col-resize touch-none select-none items-center justify-center rounded-t-sm border border-b-0 border-border/70 bg-muted/60 text-muted-foreground/60 transition-colors duration-150 md:flex",
							(hovered || tabHovered || focused) && "border-border bg-muted text-foreground/70",
							dragging && "border-border bg-muted text-foreground",
						)}
						data-testid="preview-resize-tab"
						onPointerEnter={() => setTabHovered(true)}
						onPointerLeave={() => setTabHovered(false)}
						style={{ left: rowOffset + chatWidth }}
						title="Drag to resize the preview. Double-click to reset."
					>
						<GripVertical className="size-3" />
					</div>,
					header,
				)}


			</div>
		</div>
	);
}
