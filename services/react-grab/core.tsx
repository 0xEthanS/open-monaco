"use client"

import {
	useState,
	useMemo,
	useEffect,
	useRef,
	useCallback,
} from "react";

import { createRoot } from "react-dom/client";

import { ReactGrabRenderer } from "@/services/react-grab/components/renderer";

import { mountRoot, unmountRoot } from "@/services/react-grab/utils/mount-root";
import { copyContent } from "@/services/react-grab/utils/copy-content";
import { getElementAtPosition } from "@/services/react-grab/utils/get-element-at-position";
import { subscribeToIframeBounds, type IframeBounds } from "@/services/harness/preview/iframe-bounds-store";

import {
	getStack,
	formatStack,
	getHTMLPreview,
} from "@/services/react-grab/instrumentation";


interface OverlayBounds {
	borderRadius: string;
	height: number;
	transform: string;
	width: number;
	x: number;
	y: number;
}


const JsonGrabCore = () => {

	const [isHoldingKeys, setIsHoldingKeys] = useState(false);
	const [isActivated, setIsActivated] = useState(false);
	const [mouseX, setMouseX] = useState(-1000);
	const [mouseY, setMouseY] = useState(-1000);
	
	// Track iframe bounds for constraining the overlay
	const [iframeBounds, setIframeBounds] = useState<IframeBounds>({
		top: 0,
		left: 0,
		width: 0,
		height: 0,
		visible: false,
	});

	const isHoldingKeysRef = useRef(isHoldingKeys);
	const isActivatedRef = useRef(isActivated);
	const iframeBoundsRef = useRef(iframeBounds);

	useEffect(() => {
		isHoldingKeysRef.current = isHoldingKeys;
	}, [isHoldingKeys]);

	useEffect(() => {
		isActivatedRef.current = isActivated;
	}, [isActivated]);

	useEffect(() => {
		iframeBoundsRef.current = iframeBounds;
	}, [iframeBounds]);

	// Subscribe to iframe bounds changes
	useEffect(() => {
		const unsubscribe = subscribeToIframeBounds((bounds) => {
			setIframeBounds(bounds);
		});
		return unsubscribe;
	}, []);

	const isRendererActive = useMemo(() => isActivated && iframeBounds.visible, [isActivated, iframeBounds.visible]);

	const deactivateRenderer = useCallback(() => {
		setIsHoldingKeys(false);
		setIsActivated(false);
	}, []);

	const tryCopyWithFallback = useCallback(async (
		elements: Element[],
		extraPrompt?: string,
	): Promise<boolean> => {
		let didCopy = false;

		const wrapInSelectedElementTags = (context: string) => (
			`<selected_element>\n${context}\n</selected_element>`
		);

		const elementSnippetResults = await Promise.allSettled(
			elements.map(async (element) => {
				const htmlPreview = getHTMLPreview(element);

				const stack = await getStack(element);
				const formattedStack = formatStack(stack);

				if (formattedStack) {
					return `## HTML Frame:\n${htmlPreview}\n\n## Code Location:\n${formattedStack}`;
				}

				return `## HTML Frame:\n${htmlPreview}`;
			}),
		);

		const elementSnippets = elementSnippetResults
			.map((result) => (result.status === "fulfilled" ? result.value : ""))
			.filter((snippet) => snippet.trim());

		if (elementSnippets.length > 0) {
			const wrappedSnippets = elementSnippets
				.map((snippet) => wrapInSelectedElementTags(snippet))
				.join("\n\n");

			const plainTextContent = extraPrompt
				? `${extraPrompt}\n\n${wrappedSnippets}`
				: wrappedSnippets;

			didCopy = await copyContent(plainTextContent);
		}

		return didCopy;
	}, []);

	// Check if mouse is within iframe bounds
	const isMouseInBounds = useCallback((x: number, y: number): boolean => {
		const bounds = iframeBoundsRef.current;
		if (!bounds.visible) return false;
		
		return (
			x >= bounds.left &&
			x <= bounds.left + bounds.width &&
			y >= bounds.top &&
			y <= bounds.top + bounds.height
		);
	}, []);

	// Get mouse position relative to iframe bounds
	const getRelativeMousePosition = useCallback((x: number, y: number) => {
		const bounds = iframeBoundsRef.current;
		return {
			x: x - bounds.left,
			y: y - bounds.top,
		};
	}, []);

	const targetElement = useMemo(() => {
		if (!isRendererActive) return null;
		if (!isMouseInBounds(mouseX, mouseY)) return null;
		return getElementAtPosition(mouseX, mouseY);
	}, [isRendererActive, mouseX, mouseY, isMouseInBounds]);

	const selectionBounds = useMemo((): OverlayBounds | undefined => {
		const element = targetElement;
		if (!element) return undefined;

		const boundingRect = element.getBoundingClientRect();
		const computedStyle = window.getComputedStyle(element);

		// Convert to relative coordinates within the iframe bounds
		const bounds = iframeBoundsRef.current;
		
		return {
			borderRadius: computedStyle.borderRadius || "0px",
			height: boundingRect.height,
			transform: computedStyle.transform,
			width: boundingRect.width,
			// Position relative to the constrained container
			x: boundingRect.left - bounds.left,
			y: boundingRect.top - bounds.top,
		};
	}, [targetElement]);

	// Mouse position relative to iframe for crosshair
	const relativeMouse = useMemo(() => {
		if (!isMouseInBounds(mouseX, mouseY)) {
			return { x: -1000, y: -1000 };
		}
		return getRelativeMousePosition(mouseX, mouseY);
	}, [mouseX, mouseY, isMouseInBounds, getRelativeMousePosition]);

	// B --- Mouse Move
	useEffect(() => {
		if (!isActivated) return;
		
		const onMouseMove = (event: MouseEvent) => {
			setMouseX(event.clientX);
			setMouseY(event.clientY);
		};
		
		window.addEventListener("mousemove", onMouseMove, { passive: true });
		
		return () => {
			window.removeEventListener("mousemove", onMouseMove);
		};
	}, [isActivated]);

	// C --- Mouse Down
	useEffect(() => {
		if (!isRendererActive) return;
		
		const onMouseDown = (event: MouseEvent) => {
			// Only handle if within iframe bounds
			if (!isMouseInBounds(event.clientX, event.clientY)) return;
			
			setIsHoldingKeys(true);
			event.preventDefault();
		};
		
		window.addEventListener("mousedown", onMouseDown, { capture: true });
		
		return () => {
			window.removeEventListener("mousedown", onMouseDown, { capture: true });
		};
	}, [isRendererActive, isMouseInBounds]);

	// D --- Mouse Up
	useEffect(() => {
		if (!isRendererActive) return;

		const onMouseUp = (event: MouseEvent) => {
			if (!isHoldingKeysRef.current) return;
			setIsHoldingKeys(false);
			
			// Only handle if within iframe bounds
			if (!isMouseInBounds(event.clientX, event.clientY)) return;
			
			const element = getElementAtPosition(event.clientX, event.clientY);
			if (!element) return;

			void tryCopyWithFallback([element]);
		};
		
		window.addEventListener("mouseup", onMouseUp);
		
		return () => {
			window.removeEventListener("mouseup", onMouseUp);
		};
	}, [isRendererActive, tryCopyWithFallback, isMouseInBounds]);

	// E --- Key Down
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && isHoldingKeysRef.current) {
				deactivateRenderer();
				return;
			}

			const isTargetKeyCombination = (event: KeyboardEvent) => (
				(event.metaKey || event.ctrlKey) && event.code === "KeyC"
			);

			if (!isTargetKeyCombination(event)) {
				return;
			}

			// Only activate if iframe is visible
			if (!iframeBoundsRef.current.visible) {
				return;
			}

			if (isActivatedRef.current || isHoldingKeysRef.current) {
				event.preventDefault();
			}

			if (isActivatedRef.current) {
				return;
			}

			if (isHoldingKeysRef.current && event.repeat) return;

			if (!isHoldingKeysRef.current) {
				setIsHoldingKeys(true);
			}

			setIsActivated(true);
		};

		window.addEventListener("keydown", onKeyDown, { capture: true });

		return () => {
			window.removeEventListener("keydown", onKeyDown, { capture: true });
		};
	}, [deactivateRenderer]);

	// F --- Key Up
	useEffect(() => {
		const onKeyUp = (event: KeyboardEvent) => {
			if (!isHoldingKeysRef.current && !isActivatedRef.current) return;

			if (event.code === "KeyC" || (!event.metaKey && !event.ctrlKey)) {
				deactivateRenderer();
			}
		};

		window.addEventListener("keyup", onKeyUp, { capture: true });

		return () => {
			window.removeEventListener("keyup", onKeyUp, { capture: true });
		};
	}, [deactivateRenderer]);

	// G --- Click
	useEffect(() => {
		if (!isRendererActive) return;

		const onClick = (event: MouseEvent) => {
			// Only prevent if within iframe bounds
			if (!isMouseInBounds(event.clientX, event.clientY)) return;
			
			event.preventDefault();
			event.stopPropagation();
		};

		window.addEventListener("click", onClick, { capture: true });

		return () => {
			window.removeEventListener("click", onClick, { capture: true });
		};
	}, [isRendererActive, isMouseInBounds]);

	return (
		<>
			<ReactGrabRenderer 
				selectionBounds={selectionBounds}
				crosshairVisible={isRendererActive}
				// Pass relative mouse position for crosshair
				mouseX={relativeMouse.x}
				mouseY={relativeMouse.y}
				// Pass container bounds for crosshair constraints
				containerWidth={iframeBounds.width}
				containerHeight={iframeBounds.height}
			/>
		</>
	);
};


export const init = () => {
	const rendererRoot = mountRoot();
	const root = createRoot(rendererRoot);
	root.render(<JsonGrabCore />);
	return () => {
		root.unmount();
		unmountRoot();
	};
};