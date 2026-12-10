"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { unstable_serialize } from "swr/infinite";

import type { Vote } from "@/lib/db/schema";
import { ChatSDKError } from "@/lib/errors";
import type { Attachment, ChatMessage } from "@/lib/types";
import {
	cn,
	fetcher,
	fetchWithErrorHandlers,
	generateUUID, 
} from "@/lib/utils";
import { useAutoResume } from "@/hooks/use-auto-resume";
import { RendererV2 } from "@/services/renderer/rendererV2";
import { Messages } from "@/components/chat/messages";
import { MultimodalInput } from "@/components/chat/multimodal-input";

import { ArtifactActions } from "@/components/chat/artifact-actions";
import { siteHistoryKey } from "@/hooks/use-site-history";
import {
	DEFAULT_PREVIEW_SPLIT,
	PreviewResizeHandle,
	resolveChatWidth,
	type PreviewSplit,
} from "@/components/chat/preview-resize-handle";

import { DashboardHeaderActions, DashboardHeaderSiteMenu } from "@/components/chat/dashboard-header-actions";


import Link from "next/link";

import { useDataStream } from "@/components/data-stream-provider";

import { getRepoChatHistoryPaginationKey } from "@/lib/chat/repo-history-key";
import { toast } from "@/components/toast";






type SourceLocation = {
	fileName: string;
	lineNumber: number;
	columnNumber: number;
	componentName?: string;
};


