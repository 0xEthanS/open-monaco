"use client";

import type { UseChatHelpers } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import equal from "fast-deep-equal";
import { CheckIcon, CodeIcon, PenLine, XIcon } from "lucide-react";
import {
	type ChangeEvent,
	type Dispatch,
	memo,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { useRunStatus } from "@/hooks/use-run-status";
import { useSiteHistory } from "@/hooks/use-site-history";
import { useLocalStorage, useWindowSize } from "usehooks-ts";
import {
	ModelSelector,
	ModelSelectorContent,
	ModelSelectorGroup,
	ModelSelectorInput,
	ModelSelectorItem,
	ModelSelectorList,
	ModelSelectorLogo,
	ModelSelectorName,
	ModelSelectorTrigger,
} from "@/components/ai-elements/model-selector";
import {
	chatModels,
	DEFAULT_CHAT_MODEL,
	modelsByProvider,
} from "@/ai/models";
import type { Attachment, ChatMessage } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
	PromptInput,
	PromptInputSubmit,
	PromptInputTextarea,
	PromptInputToolbar,
	PromptInputTools,
} from "@/components/elements/prompt-input";
import { ArrowUpIcon, LoaderIcon, PaperclipIcon, StopIcon } from "@/components/icons";
import { PreviewAttachment } from "@/components/chat/preview-attachment";

import { SuggestedActions } from "@/components/chat/suggested-actions";


const PHOTO_KINDS = ["image/jpeg", "image/png", "image/webp"];



/*
 * Custom ease-out curve — same as artifact-actions toolbar.
 * See: https://easing.dev — cubic-bezier(0.23, 1, 0.32, 1)
 */
const EASE_OUT = "cubic-bezier(0.23,1,0.32,1)";






