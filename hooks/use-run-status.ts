"use client";

import useSWR from "swr";

import { fetcher } from "@/lib/utils";

// Whether the site's working copy is busy (a change, publish or discard in
// flight), from GET /api/devenv/status.
//
// It is checked when the page loads, when the tab regains focus and whenever
// a caller revalidates (the message box does before every send). It only
// polls while the site is busy, to notice when it frees up; an idle site
// costs nothing.
export type RunStatus = {
	busy: boolean;
	activity?: "change" | "publish" | "discard" | "history" | "version" | "edit" | "blog" | "stop";
	seconds?: number;
};

const BUSY_POLL_MS = 5000;

export function runStatusKey(repoName: string | undefined) {
	return repoName ? `/api/devenv/status?site=${encodeURIComponent(repoName)}` : null;
}

export function useRunStatus(repoName: string | undefined) {
	const { data, mutate } = useSWR<RunStatus>(runStatusKey(repoName), fetcher, {
		refreshInterval: (latest) => (latest?.busy ? BUSY_POLL_MS : 0),
		revalidateOnFocus: true,
		dedupingInterval: 1500,
		shouldRetryOnError: false,
	});

	return {
		busy: data?.busy === true,
		activity: data?.activity,
		// Re-check now. Resolves to the fresh status (undefined if the check failed).
		refresh: () => mutate().catch(() => undefined),
	};
}
