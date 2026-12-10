"use client";

import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import type { FC } from "react";
import { createRoot } from "react-dom/client";
import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"
import { getDisplayName, getFiberFromHostInstance, getLatestFiber, isFiber, isHostFiber, traverseFiber, isInstrumentationActive } from "bippy";
import { FiberSource, getSource, isSourceFile, normalizeFileName } from "bippy/source";
import { subscribeToIframeBounds, type IframeBounds } from "@/services/harness/preview/iframe-bounds-store";




export const ReactGrab = () => {
    useEffect(() => {
        const cleanup = init();
        return cleanup;
    }, []);

    return null;
};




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
		width: window.innerWidth,
		height: window.innerHeight,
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




interface StackFrame {
	name: string;
	source: FiberSource | null;
}




interface UnresolvedStackFrame {
	name: string;
	sourcePromise: Promise<FiberSource | null>;
}




const NEXT_INTERNAL_COMPONENT_NAMES = [
	"InnerLayoutRouter",
	"RedirectErrorBoundary",
	"RedirectBoundary",
	"HTTPAccessFallbackErrorBoundary",
	"HTTPAccessFallbackBoundary",
	"LoadingBoundary",
	"ErrorBoundary",
	"InnerScrollAndFocusHandler",
	"ScrollAndFocusHandler",
	"RenderFromTemplateContext",
	"OuterLayoutRouter",
	"body",
	"html",
	"RedirectErrorBoundary",
	"RedirectBoundary",
	"HTTPAccessFallbackErrorBoundary",
	"HTTPAccessFallbackBoundary",
	"DevRootHTTPAccessFallbackBoundary",
	"AppDevOverlayErrorBoundary",
	"AppDevOverlay",
	"HotReload",
	"Router",
	"ErrorBoundaryHandler",
	"ErrorBoundary",
	"AppRouter",
	"ServerRoot",
	"SegmentStateProvider",
	"RootErrorBoundary",
];




export const checkIsNextProject = (): boolean => {
	return Boolean(document.getElementById("__NEXT_DATA__"));
};




export const checkIsInternalComponentName = (name: string): boolean => {
	if (name.startsWith("_")) return true;
	if (NEXT_INTERNAL_COMPONENT_NAMES.includes(name)) return true;
	return false;
};




export const getStack = async (
	element: Element,
): Promise<Array<StackFrame>> => {

	if (!isInstrumentationActive()) return [];

	try {
		const maybeFiber = getFiberFromHostInstance(element);
		if (!maybeFiber || !isFiber(maybeFiber)) return [];
		const fiber = getLatestFiber(maybeFiber);

		const unresolvedStack: Array<UnresolvedStackFrame> = [];

		traverseFiber(
			fiber,
			(currentFiber) => {
				const displayName = isHostFiber(currentFiber)
					? typeof currentFiber.type === "string"
						? currentFiber.type
						: null
					: getDisplayName(currentFiber);

				if (displayName && !checkIsInternalComponentName(displayName)) {
					unresolvedStack.push({
						name: displayName,
						sourcePromise: getSource(currentFiber),
					});
				}
			},
			true,
		);

		const resolvedStack = await Promise.all(
			unresolvedStack.map(async (frame) => ({
				name: frame.name,
				source: await frame.sourcePromise,
			})),
		);

		return resolvedStack.filter((frame) => frame.source !== null);

	} catch {
		return [];
	}
};




export const formatStack = (stack: Array<StackFrame>): string => {
	const isNextProject = checkIsNextProject();
	return stack
		.map(({ name, source }) => {
			if (!source) return `  at ${name}`;
			if (source.fileName.startsWith("about://React/Server")) {
				return `  at ${name} (Server)`;
			}
			if (!isSourceFile(source.fileName)) return `  at ${name}`;
			const framePart = `  at ${name} in ${normalizeFileName(source.fileName)}`;
			if (isNextProject) {
				return `${framePart}:${source.lineNumber}:${source.columnNumber}`;
			}
			// bundlers like vite fuck up the line number and column number
			return framePart;
		})
		.join("\n");
};




