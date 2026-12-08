"use client";

import Link from "next/link";
import { memo } from "react";
import { format, isThisYear, isToday } from "date-fns";
import { MoreHorizontalIcon, TrashIcon, ShareIcon, LockIcon, GlobeIcon, CheckCircleFillIcon } from "@/components/icons";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuPortal,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useChatVisibility } from "@/hooks/use-chat-visibility";
import type { Chat } from "@/lib/db/schema";







// Today: the time. This year: "Nov 17". Earlier: "Jun 19, 2025".
function formatChatDate(createdAt: Date | string) {
	const date = new Date(createdAt);
	if (isToday(date)) {
		return format(date, "h:mm a");
	}
	return format(date, isThisYear(date) ? "MMM d" : "MMM d, yyyy");
}







const PureChatHistoryPanelItem = (
	{
		chat,
		isActive,
		onDelete,
		repoName
	}: {
		chat: Chat;
		isActive: boolean;
		onDelete: (chatId: string) => void;
		repoName: string | undefined
	}
) => {


	const { visibilityType, setVisibilityType } = useChatVisibility({
		chatId: chat.id,
		initialVisibilityType: chat.visibility,
	});




	return (
		<div
			className={cn(
				"group flex items-center gap-2 rounded-md px-2 text-sm transition-colors hover:bg-accent",
				isActive && "bg-accent"
			)}
		>






			<Link
				// The padding is on the link, so the whole row height opens the chat.
				className="flex min-w-0 flex-1 items-center gap-3 py-2.5"
				href={`/dashboard/chat/${chat.id}?site=${repoName}`}
			>
				<span className="truncate">
					{chat.title}
				</span>
				{/* When the chat was started. Several chats often share a title. */}
				<span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
					{formatChatDate(chat.createdAt)}
				</span>
			</Link>






			<DropdownMenu modal={true}>




				<DropdownMenuTrigger asChild>
					<Button
						className={cn(
							// Always visible on touch screens, where there is no hover.
							"size-7 transition-opacity focus-visible:opacity-100 data-[state=open]:opacity-100 md:opacity-0 md:group-hover:opacity-100",
							isActive && "md:opacity-100"
						)}
						size="icon"
						variant="ghost"
					>
						<MoreHorizontalIcon />
						<span className="sr-only">
							More
						</span>
					</Button>
				</DropdownMenuTrigger>




				<DropdownMenuContent align="end" side="bottom">


					{/*
					<DropdownMenuSub>
						<DropdownMenuSubTrigger className="cursor-pointer">
							<ShareIcon />
							<span>
								Share
							</span>
						</DropdownMenuSubTrigger>
						<DropdownMenuPortal>
							<DropdownMenuSubContent>
								<DropdownMenuItem
									className="cursor-pointer flex-row justify-between"
									onClick={() => setVisibilityType("private")}
								>
									<div className="flex flex-row items-center gap-2">
										<LockIcon size={12} />
										<span>
											Private
										</span>
									</div>
									{visibilityType === "private" ? <CheckCircleFillIcon /> : null}
								</DropdownMenuItem>
								<DropdownMenuItem
									className="cursor-pointer flex-row justify-between"
									onClick={() => setVisibilityType("public")}
								>
									<div className="flex flex-row items-center gap-2">
										<GlobeIcon />
										<span>
											Public
										</span>
									</div>
									{visibilityType === "public" ? <CheckCircleFillIcon /> : null}
								</DropdownMenuItem>
							</DropdownMenuSubContent>
						</DropdownMenuPortal>
					</DropdownMenuSub>
					*/}


					<DropdownMenuItem
						className="cursor-pointer text-destructive focus:bg-destructive/15 focus:text-destructive dark:text-red-500"
						onSelect={() => onDelete(chat.id)}
					>
						<TrashIcon />
						<span>
							Delete
						</span>
					</DropdownMenuItem>


				</DropdownMenuContent>




			</DropdownMenu>






		</div>
	);
};







export const ChatHistoryPanelItem = memo(PureChatHistoryPanelItem, (prevProps, nextProps) => {
	if (prevProps.isActive !== nextProps.isActive) {
		return false;
	}
	return true;
});







