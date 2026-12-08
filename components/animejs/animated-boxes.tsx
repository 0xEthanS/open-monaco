// app/components/AnimatedBoxes.tsx
"use client";

import { useEffect, useRef } from "react";
import { animate, createScope, stagger } from "animejs";




export function AnimatedBoxes() {
	const root = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const scope = createScope({ root }).add(() => {
			animate(".box", {
				y: [40, 0],            // slide up from 40px
				opacity: [0, 1],       // fade in
				delay: stagger(100),   // each box 100ms after the previous
				duration: 800,
				ease: "outExpo",
			});
		});

		return () => scope.revert(); // clean up on unmount
	}, []);

	return (
		<div ref={root} style={{ display: "flex", gap: 16 }}>
			{[1, 2, 3, 4].map((n) => (
				<div
					key={n}
					className="box"
					style={{ width: 60, height: 60, background: "#6366f1", borderRadius: 8 }}
				/>
			))}
		</div>
	);
}