export const getHTMLPreview = (element: Element): string => {
	const tagName = element.tagName.toLowerCase();
	if (!(element instanceof HTMLElement)) {
		return `<${tagName} />`;
	}
	const text = element.innerText?.trim() ?? element.textContent?.trim() ?? "";

	let attrsText = "";
	const attributes = Array.from(element.attributes);
	for (const attribute of attributes) {
		const name = attribute.name;
		let value = attribute.value;
		if (value.length > 20) {
			value = `${value.slice(0, 20)}...`;
		}
		attrsText += ` ${name}="${value}"`;
	}

	const topElements: Array<Element> = [];
	const bottomElements: Array<Element> = [];
	let foundFirstText = false;

	const childNodes = Array.from(element.childNodes);
	for (const node of childNodes) {
		if (node.nodeType === Node.COMMENT_NODE) continue;

		if (node.nodeType === Node.TEXT_NODE) {
			if (node.textContent && node.textContent.trim().length > 0) {
				foundFirstText = true;
			}
		} else if (node instanceof Element) {
			if (!foundFirstText) {
				topElements.push(node);
			} else {
				bottomElements.push(node);
			}
		}
	}

	const formatElements = (elements: Array<Element>): string => {
		if (elements.length === 0) return "";
		if (elements.length <= 2) {
			return elements
				.map((el) => `<${el.tagName.toLowerCase()} ...>`)
				.join("\n  ");
		}
		return `(${elements.length} elements)`;
	};

	let content = "";
	const topElementsStr = formatElements(topElements);
	if (topElementsStr) content += `\n  ${topElementsStr}`;
	if (text.length > 0) {
		const truncatedText = text.length > 100 ? `${text.slice(0, 100)}...` : text;
		content += `\n  ${truncatedText}`;
	}
	const bottomElementsStr = formatElements(bottomElements);
	if (bottomElementsStr) content += `\n  ${bottomElementsStr}`;

	if (content.length > 0) {
		return `<${tagName}${attrsText}>${content}\n</${tagName}>`;
	}
	return `<${tagName}${attrsText} />`;
};




export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}




const waitForFocus = (): Promise<void> => {
	if (document.hasFocus()) {
		return new Promise((resolve) => setTimeout(resolve, 50));
	}
	return new Promise((resolve) => {
		const onFocus = () => {
			window.removeEventListener("focus", onFocus);
			setTimeout(resolve, 50);
		};
		window.addEventListener("focus", onFocus);
		window.focus();
	});
};




export const copyContent = async (
	content: string,
	onSuccess?: () => void,
): Promise<boolean> => {



	await waitForFocus();

	try {
		try {
			await navigator.clipboard.writeText(content);
			onSuccess?.();
			return true;
		} catch {
			const result = copyContentFallback(content, onSuccess);
			return result;
		}
	} catch {
		return false;
	}
};




const copyContentFallback = (content: string, onSuccess?: () => void) => {
	if (!document.execCommand) return false;
	const el = document.createElement("textarea");
	el.value = String(content);
	el.style.clipPath = "inset(50%)";
	el.ariaHidden = "true";
	const doc = document.body || document.documentElement;
	doc.append(el);
	try {
		el.select();
		const result = document.execCommand("copy");
		if (result) onSuccess?.();
		return result;
	} finally {
		el.remove();
	}
};




export const getElementAtPosition = (
    clientX: number,
    clientY: number,
): Element | null => {
    const elementsAtPoint = document.elementsFromPoint(clientX, clientY);

    for (const candidateElement of elementsAtPoint) {
        if (isValidGrabbableElement(candidateElement)) {
            return candidateElement;
        }
    }

    return null;
};




const isValidGrabbableElement = (element: Element): boolean => {
    if (element.closest(`[${ATTRIBUTE_NAME}]`)) {
        return false;
    }

    const computedStyle = window.getComputedStyle(element);
    if (!isElementVisible(element, computedStyle)) {
        return false;
    }

    if (computedStyle.pointerEvents === "none") {
        return false;
    }

    return true;
};




const isElementVisible = (
    element: Element,
    computedStyle: CSSStyleDeclaration = window.getComputedStyle(element)
) => {
    return (
        computedStyle.display !== "none" &&
        computedStyle.visibility !== "hidden" &&
        computedStyle.opacity !== "0"
    );
};




