"use client";

import { useSearchParams } from "next/navigation";
import { useSiteHistory } from "@/hooks/use-site-history";
import type { UseChatHelpers } from "@ai-sdk/react";
import { useEffect, useState } from "react";
import { DocumentToolResult } from "@/components/chat/document";
import { DocumentPreview } from "@/components/chat/document-preview";
import { MessageActions } from "@/components/chat/message-actions";
import { MessageEditor } from "@/components/chat/message-editor";
import { MessageReasoning } from "@/components/chat/message-reasoning";
import { PreviewAttachment } from "@/components/chat/preview-attachment";
import { Weather } from "@/components/chat/weather";
import { useDataStream } from "@/components/data-stream-provider";
import { MessageContent } from "@/components/elements/message";
import { Response } from "@/components/elements/response";
import {
	Tool,
	ToolContent,
	ToolHeader,
	ToolInput,
	ToolOutput,
} from "@/components/elements/tool";
import { HarnessStatus } from "@/components/chat/harness-status";
import { SparklesIcon } from "@/components/icons";
import type { Vote } from "@/lib/db/schema";
import type { ChatMessage } from "@/lib/types";
import { cn, sanitizeText } from "@/lib/utils";






const PurePreviewMessage = (
	{
		chatId,
		message,
		vote,
		isLoading,
		setMessages,
		regenerate,
		requiresScrollPadding: _requiresScrollPadding,
		countArr,
		setRendererStatus, 
		setBranchValue
	}: {
		chatId: string;
		message: ChatMessage;
		vote: Vote | undefined;
		isLoading: boolean;
		setMessages: UseChatHelpers<ChatMessage>["setMessages"];
		regenerate: UseChatHelpers<ChatMessage>["regenerate"];
		requiresScrollPadding: boolean;
		index: number;
		countArr: { outputId: string; count: number }[];
		setRendererStatus:any;
		setBranchValue:any;
	}
) => {


	let count = 0;




	for (const part of message.parts ?? []) {
		if (
			part.type === "tool-createDocument" ||
			part.type === "tool-updateDocument"
		) {
			const match = countArr.find((item) => item.outputId === part.output?.id);
			if (match) {
				count = match.count;
			}
		}
	}




	const [mode, setMode] = useState<"view" | "edit">("view");




	const attachmentsFromMessage = message.parts.filter(
		(part) => part.type === "file"
	);




	useDataStream();




	// Report this message's latest harness status/branch up to <Chat/>. Done in
	// an effect: calling the setters while rendering updated <Chat/> mid-render
	// (React's "Cannot update a component while rendering" warning).
	const lastHarnessPart = message.parts.findLast(
		(part) => part.type === "data-harness-interface"
	);
	const harnessStatus = lastHarnessPart?.type === "data-harness-interface" ? lastHarnessPart.data.status : undefined;
	const harnessBranch = lastHarnessPart?.type === "data-harness-interface" ? lastHarnessPart.data.branchValue : undefined;

	// Whether this message's change is currently undone (the undo arrow in
	// the actions bar). The timeline names each change by its tool call.
	const { history: siteHistory } = useSiteHistory(useSearchParams().get("site"));
	const harnessUndone = message.parts.some((part) => {
		const ref = part.type === "tool-harnessInterface"
			? part.toolCallId
			: part.type === "data-harness-interface" ? part.id : undefined;
		return Boolean(ref) && (siteHistory?.undoneRefs ?? []).includes(ref as string);
	});

	useEffect(() => {
		if (harnessStatus === undefined) return;
		setRendererStatus(harnessStatus);
		setBranchValue(harnessBranch ?? "");
	}, [harnessStatus, harnessBranch, setRendererStatus, setBranchValue]);






	return (
		<div
			className="group/message w-full animate-in fade-in duration-150"
			data-role={message.role}
			data-testid={`message-${message.role}`}
			style={{
				animationTimingFunction: "cubic-bezier(0.23,1,0.32,1)",
			}}
		>
			<div
				className={cn("flex w-full items-start gap-2 md:gap-3", {
					"justify-end": message.role === "user" && mode !== "edit",
					"justify-start": message.role === "assistant",
				})}
			>




				{message.role === "assistant" && (
					<div className="-mt-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-background ring-1 ring-border">
						<SparklesIcon size={14} />
					</div>
				)}




				<div
					className={cn("flex flex-col", {
						"gap-2 md:gap-4": message.parts?.some(
							(p) => p.type === "text" && p.text?.trim()
						),
						"w-full":
							(message.role === "assistant" &&
								(message.parts?.some(
									(p) => p.type === "text" && p.text?.trim()
								) ||
									message.parts?.some((p) => p.type.startsWith("tool-")))) ||
							mode === "edit",
						"max-w-[calc(100%-2.5rem)] sm:max-w-[min(fit-content,80%)]":
							message.role === "user" && mode !== "edit",
					})}
				>




					{attachmentsFromMessage.length > 0 && (
						<div
							className="flex flex-row justify-end gap-2"
							data-testid="message-attachments"
						>
							{attachmentsFromMessage.map((attachment) => (
								<PreviewAttachment
									attachment={{
										// An image added to the website carries its address on
										// the site as its name: the file's own name is shown.
										name: attachment.filename ?? String((attachment as { name?: string }).name ?? "file").split("/").pop() ?? "file",
										contentType: attachment.mediaType,
										url: attachment.url,
									}}
									key={attachment.url}
								/>
							))}
						</div>
					)}




					{message.parts?.map((part, index) => {


						const { 
							type 
						} = part;




						const key = `message-${message.id}-part-${index}`;




						if (type === "reasoning") {
							const hasContent = part.text?.trim().length > 0;
							const isStreaming = "state" in part && part.state === "streaming";

							if (hasContent || isStreaming) {
								return (
									<MessageReasoning
										isLoading={isLoading || isStreaming}
										key={key}
										reasoning={part.text || ""}
									/>
								);
							}
						}




						if (type === "text") {
							if (mode === "view") {
								return (
									<div key={key}>
										<MessageContent
											className={cn({
												"wrap-break-word w-fit rounded-2xl bg-accent px-3 py-2 text-right text-accent-foreground":
													message.role === "user",
												"bg-transparent px-0 py-0 text-left":
													message.role === "assistant",
											})}
											data-testid="message-content"
										>
											<Response>{sanitizeText(part.text)}</Response>
										</MessageContent>
									</div>
								);
							}

							if (mode === "edit") {
								return (
									<div
										className="flex w-full flex-row items-start gap-3"
										key={key}
									>
										<div className="size-8" />
										<div className="min-w-0 flex-1">
											<MessageEditor
												key={message.id}
												message={message}
												regenerate={regenerate}
												setMessages={setMessages}
												setMode={setMode}
											/>
										</div>
									</div>
								);
							}
						}




						if (type === "tool-getWeather") {
							const { toolCallId } = part;
							return (
								<div className="w-[min(100%,450px)]" key={toolCallId}>
									<Weather weatherAtLocation={part.output} />
								</div>
							);
						}




						if (type === "tool-createDocument") {
							const { toolCallId, output } = part;
							if (output && "error" in output) {
								return (
									<div
										className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-destructive"
										key={toolCallId}
									>
										Error creating document: {String(output.error)}
									</div>
								);
							}
							return (
								<div key={toolCallId}>
									<DocumentPreview count={count} output={output} />
								</div>
							);
						}




						if (type === "tool-updateDocument") {
							const { toolCallId, output } = part;
							if (output && "error" in output) {
								return (
									<div
										className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-destructive"
										key={toolCallId}
									>
										Error updating document: {String(output.error)}
									</div>
								);
							}
							return (
								<div className="relative" key={toolCallId}>
									<DocumentPreview
										count={count}
										isUpdated={true}
										output={output}
									/>
								</div>
							);
						}




						if (type === "tool-requestSuggestions") {
							const { toolCallId, state } = part;
							return (
								<Tool defaultOpen={true} key={toolCallId}>
									<ToolHeader state={state} type="tool-requestSuggestions" />
									<ToolContent>
										{state === "input-available" && (
											<ToolInput input={part.input} />
										)}
										{state === "output-available" && (
											<ToolOutput
												errorText={undefined}
												output={
													"error" in part.output ? (
														<div className="rounded border p-2 text-red-500">
															Error: {String(part.output.error)}
														</div>
													) : (
														<DocumentToolResult
															count={Number(count)}
															result={part.output}
															type="request-suggestions"
														/>
													)
												}
											/>
										)}
									</ToolContent>
								</Tool>
							);
						}




						if (type === "data-harness-interface") {
							// setRendererStatus / setBranchValue now run in the effect above.
							//setRendererStatus(part.data.status)
							//setBranchValue(part.data.branchValue)
							return (
								<HarnessStatus 
									key={key} 
									status={part.data.status} 
									undone={harnessUndone}
									changed={part.data.changed}
								/>
							);
						}




						return null;




					})}




					<MessageActions
						chatId={chatId}
						isLoading={isLoading}
						key={`action-${message.id}`}
						message={message}
						setMode={setMode}
						vote={vote}
					/>




				</div>
			</div>
		</div>
	);
};