export function Chat(
	{
		chatId,
		initialMessages,
		initialChatModel,
		autoResume
	}: {
		chatId: string;
		initialMessages: ChatMessage[];
		initialChatModel: string;
		autoResume: boolean;
	}
) {


	const repoName = "new-test-repo";






	const router = useRouter();
	const { setDataStream } = useDataStream();
	const { mutate } = useSWRConfig();
	const searchParams = useSearchParams();
	const query = searchParams.get("query");

	const [input, setInput] = useState<string>("");
	const [codeSnippet, setCodeSnippet] = useState("");
	const [sourceLocation, setSourceLocation] = useState<SourceLocation | null>(null);
	// What the preview said about the selected element's colours when it
	// was picked: what the message box's colour panel shows.

	const codeSnippetRef = useRef(codeSnippet);
	// A new section being built (Sections mode's "+"): where the place that
	// is selected now will put it in the page's list of sections, and the
	// same for the request that was last sent. See the effect on renderStatus.
	const insertIndexRef = useRef<number | null>(null);
	const sentInsertIndexRef = useRef<number | null>(null);
	const sourceLocationRef = useRef(sourceLocation);

	const [selectedModelId, setSelectedModelId] = useState(initialChatModel);
	const [hasAppendedQuery, setHasAppendedQuery] = useState(false);

	// Arriving from the pages panel's "Design page" / "Design in editor"
	// (?page=<address>&title=<name>): a starter line goes in the message box
	// for the user to finish and send. It is never sent from here (unlike
	// ?query=, which sends at once and spends credits): the address bar is
	// not a place a message may be sent from. Only into an empty box (a
	// draft already there is kept) of a chat with no messages yet.
	//
	// No "ran once" guard on purpose: the message box restores its own draft
	// in an effect of its own when it mounts (multimodal-input.tsx), and in
	// development React runs mount effects twice, so that restore came after
	// a guarded prefill and emptied the box again. This effect only runs
	// when the address changes, so a box the user clears stays clear.
	const designPage = searchParams.get("page");
	const designTitle = searchParams.get("title");
	// The starter line for a page, into the message box. The box's draft is
	// kept across chats, so a starter line for another page may still be in
	// it, untouched: that one is replaced. Anything the user typed
	// themselves is left alone.
	const prefillDesign = (page: string, title: string | null) => {
		const name = (title ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
		const starter = name ? `Design the ${name} page (${page}): ` : `Design the page at ${page}: `;
		const untouchedStarter = (value: string) => /^Design the (.+ page \(\/.*\)|page at \/.*): $/.test(value);
		setInput((current) => (!current || untouchedStarter(current) ? starter : current));
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: prefillDesign only uses setInput, which never changes.
	useEffect(() => {
		if (!designPage || !designPage.startsWith("/") || designPage.length > 500) {
			return;
		}
		if (initialMessages.length > 0) {
			return;
		}
		prefillDesign(designPage, designTitle);
	}, [designPage, designTitle, initialMessages.length]);


	// ============================================
	// Pages, from the site's name in the header
	// ============================================
	// Hovering the site's name in the breadcrumb shows a card with "New
	// page" (see <DashboardHeaderSiteMenu/> below), which opens the pages
	// panel in a dialog, the same one as on the site's dashboard, in
	// its editor mode. A page picked or added there is shown in the preview
	// of this chat: nothing starts a new chat. A page just added also gets
	// its starter line in the message box, unsent.

	// The page the preview shows ("/services/"; null: the home page), and a
	// count that moves each time one is asked for (see RendererV2's pathToken).
	// It can start on a page: ?preview=/address/ ("Open in editor" on the
	// dashboard's list of blog posts). Unlike ?page=, nothing is written
	// into the message box.
	const [previewPath, setPreviewPath] = useState<string | null>(() => {
		const wanted = searchParams.get("preview");
		return wanted && wanted.startsWith("/") && !wanted.startsWith("//") && wanted.length <= 500 ? wanted : null;
	});
	const [previewPathToken, setPreviewPathToken] = useState(0);

	// The blog post the preview is on, if it is on one (told by
	// <BlogPostEditor/>), and a count that opens its edit dialog. For the
	// "Edit this post" button in the message box: the pill on the preview hides
	// while the picker is on, so a selection on a post gets the button instead.
	const [attachments, setAttachments] = useState<Attachment[]>([]);
	const currentModelIdRef = useRef(selectedModelId);

	const [isWebMode, setIsWebMode] = useState(true);
	const [reactGrabActive, setReactGrabActive] = useState(false);
	// SEO mode: the picker with a card that follows the mouse and shows the
	// hovered element's SEO details (see bridge-script.ts). It only exists
	// while the picker is on, so the picker turning off ends it.
	const [seoMode, setSeoMode] = useState(false);
	// Sections mode: whole page sections are outlined in the preview and a
	// click selects one (see "Sections mode" in bridge-script.ts). It is its
	// own mode beside the picker, not a kind of picking: the picker is off
	// while it is on, and turning the picker on ends it.
	const [sectionsMode, setSectionsMode] = useState(false);
	useEffect(() => {
		if (reactGrabActive) {
			setSectionsMode(false);
		}
	}, [reactGrabActive]);
	// Escape leaves Sections mode. The preview handles the key when it has
	// the keyboard (bridge-script.ts); this is for when the editor has it,
	// which is usual: the mode is turned on with a click out here.
	useEffect(() => {
		if (!sectionsMode) {
			return;
		}
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setSectionsMode(false);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [sectionsMode]);
	useEffect(() => {
		if (!reactGrabActive) {
			setSeoMode(false);
		}
	}, [reactGrabActive]);
	const [refreshToken, setRefreshToken] = useState(0);
	// A page tool is open (Open Graph, Accessibility Audit, Layout Shift):
	// its panel takes the place of the conversation, beside the preview
	// (components/chat/page-tools.tsx).

	// A tool asked for the colour picker on the element it is selecting
	// (hard-to-read text): counted up, and the message box opens the picker
	// when the selection arrives.


	const [renderStatus, setRendererStatus] = useState(undefined);
	const [branchValue, setBranchValue] = useState("");


	useEffect(() => {
		//console.log("Branch Value: ", branchValue)
		console.log("----- Code Snippet: ", codeSnippet);
		console.log("----- Source Location: ", sourceLocation)
	}, [branchValue, codeSnippet, sourceLocation])










	// Handle browser back/forward navigation
	useEffect(() => {

		const handlePopState = () => {
			router.refresh();
		};

		window.addEventListener("popstate", handlePopState);

		return () => window.removeEventListener("popstate", handlePopState);

	}, [router]);


	useEffect(() => {
		currentModelIdRef.current = selectedModelId;
	}, [selectedModelId]);


	// The transport's prepareSendMessagesRequest is created once, so it reads
	// the selection through refs; keep them current or the request sends the
	// initial "" / null.
	useEffect(() => {
		codeSnippetRef.current = codeSnippet;
	}, [codeSnippet]);


	useEffect(() => {
		sourceLocationRef.current = sourceLocation;
	}, [sourceLocation]);


	const {
		messages,
		setMessages,
		sendMessage,
		status,
		stop,
		regenerate,
		resumeStream,
	} = useChat<ChatMessage>({
		id: chatId,
		messages: initialMessages,
		generateId: generateUUID,

		sendAutomaticallyWhen: ({ messages: currentMessages }) => {
			const lastMessage = currentMessages.at(-1);
			const shouldContinue =
				lastMessage?.parts?.some(
					(part) =>
						"state" in part &&
						part.state === "approval-responded" &&
						"approval" in part &&
						(part.approval as { approved?: boolean })?.approved === true
				) ?? false;
			return shouldContinue;
		},

		transport: new DefaultChatTransport({
			api: "/api/chat",
			fetch: fetchWithErrorHandlers,
			prepareSendMessagesRequest(request) {
				const lastMessage = request.messages.at(-1);
				const isToolApprovalContinuation =
					lastMessage?.role !== "user" ||
					request.messages.some((msg) =>
						msg.parts?.some((part) => {
							const state = (part as { state?: string }).state;
							return (
								state === "approval-responded" || state === "output-denied"
							);
						})
					);
				// A new message going out with a place for a new section
				// selected: remembered, so the preview can show "Building
				// your section…" there and point the section out when done.
				if (!isToolApprovalContinuation) {
					sentInsertIndexRef.current = codeSnippetRef.current.startsWith("New section position") ? insertIndexRef.current : null;
				}
				return {
					body: {
						id: request.id,
						...(isToolApprovalContinuation
							? { messages: request.messages }
							: { message: lastMessage }),
						repoName,
						selectedChatModel: currentModelIdRef.current,
						selectedCodeSnippet: codeSnippetRef.current,
						selectedSourceLocation: sourceLocationRef.current,
						...request.body,
					},
				};
			},
		}),

		onData: (dataPart) => {
			setDataStream((ds) => (ds ? [...ds, dataPart] : []));

			// The selection is consumed once the harness picks it up. Other
			// data parts (e.g. data-chat-title) must not clear it.
			if (dataPart.type === "data-harness-interface") {
				setCodeSnippet("");
				setSourceLocation(null);
			}
		},

		onFinish: () => {
			if (repoName) {
				mutate(
					unstable_serialize(getRepoChatHistoryPaginationKey(repoName))
				);
			}
			// A harness run may have added a step to undo.
			if (repoName) {
				mutate(siteHistoryKey(repoName));
			}
		},

		onError: (error) => {
			if (error instanceof ChatSDKError) {
				toast({
					type: "error",
					description: error.message,
				});
			} else {
				// An error from the response stream itself (the model call
				// failed part-way). Without this the user just saw an empty reply.
				toast({
					type: "error",
					description: error.message || "Something went wrong and the assistant could not answer. Please try again.",
				});
			}
		},
	});





	
	useEffect(() => {

		//console.log("---------- Effect 1 --- A ran");

		if (query && !hasAppendedQuery) {

			//console.log("---------- Effect 1 --- B ran");

			sendMessage({
				role: "user",
				parts: [{ 
					type: "text", 
					text: query 
				}],
			});

			setHasAppendedQuery(true);

			window.history.replaceState(
				{},
				"",
				`/dashboard/chat/${chatId}?site=${repoName}`
			);

		}
	}, [query, sendMessage, hasAppendedQuery, chatId, repoName]);






	const { 
		data: votes 
	} = useSWR<Vote[]>(
		messages.length >= 2 ? `/api/vote?chatId=${chatId}` : null,
		fetcher
	);


	useAutoResume({
		autoResume,
		initialMessages,
		resumeStream,
		setMessages,
	});


	// Listen for code snippet selections from the renderer iframe
	useEffect(() => {

		const clearClipboard = () => {
			// Best-effort. May reject with "Document is not focused" because the
			// grab happens inside the (focused) iframe; the fallback covers some
			// of those cases.
			try {
				window.focus();
			} catch {}

			if (navigator.clipboard?.writeText) {
				navigator.clipboard.writeText("").catch(() => {
					try {
						const ta = document.createElement("textarea");
						ta.value = "";
						ta.setAttribute("aria-hidden", "true");
						ta.style.position = "fixed";
						ta.style.left = "-9999px";
						document.body.appendChild(ta);
						ta.select();
						document.execCommand("copy");
						ta.remove();
					} catch {}
				});
			}
		};

		const handleMessage = (event: any) => {
			// Sections mode ended inside the preview (Escape, or a section
			// was picked): the button follows.
			if (event.data?.type === "HARNESS_SECTIONS_STATE" && event.data.value === false) {
				setSectionsMode(false);
			}

			if (event.data?.type === "PLAIN_TEXT_CONTENT") {
				// A place for a new section carries where the section will be
				// in the page's list (see "A new section being built" below).
				insertIndexRef.current = Number.isInteger(event.data.insertIndex) && event.data.insertIndex >= 0 ? event.data.insertIndex : null;
				setCodeSnippet(event.data.value ?? "");
				setSourceLocation(event.data.sourceLocation ?? null);
				clearClipboard();
			}

			// The card in the preview could not change an image's alt text, or
			// an element's own text, directly and the user asked for the
			// assistant. The request is written into
			// the message box, not sent: the preview runs the site's own
			// scripts, so nothing from it may spend credits by itself. The
			// image is still the selected element, so the request goes out
			// with it when the user presses send.
			if (event.data?.type === "HARNESS_EDIT_ASSIST") {
				const fromPreview = Array.from(document.querySelectorAll("iframe")).some((frame) => frame.contentWindow === event.source);
				const request = event.data.value ?? {};
				// A photo drawn as a CSS background has no alt text to change:
				// the request is to make it a real image. Only the file's name
				// comes from the preview, and only a plain one is used.
				if (fromPreview && request.kind === "background" && typeof request.next === "string") {
					const file = request.next.trim().slice(0, 120);
					if (/^[\w.%() -]+$/.test(file)) {
						setInput(`In the part I selected, the photo ${file} is a background, so it has no alt text. Make it a real image with alt text, and keep the section looking the same.`);
					}
					return;
				}
				if (!fromPreview || (request.kind !== "alt" && request.kind !== "text") || typeof request.next !== "string") {
					return;
				}
				const limit = request.kind === "text" ? 1000 : 300;
				const wanted = request.next.replace(/\s+/g, " ").trim().slice(0, limit);
				if (!wanted) {
					return;
				}
				const current = typeof request.current === "string" ? request.current.replace(/\s+/g, " ").trim().slice(0, limit) : "";
				if (request.kind === "text") {
					if (current) {
						setInput(`Change the text "${current}" to: "${wanted}"`);
					}
					return;
				}
				// Named by its current text: the picker often selects the layer
				// over an image, not the image itself.
				setInput(
					current
						? `Change the alt text "${current}" to: "${wanted}"`
						: `Add this alt text to the image in the part I selected: "${wanted}"`
				);
			}
		};

		window.addEventListener("message", handleMessage);

		return () => window.removeEventListener("message", handleMessage);

	}, []);


	// Clear react grab mode when a code snippet is selected
	useEffect(() => {

		if (codeSnippet) {
			setReactGrabActive(false);
			// A section was picked (or an element): Sections mode is done too.
			setSectionsMode(false);
		}

		//console.log("---------- Code Snippet: ", codeSnippet)

	}, [codeSnippet]);









	// ============================================
	// Reload the preview after a change to the site's content data
	// ============================================
	// A change to a page file hot-reloads in the preview by itself. A change
	// to a content data file does not: a migrated page-builder page is drawn
	// from one, and the preview goes on showing the old page until it is
	// loaded again (seen with a new section added to such a page: "take a
	// look at the preview" while the preview had not changed). So when a run
	// finishes having changed anything under content/, the preview is loaded
	// again, on the page it is showing.
	const previousRenderStatus = useRef(renderStatus);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when a run's status changes, and reads the messages as they are then
	useEffect(() => {

		// (renderStatus is typed from its first value, undefined; it holds the
		// harness status a message reports: "loading", "done" or "error".)
		const was = previousRenderStatus.current as string | undefined;
		const now = renderStatus as string | undefined;
		previousRenderStatus.current = renderStatus;

		const toPreview = (message: unknown) => document.querySelector("iframe")?.contentWindow?.postMessage(message, "*");


		// ---- A new section being built ----
		// The request that is running was sent with a place for a new section
		// selected: the preview shows "Building your section…" there until
		// the run ends, however it ends.
		const insertIndex = sentInsertIndexRef.current;
		if (now === "loading" && was !== "loading" && insertIndex !== null) {
			toPreview({ type: "HARNESS_SECTION_BUILDING", value: true });
		}
		if (was === "loading" && now !== "loading") {
			toPreview({ type: "HARNESS_SECTION_BUILDING", value: false });
		}


		// Only a run that was seen running: not an old chat opening on "done".
		if (was !== "loading" || now !== "done") {
			return;
		}

		const part = messages.at(-1)?.parts.findLast((candidate) => candidate.type === "data-harness-interface");
		const changedFiles: string[] = part?.type === "data-harness-interface" ? (part.data.changedFiles ?? []) : [];
		const contentChanged = changedFiles.some((file) => file.startsWith("content/"));

		// The new section, once the page has it: scrolled to and outlined.
		// Not when the run changed nothing (it declined, or asked a question).
		const madeAChange = part?.type === "data-harness-interface" ? part.data.changed !== false : true;
		const showIndex = madeAChange ? insertIndex : null;
		sentInsertIndexRef.current = null;
		const showNewSection = (target: Window | null | undefined) => {
			if (showIndex !== null) {
				target?.postMessage({ type: "HARNESS_SECTION_SHOW", value: { index: showIndex } }, "*");
			}
		};

		if (!contentChanged) {
			// A page file: the preview hot-reloads by itself. Give it a moment.
			window.setTimeout(() => showNewSection(document.querySelector("iframe")?.contentWindow), 1500);
			return;
		}

		// The preview is about to be loaded again: the section is shown once
		// the new page says it is there.
		if (showIndex !== null) {
			const onReady = (event: MessageEvent) => {
				if (event.data?.type !== "HARNESS_BRIDGE_READY") return;
				if (event.source !== document.querySelector("iframe")?.contentWindow) return;
				window.removeEventListener("message", onReady);
				window.setTimeout(() => showNewSection(event.source as Window), 600);
			};
			window.addEventListener("message", onReady);
			window.setTimeout(() => window.removeEventListener("message", onReady), 30_000);
		}

		// Which page the preview is on, so it comes back to the same one.
		const frame = document.querySelector("iframe");
		const id = `reload-${Date.now()}`;
		let settled = false;
		const reloadAt = (path: string | null) => {
			if (settled) return;
			settled = true;
			window.removeEventListener("message", onAnswer);
			if (path) {
				setPreviewPath(path);
				setPreviewPathToken((token) => token + 1);
			} else {
				setRefreshToken((token) => token + 1);
			}
		};
		const onAnswer = (event: MessageEvent) => {
			if (event.source !== frame?.contentWindow) return;
			if (event.data?.type !== "HARNESS_PAGE" || event.data.value?.id !== id) return;
			const path = event.data.value?.path;
			reloadAt(typeof path === "string" && path.startsWith("/") && !path.startsWith("//") ? path.slice(0, 500) : null);
		};
		window.addEventListener("message", onAnswer);
		frame?.contentWindow?.postMessage({ type: "HARNESS_PAGE_REQUEST", value: { id } }, "*");
		window.setTimeout(() => reloadAt(null), 1500);

	}, [renderStatus]);






	// ============================================
	// Chat / preview divider
	// ============================================
	// The divider between the chat and the preview can be dragged to narrow
	// the preview (to check the site at phone or tablet width). The chat only
	// ever grows from its normal width. Kept in state on purpose: a refresh
	// puts the layout back. See preview-resize-handle.tsx.
	const splitRowRef = useRef<HTMLDivElement>(null);
	// The chat column: the divider writes its width straight to it during a
	// drag, and sets previewSplit once when the drag ends.
	const chatColumnRef = useRef<HTMLDivElement>(null);
	const [splitRowWidth, setSplitRowWidth] = useState(0);
	const [previewSplit, setPreviewSplit] = useState<PreviewSplit>(DEFAULT_PREVIEW_SPLIT);
	const [isResizingPreview, setIsResizingPreview] = useState(false);

	useEffect(() => {
		const row = splitRowRef.current;
		if (!row) {
			return;
		}
		const measure = () => setSplitRowWidth(row.getBoundingClientRect().width);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(row);
		return () => observer.disconnect();
	}, []);

	const chatColumnWidth = resolveChatWidth(previewSplit, splitRowWidth);









	return (
		<div className="relative flex-1 min-h-0">
			<div className="absolute inset-0">
				<div className="w-full h-full">

					{/* The site's name in the header's breadcrumb. Still a link to
					    the site's dashboard. (It was underlined, and hovering it showed a card with "New page", which
					    opened the pages dialog below; that is in the bar's menu now.) Drawn in the header, but part
					    of this chat, so the button can open that dialog. (It was a
					    click dropdown for a while; that looked clunky up there.) */}
					{repoName && (
						<DashboardHeaderSiteMenu>
							<Link
								// No underline: it was there to say "hover me" for the
								// New page card, which has gone to the bar's menu. It was:
								// "underline decoration-muted-foreground/50 underline-offset-4 ... hover:decoration-foreground"
								className="transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
								data-testid="site-menu"
								href={`/dashboard/pages?site=${encodeURIComponent(repoName)}`}
							>
								{repoName}
							</Link>

							{/* "New page" is in the menu at the right of the bar now
							    (artifact-actions.tsx). The card it was in, under the name:

							<HoverCard closeDelay={150} openDelay={150}>
								<HoverCardTrigger asChild>
									<Link
										className="underline decoration-muted-foreground/50 underline-offset-4 transition-colors duration-150 hover:text-foreground hover:decoration-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
										data-testid="site-menu"
										href={`/dashboard/pages?site=${encodeURIComponent(repoName)}`}
									>
										{repoName}
									</Link>
								</HoverCardTrigger>
								<HoverCardContent align="start" className="w-64 p-3 text-xs" side="bottom">
									<p className="text-muted-foreground">
										Add a page to this site, or click the name to go to its dashboard.
									</p>
									<button
										className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
										data-testid="site-menu-new-page"
										onClick={() => setPagesDialog("new")}
										type="button"
									>
										<FilePlus2 className="size-3.5" />
										New page
									</button>
								</HoverCardContent>
							</HoverCard>

							*/}
						</DashboardHeaderSiteMenu>
					)}


					<DashboardHeaderActions>
						<ArtifactActions
							isWebMode={isWebMode}
							reactGrabActive={reactGrabActive}
							seoMode={seoMode}
							setSeoMode={setSeoMode}
							sectionsMode={sectionsMode}
							setSectionsMode={setSectionsMode}
							setIsWebMode={setIsWebMode}
							setReactGrabActive={setReactGrabActive}
							setRefreshToken={setRefreshToken}
							branchValue={branchValue}
							// On a blog post the bar gains an "Edit post" button.
							editPost={null}
							repoName={repoName}
						/>
					</DashboardHeaderActions>




					<div
						className="relative flex h-full w-full flex-row overflow-hidden"
						ref={splitRowRef}
					>


						{/* Was a fixed w-[400px]: that is still the normal and smallest width */}
						<div
							// max-w-full: on a phone the screen is narrower than the
							// column's smallest width, and the messages were cut off.
							className="relative h-full max-w-full shrink-0 overflow-hidden bg-muted dark:bg-background"
							ref={chatColumnRef}
							style={{ width: chatColumnWidth }}
						>
							<div className="flex flex-col h-full overflow-hidden">
								{/* relative: a page tool's panel lies over the conversation
								    (and not over the message box under it). */}
								<div className="relative flex-1 min-h-0">
								<div className="h-full overflow-y-auto">
									<Messages
										chatId={chatId}
										messages={messages}
										regenerate={regenerate}
										setMessages={setMessages}
										status={status}
										variant="artifact"
										votes={votes}
										setRendererStatus={setRendererStatus}
										setBranchValue={setBranchValue}
									/>
								</div>
								</div>




								{/* max-w-4xl: same cap as the messages above, for when the chat is dragged wide */}
								<div className="relative mx-auto flex w-full max-w-4xl shrink-0 flex-row items-end gap-2 px-4">
									<MultimodalInput
										attachments={attachments}
										chatId={chatId}
										className={"bg-background dark:bg-muted"}
										codeSnippet={codeSnippet}
										// A selection on a blog post gets an "Edit this
										// post" button beside it (see previewPost).
										editPost={null}
										input={input}
										messages={messages}
										onModelChange={setSelectedModelId}
										repoName={repoName}
										selectedModelId={selectedModelId}
										sendMessage={sendMessage}
										setAttachments={setAttachments}
										setCodeSnippet={setCodeSnippet}
										setSourceLocation={setSourceLocation}

										setInput={setInput}
										setMessages={setMessages}
										status={status}
										stop={stop}
									/>
								</div>




							</div>
						</div>


						<PreviewResizeHandle
							chatRef={chatColumnRef}
							onDraggingChange={setIsResizingPreview}
							onSplitChange={setPreviewSplit}
							rowRef={splitRowRef}
							rowWidth={splitRowWidth}
							split={previewSplit}
						/>


						<div className="relative flex flex-col h-full w-full min-w-0 md:border-l border-zinc-200 dark:border-zinc-700 bg-background dark:bg-muted">

							{/* Covers the preview during a drag, so the iframe cannot take the mouse */}
							{isResizingPreview && (
								<div className="absolute inset-0 z-10 cursor-col-resize" />
							)}

							<div className="flex-1 min-h-0 relative overflow-y-auto bg-background dark:bg-muted">


								<RendererV2 
									repoName={repoName} 
									branch={branchValue}
									highlightActive={!!codeSnippet} 
									reactGrabActive={reactGrabActive} 
									seoMode={seoMode}
									sectionsMode={sectionsMode}
									onReactGrabStateChange={setReactGrabActive} 
									status={renderStatus}
									refreshToken={refreshToken}
									path={previewPath ?? undefined}
									pathToken={previewPathToken}
								/>


							</div>
						</div>


					</div>




				</div>
			</div>
		</div>
	);
}







