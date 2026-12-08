"use client"

import type { FC } from "react";

import { SelectionBox } from "@/services/react-grab/components/selection-box";
import { Crosshair } from "@/services/react-grab/components/crosshair";


interface OverlayBounds {
	borderRadius: string;
	height: number;
	transform: string;
	width: number;
	x: number;
	y: number;
}


interface ReactGrabRendererProps {
	selectionBounds?: OverlayBounds;
	crosshairVisible?: boolean;
	// New props for constrained positioning
	mouseX?: number;
	mouseY?: number;
	containerWidth?: number;
	containerHeight?: number;
}


export const ReactGrabRenderer: FC<ReactGrabRendererProps> = ({
	selectionBounds,
	crosshairVisible,
	mouseX = 0,
	mouseY = 0,
	containerWidth = window.innerWidth,
	containerHeight = window.innerHeight,
}) => {

	return (
		<div className="pointer-events-none w-full h-full relative overflow-hidden">
			{crosshairVisible && (
				<Crosshair 
					mouseX={mouseX}
					mouseY={mouseY}
					containerWidth={containerWidth}
					containerHeight={containerHeight}
				/>
			)}

			{crosshairVisible && selectionBounds && (
				<SelectionBox
					variant="selection"
					bounds={selectionBounds}
				/>
			)}
		</div>
	);
};