"use client";

import { isToday, isYesterday, subMonths, subWeeks } from "date-fns";
import { motion } from "framer-motion";
import { usePathname, useRouter } from "next/navigation";
import type { User } from "next-auth";
import { useState } from "react";
import { toast } from "sonner";
import useSWRInfinite from "swr/infinite";
import { unstable_serialize } from "swr/infinite";
import { useSWRConfig } from "swr";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PlusIcon, TrashIcon, LoaderIcon } from "@/components/icons";
import type { Chat } from "@/lib/db/schema";
import { fetcher } from "@/lib/utils";
import type { ChatHistory } from "@/components/chat-selection/sidebar-history";
import { getRepoChatHistoryPaginationKey } from "@/lib/chat/repo-history-key";
import { ChatHistoryPanelItem } from "@/components/chat-selection/chat-history-panel-item";




type GroupedChats = {
	today: Chat[];
	yesterday: Chat[];
	lastWeek: Chat[];
	lastMonth: Chat[];
	older: Chat[];
};




const groupChatsByDate = (chats: Chat[]): GroupedChats => {
	const now = new Date();
	const oneWeekAgo = subWeeks(now, 1);
	const oneMonthAgo = subMonths(now, 1);

	return chats.reduce(
		(groups, chat) => {
			const chatDate = new Date(chat.createdAt);

			if (isToday(chatDate)) {
				groups.today.push(chat);
			} else if (isYesterday(chatDate)) {
				groups.yesterday.push(chat);
			} else if (chatDate > oneWeekAgo) {
				groups.lastWeek.push(chat);
			} else if (chatDate > oneMonthAgo) {
				groups.lastMonth.push(chat);
			} else {
				groups.older.push(chat);
			}

			return groups;
		},
		{
			today: [],
			yesterday: [],
			lastWeek: [],
			lastMonth: [],
			older: [],
		} as GroupedChats
	);
};




function ChatGroup({
	label,
	chats,
	activeId,
	onDelete,
	repoName
}: {
	label: string;
	chats: Chat[];
	activeId: string | null;
	onDelete: (chatId: string) => void;
	repoName: string | undefined;
}) {
	if (chats.length === 0) return null;

	return (
		<div>
			<div className="px-2 pb-1 text-xs text-muted-foreground">
				{label}
			</div>
			{chats.map((chat) => (
				<ChatHistoryPanelItem
					chat={chat}
					isActive={chat.id === activeId}
					key={chat.id}
					onDelete={onDelete}
					repoName={repoName}
				/>
			))}
		</div>
	);
}




// ============================================
// Empty state
// ============================================
// Shown when the site has no chats yet. A new user lands here straight after
// picking their site, so it has to say what a chat is and how to start one.
//
// An example opens a new chat with its text already in the message box. It
// is not sent: the user reads it, edits it and sends it themselves, so
// nothing is charged by a stray click.
const EXAMPLE_REQUESTS = [
	"Change the headline on my homepage",
	"Update my phone number",
	"Add a section about our services",
];


const HOW_IT_WORKS = [
	{ title: "Point", body: "Click any part of your site." },
	{ title: "Describe", body: "Say what should change." },
	{ title: "Publish", body: "Review it, then make it live." },
];




function EmptyChatHistory({
	onStart,
}: {
	// Opens a new chat, with `example` in the message box if given.
	onStart: (example?: string) => void;
}) {
	return (
		<div
			className="rounded-xl border border-dashed px-6 py-10 text-center"
			data-testid="empty-chat-history"
		>


			<h2 className="text-lg font-medium">
				Start your first chat
			</h2>
			<p className="mx-auto mt-1 max-w-[44ch] text-sm text-muted-foreground">
				Each chat opens your site next to a message box. Point at anything
				on the page and say what you want changed.
			</p>
			<Button
				className="mt-4"
				data-testid="start-first-chat"
				onClick={() => onStart()}
				type="button"
			>
				Start a chat
			</Button>


			<ol className="mx-auto mt-8 grid max-w-2xl gap-3 text-left sm:grid-cols-3">
				{HOW_IT_WORKS.map((step, index) => (
					<li className="rounded-lg bg-muted/60 p-3" key={step.title}>
						<div className="text-xs text-muted-foreground tabular-nums">
							{index + 1}
						</div>
						<div className="mt-0.5 text-sm font-medium">
							{step.title}
						</div>
						<div className="text-sm text-muted-foreground">
							{step.body}
						</div>
					</li>
				))}
			</ol>


			<div className="mx-auto mt-6 max-w-2xl text-left">
				<div className="text-xs text-muted-foreground">
					Or start with one of these
				</div>
				<div className="mt-2 flex flex-wrap gap-2">
					{EXAMPLE_REQUESTS.map((example) => (
						<Button
							className="h-auto whitespace-normal py-1.5 text-left font-normal"
							key={example}
							onClick={() => onStart(example)}
							size="sm"
							type="button"
							variant="outline"
						>
							{example}
						</Button>
					))}
				</div>
			</div>


		</div>
	);
}






