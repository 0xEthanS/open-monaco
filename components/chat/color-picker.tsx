// @/components/chat/color-picker.tsx
//
// The colour picker itself: a square to pick how strong and how bright, a
// slider for the hue, a box to type a colour into, and the colours to start
// from (the site's own first). It is the inside of one row of the editor's
// colour panel (components/chat/color-panel.tsx); it has no popover and no
// buttons of its own, and calls onChange on every move.
//
// Based on the Cult UI colour picker (cult-ui.com/docs/components/color-picker),
// with these changes: the square can be dragged and moved with the arrow
// keys (theirs only took clicks), it works in saturation and brightness (so
// its corner is the pure colour), a typed colour is checked properly, and
// the colours offered are the site's. The maths is in lib/colors.ts.

"use client";

import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";

import { colorName, hexToHsv, type Hsv, hsvToHex, toHex } from "@/lib/colors";
import { cn } from "@/lib/utils";






// Plain colours to fall back on: strong ones, then neutrals.
const MORE_COLORS = [
	"#DC2626", "#EA580C", "#F59E0B", "#16A34A", "#0891B2", "#2563EB",
	"#7C3AED", "#DB2777", "#111827", "#6B7280", "#E5E7EB", "#FFFFFF",
];


const HUE_TRACK = "linear-gradient(to right, hsl(0,100%,50%), hsl(60,100%,50%), hsl(120,100%,50%), hsl(180,100%,50%), hsl(240,100%,50%), hsl(300,100%,50%), hsl(360,100%,50%))";






function Swatches(
	{
		title,
		colors,
		value,
		onPick,
	}: {
		title: string;
		colors: string[];
		value: string;
		onPick: (hex: string) => void;
	}
) {
	if (colors.length === 0) {
		return null;
	}
	return (
		<div className="mt-3">
			<div className="mb-1.5 text-[11px] font-medium text-muted-foreground">{title}</div>
			<div className="flex flex-wrap gap-1.5">
				{colors.map((color) => (
					<button
						aria-label={`${colorName(color)} ${color}`}
						className={cn(
							"size-7 rounded-full border border-border transition-transform hover:scale-110",
							"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
							value === color && "ring-2 ring-foreground/70 ring-offset-1 ring-offset-popover",
						)}
						key={color}
						onClick={() => onPick(color)}
						style={{ backgroundColor: color }}
						title={`${colorName(color)} ${color}`}
						type="button"
					/>
				))}
			</div>
		</div>
	);
}






export function ColorField(
	{
		value,
		onChange,
		siteColors,
	}: {
		// "#RRGGBB".
		value: string;
		// Called on every move.
		onChange: (hex: string) => void;
		// The colours the page uses most, offered first.
		siteColors?: string[];
	}
) {


	// Kept here as well as in value: at grey or black a hex has no hue, and
	// the slider must not jump to red when the square is dragged there.
	const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));
	const [typed, setTyped] = useState(value);
	const squareRef = useRef<HTMLDivElement>(null);


	// The value changed from outside (a reset, another row).
	useEffect(() => {
		setHsv((current) => (hsvToHex(current) === value ? current : hexToHsv(value)));
		setTyped(value);
	}, [value]);


	const choose = useCallback((next: Hsv) => {
		setHsv(next);
		const hex = hsvToHex(next);
		setTyped(hex);
		onChange(hex);
	}, [onChange]);


	// Where the pointer is in the square: across is how strong, up is how bright.
	const pickAt = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
		const square = squareRef.current;
		if (!square) {
			return;
		}
		const box = square.getBoundingClientRect();
		const across = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
		const down = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height));
		choose({ h: hsv.h, s: across * 100, v: (1 - down) * 100 });
	}, [choose, hsv.h]);


	// The arrow keys move it a little, with Shift a lot.
	const nudge = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		const step = event.shiftKey ? 10 : 2;
		const move: Record<string, [number, number]> = {
			ArrowLeft: [-step, 0],
			ArrowRight: [step, 0],
			ArrowUp: [0, step],
			ArrowDown: [0, -step],
		};
		const by = move[event.key];
		if (!by) {
			return;
		}
		event.preventDefault();
		choose({ h: hsv.h, s: Math.min(100, Math.max(0, hsv.s + by[0])), v: Math.min(100, Math.max(0, hsv.v + by[1])) });
	};


	const ownColors = (siteColors ?? []).slice(0, 10);


	return (
		<div data-testid="color-field">


			{/* How strong (across) and how bright (up), for the hue below. */}
			<div
				aria-label="How strong and how bright. Use the arrow keys."
				className="relative h-32 w-full cursor-crosshair touch-none overflow-hidden rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				data-testid="color-field-square"
				onKeyDown={nudge}
				onPointerDown={(event) => {
					event.currentTarget.setPointerCapture(event.pointerId);
					pickAt(event);
				}}
				onPointerMove={(event) => {
					if (event.currentTarget.hasPointerCapture(event.pointerId)) {
						pickAt(event);
					}
				}}
				ref={squareRef}
				role="application"
				style={{
					background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent), hsl(${hsv.h}, 100%, 50%)`,
				}}
				tabIndex={0}
			>
				<div
					className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.3)]"
					style={{ left: `${hsv.s}%`, top: `${100 - hsv.v}%`, backgroundColor: value }}
				/>
			</div>


			<input
				aria-label="Hue"
				className="mt-3 h-3 w-full cursor-pointer appearance-none rounded-full [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-white [&::-moz-range-thumb]:bg-transparent [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:shadow-[0_0_0_1px_rgba(0,0,0,0.3)]"
				data-testid="color-field-hue"
				max={360}
				min={0}
				onChange={(event) => choose({ ...hsv, h: Number(event.target.value) })}
				style={{ background: HUE_TRACK }}
				type="range"
				value={Math.round(hsv.h)}
			/>


			<Swatches colors={ownColors} onPick={(color) => choose(hexToHsv(color))} title="Your site's colours" value={value} />
			<Swatches colors={MORE_COLORS.filter((color) => !ownColors.includes(color))} onPick={(color) => choose(hexToHsv(color))} title="More colours" value={value} />


			{/* For someone who has a colour's code (from a brand guide, say). */}
			<div className="mt-3 flex items-center gap-2">
				<label className="text-[11px] font-medium text-muted-foreground" htmlFor="color-field-code">Colour code</label>
				<input
					className="h-7 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs uppercase outline-none focus-visible:ring-2 focus-visible:ring-ring"
					data-testid="color-field-input"
					id="color-field-code"
					onChange={(event) => {
						setTyped(event.target.value);
						// "#RGB" or "#RRGGBB", with or without the "#".
						const entered = event.target.value.trim();
						const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(entered) ? toHex(entered.startsWith("#") ? entered : `#${entered}`) : null;
						if (hex) {
							setHsv(hexToHsv(hex));
							onChange(hex);
						}
					}}
					onKeyDown={(event) => {
						// Enter is not for the message box's form.
						if (event.key === "Enter") {
							event.preventDefault();
						}
					}}
					placeholder="#RRGGBB"
					spellCheck={false}
					value={typed}
				/>
			</div>


		</div>
	);


}