export const ATTRIBUTE_NAME = "data-react-grab";




const injectDocumentStyles = (shadowRoot: ShadowRoot) => {
	const sheetsToAdopt: CSSStyleSheet[] = [];
	
	for (const sheet of Array.from(document.styleSheets)) {
		try {
			if (sheet.cssRules) {
				const constructable = new CSSStyleSheet();
				const cssText = Array.from(sheet.cssRules)
					.map(rule => rule.cssText)
					.join('\n');
				constructable.replaceSync(cssText);
				sheetsToAdopt.push(constructable);
			}
		} catch (e) {
			console.debug('[react-grab] Skipping cross-origin stylesheet:', sheet.href);
		}
	}

	if (sheetsToAdopt.length > 0) {
		shadowRoot.adoptedStyleSheets = sheetsToAdopt;
	}
};




const watchForStyleChanges = (shadowRoot: ShadowRoot) => {
	const observer = new MutationObserver((mutations) => {
		for (const mutation of mutations) {
			for (const node of Array.from(mutation.addedNodes)) {
				if (
					node instanceof HTMLStyleElement ||
					(node instanceof HTMLLinkElement && node.rel === 'stylesheet')
				) {
					setTimeout(() => injectDocumentStyles(shadowRoot), 50);
					return;
				}
			}
		}
	});

	observer.observe(document.head, { childList: true, subtree: true });
	
	return () => observer.disconnect();
};




const updateHostBounds = (host: HTMLElement, bounds: IframeBounds) => {
	if (!bounds.visible) {
		host.style.display = 'none';
		return;
	}
	
	host.style.display = 'block';
	host.style.top = `${bounds.top}px`;
	host.style.left = `${bounds.left}px`;
	host.style.width = `${bounds.width}px`;
	host.style.height = `${bounds.height}px`;
};




export const mountRoot = () => {
	// Check if already mounted
	const mountedHost = document.querySelector(`[${ATTRIBUTE_NAME}]`);
	
	if (mountedHost) {
		const mountedRoot = mountedHost.shadowRoot?.querySelector(
			`[${ATTRIBUTE_NAME}]`,
		);
		if (mountedRoot instanceof HTMLDivElement && mountedHost.shadowRoot) {
			return mountedRoot;
		}
	}

	// Create host element - now positioned to match iframe bounds
	const host = document.createElement("div");
	host.setAttribute(ATTRIBUTE_NAME, "true");
	host.style.zIndex = "2147483646";
	host.style.position = "fixed";
	host.style.top = "0";
	host.style.left = "0";
	host.style.width = "100vw";
	host.style.height = "100vh";
	host.style.pointerEvents = "none";
	host.style.overflow = "hidden";
	// Initially hidden until we get bounds
	host.style.display = "none";

	// Attach shadow DOM
	const shadowRoot = host.attachShadow({ mode: "open" });

	// Inject existing document styles (Tailwind, etc.)
	injectDocumentStyles(shadowRoot);

	// Watch for HMR style updates in development
	if (process.env.NODE_ENV === 'development') {
		watchForStyleChanges(shadowRoot);
	}

	// Create React mount point
	const root = document.createElement("div");
	root.setAttribute(ATTRIBUTE_NAME, "true");
	root.style.width = "100%";
	root.style.height = "100%";
	root.style.position = "relative";
	root.style.overflow = "hidden";
	shadowRoot.appendChild(root);

	// Append to document
	const doc = document.body ?? document.documentElement;
	doc.appendChild(host);

	// Subscribe to iframe bounds changes
	const unsubscribe = subscribeToIframeBounds((bounds) => {
		updateHostBounds(host, bounds);
	});

	// Store unsubscribe for potential cleanup
	(root as any).__boundsUnsubscribe = unsubscribe;

	return root;
};




export const unmountRoot = () => {
	const host = document.querySelector(`[${ATTRIBUTE_NAME}]`);
	if (host) {
		const root = host.shadowRoot?.querySelector(`[${ATTRIBUTE_NAME}]`);
		if (root && (root as any).__boundsUnsubscribe) {
			(root as any).__boundsUnsubscribe();
		}
		host.remove();
	}
};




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









