// components/YouTubeEmbed.tsx
"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

type Props = {
	videoId: string;
	title?: string;
	/**
	 * Aspect ratio of the recording itself. Must match the video, since the
	 * player is cropped to exactly this shape. Full-screen recordings on most
	 * MacBooks are 16 / 10; recordings of an external 1080p/4K display are 16 / 9.
	 */
	aspectRatio?: string;
	className?: string;
};

type Status = "idle" | "playing" | "paused" | "ended";

// Minimal slice of the YouTube IFrame Player API, so no @types package is needed.
type YTPlayer = {
	playVideo(): void;
	pauseVideo(): void;
	seekTo(seconds: number, allowSeekAhead: boolean): void;
	mute(): void;
	getCurrentTime(): number;
	getDuration(): number;
	getIframe(): HTMLIFrameElement;
	destroy(): void;
};

type YTPlayerEvent = { target: YTPlayer; data: number };

declare global {
	interface Window {
		YT?: { Player: new (el: HTMLElement, options: unknown) => YTPlayer };
		onYouTubeIframeAPIReady?: () => void;
	}
}

const YT_ENDED = 0;
const YT_PLAYING = 1;
const YT_PAUSED = 2;

// Stop this many seconds before the real end so YouTube's end screen
// (related videos grid) never appears; the last frame stays on screen instead.
const END_GUARD_SECONDS = 0.35;
// getDuration() often reports a whole-second estimate instead (12 for an 11.16s
// video), which can sit past the real end. Until the exact value has been seen,
// stop a full second short of the estimate so the guard can't be overshot.
const ROUNDED_END_GUARD_SECONDS = 1;

// Load the IFrame API once, no matter how many embeds are on the page.
let apiPromise: Promise<void> | null = null;
function loadYouTubeApi() {
	if (apiPromise) return apiPromise;
	apiPromise = new Promise<void>((resolve) => {
		if (window.YT?.Player) return resolve();
		const previous = window.onYouTubeIframeAPIReady;
		window.onYouTubeIframeAPIReady = () => {
			previous?.();
			resolve();
		};
		const script = document.createElement("script");
		script.src = "https://www.youtube.com/iframe_api";
		script.async = true;
		document.head.appendChild(script);
	});
	return apiPromise;
}

const EASE_OUT = "ease-[cubic-bezier(0.23,1,0.32,1)]";