export function ChatHistoryPanel(
	{ 
		user, 
		repoName
	}:{ 
		user: User | undefined;
		repoName: string | undefined;
	}
) {

	const pathname = usePathname();


	const router = useRouter();


	const { mutate } = useSWRConfig();


	const activeId = pathname?.startsWith("/dashboard/chat/")
		? pathname.split("/dashboard/chat/")[1]
		: null;


	const {
		data: paginatedChatHistories,
		setSize,
		isValidating,
		isLoading,
		mutate: mutateChatHistory,
	} = useSWRInfinite<ChatHistory>(
		// Scope the history to this website. If no repo is in scope, fetch nothing
		// rather than falling back to the global (all-sites) list.
		repoName ? getRepoChatHistoryPaginationKey(repoName) : () => null,
		fetcher, {
			fallbackData: [],
		}
	);

	//console.log("---------- Paginated Chat Histories: ", paginatedChatHistories);


	// Opens a new chat. With an example, its text is put where the message
	// box keeps its draft (localStorage "input", read by MultimodalInput), so
	// it is there to edit when the chat opens. It is not sent.
	const startChat = (example?: string) => {
		if (example) {
			try {
				window.localStorage.setItem("input", JSON.stringify(example));
			} catch {
				// No storage (private window): the chat opens with an empty box.
			}
		}
		router.push(`/dashboard/chat?site=${encodeURIComponent(repoName ?? "")}`);
		router.refresh();
	};


	const [deleteId, setDeleteId] = useState<string | null>(null);
	const [showDeleteDialog, setShowDeleteDialog] = useState(false);
	const [showDeleteAllDialog, setShowDeleteAllDialog] = useState(false);


	const hasReachedEnd = paginatedChatHistories
		? paginatedChatHistories.some((page) => page.hasMore === false)
		: false;


	const hasEmptyChatHistory = paginatedChatHistories
		? paginatedChatHistories.every((page) => page.chats.length === 0)
		: false;


	const handleDelete = () => {
		const chatToDelete = deleteId;
		const isCurrentChat = pathname === `/dashboard/chat/${chatToDelete}`;

		setShowDeleteDialog(false);

		const deletePromise = fetch(`/api/chat?id=${chatToDelete}`, {
			method: "DELETE",
		});

		toast.promise(deletePromise, {
			loading: "Deleting chat...",
			success: () => {
				mutateChatHistory((chatHistories) => {
					if (chatHistories) {
						return chatHistories.map((chatHistory) => ({
							...chatHistory,
							chats: chatHistory.chats.filter(
								(chat) => chat.id !== chatToDelete
							),
						}));
					}
				});

				if (isCurrentChat) {
					router.replace(`/dashboard/chat?site=${repoName}`);
					router.refresh();
				}

				return "Chat deleted successfully";
			},
			error: "Failed to delete chat",
		});
	};


	const handleDeleteAll = () => {

		if (!repoName) {
			return;
		}

		const deletePromise = fetch(
			`/api/history/by-site?site=${encodeURIComponent(repoName)}`,
			{
				method: "DELETE",
			}
		);

		toast.promise(deletePromise, {
			loading: "Deleting all chats...",
			success: () => {
				mutate(
					unstable_serialize(getRepoChatHistoryPaginationKey(repoName))
				);
				setShowDeleteAllDialog(false);
				router.replace(`/dashboard/pages?site=${repoName}`);
				router.refresh();
				return "All chats deleted successfully";
			},
			error: "Failed to delete all chats",
		});

	};




	return (
		<>




			{/* Nothing to list or delete while the site has no chats */}
			{!(user && !isLoading && hasEmptyChatHistory) && (
				<div className="mb-2 flex items-center justify-between">
					<h2 className="text-sm font-medium">
						Chat History
					</h2>
					<div className="flex items-center gap-1">
						{user && (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										onClick={() => setShowDeleteAllDialog(true)}
										size="sm"
										type="button"
										variant="ghost"
									>
										<TrashIcon />
									</Button>
								</TooltipTrigger>
								<TooltipContent>Delete All Chats</TooltipContent>
							</Tooltip>
						)}
						{/* New chat moved to the labelled button in the page header
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									onClick={() => {
										router.push(`/dashboard/chat?site=${repoName}`);
										router.refresh();
									}}
									size="sm"
									type="button"
									variant="ghost"
								>
									<PlusIcon />
								</Button>
							</TooltipTrigger>
							<TooltipContent>
								New Chat
							</TooltipContent>
						</Tooltip>
						*/}
					</div>
				</div>
			)}




			{!user && (
				<div className="flex w-full items-center justify-center px-2 py-8 text-sm text-muted-foreground">
					Login to save and revisit previous chats!
				</div>
			)}




			{user && isLoading && (
				// Same edges and row height as the real list, so nothing shifts
				// when the chats arrive.
				<div className="-mx-2 flex flex-col">
					<div className="px-2 pb-1 text-xs text-muted-foreground">
						Today
					</div>
					{[44, 32, 28, 64, 52].map((item) => (
						<div
							className="flex h-10 items-center gap-2 rounded-md px-2"
							key={item}
						>
							<div
								className="h-4 max-w-(--skeleton-width) flex-1 rounded-md bg-muted"
								style={
									{
										"--skeleton-width": `${item}%`,
									} as React.CSSProperties
								}
							/>
						</div>
					))}
				</div>
			)}




			{user && !isLoading && hasEmptyChatHistory && (
				<EmptyChatHistory onStart={startChat} />
			)}
			{/*
			{user && !isLoading && hasEmptyChatHistory && (
				<div className="flex w-full items-center justify-center px-2 py-8 text-sm text-muted-foreground">
					Your conversations will appear here once you start chatting!
				</div>
			)}
			*/}




			{user && !isLoading && !hasEmptyChatHistory && paginatedChatHistories && (
				<>
					{(() => {
						const chatsFromHistory = paginatedChatHistories.flatMap(
							(paginatedChatHistory) => paginatedChatHistory.chats
						);
						const groupedChats = groupChatsByDate(chatsFromHistory);

						return (
							// -mx-2: row text lines up with the heading above, and
							// the hover background hangs outside it.
							<div className="-mx-2 flex flex-col gap-6">
								<ChatGroup
									activeId={activeId}
									chats={groupedChats.today}
									label="Today"
									onDelete={(chatId) => {
										setDeleteId(chatId);
										setShowDeleteDialog(true);
									}}
									repoName={repoName}
								/>
								<ChatGroup
									activeId={activeId}
									chats={groupedChats.yesterday}
									label="Yesterday"
									onDelete={(chatId) => {
										setDeleteId(chatId);
										setShowDeleteDialog(true);
									}}
									repoName={repoName}
								/>
								<ChatGroup
									activeId={activeId}
									chats={groupedChats.lastWeek}
									label="Last 7 days"
									onDelete={(chatId) => {
										setDeleteId(chatId);
										setShowDeleteDialog(true);
									}}
									repoName={repoName}
								/>
								<ChatGroup
									activeId={activeId}
									chats={groupedChats.lastMonth}
									label="Last 30 days"
									onDelete={(chatId) => {
										setDeleteId(chatId);
										setShowDeleteDialog(true);
									}}
									repoName={repoName}
								/>
								<ChatGroup
									activeId={activeId}
									chats={groupedChats.older}
									label="Older than last month"
									onDelete={(chatId) => {
										setDeleteId(chatId);
										setShowDeleteDialog(true);
									}}
									repoName={repoName}
								/>
							</div>
						);
					})()}

					<motion.div
						onViewportEnter={() => {
							if (!isValidating && !hasReachedEnd) {
								setSize((size) => size + 1);
							}
						}}
					/>

					{/* The end-of-list line only helps after scrolling through more
					than one page of chats; under a short list it is noise. */}
					{hasReachedEnd ? (
						paginatedChatHistories.length > 1 ? (
							<div className="mt-8 flex w-full items-center justify-center px-2 text-xs text-muted-foreground">
								You have reached the end of your chat history.
							</div>
						) : null
					) : (
						<div className="mt-8 flex items-center gap-2 p-2 text-muted-foreground">
							<div className="animate-spin">
								<LoaderIcon />
							</div>
							<div>Loading Chats...</div>
						</div>
					)}
				</>
			)}




			{/* Delete single chat dialog */}
			<AlertDialog onOpenChange={setShowDeleteDialog} open={showDeleteDialog}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							Are you absolutely sure?
						</AlertDialogTitle>
						<AlertDialogDescription>
							This action cannot be undone. This will permanently delete your
							chat and remove it from our servers.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>
							Cancel
						</AlertDialogCancel>
						<AlertDialogAction onClick={handleDelete}>
							Continue
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>




			{/* Delete all chats dialog */}
			<AlertDialog onOpenChange={setShowDeleteAllDialog} open={showDeleteAllDialog}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							Delete all chats?
						</AlertDialogTitle>
						<AlertDialogDescription>
							This action cannot be undone. This will permanently delete all
							your chats and remove them from our servers.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>
							Cancel
						</AlertDialogCancel>
						<AlertDialogAction onClick={handleDeleteAll}>
							Delete All
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>




		</>
	);
}