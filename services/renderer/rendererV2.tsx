'use client'

import { useEffect, useState, useRef, useCallback } from 'react'
import useSWR, { mutate as mutateGlobal } from 'swr'
import { siteHistoryKey } from '@/hooks/use-site-history'
import { fetcher } from '@/lib/utils'
import {  clearIframeBounds } from '@/services/renderer/iframe-bounds-store'
import { beatAction, isPreviewIdle, returnAction, tabReturnAction } from '@/services/renderer/preview-idle'
import { startNoteMessage } from '@/services/renderer/start-note'
import { toast } from '@/components/toast'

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


// Dev environment: one sandbox per repo (on Modal; on Vercel Sandbox until 2026-11-26), kept
// alive by heartbeats while the tab is visible AND someone is working in it
// (services/renderer/preview-idle.ts). It stops after ~15 min without one,
// so a tab hidden or left alone longer than this re-opens on return.
const HEARTBEAT_INTERVAL_MS = 4 * 60 * 1000;
const DEV_ENV_IDLE_REOPEN_MS = 14 * 60 * 1000;
// Returning to the tab sends a beat only if the last one is older than this.
const HEARTBEAT_MIN_GAP_MS = 60 * 1000;


// Errors reported by the preview are sent to the server in batches.
const PREVIEW_ERROR_FLUSH_MS = 2000;

// A page that loads in the preview without the bridge announcing itself
// within this long may be the host's "sandbox stopped" page: ask the server.
const BRIDGE_READY_WAIT_MS = 4000;

type PreviewError = { kind: string; message: string; path: string };


// The preview's address for a page of the site. Only a path on the site
// itself: anything else (another host, "//host", a scheme) is ignored and
// the home page is shown.
function previewSrc(url: string, path: string | undefined) {
	if (!path || !path.startsWith('/') || path.startsWith('//')) {
		return url;
	}
	try {
		const target = new URL(path, url);
		return target.origin === new URL(url).origin ? target.toString() : url;
	} catch {
		return url;
	}
}


// The dev environment ignores branches: the working copy is the preview.
function cacheKeyFor(repo: string) {
	return repo;
}