export function YouTubeEmbed({ videoId, title = "Video", aspectRatio = "16 / 9", className = "" }: Props) {
	const containerRef = useRef<HTMLDivElement>(null);
	const hostRef = useRef<HTMLDivElement>(null);
	const playerRef = useRef<YTPlayer | null>(null);

	const [ready, setReady] = useState(false);
	const [status, setStatus] = useState<Status>("idle");
	const [hasStarted, setHasStarted] = useState(false);
	const [hitRealEnd, setHitRealEnd] = useState(false);

	// Refs mirror state for use inside observers/listeners without re-subscribing.
	const statusRef = useRef<Status>("idle");
	const hasStartedRef = useRef(false);
	const inViewRef = useRef(false);
	const userPausedRef = useRef(false);
	const finishingRef = useRef(false);
	const exactDurationRef = useRef(0);

	const updateStatus = useCallback((next: Status) => {
		statusRef.current = next;
		setStatus(next);
	}, []);

	// Create the player. YouTube replaces the element it's given, so hand it a
	// div we create ourselves rather than one React owns.
	useEffect(() => {
		let cancelled = false;
		const host = hostRef.current;
		if (!host) return;

		loadYouTubeApi().then(() => {
			if (cancelled || !window.YT) return;
			const mount = document.createElement("div");
			host.appendChild(mount);

			playerRef.current = new window.YT.Player(mount, {
				host: "https://www.youtube-nocookie.com",
				videoId,
				width: "100%",
				height: "100%",
				playerVars: {
					autoplay: 0,
					controls: 0,
					mute: 1,
					playsinline: 1,
					rel: 0,
					disablekb: 1,
					fs: 0,
					iv_load_policy: 3,
					cc_load_policy: 0,
				},
				events: {
					onReady: (e: YTPlayerEvent) => {
						e.target.mute();
						// Keep keyboard focus on our button, never inside YouTube.
						const iframe = e.target.getIframe();
						iframe.setAttribute("tabindex", "-1");
						iframe.setAttribute("aria-hidden", "true");
						setReady(true);
					},
					onStateChange: (e: YTPlayerEvent) => {
						if (e.data === YT_PLAYING) {
							hasStartedRef.current = true;
							setHasStarted(true);
							setHitRealEnd(false);
							updateStatus("playing");
						} else if (e.data === YT_PAUSED) {
							if (finishingRef.current) {
								finishingRef.current = false;
								updateStatus("ended");
							} else {
								updateStatus("paused");
							}
						} else if (e.data === YT_ENDED) {
							// Fallback if the end guard was missed (e.g. the tab was throttled).
							finishingRef.current = false;
							setHitRealEnd(true);
							updateStatus("ended");
						}
					},
				},
			});
		});

		return () => {
			cancelled = true;
			playerRef.current?.destroy();
			playerRef.current = null;
			host.innerHTML = "";
			setReady(false);
		};
	}, [videoId, updateStatus]);

	// While playing, watch for the last fraction of a second and stop there.
	useEffect(() => {
		if (status !== "playing") return;
		const id = window.setInterval(() => {
			const player = playerRef.current;
			if (!player || finishingRef.current) return;
			const duration = player.getDuration();
			if (duration > 0 && !Number.isInteger(duration)) exactDurationRef.current = duration;
			const stopAt = exactDurationRef.current
				? exactDurationRef.current - END_GUARD_SECONDS
				: duration - ROUNDED_END_GUARD_SECONDS;
			if (duration > 0 && player.getCurrentTime() >= stopAt) {
				finishingRef.current = true;
				player.pauseVideo();
			}
		}, 100);
		return () => window.clearInterval(id);
	}, [status]);

	// Play when it scrolls into view, pause when it leaves, resume when it
	// returns — unless the viewer paused it themselves or it already finished.
	useEffect(() => {
		const el = containerRef.current;
		if (!el || !ready) return;

		const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

		const resumeIfAllowed = () => {
			const player = playerRef.current;
			if (!player || !inViewRef.current || document.hidden) return;
			if (userPausedRef.current || statusRef.current === "ended") return;
			// With reduced motion, never start on its own — wait for a click.
			if (reduceMotion && !hasStartedRef.current) return;
			player.playVideo();
		};

		const pauseIfPlaying = () => {
			if (statusRef.current === "playing") playerRef.current?.pauseVideo();
		};

		const observer = new IntersectionObserver(
			([entry]) => {
				inViewRef.current = entry.isIntersecting;
				if (entry.isIntersecting) resumeIfAllowed();
				else pauseIfPlaying();
			},
			{ threshold: 0.6 },
		);
		observer.observe(el);

		const onVisibility = () => (document.hidden ? pauseIfPlaying() : resumeIfAllowed());
		document.addEventListener("visibilitychange", onVisibility);

		return () => {
			observer.disconnect();
			document.removeEventListener("visibilitychange", onVisibility);
		};
	}, [ready]);

	const toggle = () => {
		const player = playerRef.current;
		if (!player || !ready) return;

		if (status === "playing") {
			userPausedRef.current = true;
			player.pauseVideo();
		} else if (status === "ended") {
			userPausedRef.current = false;
			player.seekTo(0, true);
			player.playVideo();
		} else {
			userPausedRef.current = false;
			player.playVideo();
		}
	};

	const label =
		status === "playing" ? `Pause ${title}` : status === "ended" ? `Replay ${title}` : `Play ${title}`;

	// Cover YouTube's cued state (big red play button) before the first frame,
	// and its end screen if the real end is ever reached.
	const showPoster = !hasStarted || hitRealEnd;
	// While playing: nothing but the video. The control only appears when
	// paused or finished (or when focused from the keyboard).
	const controlVisible = status !== "playing";

	return (
		<div
			ref={containerRef}
			style={{ aspectRatio }}
			className={`relative isolate w-full overflow-hidden bg-neutral-950 ${className}`}
		>
			{/* The crop: the iframe is 3x the container's height and centered.
			    The video fits to width, so it fills exactly the visible area,
			    while YouTube's title bar, channel info, "More videos" and
			    "Watch on YouTube" UI live at the iframe's edges — out of view. */}
			<div
				ref={hostRef}
				aria-hidden
				className="pointer-events-none absolute inset-x-0 top-1/2 h-[300%] -translate-y-1/2 [&_iframe]:block [&_iframe]:h-full [&_iframe]:w-full"
			/>

			{/* eslint-disable-next-line @next/next/no-img-element */}
			<img
				src={`https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`}
				alt=""
				aria-hidden
				className={`pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${EASE_OUT} ${
					showPoster ? "opacity-100" : "opacity-0 delay-150"
				}`}
			/>

			{/* One surface covers the whole video: it toggles playback and keeps
			    pointer events away from YouTube entirely. */}
			<button
				type="button"
				onClick={toggle}
				disabled={!ready}
				aria-label={label}
				className="group absolute inset-0 cursor-pointer outline-none [-webkit-tap-highlight-color:transparent] disabled:cursor-default"
			>
				<span
					className={`absolute bottom-3 left-3 flex size-10 items-center justify-center rounded-full bg-black/55 text-white shadow-lg ring-1 ring-white/10 backdrop-blur-md transition-[opacity,transform] duration-200 ${EASE_OUT} group-active:scale-[0.96] group-focus-visible:ring-2 group-focus-visible:ring-white motion-reduce:transition-opacity ${
						controlVisible ? "opacity-100" : "opacity-0 group-focus-visible:opacity-100"
					}`}
				>
					<Glyph show={status === "idle" || status === "paused"}>
						<PlayIcon />
					</Glyph>
					<Glyph show={status === "playing"}>
						<PauseIcon />
					</Glyph>
					<Glyph show={status === "ended"}>
						<ReplayIcon />
					</Glyph>
				</span>
			</button>
		</div>
	);
}

// Icons share one slot and crossfade; a touch of blur hides the overlap.
function Glyph({ show, children }: { show: boolean; children: ReactNode }) {
	return (
		<span
			aria-hidden
			className={`absolute inset-0 flex items-center justify-center transition-[opacity,transform,filter] duration-200 ${EASE_OUT} motion-reduce:transition-opacity ${
				show ? "scale-100 opacity-100 blur-0" : "scale-90 opacity-0 blur-[2px]"
			}`}
		>
			{children}
		</span>
	);
}

function PlayIcon() {
	return (
		<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" className="translate-x-px">
			<path d="M4.5 2.8v10.4a.8.8 0 0 0 1.2.7l8.3-5.2a.8.8 0 0 0 0-1.4L5.7 2.1a.8.8 0 0 0-1.2.7Z" />
		</svg>
	);
}

function PauseIcon() {
	return (
		<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
			<rect x="3.5" y="2.5" width="3" height="11" rx="1" />
			<rect x="9.5" y="2.5" width="3" height="11" rx="1" />
		</svg>
	);
}

function ReplayIcon() {
	return (
		<svg
			width="16"
			height="16"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.75"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M2.75 8a5.25 5.25 0 1 0 1.6-3.78" />
			<path d="M2.75 2.5v3.25H6" />
		</svg>
	);
}