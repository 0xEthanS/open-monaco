"use client";

import type { UseChatHelpers } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import equal from "fast-deep-equal";
import { CheckIcon, CodeIcon, Palette, PenLine, XIcon } from "lucide-react";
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
import { ColorPanel, type SelectionColorInfo, type SelectionColors } from "@/components/chat/color-panel";
import { PreviewAttachment } from "@/components/chat/preview-attachment";
import { COLOR_PROPERTIES, type ColorChange, type ColorProperty, colorChangesShown, colorChangeSentence, colorChangeSummary, colorName, colorRetrySentence } from "@/lib/colors";
import { altFromFileName, makeReady, PHOTO_KINDS, type ReadyPhoto, sendPhoto } from "@/lib/media/prepare-photo";
import { SuggestedActions } from "@/components/chat/suggested-actions";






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

// Common kinds of section to start a request from. They only write the
// opening of the request: the tool does not need to know what kind a
// section is, and the user finishes the sentence.
const SECTION_STARTERS = [
	{ label: "Hero", text: "Add a hero section here with a headline, a short line under it and a button: " },
	{ label: "Features", text: "Add a section here that lists features or services as cards: " },
	{ label: "Testimonials", text: "Add a testimonials section here with these customer quotes: " },
	{ label: "FAQ", text: "Add an FAQ section here with these questions and answers: " },
	{ label: "Gallery", text: "Add a photo gallery section here using these photos: " },
	{ label: "Call to action", text: "Add a call-to-action section here that invites visitors to: " },
	{ label: "Contact form", text: "Add a contact section here with a short form asking for: " },
];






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
		colorInfo,
		onColorPreview,
		onColorCheck,
		picking,
		onPickingChange,
		colorsRequest,
		quiet,
	}: {
		// What the preview said about the selected element's colours when it
		// was picked: the colours themselves, what was picked in words, and
		// the page's own colours. Null when nothing with colours is selected.
		// See "Colours" below.
		colorInfo?: SelectionColorInfo | null;
		// Show the selected element in a colour being tried, in the preview
		// only (null puts it back). Chat passes this on to the bridge.
		onColorPreview?: (value: { property: ColorProperty; color: string } | null) => void;
		// The selected element's colours as the page shows them now (null
		// when they cannot be read): asked after a change, to see if it shows.
		onColorCheck?: () => Promise<SelectionColors | null>;
		// Whether Select is on in the preview, and turning it on or off.
		picking?: boolean;
		// Counted up when something else selects an element for recolouring
		// (a page tool's "Change the colour"): the picker opens on it.
		colorsRequest?: number;
		// Leave out the greeting and suggestions of an empty chat.
		quiet?: boolean;
		onPickingChange?: (on: boolean) => void;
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
	const [uploadQueue, setUploadQueue] = useState<string[]>([]);

	// ============================================
	// Images for the website
	// ============================================
	// An image attached here (the paperclip, a paste, a drop) is meant for
	// the site: "replace this picture with this one", "put this photo in the
	// hero". The attachment code below was the chat template's: it sent a
	// file to Vercel Blob for the chat model to look at, and the site never
	// got it. Now:
	//   - choosing an image only makes it ready, in the browser (sized down,
	//     with a small version: lib/media/prepare-photo.ts). Nothing is sent
	//     yet, so one that is attached and then removed leaves nothing behind;
	//   - Send adds each image to the site (POST /api/devenv/media: its
	//     photo library, an unpublished change; the file goes to its uploads
	//     folder, or to the media bucket for a site that keeps its media
	//     there), then sends the message with where each one now is;
	//   - the assistant is told those addresses (buildHarnessPrompt), and
	//     the chat model gets a line of text in place of the picture
	//     (app/api/chat/route.ts).
	// An attachment's `url` is the browser's own copy of its small version,
	// which is also the key to the prepared image.
	const readyPhotos = useRef(new Map<string, ReadyPhoto>());

	// A place for a new section was chosen in the preview (Sections mode's
	// "+"): the box asks what the section should be, and offers starters.
	const addingSection = Boolean(codeSnippet?.startsWith(NEW_SECTION_MARK));
	// A whole section was picked (a click on it, or its "Edit section"
	// button): the box asks what should change in it.
	const editingSection = Boolean(codeSnippet?.startsWith("Page section "));
	useEffect(() => {
		if (addingSection || editingSection) {
			textareaRef.current?.focus();
		}
	}, [addingSection, editingSection]);
	const [isSendingImages, setIsSendingImages] = useState(false);




	// ============================================
	// Colours
	// ============================================
	// People find a colour hard to put into words, so they are not asked to.
	// One button (the palette, beside the paperclip) is the way in, and it
	// leads through the rest:
	//
	//   1. Nothing selected: the button turns Select on and the box says to
	//      click the part of the site to recolour (wantColors).
	//   2. Something is picked: the colour panel opens by itself
	//      (components/chat/color-panel.tsx), naming what was picked and
	//      listing its colours as rows. A colour picked there shows on the
	//      element in the preview at once (onColorPreview: nothing is saved).
	//   3. As soon as a colour differs, a bar appears above the box: what
	//      will change, "Not saved yet", Apply and Cancel. It stays when the
	//      panel is closed. Cancel puts the preview back.
	//   4. Apply sends the change to the assistant as a sentence
	//      (colorChangeSentence in lib/colors.ts, which harness-prompt.ts
	//      recognises) and the bar says it is being applied.
	//   5. When the run ends the element's colours are read back
	//      (onColorCheck) and the bar says what happened: done, or that the
	//      preview still shows the old colour (with Try again and Undo).
	//
	// The chat's own Send arrow has no part in it: a colour is kept with
	// Apply, and a typed message is a typed message.
	const [colorPanelOpen, setColorPanelOpen] = useState(false);
	// The colour button was pressed with nothing selected: waiting for a pick.
	const [wantColors, setWantColors] = useState(false);
	// What has been tried on the current selection and not applied yet.
	const [colorEdits, setColorEdits] = useState<Partial<Record<ColorProperty, string>>>({});
	// A change that was applied: being made, or how it turned out.
	//   applying   sent, the assistant is working
	//   done       the page shows the new colour
	//   unchecked  finished, but the colours could not be read back
	//   failed     finished, and the page still shows the old colour
	const [colorRun, setColorRun] = useState<{ changes: ColorChange[]; picked: string; phase: "applying" | "done" | "unchecked" | "failed" } | null>(null);
	const colorRunRef = useRef(colorRun);
	colorRunRef.current = colorRun;
	// The request for the run has been seen going out (status left "ready").
	const colorRunStarted = useRef(false);


	const colorChanges: ColorChange[] = colorInfo
		? COLOR_PROPERTIES
			.filter((property) => colorEdits[property] && colorEdits[property] !== colorInfo.colors[property])
			.map((property) => ({ property, from: colorInfo.colors[property] ?? null, to: colorEdits[property] as string }))
		: [];


	// A new selection (or none): what was tried on the last one is gone. The
	// bridge puts the last element back itself when another is picked; with
	// no selection left it is put back from here, unless a change is being
	// applied (the selection is used up by the request, and the preview
	// keeps the colour until the run ends so it does not flicker back).
	useEffect(() => {
		setColorEdits({});
		if (!codeSnippet) {
			setColorPanelOpen(false);
			if (colorRunRef.current?.phase !== "applying") {
				onColorPreview?.(null);
			}
			return;
		}
		// Picked after the colour button was pressed: straight to the panel.
		if (wantColors) {
			setWantColors(false);
			setColorPanelOpen(true);
		}
		// A new pick: an old result has nothing to say about it.
		setColorRun((current) => (current && current.phase !== "applying" ? null : current));
		// Only a change of selection: wantColors is read as it is then.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [codeSnippet]);


	// Select was turned off again without a pick (Escape, the Select button).
	// Not at once: the picker also turns itself off as it picks, and that
	// news can get here before the selection does (the preview looks up
	// where the element is in the code first). Forgetting straight away
	// meant the panel sometimes did not open after a pick (found 2026-11-27).
	useEffect(() => {
		if (!(wantColors && picking === false)) {
			return;
		}
		const timer = window.setTimeout(() => setWantColors(false), 2500);
		return () => window.clearTimeout(timer);
	}, [picking, wantColors]);


	// Asked for from outside: the selection that is on its way opens the
	// panel, as one made after pressing the colour button does.
	useEffect(() => {
		if (colorsRequest) {
			setWantColors(true);
		}
	}, [colorsRequest]);


	const tryColor = (property: ColorProperty, color: string) => {
		setColorEdits((current) => ({ ...current, [property]: color }));
		onColorPreview?.({ property, color });
	};


	const cancelColors = () => {
		setColorEdits({});
		onColorPreview?.(null);
	};


	// The colour button: the panel when there is something to colour,
	// otherwise Select, to pick it.
	const openColors = () => {
		if (colorInfo && codeSnippet) {
			setColorPanelOpen((current) => !current);
			return;
		}
		if (wantColors) {
			setWantColors(false);
			onPickingChange?.(false);
			return;
		}
		setWantColors(true);
		onPickingChange?.(true);
	};


	// Send a colour change as a message of its own.
	const sendColors = async (text: string, changes: ColorChange[], picked: string) => {
		if (status !== "ready") {
			toast.error("Please wait for the model to finish its response!");
			return;
		}
		// Said at once: asking whether the site is busy takes a second or
		// two, and a press of Apply that shows nothing gets pressed again.
		const before = colorRunRef.current;
		colorRunStarted.current = false;
		setColorRun({ changes, picked, phase: "applying" });
		setColorPanelOpen(false);
		if (siteBusy || (await refreshRunStatus())?.busy) {
			toast.error("A change is already running on this site. Wait for it to finish.");
			// Back to how it was: the colours are still waiting.
			setColorRun(before);
			return;
		}
		window.history.pushState({}, "", `/dashboard/chat/${chatId}?site=${repoName}`);
		sendMessage({ role: "user", parts: [{ type: "text", text }] });
		setColorEdits({});
	};

	const applyColors = () => sendColors(colorChanges.map(colorChangeSentence).join("\n\n"), colorChanges, colorInfo?.picked ?? "");


	// The run that Apply started is over when the chat is ready again after
	// having been busy. Then: a moment for the hot reload, read the element's
	// colours back, and say what happened.
	useEffect(() => {
		if (colorRun?.phase !== "applying") {
			return;
		}
		if (status !== "ready") {
			colorRunStarted.current = true;
			return;
		}
		if (!colorRunStarted.current) {
			return;
		}
		const changes = colorRun.changes;
		const timer = window.setTimeout(async () => {
			// Reading back takes the tried colour off first (the bridge does).
			const now = onColorCheck ? await onColorCheck().catch(() => null) : null;
			onColorPreview?.(null);
			const shown = colorChangesShown(changes, now);
			setColorRun((current) => (current?.phase === "applying" ? { ...current, phase: shown === null ? "unchecked" : shown ? "done" : "failed" } : current));
		}, 1800);
		return () => window.clearTimeout(timer);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [status, colorRun?.phase]);


	// A result stops being true when the change is taken back another way
	// (the undo arrow above the preview, version history, a discard): the bar
	// said "Done. Background is now purple." over a button that was blue
	// again. So once the site's timeline has shown this change as its current
	// step, the bar goes when it no longer is. Until it has been seen (the
	// timeline is re-read a moment after the run ends) nothing is cleared.
	const { history: siteHistory } = useSiteHistory(repoName);
	const currentStepLabel = siteHistory?.steps.find((step) => step.current)?.label ?? null;
	const colorRunSeen = useRef(false);
	useEffect(() => {
		if (!colorRun || colorRun.phase === "applying") {
			colorRunSeen.current = false;
			return;
		}
		if (currentStepLabel === null) {
			return;
		}
		const ours = colorRun.changes.some((change) => currentStepLabel.startsWith(colorChangeSentence(change).slice(0, 40))) || currentStepLabel.startsWith("That did not show");
		if (ours) {
			colorRunSeen.current = true;
		} else if (colorRunSeen.current) {
			setColorRun(null);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [currentStepLabel, colorRun?.phase]);


	// Take back a change that did not show: the last step on the site's undo
	// timeline, and only when that step is this change.
	const undoColors = async () => {
		const run = colorRunRef.current;
		if (!run || !repoName) {
			return;
		}
		try {
			const history = await fetch(`/api/devenv/history?site=${encodeURIComponent(repoName)}`).then((response) => response.json());
			const label = String(history?.undoLabel ?? "");
			const ours = run.changes.some((change) => label.startsWith(colorChangeSentence(change).slice(0, 40)) || label.startsWith("That did not show"));
			if (!ours) {
				toast.message("There is nothing of this change to undo.");
				setColorRun(null);
				return;
			}
			const response = await fetch("/api/devenv/history", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ repoName, action: "undo" }),
			});
			if (!response.ok) {
				throw new Error(await response.text());
			}
			toast.success("The colour change was undone.");
			setColorRun(null);
		} catch (error) {
			console.log("---------- Colour Undo Error: ", error);
			toast.error("That could not be undone. Use the undo button above the preview.");
		}
	};


	const retryColors = () => {
		const run = colorRunRef.current;
		if (run) {
			sendColors(run.changes.map((change) => colorRetrySentence(change, run.picked)).join("\n\n"), run.changes, run.picked);
		}
	};


	// What the bar shows, if anything.
	const colorBar: "hint" | "pending" | "applying" | "done" | "unchecked" | "failed" | null =
		colorRun ? colorRun.phase
		: colorChanges.length > 0 ? "pending"
		// Only while the picker is on (wantColors outlives it by a moment).
		: wantColors && !codeSnippet && picking !== false ? "hint"
		: null;
	const colorBarChanges = colorRun ? colorRun.changes : colorChanges;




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

	const resetHeight = useCallback(() => {
		if (textareaRef.current) {
			textareaRef.current.style.height = "44px";
		}
	}, []);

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

	const submitForm = useCallback(async () => {

		// Attached images go into the site first. If one is refused the
		// message is not sent and everything stays in the box to try again.
		// (Ones already added stay in the site's photos; they are not lost.)
		const fileParts: { type: "file"; url: string; name: string; mediaType: string }[] = [];
		if (attachments.length > 0) {
			if (!repoName) {
				toast.error("Open a site before adding an image.");
				return;
			}
			setIsSendingImages(true);
			try {
				for (const attachment of attachments) {
					const ready = readyPhotos.current.get(attachment.url);
					if (!ready) {
						continue;
					}
					const sent = await sendPhoto(repoName, ready, altFromFileName(attachment.name));
					if (!sent.ok) {
						toast.error(sent.error);
						return;
					}
					fileParts.push({
						type: "file" as const,
						// Where it can be seen. A site that keeps its media in
						// the bucket gives the photo's own address there, which
						// goes on answering after the preview has stopped.
						// Otherwise the site's preview: the photo is not on the
						// live website until the next publish.
						url: sent.mediaUrl ?? `${(sent.previewUrl ?? window.location.origin).replace(/\/+$/, "")}${sent.path}`,
						// Its address on the site: what the assistant is told.
						name: sent.path,
						mediaType: ready.mime,
					});
					// Added: it must not be added again if a later one fails.
					readyPhotos.current.delete(attachment.url);
					setAttachments((current) => current.filter((item) => item.url !== attachment.url));
				}
			} finally {
				setIsSendingImages(false);
			}
		}

		window.history.pushState({}, "", `/dashboard/chat/${chatId}?site=${repoName}`);

		sendMessage({
			role: "user",
			parts: [
				...fileParts,
				/* What the chat template sent: the file as Vercel Blob has it.
				...attachments.map((attachment) => ({
					type: "file" as const,
					url: attachment.url,
					name: attachment.name,
					mediaType: attachment.contentType,
				})),
				*/
				{
					type: "text",
					text: input,
				},
			],
		});

		setAttachments([]);
		readyPhotos.current.clear();
		setLocalStorageInput("");
		resetHeight();
		setInput("");

		if (width && width > 768) {
			textareaRef.current?.focus();
		}
	}, [
		input,
		setInput,
		attachments,
		sendMessage,
		setAttachments,
		setLocalStorageInput,
		width,
		chatId,
		resetHeight,
		repoName,
	]);


	// The most images one message can carry.
	const MOST_IMAGES = 3;

	// Make chosen, pasted or dropped images ready and show them above the
	// message box. Nothing is sent to the site until Send.
	const addImages = useCallback(async (files: File[]) => {

		const images = files.filter((file) => file.type.startsWith("image/"));
		if (images.length === 0) {
			return;
		}
		const room = MOST_IMAGES - readyPhotos.current.size;
		if (room <= 0 || images.length > room) {
			toast.error(`A message can carry ${MOST_IMAGES} images at most.`);
		}
		const taken = images.slice(0, Math.max(room, 0));
		if (taken.length === 0) {
			return;
		}

		setUploadQueue((current) => [...current, ...taken.map((file) => file.name || "Image")]);

		try {
			const added: Attachment[] = [];
			for (const file of taken) {
				try {
					const ready = await makeReady(file);
					readyPhotos.current.set(ready.thumbUrl, ready);
					added.push({ url: ready.thumbUrl, name: file.name || "image", contentType: ready.mime });
				} catch (error) {
					toast.error(error instanceof Error ? error.message : "That file could not be read as a photo.");
				}
			}
			setAttachments((current) => [...current, ...added]);
		} finally {
			setUploadQueue([]);
		}

	}, [setAttachments]);

	// The chat template's upload, to Vercel Blob (/api/files/upload). No
	// longer called: images go to the site instead (see "Images for the
	// website" above). Kept for reference.
	// biome-ignore lint/correctness/noUnusedVariables: kept for reference
	const uploadFile = useCallback(async (file: File) => {
		const formData = new FormData();
		formData.append("file", file);

		try {
			const response = await fetch("/api/files/upload", {
				method: "POST",
				body: formData,
			});

			if (response.ok) {
				const data = await response.json();
				const { url, pathname, contentType } = data;

				return {
					url,
					name: pathname,
					contentType,
				};
			}
			const { error } = await response.json();
			toast.error(error);
		} catch (_error) {
			toast.error("Failed to upload file, please try again!");
		}
	}, []);

	const handleFileChange = useCallback(
		async (event: ChangeEvent<HTMLInputElement>) => {
			const files = Array.from(event.target.files || []);
			// So the same file can be chosen again after it is removed.
			event.target.value = "";
			await addImages(files);
		},
		[addImages]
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

			await addImages(
				imageItems
					.map((item) => item.getAsFile())
					.filter((file): file is File => file !== null)
			);
		},
		[addImages]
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
			{messages.length === 0 &&
				// A page tool's panel is open above: the greeting gives up its
				// room, or the panel is left with a strip.
				!quiet &&
				attachments.length === 0 &&
				uploadQueue.length === 0 && (	
					
					


					<SuggestedActions
						chatId={chatId}
						sendMessage={sendMessage}
						repoName={repoName}
					/>




				)}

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
						addImages(files);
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
				{(codeSnippet || attachments.length > 0 || uploadQueue.length > 0 || colorBar) && (
					// With the colour bar the row wraps, so the bar gets a line
					// to itself (it is a sentence with buttons; beside the
					// "selected" tag it was squeezed into a narrow column).
					<div className={cn("flex min-w-0 flex-row items-end gap-2 overflow-x-auto", colorBar && "flex-wrap")}>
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
										// Whatever colour was being tried goes with it.
										cancelColors();
									}}
									type="button"
								>
									<XIcon className="size-3" />
								</button>
							</div>
						)}

						{/* The selection is on a blog post, which can be edited
						    directly: no assistant, no credits. */}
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
								title={`This is a blog post. Edit "${editPost.title}" directly, without using credits.`}
								type="button"
							>
								<PenLine className="size-3.5" />
								Edit this post
							</button>
						)}

						{/* The colour bar (see "Colours"): where to click, what is
						    waiting to be kept, and how a change turned out. */}
						{colorBar && (
							<div
								aria-live="polite"
								className={cn(
									// May wrap and shrink, unlike the tags beside it:
									// the chat column is narrow and this is a sentence.
									"flex min-w-0 basis-full flex-row flex-wrap items-center gap-x-2 gap-y-1",
									"rounded-lg border px-2.5 py-1.5 text-xs",
									"animate-in fade-in slide-in-from-left-1 duration-200",
									colorBar === "failed" ? "border-amber-500/50 bg-amber-500/10 text-foreground" : "border-border bg-muted/50 text-muted-foreground",
								)}
								data-state={colorBar}
								data-testid="color-bar"
							>
								{colorBar === "hint" ? (
									<>
										<Palette className="size-3.5 text-muted-foreground/70" />
										<span className="font-medium text-foreground">Click the part of your site you want to recolour.</span>
									</>
								) : (
									<>
										{/* Each change: the old colour, the new one, and their names. */}
										{colorBarChanges.map((change) => (
											<span className="flex items-center gap-1.5" key={change.property} title={`${change.from ?? ""} → ${change.to}`}>
												{change.from && <span className="size-3.5 rounded-full border border-border" style={{ backgroundColor: change.from }} />}
												<span className="size-3.5 rounded-full border border-border" style={{ backgroundColor: change.to }} />
												<span className="font-medium text-foreground">{colorChangeSummary(change)}</span>
											</span>
										))}
										<span>
											{colorBar === "pending" && "Not saved yet."}
											{colorBar === "applying" && "Applying… about a minute."}
											{colorBar === "done" && `Done. ${colorBarChanges.map((change) => `${change.property === "text" ? "Text" : change.property === "background" ? "Background" : "Border"} is now ${colorName(change.to).toLowerCase()}`).join(", ")}.`}
											{colorBar === "unchecked" && "Done. Check the preview to see it."}
											{colorBar === "failed" && "The preview still shows the old colour."}
										</span>
									</>
								)}

								{colorBar === "pending" && (
									<>
										<button
											className="rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground transition-[transform,background-color] duration-150 hover:bg-primary/90 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40"
											data-testid="color-apply"
											disabled={status !== "ready" || siteBusy}
											onClick={(e) => {
												e.preventDefault();
												applyColors();
											}}
											type="button"
										>
											Apply
										</button>
										<button
											className="rounded-md px-2 py-1 font-medium text-foreground transition-colors hover:bg-muted-foreground/15"
											data-testid="color-cancel"
											onClick={(e) => {
												e.preventDefault();
												cancelColors();
											}}
											type="button"
										>
											Cancel
										</button>
									</>
								)}

								{colorBar === "failed" && (
									<>
										<button
											className="rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground transition-[transform,background-color] duration-150 hover:bg-primary/90 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40"
											data-testid="color-retry"
											disabled={status !== "ready" || siteBusy}
											onClick={(e) => {
												e.preventDefault();
												retryColors();
											}}
											type="button"
										>
											Try again
										</button>
										<button
											className="rounded-md px-2 py-1 font-medium text-foreground transition-colors hover:bg-muted-foreground/15"
											data-testid="color-undo"
											onClick={(e) => {
												e.preventDefault();
												undoColors();
											}}
											type="button"
										>
											Undo
										</button>
									</>
								)}

								{(colorBar === "hint" || colorBar === "done" || colorBar === "unchecked" || colorBar === "failed") && (
									<button
										aria-label={colorBar === "hint" ? "Stop picking" : "Dismiss"}
										className="rounded-sm p-0.5 transition-colors hover:bg-muted-foreground/20 hover:text-foreground"
										data-testid="color-bar-close"
										onClick={(e) => {
											e.preventDefault();
											if (colorBar === "hint") {
												setWantColors(false);
												onPickingChange?.(false);
											} else {
												setColorRun(null);
											}
										}}
										type="button"
									>
										<XIcon className="size-3" />
									</button>
								)}
							</div>
						)}

						{(attachments.length > 0 || uploadQueue.length > 0) && (
							<div
								className="flex shrink-0 flex-row items-end gap-2"
								data-testid="attachments-preview"
							>
								{attachments.map((attachment) => (
									<PreviewAttachment
										attachment={attachment}
										// Being added to the site, on Send.
										isUploading={isSendingImages}
										key={attachment.url}
										onRemove={() => {
											readyPhotos.current.delete(attachment.url);
											setAttachments((currentAttachments) =>
												currentAttachments.filter((a) => a.url !== attachment.url)
											);
											if (fileInputRef.current) {
												fileInputRef.current.value = "";
											}
										}}
									/>
								))}

								{uploadQueue.map((filename) => (
									<PreviewAttachment
										attachment={{
											url: "",
											name: filename,
											contentType: "",
										}}
										isUploading={true}
										key={filename}
									/>
								))}
							</div>
						)}
					</div>
				)}
				{/* A place for a new section is chosen and nothing is typed yet:
				    a few common kinds to start from. Each only writes the start
				    of the request, to be finished or changed; nothing is sent. */}
				{addingSection && !input.trim() && (
					<div className="flex flex-wrap gap-1.5 px-1 pt-1" data-testid="section-starters">
						{SECTION_STARTERS.map((starter) => (
							<button
								className={cn(
									"rounded-full border px-2.5 py-1 text-xs font-medium text-muted-foreground",
									"transition-colors duration-150 hover:bg-muted hover:text-foreground",
									"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
								)}
								key={starter.label}
								onClick={() => {
									setInput(starter.text);
									textareaRef.current?.focus();
								}}
								type="button"
							>
								{starter.label}
							</button>
						))}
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
						placeholder={addingSection ? "Describe the section to add…" : editingSection ? "What should change in this section?" : "Send a message..."}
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
						{/* The colour button: the one way in to changing a colour
						    (see "Colours"). */}
						<ColorPanel
							canApply={status === "ready" && !siteBusy}
							edits={colorEdits}
							info={codeSnippet ? (colorInfo ?? null) : null}
							onApply={applyColors}
							onCancel={cancelColors}
							onOpenChange={setColorPanelOpen}
							onTry={tryColor}
							open={colorPanelOpen}
							pending={colorChanges.map(colorChangeSummary)}
						>
							<button
								aria-label="Change a colour on your site"
								aria-pressed={colorPanelOpen || wantColors}
								className={cn(
									"inline-flex items-center justify-center",
									"size-8 rounded-lg",
									"text-muted-foreground",
									"transition-[transform,background-color,color,opacity] duration-150",
									"hover:bg-muted hover:text-foreground",
									"active:scale-[0.93]",
									"disabled:pointer-events-none disabled:opacity-40",
									"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
									(colorPanelOpen || wantColors) && "bg-muted text-foreground",
								)}
								data-testid="color-button"
								disabled={status !== "ready"}
								onClick={(event) => {
									event.preventDefault();
									openColors();
								}}
								style={{ transitionTimingFunction: EASE_OUT }}
								title="Change a colour on your site"
								type="button"
							>
								<Palette className="size-3.5" />
							</button>
						</ColorPanel>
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
							disabled={!input.trim() || uploadQueue.length > 0 || siteBusy || isSendingImages}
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
		// The colour panel's rows, and whether Select is on.
		if (!equal(prevProps.colorInfo, nextProps.colorInfo)) {
			return false;
		}
		if (prevProps.picking !== nextProps.picking) {
			return false;
		}
		if (prevProps.colorsRequest !== nextProps.colorsRequest) {
			return false;
		}
		if (prevProps.quiet !== nextProps.quiet) {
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







