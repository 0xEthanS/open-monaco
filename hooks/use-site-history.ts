"use client";

import useSWR from "swr";

import { fetcher } from "@/lib/utils";

// The site's undo / redo timeline, from GET /api/devenv/history.
//
// It is read when the page loads and when the tab regains focus, and
// whoever changes the site revalidates it (a finished chat reply, publish,
// discard, the preview opening). It never polls.
export type SiteHistory = {
	canUndo: boolean;
	canRedo: boolean;
	undoLabel?: string;
	redoLabel?: string;
	// Chat tool calls whose change is currently undone.
	undoneRefs: string[];
	steps: {
		id: string;
		label: string;
		kind: "start" | "change" | "blog" | "discard" | "other";
		at: number;
		current: boolean;
		published: boolean;
	}[];
};

export function siteHistoryKey(repoName: string | undefined | null) {
	return repoName ? `/api/devenv/history?site=${encodeURIComponent(repoName)}` : null;
}

export function useSiteHistory(repoName: string | undefined | null) {
	const { data, mutate } = useSWR<SiteHistory>(siteHistoryKey(repoName), fetcher, {
		revalidateOnFocus: true,
		dedupingInterval: 1500,
		shouldRetryOnError: false,
	});

	return {
		history: data,
		// Put a fresh answer in place (the POST returns one) or re-read.
		set: (next: SiteHistory) => mutate(next, { revalidate: false }),
		refresh: () => mutate().catch(() => undefined),
	};
}
