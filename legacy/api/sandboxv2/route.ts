import { Sandbox } from '@e2b/code-interpreter'






const sandboxTimeoutMs = 10 * 60 * 1000

export const maxDuration = 60




// ReactGrab component - simplified for sandbox (no iframe-bounds-store needed)
const REACT_GRAB_COMPONENT = `"use client";

import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import type { FC } from "react";
import { createPortal } from "react-dom";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { getDisplayName, getFiberFromHostInstance, getLatestFiber, isFiber, isHostFiber, traverseFiber, isInstrumentationActive } from "bippy";
import { FiberSource, getSource, isSourceFile, normalizeFileName } from "bippy/source";

export function cn(...inputs: ClassValue[]) {
	return twMerge(clsx(inputs));
}

export const ReactGrab = () => {
	const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

	useEffect(() => {
		setPortalTarget(mountRoot());
	}, []);

	if (!portalTarget) return null;
	return createPortal(<JsonGrabCore />, portalTarget);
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
	const [grabbedElement, setGrabbedElement] = useState(null);
	const [showGrabbedHighlight, setShowGrabbedHighlight] = useState(false);

	const isHoldingKeysRef = useRef(isHoldingKeys);
	const isActivatedRef = useRef(isActivated);

	useEffect(() => {
		isHoldingKeysRef.current = isHoldingKeys;
	}, [isHoldingKeys]);

	useEffect(() => {
		isActivatedRef.current = isActivated;
	}, [isActivated]);

	const isRendererActive = useMemo(() => isActivated, [isActivated]);

	const deactivateRenderer = useCallback(() => {
		setIsHoldingKeys(false);
		setIsActivated(false);
	}, []);

	// Listen for toggle from parent
	useEffect(() => {
		const handler = (event) => {
			if (event.data?.type === 'REACTGRAB_TOGGLE') {
				if (event.data.value) {
					setIsActivated(true);
				} else {
					deactivateRenderer();
				}
			}
			if (event.data?.type === 'REACTGRAB_HIGHLIGHT') {
				setShowGrabbedHighlight(!!event.data.value);
				if (!event.data.value) {
					setGrabbedElement(null);
				}
			}
		};
		window.addEventListener('message', handler);
		return () => window.removeEventListener('message', handler);
	}, [deactivateRenderer]);

	// Notify parent of state changes
	useEffect(() => {
		window.parent.postMessage({ type: 'REACTGRAB_STATE', value: isActivated }, '*');
	}, [isActivated]);

	const tryCopyWithFallback = useCallback(async (
		elements: Element[],
		extraPrompt?: string,
	): Promise<boolean> => {
		let didCopy = false;

		const wrapInSelectedElementTags = (context: string) => (
			\`<selected_element>\\n\${context}\\n</selected_element>\`
		);

		const elementSnippetResults = await Promise.allSettled(
			elements.map(async (element) => {
				const htmlPreview = getHTMLPreview(element);
				const stack = await getStack(element);
				const formattedStack = formatStack(stack);

				if (formattedStack) {
					return \`## HTML Frame:\\n\${htmlPreview}\\n\\n## Code Location:\\n\${formattedStack}\`;
				}
				return \`## HTML Frame:\\n\${htmlPreview}\`;
			}),
		);

		const elementSnippets = elementSnippetResults
			.map((result) => (result.status === "fulfilled" ? result.value : ""))
			.filter((snippet) => snippet.trim());

		if (elementSnippets.length > 0) {
			const wrappedSnippets = elementSnippets
				.map((snippet) => wrapInSelectedElementTags(snippet))
				.join("\\n\\n");

			const plainTextContent = extraPrompt
				? \`\${extraPrompt}\\n\\n\${wrappedSnippets}\`
				: wrappedSnippets;
				
			didCopy = true;




			window.parent.postMessage(
				{ 
					type: 'PLAIN_TEXT_CONTENT', 
					value: plainTextContent 
				}, 
				"*"
			);

			// Send element info for visual feedback in parent
			const tagName = elements[0]?.tagName?.toLowerCase() || 'element';
			const textPreview = elements[0]?.textContent?.slice(0, 50)?.trim() || '';
			window.parent.postMessage({
				type: 'REACTGRAB_GRABBED',
				value: { tagName, textPreview }
			}, '*');

		}

		return didCopy;
	}, []);

	const targetElement = useMemo(() => {
		if (!isRendererActive) return null;
		return getElementAtPosition(mouseX, mouseY);
	}, [isRendererActive, mouseX, mouseY]);

	const selectionBounds = useMemo((): OverlayBounds | undefined => {
		const element = targetElement;
		if (!element) return undefined;

		const boundingRect = element.getBoundingClientRect();
		const computedStyle = window.getComputedStyle(element);

		return {
			borderRadius: computedStyle.borderRadius || "0px",
			height: boundingRect.height,
			transform: computedStyle.transform,
			width: boundingRect.width,
			x: boundingRect.left,
			y: boundingRect.top,
		};
	}, [targetElement]);

	const grabbedBounds = useMemo((): OverlayBounds | undefined => {
		if (!grabbedElement || !showGrabbedHighlight) return undefined;
		try {
			const boundingRect = grabbedElement.getBoundingClientRect();
			const computedStyle = window.getComputedStyle(grabbedElement);
			return {
				borderRadius: computedStyle.borderRadius || "0px",
				height: boundingRect.height,
				transform: computedStyle.transform,
				width: boundingRect.width,
				x: boundingRect.left,
				y: boundingRect.top,
			};
		} catch {
			return undefined;
		}
	}, [grabbedElement, showGrabbedHighlight]);

	// Mouse Move
	useEffect(() => {
		if (!isActivated) return;
		
		const onMouseMove = (event: MouseEvent) => {
			setMouseX(event.clientX);
			setMouseY(event.clientY);
		};
		
		window.addEventListener("mousemove", onMouseMove, { passive: true });
		return () => window.removeEventListener("mousemove", onMouseMove);
	}, [isActivated]);

	// Mouse Down
	useEffect(() => {
		if (!isRendererActive) return;
		
		const onMouseDown = (event: MouseEvent) => {
			setIsHoldingKeys(true);
			event.preventDefault();
		};
		
		window.addEventListener("mousedown", onMouseDown, { capture: true });
		return () => window.removeEventListener("mousedown", onMouseDown, { capture: true });
	}, [isRendererActive]);

	// Mouse Up
	useEffect(() => {
		if (!isRendererActive) return;

		const onMouseUp = (event: MouseEvent) => {
			if (!isHoldingKeysRef.current) return;
			setIsHoldingKeys(false);
			
			const element = getElementAtPosition(event.clientX, event.clientY);
			if (!element) return;

			setGrabbedElement(element);
			setShowGrabbedHighlight(true);
			void tryCopyWithFallback([element]);
		};
		
		window.addEventListener("mouseup", onMouseUp);
		return () => window.removeEventListener("mouseup", onMouseUp);
	}, [isRendererActive, tryCopyWithFallback]);

	// Key Down
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && (isHoldingKeysRef.current || isActivatedRef.current)) {
				deactivateRenderer();
				return;
			}

			const isTargetKeyCombination = (event: KeyboardEvent) => (
				(event.metaKey || event.ctrlKey) && event.code === "KeyC"
			);

			if (!isTargetKeyCombination(event)) return;

			if (isActivatedRef.current || isHoldingKeysRef.current) {
				event.preventDefault();
			}

			if (isActivatedRef.current) return;
			if (isHoldingKeysRef.current && event.repeat) return;

			if (!isHoldingKeysRef.current) {
				setIsHoldingKeys(true);
			}

			setIsActivated(true);
		};

		window.addEventListener("keydown", onKeyDown, { capture: true });
		return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
	}, [deactivateRenderer]);

	// Key Up
	useEffect(() => {
		const onKeyUp = (event: KeyboardEvent) => {
			if (!isHoldingKeysRef.current && !isActivatedRef.current) return;

			if (event.code === "KeyC" || (!event.metaKey && !event.ctrlKey)) {
				deactivateRenderer();
			}
		};

		window.addEventListener("keyup", onKeyUp, { capture: true });
		return () => window.removeEventListener("keyup", onKeyUp, { capture: true });
	}, [deactivateRenderer]);

	// Click prevention
	useEffect(() => {
		if (!isRendererActive) return;

		const onClick = (event: MouseEvent) => {
			event.preventDefault();
			event.stopPropagation();
		};

		window.addEventListener("click", onClick, { capture: true });
		return () => window.removeEventListener("click", onClick, { capture: true });
	}, [isRendererActive]);

	return (
		<>
			<ReactGrabRenderer 
				selectionBounds={selectionBounds}
				crosshairVisible={isRendererActive}
				mouseX={mouseX}
				mouseY={mouseY}
				containerWidth={typeof window !== 'undefined' ? window.innerWidth : 0}
				containerHeight={typeof window !== 'undefined' ? window.innerHeight : 0}
			/>

			{!isRendererActive && grabbedBounds && (
				<div style={{ pointerEvents: 'none', width: '100%', height: '100%', position: 'fixed', top: 0, left: 0, zIndex: 2147483644, overflow: 'hidden' }}>
					<SelectionBox
						variant="grabbed"
						bounds={grabbedBounds}
					/>
				</div>
			)}
		</>
	);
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
	"InnerLayoutRouter", "RedirectErrorBoundary", "RedirectBoundary",
	"HTTPAccessFallbackErrorBoundary", "HTTPAccessFallbackBoundary",
	"LoadingBoundary", "ErrorBoundary", "InnerScrollAndFocusHandler",
	"ScrollAndFocusHandler", "RenderFromTemplateContext", "OuterLayoutRouter",
	"body", "html", "DevRootHTTPAccessFallbackBoundary", "AppDevOverlayErrorBoundary",
	"AppDevOverlay", "HotReload", "Router", "ErrorBoundaryHandler", "AppRouter",
	"ServerRoot", "SegmentStateProvider", "RootErrorBoundary",
];

export const checkIsNextProject = (): boolean => {
	return Boolean(document.getElementById("__NEXT_DATA__"));
};

export const checkIsInternalComponentName = (name: string): boolean => {
	if (name.startsWith("_")) return true;
	if (NEXT_INTERNAL_COMPONENT_NAMES.includes(name)) return true;
	return false;
};

export const getStack = async (element: Element): Promise<Array<StackFrame>> => {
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
			if (!source) return \`  at \${name}\`;
			if (source.fileName.startsWith("about://React/Server")) {
				return \`  at \${name} (Server)\`;
			}
			if (!isSourceFile(source.fileName)) return \`  at \${name}\`;
			const framePart = \`  at \${name} in \${normalizeFileName(source.fileName)}\`;
			if (isNextProject) {
				return \`\${framePart}:\${source.lineNumber}:\${source.columnNumber}\`;
			}
			return framePart;
		})
		.join("\\n");
};

export const getHTMLPreview = (element: Element): string => {
	const tagName = element.tagName.toLowerCase();
	if (!(element instanceof HTMLElement)) {
		return \`<\${tagName} />\`;
	}
	const text = element.innerText?.trim() ?? element.textContent?.trim() ?? "";

	let attrsText = "";
	const attributes = Array.from(element.attributes);
	for (const attribute of attributes) {
		const name = attribute.name;
		let value = attribute.value;
		if (value.length > 20) {
			value = \`\${value.slice(0, 20)}...\`;
		}
		attrsText += \` \${name}="\${value}"\`;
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
				.map((el) => \`<\${el.tagName.toLowerCase()} ...>\`)
				.join("\\n  ");
		}
		return \`(\${elements.length} elements)\`;
	};

	let content = "";
	const topElementsStr = formatElements(topElements);
	if (topElementsStr) content += \`\\n  \${topElementsStr}\`;
	if (text.length > 0) {
		const truncatedText = text.length > 100 ? \`\${text.slice(0, 100)}...\` : text;
		content += \`\\n  \${truncatedText}\`;
	}
	const bottomElementsStr = formatElements(bottomElements);
	if (bottomElementsStr) content += \`\\n  \${bottomElementsStr}\`;

	if (content.length > 0) {
		return \`<\${tagName}\${attrsText}>\${content}\\n</\${tagName}>\`;
	}
	return \`<\${tagName}\${attrsText} />\`;
};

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
	if (element.closest(\`[\${ATTRIBUTE_NAME}]\`)) {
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

export const mountRoot = () => {
	const mountedHost = document.querySelector(\`[\${ATTRIBUTE_NAME}]\`);
	
	if (mountedHost) {
		const mountedRoot = mountedHost.shadowRoot?.querySelector(\`[\${ATTRIBUTE_NAME}]\`);
		if (mountedRoot instanceof HTMLDivElement && mountedHost.shadowRoot) {
			return mountedRoot;
		}
	}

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

	const shadowRoot = host.attachShadow({ mode: "open" });

	// Inject Tailwind-like styles for the overlay
	const style = document.createElement("style");
	style.textContent = \`
		.pointer-events-none { pointer-events: none; }
		.w-full { width: 100%; }
		.h-full { height: 100%; }
		.relative { position: relative; }
		.absolute { position: absolute; }
		.fixed { position: fixed; }
		.overflow-hidden { overflow: hidden; }
		.box-border { box-sizing: border-box; }
	\`;
	shadowRoot.appendChild(style);

	const root = document.createElement("div");
	root.setAttribute(ATTRIBUTE_NAME, "true");
	root.style.width = "100%";
	root.style.height = "100%";
	root.style.position = "relative";
	root.style.overflow = "hidden";
	shadowRoot.appendChild(root);

	const doc = document.body ?? document.documentElement;
	doc.appendChild(host);

	return root;
};

export const unmountRoot = () => {
	const host = document.querySelector(\`[\${ATTRIBUTE_NAME}]\`);
	if (host) {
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
	if (mouseX < 0 || mouseY < 0) {
		return null;
	}

	return (
		<div>
			<div
				style={{
					height: '1px',
					backgroundColor: 'rgba(210, 57, 192, 1)',
					pointerEvents: 'none',
					position: 'absolute',
					left: 0,
					zIndex: 2147483645,
					top: \`\${mouseY}px\`,
					width: \`\${containerWidth}px\`,
				}}
			/>
			<div
				style={{
					width: '1px',
					backgroundColor: 'rgba(210, 57, 192, 1)',
					pointerEvents: 'none',
					position: 'absolute',
					top: 0,
					zIndex: 2147483645,
					left: \`\${mouseX}px\`,
					height: \`\${containerHeight}px\`,
				}}
			/>
		</div>
	);
};

interface ReactGrabRendererProps {
	selectionBounds?: OverlayBounds;
	crosshairVisible?: boolean;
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
	containerWidth = typeof window !== 'undefined' ? window.innerWidth : 0,
	containerHeight = typeof window !== 'undefined' ? window.innerHeight : 0,
}) => {
	return (
		<div style={{ pointerEvents: 'none', width: '100%', height: '100%', position: 'relative', overflow: 'hidden' }}>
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

interface SelectionBoxProps {
	variant: "selection" | "grabbed";
	bounds: OverlayBounds;
}

const lerp = (start: number, end: number, factor: number) => {
	return start + (end - start) * factor;
};

export const SelectionBox: React.FC<SelectionBoxProps> = (props) => {
	const [, forceRender] = useState(0);

	const hasBeenRenderedOnce = useRef(false);
	const animationFrameId = useRef<number | null>(null);
	const fadeTimerId = useRef<number | null>(null);
	const targetBounds = useRef(props.bounds);
	const isAnimating = useRef(false);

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

	const baseStyle: React.CSSProperties = {
		position: 'absolute',
		boxSizing: 'border-box',
		zIndex: 2147483645,
		pointerEvents: 'none',
		top: \`\${animatedValues.current.y}px\`,
		left: \`\${animatedValues.current.x}px\`,
		width: \`\${animatedValues.current.width}px\`,
		height: \`\${animatedValues.current.height}px\`,
		borderRadius: props.bounds.borderRadius,
		transform: props.bounds.transform,
		opacity: 1,
	};

	const variantStyle: React.CSSProperties = props.variant === "selection"
		? {
				border: '1px dashed rgba(110, 231, 183, 0.5)',
				backgroundColor: 'rgba(110, 231, 183, 0.08)',
			}
		: {
				border: '1px solid rgb(110, 231, 183)',
				backgroundColor: 'rgba(110, 231, 183, 0.08)',
				transition: 'opacity 300ms ease-out',
			};

	return <div style={{ ...baseStyle, ...variantStyle }} />;
};

export default ReactGrab;
`;




