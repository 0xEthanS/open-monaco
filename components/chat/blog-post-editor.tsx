"use client";

// @/components/chat/blog-post-editor.tsx
//
// Editing a blog post from the editor's preview.
//
// While the preview is on a blog post, a small "Edit post" pill shows in the
// preview's top-right corner. It opens the post form (components/blog/
// post-form.tsx, in its edit mode) in a dialog. A save is an unpublished
// change and one undo step, like every other edit.
//
// How it knows: the preview announces every page load (HARNESS_BRIDGE_READY);
// this asks it for the address (HARNESS_PAGE_REQUEST -> HARNESS_PAGE) and
// asks the server whether that address is a post (GET /api/devenv/blog).
// A link the site follows without loading a new page is announced too
// (HARNESS_PAGE_CHANGED, with the address).
// A site with no blog answers `blog: false` once and is not asked again.
//
// The pill steps aside while the picker is on, which is exactly when someone
// who went straight for Select would want it. So the chat is told which post
// the preview is on (onPostChange) and shows an "Edit this post" button in
// the message box once something on the post is selected; the button opens
// this dialog through openRequest.

import { useEffect, useRef, useState } from "react";
import { PenLine } from "lucide-react";
import { toast } from "sonner";
import { PostForm } from "@/components/blog/post-form";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";






// Long enough to read the toast and reach Undo.
const UNDO_TOAST_MS = 8000;




export function BlogPostEditor({
	repoName,
	hidden,
	onSaved,
	onPostChange,
	openRequest,
}: {
	repoName: string;
	// The pill steps aside while the picker or SEO mode is on.
	hidden: boolean;
	// A post was saved (or the save undone): reload the preview on it and
	// refresh the undo arrows.
	onSaved: (path: string) => void;
	// The post the preview is on now, or null: for the chat's own chip.
	onPostChange?: (post: { path: string; title: string } | null) => void;
	// A count the chat moves each time its chip is clicked: opens the dialog.
	openRequest?: number;
}) {


	const [post, setPost] = useState<{ path: string; title: string } | null>(null);
	const [open, setOpen] = useState(false);
	const noBlog = useRef(false);
	const asked = useRef(0);


	// The chat's chip: told which post is showing, and able to open the dialog.
	const onPostChangeRef = useRef(onPostChange);
	onPostChangeRef.current = onPostChange;
	useEffect(() => {
		onPostChangeRef.current?.(post);
	}, [post]);

	const lastOpenRequest = useRef(openRequest ?? 0);
	useEffect(() => {
		if (openRequest !== undefined && openRequest !== lastOpenRequest.current) {
			lastOpenRequest.current = openRequest;
			setOpen(true);
		}
	}, [openRequest]);




	// ============================================
	// Which page is the preview on, and is it a post?
	// ============================================
	useEffect(() => {

		const fromPreview = (event: MessageEvent) =>
			Array.from(document.querySelectorAll("iframe")).some((frame) => frame.contentWindow === event.source);

		const lookUp = async (path: string) => {
			const mine = ++asked.current;
			try {
				const response = await fetch(`/api/devenv/blog?site=${encodeURIComponent(repoName)}&path=${encodeURIComponent(path)}`);
				const result = await response.json().catch(() => ({}));
				// A newer page load has asked since: this answer is old.
				if (mine !== asked.current) return;
				if (response.ok && result.blog === false) noBlog.current = true;
				setPost(response.ok && result.post ? result.post : null);
			} catch {
				if (mine === asked.current) setPost(null);
			}
		};

		const onMessage = (event: MessageEvent) => {
			if (noBlog.current || !fromPreview(event)) return;
			if (event.data?.type === "HARNESS_BRIDGE_READY") {
				(event.source as Window | null)?.postMessage({ type: "HARNESS_PAGE_REQUEST", value: { id: "blog-post-editor" } }, "*");
			} else if (
				(event.data?.type === "HARNESS_PAGE" && event.data.value?.id === "blog-post-editor")
				|| event.data?.type === "HARNESS_PAGE_CHANGED"
			) {
				const path = event.data.value?.path;
				if (typeof path === "string" && path.startsWith("/")) {
					lookUp(path.slice(0, 500));
				}
			}
		};

		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);

	}, [repoName]);




	const undo = async (path: string) => {
		try {
			const response = await fetch("/api/devenv/history", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ repoName, action: "undo" }),
			});
			const result = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error(result.error || "Could not undo");
			onSaved(path);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Could not undo");
		}
	};




	return (
		<>

			{post && !hidden && !open && (
				<button
					className="absolute right-3 top-3 z-10 inline-flex items-center gap-1.5 rounded-full border bg-background/95 px-3 py-1.5 text-xs font-medium text-foreground backdrop-blur transition-[transform,background-color] duration-150 hover:bg-muted active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					data-testid="edit-post-pill"
					onClick={() => setOpen(true)}
					title={`Edit "${post.title}"`}
					type="button"
				>
					<span className="text-muted-foreground">Blog post</span>
					<span aria-hidden="true" className="text-muted-foreground/60">·</span>
					<PenLine className="size-3.5" />
					Edit post
				</button>
			)}


			<Dialog onOpenChange={setOpen} open={open}>
				<DialogContent className="flex max-h-[90vh] max-w-5xl flex-col gap-4 overflow-y-auto" data-testid="edit-post-dialog">
					<DialogTitle>Edit post</DialogTitle>
					<DialogDescription>
						Changes are saved to your editor first. Your live website only changes when you publish.
					</DialogDescription>
					{/* Mounted only while open: it reads the post each time */}
					{open && post && (
						<PostForm
							edit={{
								path: post.path,
								onCancel: () => setOpen(false),
								onSaved: (result) => {
									setOpen(false);
									setPost({ path: result.path, title: result.title });
									onSaved(result.path);
									toast.success(result.message || "Post saved", {
										description: "Not live until you publish.",
										duration: UNDO_TOAST_MS,
										action: { label: "Undo", onClick: () => undo(result.path) },
									});
								},
							}}
							repoName={repoName}
						/>
					)}
				</DialogContent>
			</Dialog>

		</>
	);
}
