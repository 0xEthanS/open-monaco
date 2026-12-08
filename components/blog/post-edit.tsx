"use client";

// @/components/blog/post-edit.tsx
//
// One blog post open for editing on the dashboard
// (/dashboard/blog?site=&post=/address/): the post form in its edit mode,
// as a full page. The editor opens the same form in a dialog
// (components/chat/blog-post-editor.tsx).
//
// After a save the form stays where it is, since someone fixing a post
// often has more than one thing to fix. A toast offers Undo; undoing puts
// the site back and reloads the form, so it shows what the site has again.

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";

import { PostForm } from "@/components/blog/post-form";
import { openInEditorHref } from "@/components/blog/post-list";






// Long enough to read the toast and reach Undo.
const UNDO_TOAST_MS = 8000;




export function PostEdit({ repoName, path }: { repoName: string; path: string }) {


	// Moves when the form has to read the post again (after an undo).
	const [version, setVersion] = React.useState(0);
	const [saved, setSaved] = React.useState(false);


	const undo = async () => {
		try {
			const response = await fetch("/api/devenv/history", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ repoName, action: "undo" }),
			});
			const result = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error(result.error || "Could not undo");
			setSaved(false);
			setVersion((count) => count + 1);
			toast.success("The change was undone");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Could not undo");
		}
	};


	return (
		<div className="flex flex-col gap-4">

			{saved && (
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border bg-muted/40 px-4 py-3 text-sm" data-testid="post-saved-note" role="status">
					<span className="text-emerald-600">Saved. Not live until you publish.</span>
					<Link className="font-medium text-primary underline-offset-4 hover:underline" href={openInEditorHref(repoName, path)}>
						Open in editor to preview and publish
					</Link>
				</div>
			)}

			<PostForm
				edit={{
					path,
					onSaved: (result) => {
						// Saved with nothing changed: nothing to undo.
						const unchanged = result.message.startsWith("Nothing was changed");
						setSaved(!unchanged);
						if (unchanged) {
							toast(result.message);
						} else {
							toast.success(result.message || "Post saved", {
								description: "Not live until you publish.",
								duration: UNDO_TOAST_MS,
								action: { label: "Undo", onClick: undo },
							});
						}
					},
				}}
				key={version}
				repoName={repoName}
			/>

		</div>
	);
}
