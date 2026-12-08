'use client'

import { useEffect, useState, useRef, useCallback } from 'react'
import { RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {  clearIframeBounds } from '@/services/renderer/iframe-bounds-store'

// Simple hash function for cache keys
function hashContent(str: string): string {
	let hash = 0;
	for (let i = 0; i < str.length; i++) {
		const char = str.charCodeAt(i);
		hash = ((hash << 5) - hash) + char;
		hash = hash & hash;
	}
	return hash.toString(36);
}

// Cache entry stores both URL and sandbox ID
interface CacheEntry {
	url: string;
	sandboxId: string;
	timestamp: number;
}




// In-memory cache (persists across re-renders but not page refreshes)
const urlCache = new Map<string, CacheEntry>();

// Cache TTL - consider entries stale after 8 minutes (sandboxes timeout at 10 min)
const CACHE_TTL_MS = 8 * 60 * 1000;






export function Renderer(
	{
		document,
		isCurrentVersion,
		reactGrabActive,
		highlightActive,
		onReactGrabStateChange,
		status,
		refreshToken
	}: {
		document: string | null | undefined;
		isCurrentVersion?: boolean;
		reactGrabActive?: boolean;
		highlightActive?: boolean;
		onReactGrabStateChange?: (active: boolean) => void;
		status?: 'streaming' | 'idle';
		refreshToken?: number;
	}
) {




	const [url, setUrl] = useState<string>();
	const [iframeKey, setIframeKey] = useState(0);
	const [isLoading, setIsLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	



	// Refs for tracking
	const lastRenderedContent = useRef<string | null>(null);
	const abortControllerRef = useRef<AbortController | null>(null);
	const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
	const currentSandboxId = useRef<string | null>(null);
	



	// Ref for the iframe container to track bounds
	const containerRef = useRef<HTMLDivElement>(null);




	const [isSandboxDead, setIsSandboxDead] = useState(false);
	const expiryTimerRef = useRef<NodeJS.Timeout | null>(null);
	const iframeRef = useRef<HTMLIFrameElement>(null);




	// Track and emit iframe bounds for ReactGrab
	useEffect(() => {
		const container = containerRef.current;
		if (!container || !url) {
			clearIframeBounds();
			return;
		}

		const updateBounds = () => {
			const rect = container.getBoundingClientRect();

		};

		// Initial bounds
		updateBounds();

		// Update on resize
		const resizeObserver = new ResizeObserver(updateBounds);
		resizeObserver.observe(container);

		// Update on scroll (in case container moves)
		window.addEventListener('scroll', updateBounds, { passive: true });
		
		// Update on window resize
		window.addEventListener('resize', updateBounds, { passive: true });

		return () => {
			resizeObserver.disconnect();
			window.removeEventListener('scroll', updateBounds);
			window.removeEventListener('resize', updateBounds);
			clearIframeBounds();
		};
	}, [url]);




	// Forward ReactGrab toggle to iframe
	useEffect(() => {
		const iframe = iframeRef.current;
		if (!iframe?.contentWindow) return;
		iframe.contentWindow.postMessage(
			{ type: 'REACTGRAB_TOGGLE', value: reactGrabActive },
			'*'
		);
	}, [reactGrabActive]);


	// Forward highlight state to iframe
	useEffect(() => {
		const iframe = iframeRef.current;
		if (!iframe?.contentWindow) return;
		iframe.contentWindow.postMessage(
			{ type: 'REACTGRAB_HIGHLIGHT', value: highlightActive },
			'*'
		);
	}, [highlightActive]);


	// Listen for ReactGrab state changes from iframe
	useEffect(() => {
		const handler = (event: MessageEvent) => {
			if (event.data?.type === 'REACTGRAB_STATE') {
				onReactGrabStateChange?.(event.data.value);
			}
		};
		window.addEventListener('message', handler);
		return () => window.removeEventListener('message', handler);
	}, [onReactGrabStateChange]);




	function refreshIframe() {
		setUrl((prev) => {
			if (!prev) return prev;
			const u = new URL(prev);
			u.searchParams.set('_t', Date.now().toString());
			return u.toString();
		});
	}




	const forceRefresh = useCallback(async () => {
		if (!document) return;
		
		setIsSandboxDead(false);
		if (expiryTimerRef.current) {
			clearTimeout(expiryTimerRef.current);
		}
		
		const contentHash = hashContent(document);
		urlCache.delete(contentHash);
		currentSandboxId.current = null;
		lastRenderedContent.current = null;
		
		fetchSandboxUrl(document, true, isCurrentVersion ?? true);
	}, [document, isCurrentVersion]);


	const initialTokenRef = useRef(refreshToken);

	useEffect(() => {
		if (refreshToken !== undefined && refreshToken !== initialTokenRef.current) {
			forceRefresh();
		}
	}, [refreshToken, forceRefresh]);




	const fetchSandboxUrl = useCallback(async (content: string, forceNew = false, currentVersion = true) => {
		const contentHash = hashContent(content);
		const cachedEntry = urlCache.get(contentHash);
		const now = Date.now();

		if (cachedEntry && !forceNew) {
			const isExpired = (now - cachedEntry.timestamp) > CACHE_TTL_MS;
			
			if (!isExpired) {
				setUrl(cachedEntry.url);
				currentSandboxId.current = cachedEntry.sandboxId;
				lastRenderedContent.current = content;
				return;
			}
		}

		if (abortControllerRef.current) {
			abortControllerRef.current.abort();
		}

		abortControllerRef.current = new AbortController();
		setIsLoading(true);
		setError(null);

		try {
			const response = await fetch('/api/sandboxv2', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ 
					objectBody: { code: content },
					sandboxId: cachedEntry?.sandboxId || currentSandboxId.current,
					isCurrentVersion: currentVersion
				}),
				signal: abortControllerRef.current.signal,
			});

			if (!response.ok) {
				throw new Error(`API error: ${response.status}`);
			}

			const result = await response.json();
			const { url: newUrl, sandboxId, isReconnected, endAt } = result;

			// Invalidate stale cache entries that point to this same sandbox
			// since writing new code to the sandbox makes those entries incorrect
			for (const [key, entry] of urlCache.entries()) {
				if (entry.sandboxId === sandboxId && key !== contentHash) {
					urlCache.delete(key);
				}
			}

			urlCache.set(contentHash, {
				url: newUrl,
				sandboxId,
				timestamp: Date.now(),
			});

			currentSandboxId.current = sandboxId;
			setUrl(newUrl);
			lastRenderedContent.current = content;

			// Set a timer for exactly when the sandbox expires
			if (expiryTimerRef.current) {
				clearTimeout(expiryTimerRef.current);
			}
			const msUntilExpiry = new Date(endAt).getTime() - Date.now();
			if (msUntilExpiry > 0) {
				expiryTimerRef.current = setTimeout(() => {
					setIsSandboxDead(true);
				}, msUntilExpiry);
			}
		} catch (err) {
			if ((err as Error).name !== 'AbortError') {
				console.error('Sandbox API error:', err);
				setError((err as Error).message);
				
				if (cachedEntry) {
					urlCache.delete(contentHash);
					currentSandboxId.current = null;
				}
			}
		} finally {
			setIsLoading(false);
		}
	}, []);




	useEffect(() => {
		if (status === 'streaming') {
			return;
		}

		if (!document || document === lastRenderedContent.current) {
			return;
		}

		if (debounceTimerRef.current) {
			clearTimeout(debounceTimerRef.current);
		}

		debounceTimerRef.current = setTimeout(() => {
			fetchSandboxUrl(document, false, isCurrentVersion ?? true);
		}, 500);

		return () => {
			if (debounceTimerRef.current) {
				clearTimeout(debounceTimerRef.current);
			}
		};
	}, [document, status, isCurrentVersion, fetchSandboxUrl]);




	useEffect(() => {
		return () => {
			if (abortControllerRef.current) {
				abortControllerRef.current.abort();
			}
		};
	}, []);




	const handleIframeError = useCallback(() => {
		console.log('Iframe load error - sandbox may have died');
		if (document) {
			forceRefresh();
		}
	}, [document, forceRefresh]);






	return (
		<main className="flex min-h-full max-h-full">
			<div className="w-full">

				{isLoading && !url && (
					<div className="flex items-center justify-center h-full animate-in fade-in duration-200">
						<div className="h-8 w-8 animate-spin rounded-full border-2 border-muted-foreground/20 border-t-foreground" />
					</div>
				)}

				{error && (
					<div className="flex flex-col items-center justify-center h-full gap-3 p-8 animate-in fade-in duration-200">
						<p className="text-sm text-destructive">{error}</p>
						<button
							type="button"
							onClick={() => document && forceRefresh()}
							className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground transition-[transform,background-color,color,opacity] duration-150 active:scale-[0.97] hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							style={{ transitionTimingFunction: "cubic-bezier(0.23,1,0.32,1)" }}
						>
							Retry
						</button>
					</div>
				)}

				{url && (
					<div
						ref={containerRef}
						className="h-full flex flex-col items-start justify-start absolute md:relative z-10 top-0 left-0 shadow-2xl md:border-l md:border-y w-full overflow-auto"
					>
						<div className="flex flex-col w-full h-full">

							{isLoading ? (
								<div className="flex items-center justify-center h-full animate-in fade-in duration-200">
									<div className="h-8 w-8 animate-spin rounded-full border-2 border-muted-foreground/20 border-t-foreground" />
								</div>
							) : isSandboxDead ? (
								<div className="flex flex-col items-center justify-center h-full gap-3 p-8 text-center animate-in fade-in duration-200">
									<p className="text-sm text-muted-foreground">
										Sandbox expired due to inactivity.
									</p>
									<button
										type="button"
										onClick={forceRefresh}
										className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground transition-[transform,background-color,color,opacity] duration-150 active:scale-[0.97] hover:bg-muted dark:hover:bg-zinc-700 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
										style={{ transitionTimingFunction: "cubic-bezier(0.23,1,0.32,1)" }}
									>
										Restart sandbox
									</button>
								</div>
							) : (
								<iframe
									ref={iframeRef}
									key={iframeKey}
									className="h-full w-full"
									sandbox="allow-forms allow-scripts allow-same-origin"
									loading="lazy"
									src={url}
									onMouseEnter={() => iframeRef.current?.focus()}
									onError={handleIframeError}
								/>
							)}

						</div>
					</div>
				)}

			</div>
		</main>
	);
}







