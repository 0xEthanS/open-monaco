"use client"

interface CrosshairProps {
	mouseX: number;
	mouseY: number;
	containerWidth: number;
	containerHeight: number;
}

export const Crosshair: React.FC<CrosshairProps> = ({
	mouseX,
	mouseY,
	containerWidth,
	containerHeight,
}) => {
	// Don't render if mouse is outside bounds
	if (mouseX < 0 || mouseY < 0) {
		return null;
	}

	return (
		<div>
			{/* Horizontal line */}
			<div
				className="
					h-px 
					bg-[rgba(210,57,192)] 
					pointer-events-none 
					absolute 
					left-0 
					z-[2147483645]
				"
				style={{ 
					top: `${mouseY}px`, 
					width: `${containerWidth}px`,
				}}
			/>

			{/* Vertical line */}
			<div
				className="
					w-px 
					bg-[rgba(210,57,192)] 
					pointer-events-none 
					absolute 
					top-0 
					z-[2147483645]
				"
				style={{ 
					left: `${mouseX}px`, 
					height: `${containerHeight}px`,
				}}
			/>
		</div>
	);
};