function setCookie(name: string, value: string) {
	const maxAge = 60 * 60 * 24 * 365; // 1 year
	// biome-ignore lint/suspicious/noDocumentCookie: needed for client-side cookie setting
	document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAge}`;
}






// True while the last reply has called the harness and not heard back yet.
// (Exported for tests/unit/stop-button.test.ts.)
export function harnessIsPending(messages: UIMessage[]) {
	const last = messages.at(-1);
	if (!last || last.role !== "assistant") {
		return false;
	}
	return last.parts.some((part) => {
		if (part.type !== "tool-harnessInterface") {
			return false;
		}
		const state = (part as { state?: string }).state;
		return state !== "output-available" && state !== "output-error";
	});
}






// A place for a new section, chosen with Sections mode's "+", describes
// itself starting with these words (bridge-script.ts).
const NEW_SECTION_MARK = "New section position";








function PureMultimodalInput(
	{
		chatId,
		codeSnippet,
		input,
		setInput,
		status,
		stop,
		attachments,
		setAttachments,
		messages,
		setMessages,
		sendMessage,
		setCodeSnippet,
		setSourceLocation, 
		className,
		selectedModelId,
		onModelChange,
		repoName,
		editPost,
	}: {

		// The selection is on a blog post: a button beside the "selected"
		// tag opens the post's own editor (see previewPost in chat.tsx).
		editPost?: { title: string; onEdit: () => void } | null;
		chatId: string;
		codeSnippet?: string;
		input: string;
		setInput: Dispatch<SetStateAction<string>>;
		status: UseChatHelpers<ChatMessage>["status"];
		stop: () => void;
		attachments: Attachment[];
		setAttachments: Dispatch<SetStateAction<Attachment[]>>;
		messages: UIMessage[];
		setMessages: UseChatHelpers<ChatMessage>["setMessages"];
		sendMessage: UseChatHelpers<ChatMessage>["sendMessage"];
		setCodeSnippet?: Dispatch<SetStateAction<string>>;
		setSourceLocation?: Dispatch<SetStateAction<any>>;
		className?: string;
		selectedModelId: string;
		onModelChange?: (modelId: string) => void;
		repoName: string | undefined;
	}
) {


	// While a change, publish or discard is in flight on this site, new
	// changes are paused: a second run would only be refused by the lock.
	const { busy: siteBusy, refresh: refreshRunStatus } = useRunStatus(repoName);

	// This chat starting or finishing a response is when the answer changes.
	useEffect(() => {
		refreshRunStatus();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [status]);




	// ============================================
	// Stop button
	// ============================================
	// Replaces the send button while a response is in flight. One click stops
	// the harness, undoes the unfinished change in the sandbox and ends the
	// orchestrator's reply. (It took over from the "Cancel change" button
	// that used to be in the artifact actions bar.)
	//
	// The server keeps a response going after the browser stops listening, so
	// closing the stream here is not enough to stop a change. Two cases:
	//   - The reply has called the harness: the change is stopped and undone
	//     (asking again every couple of seconds if it has not started yet).
	//     The orchestrator is told "cancelled", says so in a line and
	//     finishes by itself, so the cancellation is saved in the chat and
	//     the "Making your change…" label does not get stuck.
	//   - The reply is only text so far: it is cut off here, and the site is
	//     watched for a few seconds in case a change starts anyway.
	const [isCancelling, setIsCancelling] = useState(false);
	const statusRef = useRef(status);
	statusRef.current = status;


	const requestStop = async () => {
		const response = await fetch("/api/devenv/stop", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ repoName }),
		});
		const result = await response.json().catch(() => ({}));
		if (!response.ok) {
			throw new Error(result.error || "Could not stop the change.");
		}
		//console.log("---------- Stop Button: ", result);
		return result as { running?: boolean; stopped?: boolean; restored?: boolean; busyWith?: string };
	};


	const stopReply = () => {
		stop();
		setMessages((current) => current);
	};


	const cancelRun = async () => {
		if (isCancelling) {
			return;
		}
		// No site, so there is no harness: only the reply to stop.
		if (!repoName) {
			stopReply();
			return;
		}
		setIsCancelling(true);
		const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		try {


			if (harnessIsPending(messages)) {
				for (let waited = 0; waited < 40000 && statusRef.current !== "ready"; waited += 3000) {
					const result = await requestStop();
					if (result.stopped) {
						toast.success(
							result.restored
								? "Stopped. Your site is back to how it was before that change."
								: "Stopped. You can make a new change now."
						);
						break;
					}
					if (result.busyWith) {
						toast.info("A publish or discard is finishing. Try again in a moment.");
						break;
					}
					// Not started yet: it is still getting ready. Ask again.
					await wait(2000);
				}
				// The orchestrator now hears "cancelled" and wraps up. If it
				// has not finished after a while, cut the reply off.
				for (let waited = 0; waited < 15000 && statusRef.current !== "ready"; waited += 500) {
					await wait(500);
				}
				if (statusRef.current !== "ready") {
					stopReply();
				}
				return;
			}


			stopReply();
			// The reply is stopped, so give the send button back now. The
			// rest happens in the background.
			setIsCancelling(false);
			const result = await requestStop();
			if (result.stopped) {
				toast.success("Stopped. Your site is back to how it was before that change.");
				return;
			}
			if (result.busyWith) {
				return;
			}
			// No change was running, but the server may still start one.
			// Watch for it, unless the user sends something new.
			for (const delay of [3000, 5000, 8000, 10000]) {
				await wait(delay);
				if (statusRef.current !== "ready") {
					break;
				}
				const latest = await refreshRunStatus();
				if (latest?.busy && latest.activity === "change") {
					const late = await requestStop();
					if (late.stopped) {
						toast.success("Stopped. Your site is back to how it was before that change.");
						break;
					}
				}
			}
		} catch (error) {
			stopReply();
			toast.error(error instanceof Error ? error.message : "Could not stop the change.");
		} finally {
			setIsCancelling(false);
			refreshRunStatus();
		}
	};




	const fileInputRef = useRef<HTMLInputElement>(null);
	const hasAutoFocused = useRef(false);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const { width } = useWindowSize();

	const adjustHeight = useCallback(() => {
		if (textareaRef.current) {
			textareaRef.current.style.height = "44px";
		}
	}, []);

	useEffect(() => {
		if (textareaRef.current) {
			adjustHeight();
		}
	}, [adjustHeight]);

	useEffect(() => {
		if (!hasAutoFocused.current && width) {
			const timer = setTimeout(() => {
				textareaRef.current?.focus();
				hasAutoFocused.current = true;
			}, 100);
			return () => clearTimeout(timer);
		}
	}, [width]);

	const [localStorageInput, setLocalStorageInput] = useLocalStorage(
		"input",
		""
	);

	useEffect(() => {
		if (textareaRef.current) {
			const domValue = textareaRef.current.value;
			// Prefer DOM value over localStorage to handle hydration
			const finalValue = domValue || localStorageInput || "";
			setInput(finalValue);
			adjustHeight();
		}
		// Only run once after hydration
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [adjustHeight, localStorageInput, setInput]);

	useEffect(() => {
		setLocalStorageInput(input);
	}, [input, setLocalStorageInput]);

	const handleInput = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
		setInput(event.target.value);
	};


	// Send what is in the box, then empty it. Called by the form's onSubmit
	// once its checks pass. Attached images used to be added to the site
	// here first and sent as file parts before the text (sendPhoto, removed
	// with the photo upload code); only the text is sent now.
	const submitForm = useCallback(() => {

		window.history.pushState({}, "", `/dashboard/chat/${chatId}?site=${repoName}`);

		sendMessage({
			role: "user",
			parts: [
				{
					type: "text",
					text: input,
				},
			],
		});

		setAttachments([]);
		setLocalStorageInput("");
		adjustHeight();
		setInput("");

		if (width && width > 768) {
			textareaRef.current?.focus();
		}
	}, [
		input,
		setInput,
		sendMessage,
		setAttachments,
		setLocalStorageInput,
		width,
		chatId,
		adjustHeight,
		repoName,
	]);

	const handleFileChange = useCallback(
		async (event: ChangeEvent<HTMLInputElement>) => {
			// So the same file can be chosen again after it is removed.
			event.target.value = "";
		},[]
	);

	const handlePaste = useCallback(
		async (event: ClipboardEvent) => {
			const items = event.clipboardData?.items;
			if (!items) {
				return;
			}

			const imageItems = Array.from(items).filter((item) =>
				item.type.startsWith("image/")
			);

			if (imageItems.length === 0) {
				return;
			}

			// Prevent default paste behavior for images
			event.preventDefault();
		},[]
	);

	// Add paste event listener to textarea
	useEffect(() => {
		const textarea = textareaRef.current;
		if (!textarea) {
			return;
		}

		textarea.addEventListener("paste", handlePaste);
		return () => textarea.removeEventListener("paste", handlePaste);
	}, [handlePaste]);

	return (
		<div className={cn("relative flex w-full min-w-0 flex-col gap-4 rounded-xl", className)}>
			{messages.length === 0 && attachments.length === 0 && (	
					<SuggestedActions
						chatId={chatId}
						sendMessage={sendMessage}
						repoName={repoName}
					/>
				)
			}

			<input
				accept={PHOTO_KINDS.join(",")}
				className="pointer-events-none fixed -top-4 -left-4 size-0.5 opacity-0"
				data-testid="attachments-input"
				multiple
				onChange={handleFileChange}
				ref={fileInputRef}
				tabIndex={-1}
				type="file"
			/>

			{siteBusy && status === "ready" && (
				<p
					className="px-1 pb-1.5 text-xs text-muted-foreground"
					data-testid="site-busy-notice"
				>
					A change is running on this site. New changes and publishing are
					paused until it finishes.
				</p>
			)}

			<PromptInput
				className={cn(
					"rounded-xl border border-border bg-background p-3",
					"transition-[border-color,box-shadow] duration-150",
					"focus-within:border-border hover:border-muted-foreground/50",
				)}
				style={{ transitionTimingFunction: EASE_OUT }}
				// An image dropped on the message box is attached, like a paste.
				onDragOver={(event) => {
					if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) {
						event.preventDefault();
					}
				}}
				onDrop={(event) => {
					const files = Array.from(event.dataTransfer?.files ?? []);
					if (files.length > 0) {
						event.preventDefault();
					}
				}}
				onSubmit={async (event) => {
					event.preventDefault();
					if (!input.trim() && attachments.length === 0) {
						return;
					}
					if (status !== "ready") {
						toast.error("Please wait for the model to finish its response!");
						return;
					}
					// Ask again right before sending: another tab or person may
					// have started a change since the last check.
					if (siteBusy || (await refreshRunStatus())?.busy) {
						toast.error("A change is already running on this site. Wait for it to finish.");
						return;
					}
					submitForm();
				}}
			>
				{(codeSnippet || attachments.length > 0) && (
					// With the colour bar the row wraps, so the bar gets a line
					// to itself (it is a sentence with buttons; beside the
					// "selected" tag it was squeezed into a narrow column).
					<div className={cn("flex min-w-0 flex-row items-end gap-2 overflow-x-auto")}>
						{codeSnippet && (
							<div
								className={cn(
									"flex shrink-0 flex-row items-center gap-1.5",
									"rounded-lg border border-border bg-muted/50 px-2.5 py-1.5",
									"text-xs text-muted-foreground",
									"animate-in fade-in slide-in-from-left-1 duration-200",
								)}
								data-testid="code-snippet-preview"
							>
								<CodeIcon className="size-3.5 text-muted-foreground/70" />
								{/* A section picked in Sections mode describes itself
								    starting with these words (bridge-script.ts). */}
								<span className="font-medium">
									{codeSnippet.startsWith(NEW_SECTION_MARK)
										? "New section goes here"
										: codeSnippet.startsWith("Page section ") ? "Section selected" : "Part of your site selected"}
								</span>
								<button
									className={cn(
										"ml-0.5 rounded-sm p-0.5",
										"transition-[transform,background-color,color] duration-100",
										"hover:bg-muted-foreground/20 hover:text-foreground",
										"active:scale-[0.95]",
									)}
									style={{ transitionTimingFunction: EASE_OUT }}
									onClick={(e) => {
										e.preventDefault();
										setCodeSnippet?.("");
										setSourceLocation?.(null);
									}}
									type="button"
								>
									<XIcon className="size-3" />
								</button>
							</div>
						)}

						{/* The selection is on a blog post, which can be edited
						    directly: no assistant. */}
						{codeSnippet && editPost && (
							<button
								className={cn(
									"flex shrink-0 flex-row items-center gap-1.5",
									"rounded-lg border border-border bg-background px-2.5 py-1.5",
									"text-xs font-medium text-foreground",
									"transition-[transform,background-color] duration-150 hover:bg-muted active:scale-[0.97]",
									"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
									"animate-in fade-in slide-in-from-left-1 duration-200",
								)}
								data-testid="edit-post-chip"
								onClick={(e) => {
									e.preventDefault();
									editPost.onEdit();
								}}
								style={{ transitionTimingFunction: EASE_OUT }}
								title={`This is a blog post. Edit "${editPost.title}" directly, without the assistant.`}
								type="button"
							>
								<PenLine className="size-3.5" />
								Edit this post
							</button>
						)}

						{(attachments.length > 0) && (
							<div
								className="flex shrink-0 flex-row items-end gap-2"
								data-testid="attachments-preview"
							>
								{attachments.map((attachment) => (
									<PreviewAttachment
										attachment={attachment}
										key={attachment.url}
										onRemove={() => {
											setAttachments((currentAttachments) =>
												currentAttachments.filter((a) => a.url !== attachment.url)
											);
											if (fileInputRef.current) {
												fileInputRef.current.value = "";
											}
										}}
									/>
								))}
							</div>
						)}
					</div>
				)}


				<div className="flex flex-row items-start gap-1 sm:gap-2">
					<PromptInputTextarea
						className="grow resize-none border-0! border-none! bg-transparent p-2 text-base outline-none ring-0 [-ms-overflow-style:none] [scrollbar-width:none] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 [&::-webkit-scrollbar]:hidden"
						data-testid="multimodal-input"
						disableAutoResize={true}
						maxHeight={200}
						minHeight={44}
						onChange={handleInput}
						placeholder={"Send a message..."}
						ref={textareaRef}
						rows={1}
						value={input}
					/>
				</div>
				{/* The paperclip sits at the left edge and Send at the right: the
				    toolbar spans the box and spreads its two children apart. (It
				    was "float-right", from when Send was its only child; with the
				    paperclip back, that put the paperclip right beside Send.) */}
				<PromptInputToolbar className="border-top-0! border-t-0! p-0 shadow-none dark:border-0 dark:border-transparent!

						w-full
					"
				>
					
					
					{/* Add an image for the website (see "Images for the website").
					    The model picker that sat beside it stays commented out
					    below. */}
					<PromptInputTools className="gap-0 sm:gap-0.5">
						<AttachmentsButton
							fileInputRef={fileInputRef}
							selectedModelId={selectedModelId}
							status={status}
						/>
					</PromptInputTools>

					{/*
					<PromptInputTools className="gap-0 sm:gap-0.5">
						<AttachmentsButton
							fileInputRef={fileInputRef}
							selectedModelId={selectedModelId}
							status={status}
						/>
						<ModelSelectorCompact
							onModelChange={onModelChange}
							selectedModelId={selectedModelId}
						/>
					</PromptInputTools>
					*/}


					{/*status === "submitted" ? (*/}
					{status === "submitted" || status === "streaming" || isCancelling ? (
						<StopButton isStopping={isCancelling} onStop={cancelRun} setMessages={setMessages} stop={stop} />
					) : (
						<PromptInputSubmit
							className={cn(
								"size-8 rounded-full",
								"bg-primary text-primary-foreground",
								"transition-[transform,background-color,opacity] duration-150",
								"hover:bg-primary/90",
								"active:scale-[0.93]",
								"disabled:opacity-40 disabled:pointer-events-none",
							)}
							style={{ transitionTimingFunction: EASE_OUT }}
							data-testid="send-button"
							disabled={!input.trim() || siteBusy}
							status={status}
						>
							<ArrowUpIcon size={14} />
						</PromptInputSubmit>
					)}


				</PromptInputToolbar>
			</PromptInput>
		</div>
	);
}






export const MultimodalInput = memo(
	PureMultimodalInput,
	(prevProps, nextProps) => {
		if (prevProps.input !== nextProps.input) {
			return false;
		}
		if (prevProps.status !== nextProps.status) {
			return false;
		}
		if (!equal(prevProps.attachments, nextProps.attachments)) {
			return false;
		}
		if (prevProps.selectedModelId !== nextProps.selectedModelId) {
			return false;
		}
		if (prevProps.codeSnippet !== nextProps.codeSnippet) {
			return false;
		}
		// The "Edit this post" button beside a selection.
		if (prevProps.editPost?.title !== nextProps.editPost?.title) {
			return false;
		}
		// The stop button needs to know when the harness has been called.
		if (harnessIsPending(prevProps.messages) !== harnessIsPending(nextProps.messages)) {
			return false;
		}

		return true;
	}
);






function PureAttachmentsButton(
	{
		fileInputRef,
		status,
		selectedModelId,
	}: {
		fileInputRef: React.MutableRefObject<HTMLInputElement | null>;
		status: UseChatHelpers<ChatMessage>["status"];
		selectedModelId: string;
	}
) {
	const isReasoningModel = selectedModelId.includes("reasoning") || selectedModelId.includes("think");

	return (
		<button
			type="button"
			className={cn(
				"inline-flex items-center justify-center",
				"size-8 rounded-lg",
				"text-muted-foreground",
				"transition-[transform,background-color,color,opacity] duration-150",
				"hover:bg-muted hover:text-foreground",
				"active:scale-[0.93]",
				"disabled:pointer-events-none disabled:opacity-40",
				"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
			)}
			style={{ transitionTimingFunction: EASE_OUT }}
			aria-label="Add an image for your website"
			data-testid="attachments-button"
			disabled={status !== "ready" || isReasoningModel}
			title="Add an image for your website"
			onClick={(event) => {
				event.preventDefault();
				fileInputRef.current?.click();
			}}
		>
			<PaperclipIcon size={14} style={{ width: 14, height: 14 }} />
		</button>
	);
}






const AttachmentsButton = memo(PureAttachmentsButton);






function PureModelSelectorCompact(
	{
		selectedModelId,
		onModelChange,
	}: {
		selectedModelId: string;
		onModelChange?: (modelId: string) => void;
	}
) {

	const [open, setOpen] = useState(false);

	const selectedModel =
		chatModels.find((m) => m.id === selectedModelId) ??
		chatModels.find((m) => m.id === DEFAULT_CHAT_MODEL) ??
		chatModels[0];

	const [provider] = selectedModel.id.split("/dashboard/chat");

	// Provider display names
	const providerNames: Record<string, string> = {
		anthropic: "Anthropic",
		openai: "OpenAI",
		google: "Google",
		xai: "xAI",
		reasoning: "Reasoning",
	};

	return (
		<ModelSelector onOpenChange={setOpen} open={open}>
			<ModelSelectorTrigger asChild>
				<button
					type="button"
					className={cn(
						"inline-flex items-center justify-between",
						"h-8 w-[200px] rounded-lg px-2",
						"text-sm text-muted-foreground",
						"transition-[transform,background-color,color] duration-150",
						"hover:bg-muted hover:text-foreground",
						"active:scale-[0.97]",
						"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
					)}
					style={{ transitionTimingFunction: EASE_OUT }}
				>
					{provider && <ModelSelectorLogo provider={provider} />}
					<ModelSelectorName>
						{selectedModel.name}
					</ModelSelectorName>
				</button>
			</ModelSelectorTrigger>
			<ModelSelectorContent>
				<ModelSelectorInput placeholder="Search models..." />
				<ModelSelectorList>
					{Object.entries(modelsByProvider).map(
						([providerKey, providerModels]) => (
							<ModelSelectorGroup
								heading={providerNames[providerKey] ?? providerKey}
								key={providerKey}
							>
								{providerModels.map((model) => {
									const logoProvider = model.id.split("/dashboard/chat")[0];
									return (
										<ModelSelectorItem
											key={model.id}
											onSelect={() => {
												onModelChange?.(model.id);
												setCookie("chat-model", model.id);
												setOpen(false);
											}}
											value={model.id}
										>
											<ModelSelectorLogo provider={logoProvider} />
											<ModelSelectorName>{model.name}</ModelSelectorName>
											{model.id === selectedModel.id && (
												<CheckIcon className="ml-auto size-4" />
											)}
										</ModelSelectorItem>
									);
								})}
							</ModelSelectorGroup>
						)
					)}
				</ModelSelectorList>
			</ModelSelectorContent>
		</ModelSelector>
	);
}






const ModelSelectorCompact = memo(PureModelSelectorCompact);






function PureStopButton(
	{
		stop,
		setMessages,
		onStop,
		isStopping,
	}: {
		stop: () => void;
		setMessages: UseChatHelpers<ChatMessage>["setMessages"];
		// Stops the harness, undoes the unfinished change and ends the reply.
		onStop?: () => void;
		isStopping?: boolean;
	}
) {
	return (
		<button
			type="button"
			className={cn(
				"inline-flex items-center justify-center",
				"size-8 rounded-full",
				"bg-foreground text-background",
				"transition-[transform,background-color,opacity] duration-150",
				"hover:bg-foreground/90",
				"active:scale-[0.93]",
				"disabled:pointer-events-none disabled:opacity-40",
				"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
			)}
			style={{ transitionTimingFunction: EASE_OUT }}
			data-testid="stop-button"
			aria-label="Stop and undo this change"
			title="Stop and undo this change"
			disabled={isStopping}
			onClick={(event) => {
				event.preventDefault();
				if (onStop) {
					onStop();
					return;
				}
				stop();
				setMessages((messages) => messages);
			}}
		>
			{isStopping ? (
				<span className="animate-spin">
					<LoaderIcon size={14} />
				</span>
			) : (
				<StopIcon size={14} />
			)}
		</button>
	);
}






const StopButton = memo(PureStopButton);