export const PreviewMessage = PurePreviewMessage;






/*
 * ThinkingMessage — entry/exit animation is handled by the parent
 * (AnimatePresence in messages.tsx).
 * No CSS entry animation here to avoid double-animating.
 *
 * Dot animation uses a gentle translateY with ease-in-out instead
 * of the default Tailwind bounce which is too aggressive. The dots
 * are constant motion (like a progress indicator), so ease-in-out
 * and linear timing are both appropriate per the easing framework.
 */
export const ThinkingMessage = () => {
	return (
		<div
			className="group/message w-full"
			data-role="assistant"
			data-testid="message-assistant-loading"
		>
			<style>{`
				@keyframes dot-pulse {
					0%, 100% { transform: translateY(0); opacity: 0.5; }
					50% { transform: translateY(-3px); opacity: 1; }
				}
			`}</style>

			<div className="flex items-start justify-start gap-3">
				<div className="-mt-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-background ring-1 ring-border">
					<div className="animate-pulse">
						<SparklesIcon size={14} />
					</div>
				</div>

				<div className="flex w-full flex-col gap-2 md:gap-4">
					<div className="flex items-center gap-1 p-0 text-sm text-muted-foreground">
						<span className="animate-pulse">Thinking</span>
						<span className="inline-flex gap-px">
							<span
								className="inline-block"
								style={{ animation: "dot-pulse 1.2s ease-in-out infinite" }}
							>
								.
							</span>
							<span
								className="inline-block"
								style={{
									animation: "dot-pulse 1.2s ease-in-out 0.15s infinite",
								}}
							>
								.
							</span>
							<span
								className="inline-block"
								style={{
									animation: "dot-pulse 1.2s ease-in-out 0.3s infinite",
								}}
							>
								.
							</span>
						</span>
					</div>
				</div>
			</div>
		</div>
	);
};







