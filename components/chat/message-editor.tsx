"use client";

import type { UseChatHelpers } from "@ai-sdk/react";
import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { deleteTrailingMessagesAndDocuments } from "@/lib/chat/actions";
import type { ChatMessage } from "@/lib/types";
import { cn, getTextFromMessage } from "@/lib/utils";
import { Textarea } from "@/components/ui/textarea";




/*
 * Custom ease-out — cubic-bezier(0.23, 1, 0.32, 1)
 */
const EASE_OUT = "cubic-bezier(0.23,1,0.32,1)";






const editorButtonClass = cn(
	"inline-flex items-center justify-center rounded-lg px-3 py-2",
	"text-sm font-medium",
	"transition-[transform,background-color,color,opacity,box-shadow] duration-150",
	"active:scale-[0.97]",
	"disabled:pointer-events-none disabled:opacity-40",
	"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
);






type MessageEditorProps = {
	message: ChatMessage;
	setMode: Dispatch<SetStateAction<"view" | "edit">>;
	setMessages: UseChatHelpers<ChatMessage>["setMessages"];
	regenerate: UseChatHelpers<ChatMessage>["regenerate"];
};






export function MessageEditor({
	message,
	setMode,
	setMessages,
	regenerate,
}: MessageEditorProps) {
	const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

	const [draftContent, setDraftContent] = useState<string>(
		getTextFromMessage(message),
	);
	const textareaRef = useRef<HTMLTextAreaElement>(null);

	const adjustHeight = useCallback(() => {
		if (textareaRef.current) {
			textareaRef.current.style.height = "auto";
			textareaRef.current.style.height = `${textareaRef.current.scrollHeight + 2}px`;
		}
	}, []);

	useEffect(() => {
		if (textareaRef.current) {
			adjustHeight();
		}
	}, [adjustHeight]);

	const handleInput = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
		setDraftContent(event.target.value);
		adjustHeight();
	};

	return (
		<div className="flex w-full flex-col gap-2">
			<Textarea
				className={cn(
					"w-full resize-none overflow-hidden rounded-xl bg-transparent text-base! outline-hidden",
					"transition-[border-color,box-shadow] duration-150",
					"focus:border-ring",
				)}
				style={{ transitionTimingFunction: EASE_OUT }}
				data-testid="message-editor"
				onChange={handleInput}
				ref={textareaRef}
				value={draftContent}
			/>

			<div className="flex flex-row justify-end gap-2">
				<button
					type="button"
					onClick={() => setMode("view")}
					className={cn(
						editorButtonClass,
						"border border-border/60 bg-background text-muted-foreground",
						"hover:bg-muted hover:text-foreground",
					)}
					style={{ transitionTimingFunction: EASE_OUT }}
				>
					Cancel
				</button>

				<button
					type="button"
					data-testid="message-editor-send-button"
					disabled={isSubmitting}
					onClick={async () => {
						setIsSubmitting(true);

						await deleteTrailingMessagesAndDocuments({
							id: message.id,
						});

						setMessages((messages) => {
							const index = messages.findIndex(
								(m) => m.id === message.id,
							);

							if (index !== -1) {
								const updatedMessage: ChatMessage = {
									...message,
									parts: [{ type: "text", text: draftContent }],
								};

								return [...messages.slice(0, index), updatedMessage];
							}

							return messages;
						});

						setMode("view");
						regenerate();
					}}
					className={cn(
						editorButtonClass,
						"bg-primary text-primary-foreground",
						"hover:bg-primary/90",
					)}
					style={{ transitionTimingFunction: EASE_OUT }}
				>
					{isSubmitting ? "Sending..." : "Send"}
				</button>
			</div>
		</div>
	);
}













