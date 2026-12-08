// @/lib/chat/repo-history-key.ts
//
// Repo-scoped sibling of getChatHistoryPaginationKey (which lives in
// @/components/sidebar-history and is left untouched). Kept in its own module
// so the global key and the per-website key can coexist without edits to the
// existing sidebar code.
//
// useSWRInfinite only hands the key function (pageIndex, previousPageData), so
// the repo is captured up front via a factory: getRepoChatHistoryPaginationKey(repoName).
// Because the produced URL includes the repo, each website gets its own isolated
// SWR cache automatically — switching sites won't show another site's chats.

import type { ChatHistory } from "@/components/chat-selection/sidebar-history";

// Matches the page size the existing global key uses (your logs show limit=20).
// If you later centralise this, import the shared constant instead.
const PAGE_SIZE = 20;

export const getRepoChatHistoryPaginationKey =
	(repoName: string) =>
	(pageIndex: number, previousPageData: ChatHistory | null): string | null => {
		if (previousPageData && previousPageData.hasMore === false) {
			return null;
		}

		const site = encodeURIComponent(repoName);

		if (pageIndex === 0) {
			return `/api/history/by-site?site=${site}&limit=${PAGE_SIZE}`;
		}

		const lastChat = previousPageData?.chats.at(-1);

		if (!lastChat) {
			return null;
		}

		return `/api/history/by-site?site=${site}&ending_before=${lastChat.id}&limit=${PAGE_SIZE}`;
	};