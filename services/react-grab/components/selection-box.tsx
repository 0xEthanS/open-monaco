"use client"

import { useState, useEffect, useRef } from "react";
import { cn } from "@/services/react-grab/utils/cn";


interface OverlayBounds {
	borderRadius: string;
	height: number;
	transform: string;
	width: number;
	x: number;
	y: number;
}


interface SelectionBoxProps {
	variant: "selection" | "grabbed";
	bounds: OverlayBounds;
}


const lerp = (start: number, end: number, factor: number) => {
	return start + (end - start) * factor;
};


export const SelectionBox: React.FC<SelectionBoxProps> = (props) => {
	// Force re-render trigger
	const [, forceRender] = useState(0);

	// Refs for mutable values that persist across renders
	const hasBeenRenderedOnce = useRef(false);
	const animationFrameId = useRef<number | null>(null);
	const fadeTimerId = useRef<number | null>(null);
	const targetBounds = useRef(props.bounds);
	const isAnimating = useRef(false);

	// Animated values stored in ref for smooth animation
	const animatedValues = useRef({
		x: props.bounds.x,
		y: props.bounds.y,
		width: props.bounds.width,
		height: props.bounds.height,
	});

	const startAnimation = () => {
		if (isAnimating.current) return;
		isAnimating.current = true;

		const animate = () => {
			const target = targetBounds.current;
			const current = animatedValues.current;

			current.x = lerp(current.x, target.x, 0.95);
			current.y = lerp(current.y, target.y, 0.95);
			current.width = lerp(current.width, target.width, 0.95);
			current.height = lerp(current.height, target.height, 0.95);

			const hasConverged =
				Math.abs(current.x - target.x) < 0.5 &&
				Math.abs(current.y - target.y) < 0.5 &&
				Math.abs(current.width - target.width) < 0.5 &&
				Math.abs(current.height - target.height) < 0.5;

			forceRender((n) => n + 1);

			if (!hasConverged) {
				animationFrameId.current = requestAnimationFrame(animate);
			} else {
				animationFrameId.current = null;
				isAnimating.current = false;
			}
		};

		animationFrameId.current = requestAnimationFrame(animate);
	};

	// Watch for bounds changes
	useEffect(() => {
		targetBounds.current = props.bounds;

		if (!hasBeenRenderedOnce.current) {
			animatedValues.current = {
				x: props.bounds.x,
				y: props.bounds.y,
				width: props.bounds.width,
				height: props.bounds.height,
			};
			hasBeenRenderedOnce.current = true;
			forceRender((n) => n + 1);
			return;
		}

		startAnimation();
	}, [props.bounds]);

	// Cleanup on unmount
	useEffect(() => {
		return () => {
			if (animationFrameId.current !== null) {
				cancelAnimationFrame(animationFrameId.current);
				animationFrameId.current = null;
			}
			if (fadeTimerId.current !== null) {
				window.clearTimeout(fadeTimerId.current);
				fadeTimerId.current = null;
			}
			isAnimating.current = false;
		};
	}, []);

	return (
		<div
			className={cn(
				// Changed from 'fixed' to 'absolute' for container-relative positioning
				"absolute box-border z-[2147483645] pointer-events-none",
				props.variant === "selection" && "border border-dashed border-emerald-300/50 bg-emerald-300/8",
				props.variant === "grabbed" && "border border-solid border-emerald-300 bg-emerald-300/8 transition-opacity duration-300 ease-out"
			)}
			style={{
				top: `${animatedValues.current.y}px`,
				left: `${animatedValues.current.x}px`,
				width: `${animatedValues.current.width}px`,
				height: `${animatedValues.current.height}px`,
				borderRadius: props.bounds.borderRadius,
				transform: props.bounds.transform,
				opacity: 1,
			}}
		/>
	);
};