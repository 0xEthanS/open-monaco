"use client";

import { useEffect, useRef } from "react";
import { animate, createScope, createTimeline, stagger, utils } from "animejs";

type RippleGridProps = {
	cols?: number;
	rows?: number;
	/** Resting dot color */
	color?: string;
	/** Color the ripple flashes through */
	accent?: string;
	/** Distance in px between dot centers */
	gap?: number;
};

export function RippleGrid({
	cols = 15,
	rows = 15,
	color = "#3b4a6b",
	accent = "#ff7a59",
	gap = 26,
}: RippleGridProps) {
	const root = useRef<HTMLDivElement>(null);
	const scope = useRef<ReturnType<typeof createScope> | null>(null);
	const userTouched = useRef(false);
	const total = cols * rows;

	useEffect(() => {
		const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const grid: [number, number] = [cols, rows];
		let idle: ReturnType<typeof setInterval> | undefined;

		scope.current = createScope({ root }).add((self) => {
			if (reduceMotion) return;

			// 1. Intro: dots pop in from the center outward
			animate(".dot", {
				scale: [0, 1],
				opacity: [0, 1],
				delay: stagger(45, { grid, from: "center" }),
				duration: 700,
				ease: "outBack(2)",
			});

			// 2. Ripple: a wave that spreads out from any dot
			self?.add("ripple", (index: number) => {
				const ox = index % cols;
				const oy = Math.floor(index / cols);

				// Push each dot away from the origin, more for nearby dots
				const push = (axis: "x" | "y") => (_?: unknown, i = 0) => {
					const dx = (i % cols) - ox;
					const dy = Math.floor(i / cols) - oy;
					const dist = Math.hypot(dx, dy) || 1;
					const strength = Math.max(0, 9 - dist) * 1.4;
					return ((axis === "x" ? dx : dy) / dist) * strength;
				};

				const wave = stagger(38, { grid, from: index });

				createTimeline()
					// Out: dots jump away from the origin and flash the accent color
					.add(".dot", {
						x: push("x"),
						y: push("y"),
						scale: 1.7,
						backgroundColor: accent,
						duration: 220,
						ease: "outQuad",
						delay: wave,
					}, 0)
					// Back: they spring home and fade to the resting color
					.add(".dot", {
						x: 0,
						y: 0,
						scale: 1,
						backgroundColor: color,
						duration: 900,
						ease: "outElastic(1, .45)",
						delay: wave,
					}, 220);
			});
		});

		// 3. Until the user clicks, fire a ripple from a random dot every few seconds
		if (!reduceMotion) {
			const first = setTimeout(() => scope.current?.methods.ripple(Math.floor(total / 2)), 1300);
			idle = setInterval(() => {
				if (!userTouched.current) scope.current?.methods.ripple(utils.random(0, total - 1));
			}, 3200);
			return () => {
				clearTimeout(first);
				clearInterval(idle);
				scope.current?.revert();
			};
		}

		return () => scope.current?.revert();
	}, [cols, rows, color, accent, total]);

	const handleClick = (index: number) => {
		userTouched.current = true;
		scope.current?.methods.ripple(index);
	};

	return (
		<div
			ref={root}
			style={{
				display: "grid",
				gridTemplateColumns: `repeat(${cols}, ${gap}px)`,
				gridAutoRows: `${gap}px`,
				width: "fit-content",
				maxWidth: "100%",
			}}
		>
			{Array.from({ length: total }, (_, i) => (
				<button
					key={i}
					type="button"
					aria-label={`Start ripple at dot ${i + 1}`}
					onClick={() => handleClick(i)}
					style={{
						all: "unset",
						display: "grid",
						placeItems: "center",
						cursor: "pointer",
					}}
				>
					<span
						className="dot"
						style={{
							width: gap * 0.38,
							height: gap * 0.38,
							borderRadius: "50%",
							background: color,
							display: "block",
							willChange: "transform",
						}}
					/>
				</button>
			))}
		</div>
	);
}