"use client"

import type { UseChatHelpers } from "@ai-sdk/react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowDownIcon } from "lucide-react";
import { useRef } from "react";
import { useMessages } from "@/hooks/use-messages";
import type { Vote } from "@/lib/db/schema";
import type { ChatMessage } from "@/lib/types";
import { cn } from "@/lib/utils";
import { PreviewMessage, ThinkingMessage } from "@/components/chat/message";






const EASE_OUT = [0.23, 1, 0.32, 1] as const;






type MessagesProps = {
	chatId: string;
	status: UseChatHelpers<ChatMessage>["status"];
	votes: Vote[] | undefined;
	messages: ChatMessage[];
	setMessages: UseChatHelpers<ChatMessage>["setMessages"];
	regenerate: UseChatHelpers<ChatMessage>["regenerate"];
	variant?: "default" | "artifact";
	setRendererStatus:any; 
	setBranchValue:any;
};






function PureMessages(
	{
		chatId,
		status,
		votes,
		messages,
		setMessages,
		regenerate,
		variant = "default",
		setRendererStatus, 
		setBranchValue
	}: MessagesProps
) {


	const isArtifactVariant = variant === "artifact";


	const {
		containerRef: messagesContainerRef,
		endRef: messagesEndRef,
		isAtBottom,
		scrollToBottom,
		onViewportEnter,
		onViewportLeave,
		hasSentMessage,
	} = useMessages({
		status,
	});


	const countArr = useRef<{ outputId: string; count: number }[]>([]);


	countArr.current = [];


	const messageItems = (
		<>
			{messages.map((message, index) => {
				message.parts?.forEach((k) => {
					if (
						k.type === "tool-createDocument" ||
						k.type === "tool-updateDocument"
					) {
						if (k.output && k.output.id) {
							const id = k.output.id;
							const existing = countArr.current.find(
								(item) => item.outputId === id
							);

							if (!existing) {
								countArr.current.push({ outputId: id, count: 0 });
							} else {
								existing.count += 1;
							}
						}
					}
				});

				return (
					<PreviewMessage
						chatId={chatId}
						countArr={countArr.current.map((item) => ({ ...item }))}
						isLoading={
							status === "streaming" && messages.length - 1 === index
						}
						key={message.id}
						message={message}
						regenerate={regenerate}
						requiresScrollPadding={
							hasSentMessage && index === messages.length - 1
						}
						setMessages={setMessages}
						vote={
							votes
								? votes.find((vote) => vote.messageId === message.id)
								: undefined
						}
						index={index}
						setRendererStatus={setRendererStatus}
						setBranchValue={setBranchValue}
					/>
				);
			})}

			<AnimatePresence mode="wait">
				{status === "submitted" &&
					!messages.some((msg) =>
						msg.parts?.some(
							(part) =>
								"state" in part &&
								part.state === "approval-responded"
						)
					) && (
						<motion.div
							// w-full: in the editor's chat column the list centres
							// its children (items-center), and without a width this
							// wrapper shrank to its content, so "Thinking…" sat in
							// the middle of the pane instead of on the left, where
							// the reply then appears.
							className="w-full"
							key="thinking"
							initial={{ opacity: 0, y: 6 }}
							animate={{ opacity: 1, y: 0 }}
							exit={{ opacity: 0, y: 0 }}
							transition={{
								enter: { duration: 0.25, ease: EASE_OUT },
								exit: { duration: 0.12, ease: EASE_OUT },
							}}
						>
							<ThinkingMessage />
						</motion.div>
					)}
			</AnimatePresence>

			{isArtifactVariant ? (
				<motion.div
					className="min-h-6 min-w-6 shrink-0"
					onViewportEnter={onViewportEnter}
					onViewportLeave={onViewportLeave}
					ref={messagesEndRef}
				/>
			) : (
				<div
					className="min-h-6 min-w-6 shrink-0"
					ref={messagesEndRef}
				/>
			)}
		</>
	);




	return (
		<div
			className={cn(
				isArtifactVariant ? "h-full min-h-0" : "relative flex-1"
			)}
		>
			<div
				className={cn(
					isArtifactVariant
						? "flex h-full flex-col items-center gap-4 overflow-y-auto px-4 pt-20"
						: "absolute inset-0 touch-pan-y overflow-y-auto"
				)}
				ref={messagesContainerRef}
				style={{
					overscrollBehavior: "contain",
					scrollBehavior: "smooth",
					...(isArtifactVariant
						? {
								maskImage:
									"linear-gradient(to bottom, transparent, black 48px, black)",
								WebkitMaskImage:
									"linear-gradient(to bottom, transparent, black 48px, black)",
							}
						: {}),
				}}
			>
				{isArtifactVariant ? (
					messageItems
				) : (
					<div className="mx-auto flex min-w-0 max-w-4xl flex-col gap-4 px-2 py-4 md:gap-6 md:px-4">
						{messageItems}
					</div>
				)}
			</div>

			{!isArtifactVariant && (
				<button
					onClick={() => scrollToBottom("smooth")}
					type="button"
					aria-label="Scroll to bottom"
					className={cn(
						"absolute bottom-4 left-1/2 z-10 -translate-x-1/2",
						"rounded-full border bg-background p-2",
						"transition-[transform,opacity,background-color] duration-200",
						"hover:bg-muted",
						"active:scale-[0.95]",
						"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
						isAtBottom
							? "pointer-events-none scale-95 opacity-0"
							: "pointer-events-auto scale-100 opacity-100"
					)}
					style={{
						transitionTimingFunction: "cubic-bezier(0.23,1,0.32,1)",
					}}
				>
					<ArrowDownIcon className="size-4" />
				</button>
			)}
		</div>
	);
}






export const Messages = PureMessages;