// Custom _app.tsx that includes ReactGrab
const APP_WITH_REACT_GRAB = `
import type { AppProps } from 'next/app';
import '@/styles/globals.css';
import { ReactGrab } from '@/components/ReactGrab';

function MyApp({ Component, pageProps }: AppProps) {
	return (
		<>
			<Component {...pageProps} />
			<ReactGrab />
		</>
	);
}

export default MyApp;
`;


// Plain _app.tsx without ReactGrab (for older document versions)
const APP_WITHOUT_REACT_GRAB = `
import type { AppProps } from 'next/app';
import '@/styles/globals.css';

function MyApp({ Component, pageProps }: AppProps) {
	return <Component {...pageProps} />;
}

export default MyApp;
`;






export async function POST(req: Request) {
	try {



		
		const { 
			objectBody,
			sandboxId: existingSandboxId,
			isCurrentVersion
		}: { 
			objectBody: { code: string },
			sandboxId?: string,
			isCurrentVersion?: boolean
		} = await req.json();




		const { code } = objectBody;



		let sandbox: Sandbox;


		let isReconnected = false;




		if (existingSandboxId) {
			try {
				sandbox = await Sandbox.connect(existingSandboxId);
				isReconnected = true;
				await sandbox.setTimeout(sandboxTimeoutMs);
			} catch (error) {
				sandbox = await Sandbox.create("nextjs-developer", {
					timeoutMs: sandboxTimeoutMs,
					secure: false,
					metadata: {
						template: "nextjs-developer",
						userID: '',
					},
				});
			}
		} else {
			sandbox = await Sandbox.create("nextjs-developer", {
				timeoutMs: sandboxTimeoutMs,
				secure: false,
				metadata: {
					template: "nextjs-developer",
					userID: '',
				},
			});
		}




		const { files, sandboxId } = sandbox;




		// ============================================
		// 1. Install required dependencies
		// ============================================
		if (isCurrentVersion !== false) {
			await sandbox.commands.run("npm install clsx tailwind-merge bippy", {
				timeoutMs: 60000,
			});
		}




		// ============================================
		// 2. Write the ReactGrab component (only for current version)
		// ============================================
		if (isCurrentVersion !== false) {
			await files.write("components/ReactGrab.tsx", REACT_GRAB_COMPONENT);
		}



		// ============================================
		// 3. Write custom _app.tsx (with or without ReactGrab)
		// ============================================
		if (isCurrentVersion !== false) {
			await files.write("pages/_app.tsx", APP_WITH_REACT_GRAB);
		} else {
			await files.write("pages/_app.tsx", APP_WITHOUT_REACT_GRAB);
		}




		// ============================================
		// 4. Write the user's code
		// ============================================
		if (code && Array.isArray(code)) {
			for (const i of code) {
				await files.write("pages/index.tsx", i.file_content);
			}
		} else {
			await files.write("pages/index.tsx", code);
		}





		const info = await sandbox.getInfo();




		return new Response(
			JSON.stringify({
				sandboxId: sandboxId,
				template: "nextjs-developer",
				url: `https://${sandbox.getHost(3000)}`,
				isReconnected,
				endAt: info.endAt,
			}),
			{
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			}
		);




	} catch (error) {
		return new Response(
			JSON.stringify({
				error: error instanceof Error ? error.message : 'Unknown error',
				details: String(error),
			}),
			{
				status: 500,
				headers: { 'Content-Type': 'application/json' },
			}
		);
	}




}







