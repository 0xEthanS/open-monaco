// @/components/chat/color-panel.tsx
//
// The editor's colour panel: what opens from the colour button in the
// message box once a part of the site is selected. It names what was picked
// and lists its colours as rows a person can read (Text, Background,
// Border), each with the colour's name. A row opens the colour picker for
// it (components/chat/color-picker.tsx), and the element in the preview
// takes the colour as the picker moves.
//
// The panel only tries colours. Keeping one is Apply, which is in the bar
// above the message box (multimodal-input.tsx) and, because this panel
// covers that bar while it is open, at the foot of the panel too. The bar
// stays when the panel is closed, so a change is never lost or made by
// clicking somewhere else.

"use client";

import { ChevronDown, RotateCcw, XIcon } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { type ReactNode, useEffect, useState } from "react";

import { ColorField } from "@/components/chat/color-picker";
import { COLOR_LABELS, COLOR_PROPERTIES, colorName, type ColorProperty, hardToRead } from "@/lib/colors";
import { cn } from "@/lib/utils";






// What the preview says about a picked element (bridge-script.ts, colorDetails).
export type SelectionColors = Partial<Record<ColorProperty, string | null>>;

export type SelectionColorInfo = {
	colors: SelectionColors;
	// In words: "Book a visit" (button).
	picked: string;
	// Its background is a picture or gradient: no Background row.
	picture: boolean;
	// The colours the page uses most.
	palette: string[];
};






export function ColorPanel(
	{
		open,
		onOpenChange,
		children,
		info,
		edits,
		onTry,
		pending,
		canApply,
		onApply,
		onCancel,
	}: {
		// What is waiting to be kept, in words ("Background: Teal → Blue"),
		// and keeping or dropping it. The same as the bar above the message
		// box, which this panel covers while it is open.
		pending: string[];
		canApply: boolean;
		onApply: () => void;
		onCancel: () => void;
		open: boolean;
		onOpenChange: (open: boolean) => void;
		// The colour button, which the panel opens from.
		children: ReactNode;
		// Null when nothing with colours is selected: the panel has nothing to show.
		info: SelectionColorInfo | null;
		// Colours being tried, by row.
		edits: Partial<Record<ColorProperty, string>>;
		// A colour picked for a row (the element's own colour again undoes it).
		onTry: (property: ColorProperty, color: string) => void;
	}
) {


	const rows = info ? COLOR_PROPERTIES.filter((property) => info.colors[property]) : [];
	const [openRow, setOpenRow] = useState<ColorProperty | null>(null);


	// Opened afresh: the first row is ready to use, so one click on the
	// button and one on the page is all it takes to be picking a colour.
	useEffect(() => {
		if (open) {
			setOpenRow((current) => (current && rows.includes(current) ? current : (rows.includes("background") ? "background" : rows[0] ?? null)));
		}
		// rows is derived from info: its identity changes every render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, info]);


	return (
		<PopoverPrimitive.Root onOpenChange={onOpenChange} open={open && Boolean(info)}>
			<PopoverPrimitive.Anchor asChild>{children}</PopoverPrimitive.Anchor>
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Content
					align="start"
					className={cn(
						"z-50 w-72 rounded-xl border bg-popover p-3 text-popover-foreground shadow-md outline-none",
						"max-h-[min(34rem,var(--radix-popover-content-available-height))] overflow-y-auto",
						"data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
						"data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95",
					)}
					data-testid="color-panel"
					// Clicking in the preview is how the next thing is picked: it
					// must not be swallowed as "a click outside to close".
					onOpenAutoFocus={(event) => event.preventDefault()}
					side="top"
					sideOffset={8}
				>
					{info && (
						<>
							<div className="mb-2 flex items-start justify-between gap-2">
								<div className="min-w-0">
									<div className="text-xs font-medium text-foreground">Colours</div>
									<div className="truncate text-xs text-muted-foreground" data-testid="color-panel-picked">{info.picked}</div>
								</div>
								<button
									aria-label="Close"
									className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
									onClick={() => onOpenChange(false)}
									type="button"
								>
									<XIcon className="size-3.5" />
								</button>
							</div>


							{rows.length === 0 && (
								<p className="text-xs text-muted-foreground">This part of the page has no colour of its own to change here. Describe the change in a message instead.</p>
							)}


							<div className="flex flex-col gap-1.5">
								{rows.map((property) => {
									const original = info.colors[property] as string;
									const current = edits[property] ?? original;
									const changed = current !== original;
									const expanded = openRow === property;
									// What it has to be read against: text against the
									// background, and the other way round.
									const other: ColorProperty = property === "background" ? "text" : "background";
									const against = edits[other] ?? info.colors[other] ?? null;
									const clash = property === "border" ? false : property === "background" ? hardToRead(against, current) : hardToRead(current, against);
									return (
										<div className="rounded-lg border" data-testid={`color-row-${property}`} key={property}>
											<button
												aria-expanded={expanded}
												className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
												onClick={() => setOpenRow(expanded ? null : property)}
												type="button"
											>
												<span className="size-6 shrink-0 rounded-full border border-border shadow-sm" style={{ backgroundColor: current }} />
												<span className="min-w-0 flex-1">
													<span className="block text-xs font-medium text-foreground">{COLOR_LABELS[property]}</span>
													<span className="block truncate text-[11px] text-muted-foreground">
														{colorName(current)}{changed ? ` (was ${colorName(original).toLowerCase()})` : ""}
													</span>
												</span>
												<ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-180")} />
											</button>
											{expanded && (
												<div className="border-t px-2.5 pb-2.5 pt-2.5">
													<ColorField onChange={(color) => onTry(property, color)} siteColors={info.palette} value={current} />
													{clash && (
														<p className="mt-2.5 text-xs text-amber-600 dark:text-amber-500" data-testid="color-row-clash">
															This may be hard to read against the {property === "background" ? "text" : "background"}.
														</p>
													)}
													{changed && (
														<button
															className="mt-2.5 inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
															data-testid="color-row-reset"
															onClick={() => onTry(property, original)}
															type="button"
														>
															<RotateCcw className="size-3" />
															Back to {colorName(original).toLowerCase()}
														</button>
													)}
												</div>
											)}
										</div>
									);
								})}
							</div>


							{info.picture && (
								<p className="mt-2.5 text-xs text-muted-foreground" data-testid="color-panel-picture">
									The background here is a picture, so it can't be recoloured here. Describe the change in a message instead.
								</p>
							)}


							{pending.length > 0 && (
								<div className="sticky bottom-0 -mx-3 -mb-3 mt-3 border-t bg-popover px-3 py-2.5" data-testid="color-panel-pending">
									<div className="text-xs text-muted-foreground">
										<span className="font-medium text-foreground">{pending.join(", ")}.</span> Not saved yet.
									</div>
									<div className="mt-2 flex items-center gap-2">
										<button
											className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-[transform,background-color] duration-150 hover:bg-primary/90 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40"
											data-testid="color-panel-apply"
											disabled={!canApply}
											onClick={onApply}
											type="button"
										>
											Apply
										</button>
										<button
											className="rounded-md px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
											data-testid="color-panel-cancel"
											onClick={onCancel}
											type="button"
										>
											Cancel
										</button>
									</div>
								</div>
							)}


						</>
					)}
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);


}