export function RendererV2(
	{
		repoName,
		branch = 'main',
		highlightActive,
		reactGrabActive,
		seoMode,
		sectionsMode,
		onReactGrabStateChange,
		status,
		refreshToken,
		path,
		pathToken,
	}: {
		repoName: string | undefined;
		branch?: string;
		reactGrabActive?: boolean;
		// Show the SEO card beside the mouse while the picker is on.
		seoMode?: boolean;
		// Sections mode: whole page sections are outlined in the preview and
		// a click selects one (see "Sections mode" in bridge-script.ts).
		sectionsMode?: boolean;
		highlightActive?: boolean;
		onReactGrabStateChange?: (active: boolean) => void;
		status?: 'loading' | 'done' | undefined;
		refreshToken?: number;
		// The page of the site to show ("/services/"), from the editor's
		// pages dialog. Left out: the home page. pathToken changes each time
		// a page is asked for, so asking for the one already asked for (after
		// wandering off inside the preview) loads it again.
		path?: string;
		pathToken?: number;
	}
) {


	//console.log("---------- Repo Name: ", repoName);
	//console.log("---------- Branch: ", branch);
	//console.log("---------- Highlight Active: ", highlightActive);
	//console.log("---------- React Grab Active: ", reactGrabActive);
	//console.log("---------- On React Grab State Change: ", onReactGrabStateChange);
	//console.log("---------- Status: ", status);
	//console.log("---------- Refresh Token: ", refreshToken);


	useEffect(() => {
		console.log("----- Branch: ", branch);
	}, [branch]);

	useEffect(() => {
		console.log("----- Status: ", status);
	}, [status]);




	const [url, setUrl] = useState<string>();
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


	// Bumped to remount the iframe when the URL itself doesn't change (the dev
	// environment keeps the same preview URL across restarts).
	const [iframeKey, setIframeKey] = useState(0);
	const lastHeartbeatAtRef = useRef(Date.now());
	// The last time someone did anything in the editor or in the preview.
	const lastActivityAtRef = useRef(Date.now());
	// A change is being made right now: never idle, however long it takes.
	const busyRef = useRef(status === 'loading');
	busyRef.current = status === 'loading';
	// The server has been told this editor went idle (in this idle stretch).
	const toldIdleRef = useRef(false);
	// ...and has answered that the sandbox is stopped: nothing more to say
	// until someone is back (beatAction).
	const restedRef = useRef(false);
	// This editor's own id, sent with every open, heartbeat and idle notice.
	// The server keeps each editor's heartbeats apart, so that when this one
	// goes idle its own last heartbeat is not taken for another editor still
	// working on the site (services/dev-environment/rest.ts).
	const editorIdRef = useRef('');
	if (!editorIdRef.current) {
		editorIdRef.current = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
			? crypto.randomUUID()
			: `editor-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
	}
	// When the tab went off screen (0 while it is on screen).
	const hiddenAtRef = useRef(0);
	// Waiting for the bridge after a page load in the preview (see handleIframeLoad).
	const bridgeWaitRef = useRef<NodeJS.Timeout | null>(null);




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


	// Forward SEO mode to iframe (the card that follows the mouse)
	const seoModeRef = useRef(seoMode);
	useEffect(() => {
		seoModeRef.current = seoMode;
		const iframe = iframeRef.current;
		if (!iframe?.contentWindow) return;
		iframe.contentWindow.postMessage(
			{ type: 'HARNESS_SEO_MODE', value: !!seoMode },
			'*'
		);
	}, [seoMode]);


	// Forward Sections mode to iframe (whole sections outlined; a click
	// selects one). Like SEO mode, it is sent again when a page loads.
	const sectionsModeRef = useRef(sectionsMode);
	useEffect(() => {
		sectionsModeRef.current = sectionsMode;
		const iframe = iframeRef.current;
		if (!iframe?.contentWindow) return;
		iframe.contentWindow.postMessage(
			{ type: 'HARNESS_SECTIONS_MODE', value: !!sectionsMode },
			'*'
		);
	}, [sectionsMode]);


	// Forward highlight state to iframe
	useEffect(() => {
		const iframe = iframeRef.current;
		if (!iframe?.contentWindow) return;
		iframe.contentWindow.postMessage(
			{ type: 'REACTGRAB_HIGHLIGHT', value: highlightActive },
			'*'
		);
	}, [highlightActive]);


	// Next's dev tools (corner indicator, error overlay) are shown to admins
	// only. The bridge hides them by default and announces itself on every
	// page load; answer with whether this viewer may see them.
	const { data: viewer } = useSWR<{ admin?: boolean }>('/api/credits', fetcher);
	const showDevtools = viewer?.admin === true;

	// The picker toggle as it is right now, for the READY handler below.
	const reactGrabActiveRef = useRef(reactGrabActive);
	useEffect(() => {
		reactGrabActiveRef.current = reactGrabActive;
	}, [reactGrabActive]);

	useEffect(() => {
		const send = () => {
			iframeRef.current?.contentWindow?.postMessage(
				{ type: 'HARNESS_DEVTOOLS', value: showDevtools },
				'*'
			);
			// Sections mode, which a page load inside the preview resets.
			if (sectionsModeRef.current) {
				iframeRef.current?.contentWindow?.postMessage(
					{ type: 'HARNESS_SECTIONS_MODE', value: true },
					'*'
				);
			}
			// The toggle too: one sent before the preview had loaded never
			// reached it, so Select clicked early did nothing.
			if (reactGrabActiveRef.current) {
				iframeRef.current?.contentWindow?.postMessage(
					{ type: 'REACTGRAB_TOGGLE', value: true },
					'*'
				);
				// And SEO mode, which a page load inside the preview resets.
				if (seoModeRef.current) {
					iframeRef.current?.contentWindow?.postMessage(
						{ type: 'HARNESS_SEO_MODE', value: true },
						'*'
					);
				}
			}
		};
		const handler = (event: MessageEvent) => {
			if (event.source !== iframeRef.current?.contentWindow) return;
			if (event.data?.type === 'HARNESS_BRIDGE_READY') {
				// The site itself answered: this page load is not a dead sandbox.
				if (bridgeWaitRef.current) {
					clearTimeout(bridgeWaitRef.current);
					bridgeWaitRef.current = null;
				}
				send();
			}
		};
		send();
		window.addEventListener('message', handler);
		return () => window.removeEventListener('message', handler);
	}, [showDevtools, url]);


	// Errors raised inside the preview: collect and send to the server, where
	// they are logged (nothing is shown to the user).
	useEffect(() => {
		if (!repoName) return;

		let pending: PreviewError[] = [];
		let timer: NodeJS.Timeout | null = null;

		const flush = () => {
			timer = null;
			if (pending.length === 0) return;
			const errors = pending;
			pending = [];
			fetch('/api/devenv/errors', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ repoName, errors }),
				keepalive: true,
			}).catch(() => {});
		};

		const handler = (event: MessageEvent) => {
			if (event.source !== iframeRef.current?.contentWindow) return;
			if (event.data?.type !== 'PREVIEW_ERROR' || !event.data.value) return;
			//console.log("---------- Preview Error: ", event.data.value);
			pending.push(event.data.value as PreviewError);
			if (!timer) {
				timer = setTimeout(flush, PREVIEW_ERROR_FLUSH_MS);
			}
		};

		window.addEventListener('message', handler);
		return () => {
			window.removeEventListener('message', handler);
			if (timer) clearTimeout(timer);
			flush();
		};
	}, [repoName]);


	// A direct edit asked for from the card in the preview (an image's alt
	// text, or the words an element shows): pass it to the server and send
	// the answer back to the card.
	// Only from our own preview frame, and only these two kinds of edit; the
	// server decides again what may be changed (app/api/devenv/edit).
	useEffect(() => {
		if (!repoName) return;

		const handler = async (event: MessageEvent) => {
			if (event.source !== iframeRef.current?.contentWindow) return;
			if (event.data?.type !== 'HARNESS_EDIT_REQUEST') return;

			const request = event.data.value ?? {};
			const reply = (value: Record<string, unknown>) => {
				iframeRef.current?.contentWindow?.postMessage(
					{ type: 'HARNESS_EDIT_RESULT', value: { id: request.id, ...value } },
					'*'
				);
			};

			if ((request.kind !== 'alt' && request.kind !== 'text') || typeof request.next !== 'string') {
				reply({ ok: false, error: 'That edit is not supported.' });
				return;
			}

			try {
				const response = await fetch('/api/devenv/edit', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						repoName,
						kind: request.kind,
						current: typeof request.current === 'string' ? request.current : null,
						next: request.next,
						sourceLocation: event.data.sourceLocation ?? null,
					}),
				});
				const result = await response.json().catch(() => ({}));
				if (!response.ok) {
					reply({ ok: false, error: result.error || 'Could not save that.' });
					return;
				}
				reply(result);
				if (result.ok) {
					// A saved edit is a new step to undo.
					mutateGlobal(siteHistoryKey(repoName));
				}
			} catch {
				reply({ ok: false, error: 'Could not save that.' });
			}
		};

		window.addEventListener('message', handler);
		return () => window.removeEventListener('message', handler);
	}, [repoName]);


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




	const forceRefresh = useCallback(async () => {
		if (!repoName) return;

		setIsSandboxDead(false);
		if (expiryTimerRef.current) {
			clearTimeout(expiryTimerRef.current);
		}
		// Cancel any pending debounced fetch so it can't race this refresh.
		if (debounceTimerRef.current) {
			clearTimeout(debounceTimerRef.current);
		}

		// Use || (not ??) so an empty-string branch still falls back to 'main'.
		const branchToUse = branch || 'main';
		const cacheKey = cacheKeyFor(repoName);

		urlCache.delete(cacheKey);
		currentSandboxId.current = null;
		// Claim this branch as the rendered one so the branch/status effect
		// below short-circuits instead of scheduling a competing fetch.
		lastRenderedContent.current = cacheKey;
		setIframeKey((k) => k + 1);

		fetchSandboxUrl(repoName, branchToUse, true, true);
		// fetchSandboxUrl is a stable useCallback([]) and is declared later in
		// the component, so it is intentionally omitted from the deps below to
		// avoid a temporal-dead-zone reference during render.
	}, [repoName, branch]);


	const initialTokenRef = useRef(refreshToken);

	useEffect(() => {
		if (refreshToken !== undefined && refreshToken !== initialTokenRef.current) {
			forceRefresh();
		}
	}, [refreshToken, forceRefresh]);


	// When a run finishes (status -> 'done'), discard the current sandbox and
	// spin up a fresh one on the active branch. Reconnecting can't switch
	// branches -- the API skips the git clone whenever a sandboxId is supplied
	// -- so a fresh sandbox is required here, not merely preferable. Declared
	// above the branch/status effect so it runs first and can claim the target
	// branch (see forceRefresh) before that effect evaluates its guard.
	const prevStatusRef = useRef(status);

	useEffect(() => {
		const prev = prevStatusRef.current;
		prevStatusRef.current = status;
		// Only act on the transition *into* the finished state. The dev
		// environment edits the files the preview is serving, so hot reload
		// already shows the change -- no new sandbox needed.
	}, [status, repoName, forceRefresh]);




	const fetchSandboxUrl = useCallback(async (repo: string, branchName: string, forceNew = false, currentVersion = true) => {
		const cacheKey = cacheKeyFor(repo);
		const cachedEntry = urlCache.get(cacheKey);
		const now = Date.now();

		if (cachedEntry && !forceNew) {
			const isExpired = (now - cachedEntry.timestamp) > CACHE_TTL_MS;
			
			if (!isExpired) {
				setUrl(cachedEntry.url);
				currentSandboxId.current = cachedEntry.sandboxId;
				lastRenderedContent.current = cacheKey;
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


			const response = await fetch('/api/devenv', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ repoName: repo, editor: editorIdRef.current }),
				signal: abortControllerRef.current.signal,
			});

			const result = await response.json().catch(() => ({}));

			if (!response.ok) {
				throw new Error(result.error || `API error: ${response.status}`);
			}

			//console.log("---------- Dev Env: ", result);

			urlCache.set(cacheKey, {
				url: result.previewUrl,
				sandboxId: result.sandboxName,
				timestamp: Date.now(),
			});

			currentSandboxId.current = result.sandboxName;
			lastHeartbeatAtRef.current = Date.now();
			setUrl(result.previewUrl);
			lastRenderedContent.current = cacheKey;

			// The environment is running now, so the undo / redo timeline
			// can be read (it is empty while the sandbox is stopped).
			mutateGlobal(siteHistoryKey(repo));

			// The site did not come back as it was left (its saved files
			// were not there): say so, once.
			const startMessage = startNoteMessage(result.startNote);
			if (startMessage) {
				console.warn('Dev environment start:', result.startNote);
				toast({ type: 'error', description: startMessage });
			}

			return;


		} catch (err) {
			if ((err as Error).name !== 'AbortError') {
				console.error('Sandbox API error:', err);
				setError((err as Error).message);
				
				if (cachedEntry) {
					urlCache.delete(cacheKey);
					currentSandboxId.current = null;
				}
			}
		} finally {
			setIsLoading(false);
		}
	}, []);




	useEffect(() => {
		if (status === 'loading') {
			return;
		}

		if (!repoName) {
			return;
		}

		const branchToUse = branch || 'main';
		const cacheKey = cacheKeyFor(repoName);

		if (cacheKey === lastRenderedContent.current) {
			return;
		}

		if (debounceTimerRef.current) {
			clearTimeout(debounceTimerRef.current);
		}

		debounceTimerRef.current = setTimeout(() => {
			fetchSandboxUrl(repoName, branchToUse, false, true);
		}, 300);

		return () => {
			if (debounceTimerRef.current) {
				clearTimeout(debounceTimerRef.current);
			}
		};
	}, [repoName, branch, status, fetchSandboxUrl]);




	useEffect(() => {
		return () => {
			if (abortControllerRef.current) {
				abortControllerRef.current.abort();
			}
		};
	}, []);




	// One heartbeat. The answer also says whether the sandbox is still
	// running: when it is not (it reached its time limit, or was stopped from
	// somewhere else), the preview frame would show the host's own "stopped"
	// page, so the "Restart sandbox" screen takes its place. The beat never
	// wakes a stopped sandbox; only the button (forceRefresh) does.
	// (The old renderer set isSandboxDead from a timer at the sandbox's known
	// end time. The dev environment has no fixed end time, and nothing set it
	// after the move to this renderer, so the screen never appeared.)
	//
	// reopenIfStopped: the beat that follows an idle stretch. The sandbox was
	// left to stop on purpose, so finding it stopped is expected: open it
	// again instead of showing the "Restart sandbox" screen.
	const beat = useCallback((reopenIfStopped?: unknown) => {
		if (!repoName) return;
		// Nobody is working: no heartbeat, and the server is told, so it can
		// stop a sandbox that would not stop by itself (see beatAction). It is
		// told again at every tick until it answers that the sandbox is
		// stopped: it leaves it running under another editor or a change in
		// progress, and nothing else would ask again.
		// The first activity afterwards brings it back (noteActivity below).
		const action = beatAction({
			visible: document.visibilityState === 'visible',
			idle: isPreviewIdle({ now: Date.now(), lastActivityAt: lastActivityAtRef.current, busy: busyRef.current }),
			rested: restedRef.current,
		});
		if (action === 'none') return;
		if (action === 'tell-idle') {
			//console.log("---------- Dev Env Heartbeat: idle since ", lastActivityAtRef.current);
			toldIdleRef.current = true;
			fetch('/api/devenv', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ repoName, idle: true, editor: editorIdRef.current }),
			})
				// Read to the end. The answer only says whether to ask again at
				// the next tick; whether the sandbox is still running is asked
				// when someone comes back.
				.then(async (r) => {
					const result = await r.json().catch(() => ({}));
					// Only an idle stretch that is still going: someone may have
					// come back while this was on its way.
					if (r.ok && result.running === false && toldIdleRef.current) {
						restedRef.current = true;
					}
				})
				.catch(() => {});
			return;
		}
		fetch('/api/devenv', {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ repoName, editor: editorIdRef.current }),
		})
			.then(async (r) => {
				if (!r.ok) return;
				lastHeartbeatAtRef.current = Date.now();
				const result = await r.json().catch(() => ({}));
				//console.log("---------- Dev Env Heartbeat: ", result);
				if (result.running === false) {
					// Only `true` counts: a timer or an event may hand beat its own argument.
					if (reopenIfStopped === true) {
						forceRefresh();
					} else {
						setIsSandboxDead(true);
					}
				}
			})
			.catch(() => {});
	}, [repoName, forceRefresh]);


	// Every page load in the preview: the bridge should announce itself
	// (HARNESS_BRIDGE_READY, handled above) soon after. If it does not, check
	// on the sandbox now instead of waiting for the next timed heartbeat.
	const handleIframeLoad = useCallback(() => {
		if (bridgeWaitRef.current) {
			clearTimeout(bridgeWaitRef.current);
		}
		bridgeWaitRef.current = setTimeout(() => {
			bridgeWaitRef.current = null;
			beat();
		}, BRIDGE_READY_WAIT_MS);
	}, [beat]);

	useEffect(() => {
		return () => {
			if (bridgeWaitRef.current) {
				clearTimeout(bridgeWaitRef.current);
			}
		};
	}, []);




	// Dev environment heartbeat: keep the sandbox running while the chat is
	// visible. When the tab comes back after the sandbox has had time to stop,
	// re-open it (resume ~1s + process restart) instead of showing a dead iframe.
	useEffect(() => {
		if (!repoName || !url) return;

		const onVisibility = () => {
			if (document.visibilityState !== 'visible') {
				hiddenAtRef.current = Date.now();
				return;
			}
			const awayMs = hiddenAtRef.current ? Date.now() - hiddenAtRef.current : 0;
			hiddenAtRef.current = 0;
			// Coming back to the tab is activity: the beats below must not be
			// skipped as idle.
			lastActivityAtRef.current = Date.now();
			// If the server was told this editor had gone idle, or the tab was
			// away long enough for the sandbox to end itself (nobody was looking:
			// PREVIEW_UNSEEN_LIMIT_MS), it was stopped on purpose: open it again,
			// not the dead screen.
			const wasResting = toldIdleRef.current;
			toldIdleRef.current = false;
			restedRef.current = false;
			const action = tabReturnAction({
				awayMs,
				wasResting,
				sinceHeartbeatMs: Date.now() - lastHeartbeatAtRef.current,
				reopenAfterMs: DEV_ENV_IDLE_REOPEN_MS,
				// Throttled: flicking between tabs shouldn't send a beat each time.
				minGapMs: HEARTBEAT_MIN_GAP_MS,
			});
			if (action === 'reopen') {
				forceRefresh();
			} else if (action === 'beat-and-reopen') {
				beat(true);
			} else if (action === 'beat') {
				beat();
			}
		};

		const interval = setInterval(() => beat(), HEARTBEAT_INTERVAL_MS);
		document.addEventListener('visibilitychange', onVisibility);

		return () => {
			clearInterval(interval);
			document.removeEventListener('visibilitychange', onVisibility);
		};
	}, [repoName, url, forceRefresh, beat]);




	// Activity: anything the user does in the editor, and the preview's own
	// report of the same (HARNESS_ACTIVITY: the preview is another origin, so
	// its events never reach this window). Each one only moves a timestamp.
	// The first after an idle stretch also brings the sandbox back: a
	// heartbeat when it still has time left, a re-open when it has stopped.
	useEffect(() => {
		if (!repoName || !url) return;

		const noteActivity = () => {
			const now = Date.now();
			const action = returnAction({
				now,
				lastActivityAt: lastActivityAtRef.current,
				lastHeartbeatAt: lastHeartbeatAtRef.current,
				reopenAfterMs: DEV_ENV_IDLE_REOPEN_MS,
			});
			lastActivityAtRef.current = now;
			toldIdleRef.current = false;
			restedRef.current = false;
			if (action === 'none' || document.visibilityState !== 'visible') return;
			//console.log("---------- Dev Env back from idle: ", action);
			if (action === 'reopen') {
				forceRefresh();
			} else {
				beat(true);
			}
		};

		const onMessage = (event: MessageEvent) => {
			if (event.source !== iframeRef.current?.contentWindow) return;
			if (event.data?.type === 'HARNESS_ACTIVITY') {
				noteActivity();
			}
		};

		const events = ['pointerdown', 'keydown', 'wheel', 'mousemove', 'touchstart'] as const;
		for (const name of events) {
			window.addEventListener(name, noteActivity, { passive: true, capture: true });
		}
		window.addEventListener('message', onMessage);

		return () => {
			for (const name of events) {
				window.removeEventListener(name, noteActivity, { capture: true });
			}
			window.removeEventListener('message', onMessage);
		};
	}, [repoName, url, forceRefresh, beat]);




	const handleIframeError = useCallback(() => {
		console.log('Iframe load error - sandbox may have died');
		if (repoName) {
			forceRefresh();
		}
	}, [repoName, forceRefresh]);






	return (
		<main className="flex min-h-full max-h-full">
			<div className="w-full">

				{isLoading && !url && (
					<div className="flex flex-col items-center justify-center gap-3 h-full animate-in fade-in duration-200">
						<div className="h-8 w-8 animate-spin rounded-full border-2 border-muted-foreground/20 border-t-foreground" />
						<p className="text-xs text-muted-foreground">
							Your entire website is loading for quick access. One moment, please. The first time can take a minute or two.
						</p>
					</div>
				)}

				{error && (
					<div className="flex flex-col items-center justify-center h-full gap-3 p-8 animate-in fade-in duration-200">
						<p className="text-sm text-destructive">{error}</p>
						<button
							type="button"
							onClick={() => repoName && forceRefresh()}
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
						className="h-full flex flex-col items-start justify-start absolute md:relative z-10 top-0 left-0 md:border-l md:border-y w-full overflow-auto"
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
									key={`${iframeKey}-${pathToken ?? 0}`}
									ref={iframeRef}
									className="h-full w-full"
									sandbox="allow-forms allow-scripts allow-same-origin"
									loading="lazy"
									src={previewSrc(url, path)}
									onMouseEnter={() => iframeRef.current?.focus()}
									onError={handleIframeError}
									onLoad={handleIframeLoad}
								/>
							)}

						</div>
					</div>
				)}

			</div>
		</main>
	);
}