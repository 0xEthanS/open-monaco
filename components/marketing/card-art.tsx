"use client";

import { useEffect, useRef, useState } from "react";




// Flips true once the element is mostly on screen. Carousel cards start off screen,
// so a mount-time animation would be finished before anyone sees it.
function useInView<T extends HTMLElement>() {
	const ref = useRef<T>(null);
	const [inView, setInView] = useState(false);

	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const io = new IntersectionObserver(
			([entry]) => {
				if (entry.isIntersecting) {
					setInView(true);
					io.disconnect();
				}
			},
			{ threshold: 0.6 }
		);
		io.observe(el);
		return () => io.disconnect();
	}, []);

	return { ref, inView };
}




// The brand sky (#0D4F68), lifted so it reads on charcoal. Off-palette Lighthouse green dropped.
const GOOD = "#7DC0DC";
const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
const RADIUS = 22;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const scores = ["Perf", "A11y", "Best", "SEO"];




/** Card 3: four Lighthouse rings drawing to 100. */
export function SpeedArt() {
	const { ref, inView } = useInView<HTMLDivElement>();

	return (
		<div
			ref={ref}
			role="img"
			aria-label="Four Lighthouse scores for performance, accessibility, best practices and SEO, each at 100."
			className="absolute inset-0 flex items-center justify-center bg-charcoal"
		>
			<div
				aria-hidden
				className="absolute inset-0"
				style={{ backgroundImage: "radial-gradient(70% 90% at 50% 0%, rgba(125,192,220,0.14) 0%, transparent 70%)" }}
			/>

			<div aria-hidden className="relative grid grid-cols-4 gap-4 px-6">
				{scores.map((label, i) => (
					<div key={label} className="flex flex-col items-center gap-2">
						<div className="relative size-14">
							<svg viewBox="0 0 56 56" className="size-full -rotate-90">
								<circle cx="28" cy="28" r={RADIUS} fill="none" stroke={GOOD} strokeOpacity="0.18" strokeWidth="3" />
								<circle
									cx="28"
									cy="28"
									r={RADIUS}
									fill="none"
									stroke={GOOD}
									strokeWidth="3"
									strokeLinecap="round"
									strokeDasharray={CIRCUMFERENCE}
									strokeDashoffset={inView ? 0 : CIRCUMFERENCE}
									className="motion-reduce:!transition-none"
									style={{
										transition: `stroke-dashoffset 900ms ${EASE}`,
										transitionDelay: `${i * 70}ms`,
									}}
								/>
							</svg>
							<span
								className="absolute inset-0 flex items-center justify-center font-mono text-sm tabular-nums motion-reduce:!transition-none"
								style={{
									color: GOOD,
									opacity: inView ? 1 : 0,
									transition: `opacity 300ms ${EASE}`,
									transitionDelay: `${i * 70 + 450}ms`,
								}}
							>
								100
							</span>
						</div>
						<span className="font-mono text-[10px] uppercase tracking-widest text-paper/60">{label}</span>
					</div>
				))}
			</div>
		</div>
	);
}




const BARS = 36;
const checks = ["Hosting", "Security", "Backups"];

/** Card 4: a calm status panel with an unbroken uptime strip. */
export function MaintenanceArt() {
	const { ref, inView } = useInView<HTMLDivElement>();

	return (
		<div
			ref={ref}
			role="img"
			aria-label="A status panel: all systems healthy, no updates pending, 99.99 percent uptime."
			className="absolute inset-0 flex flex-col justify-center bg-charcoal px-5"
		>
			<div aria-hidden className="flex flex-col gap-4">

				<div className="flex items-center justify-between">
					<div className="flex items-center gap-2">
						<span className="relative flex size-2">
							<span className="absolute inline-flex size-full rounded-full opacity-60 motion-safe:animate-ping" style={{ backgroundColor: GOOD }} />
							<span className="relative inline-flex size-2 rounded-full" style={{ backgroundColor: GOOD }} />
						</span>
						<span className="font-serif text-lg leading-none text-paper">All systems healthy</span>
					</div>
					<span className="font-mono text-[10px] uppercase tracking-widest text-paper/60">0 updates</span>
				</div>

				<div className="flex gap-3 font-mono text-[10px] uppercase tracking-widest text-paper/60">
					{checks.map((c, i) => (
						<span
							key={c}
							className="flex items-center gap-1 motion-reduce:!transition-none"
							style={{
								opacity: inView ? 1 : 0,
								transform: inView ? "none" : "translateY(4px)",
								transition: `opacity 300ms ${EASE}, transform 300ms ${EASE}`,
								transitionDelay: `${i * 60}ms`,
							}}
						>
							<span style={{ color: GOOD }}>✓</span>
							{c}
						</span>
					))}
				</div>

				<div className="flex flex-col gap-1.5">
					<div className="flex h-7 items-end gap-[3px]">
						{Array.from({ length: BARS }, (_, i) => (
							<span
								key={i}
								className="h-full flex-1 origin-bottom rounded-[1px] motion-reduce:!transition-none"
								style={{
									backgroundColor: GOOD,
									opacity: inView ? 0.9 : 0,
									transform: inView ? "none" : "scaleY(0.4)",
									transition: `opacity 250ms ${EASE}, transform 250ms ${EASE}`,
									transitionDelay: `${180 + i * 12}ms`,
								}}
							/>
						))}
					</div>
					<div className="flex justify-between font-mono text-[10px] uppercase tracking-widest text-paper/60">
						<span>90 days ago</span>
						<span>99.99% uptime</span>
					</div>
				</div>

			</div>
		</div>
	);
}
