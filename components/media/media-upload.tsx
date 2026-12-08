"use client";

// @/components/media/media-upload.tsx
//
// Upload a photo to a site, from the "Photos" page (media-library.tsx).
//
// The photo is made ready in the browser before anything is sent
// (lib/media/prepare-photo.ts, shared with the chat's message box):
//   - sized down so its longer side is at most LONGEST_SIDE (a phone photo
//     is two or three times that, and megabytes);
//   - a small version made for the grid (THUMB_SIDE), named the way the
//     site's other small versions are;
//   - turned the right way up (a phone stores "which way is up" beside the
//     picture; the browser applies it when it reads the file).
// So an upload is a few hundred KB, no server resizes anything, and the
// request stays under what a deployment accepts (POST /api/devenv/media).
//
// A photo that is already small enough is sent exactly as it is, so it is
// not compressed a second time.
//
// It needs a description (alt text) before it can be sent: the site's
// pages and posts need one wherever a photo is used.

import * as React from "react";
import { ImagePlus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { makeReady, PHOTO_KINDS as KINDS, type ReadyPhoto as Ready, sendPhoto } from "@/lib/media/prepare-photo";






export type UploadedPhoto = {
	id: number;
	path: string;
	// Object URLs of what was just sent, so the grid can show the photo
	// straight away (it is not on the live site until the next publish).
	previewUrl: string;
	thumbUrl: string;
};




function sizeText(bytes: number) {
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}


export function MediaUpload({
	repoName,
	open,
	onOpenChange,
	onUploaded,
}: {
	repoName: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onUploaded: (photo: UploadedPhoto) => void;
}) {


	const [ready, setReady] = React.useState<Ready | null>(null);
	const [alt, setAlt] = React.useState("");
	const [isPreparing, setIsPreparing] = React.useState(false);
	const [isSending, setIsSending] = React.useState(false);
	const [error, setError] = React.useState<{ message: string; field: string | null } | null>(null);
	const fileInput = React.useRef<HTMLInputElement>(null);


	// A fresh dialog each time it opens.
	React.useEffect(() => {
		if (open) {
			setReady(null);
			setAlt("");
			setError(null);
			setIsPreparing(false);
			setIsSending(false);
		}
	}, [open]);


	const choose = async (file: File | undefined) => {
		if (!file) return;
		setError(null);
		setIsPreparing(true);
		try {
			setReady(await makeReady(file));
		} catch (err) {
			setReady(null);
			setError({ message: err instanceof Error ? err.message : "That file could not be read as a photo.", field: "file" });
		} finally {
			setIsPreparing(false);
			// So the same file can be chosen again after a refusal.
			if (fileInput.current) fileInput.current.value = "";
		}
	};


	const send = async () => {

		if (!ready || isSending) return;
		if (!alt.trim()) {
			setError({ message: "Describe the photo first.", field: "alt" });
			return;
		}

		setIsSending(true);
		setError(null);

		try {

			const result = await sendPhoto(repoName, ready, alt.trim());

			if (!result.ok) {
				setError({ message: result.error, field: result.field });
				return;
			}

			onUploaded({ id: result.id, path: result.path, previewUrl: ready.previewUrl, thumbUrl: ready.thumbUrl });
			onOpenChange(false);

		} catch {
			setError({ message: "The photo could not be uploaded. Nothing was changed.", field: null });
		} finally {
			setIsSending(false);
		}

	};


	return (
		<Dialog onOpenChange={(next) => !isSending && onOpenChange(next)} open={open}>
			<DialogContent className="flex max-h-[90vh] max-w-lg flex-col gap-4 overflow-y-auto" data-testid="media-upload-dialog">

				<DialogTitle>Upload a photo</DialogTitle>
				<DialogDescription>
					The photo is added to your site as an unpublished change. It goes live when you publish.
				</DialogDescription>

				<input
					accept={KINDS.join(",")}
					className="hidden"
					data-testid="media-upload-input"
					onChange={(event) => choose(event.target.files?.[0])}
					ref={fileInput}
					type="file"
				/>


				{/* Choose a photo, or the one chosen */}
				{!ready ? (
					<button
						className="flex min-h-40 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed text-sm text-muted-foreground transition-colors duration-150 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						data-testid="media-upload-choose"
						disabled={isPreparing}
						onClick={() => fileInput.current?.click()}
						onDragOver={(event) => event.preventDefault()}
						onDrop={(event) => {
							event.preventDefault();
							choose(event.dataTransfer.files?.[0]);
						}}
						type="button"
					>
						<ImagePlus className="size-6" />
						{isPreparing ? "Getting the photo ready…" : "Choose a photo, or drop one here"}
						<span className="text-xs">JPEG, PNG or WebP</span>
					</button>
				) : (
					<div className="flex flex-col gap-2">
						{/* biome-ignore lint/performance/noImgElement: a local preview of the chosen file */}
						<img alt="" className="max-h-64 w-full rounded-lg border bg-muted object-contain" src={ready.previewUrl} />
						<div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
							<span className="tabular-nums" data-testid="media-upload-size">
								{ready.width} × {ready.height} · {sizeText(ready.blob.size)}
								{ready.blob.size < ready.originalBytes && ` (was ${sizeText(ready.originalBytes)})`}
							</span>
							<button
								className="font-medium text-foreground underline-offset-4 hover:underline"
								disabled={isSending}
								onClick={() => fileInput.current?.click()}
								type="button"
							>
								Choose another
							</button>
						</div>
					</div>
				)}

				{error?.field === "file" && (
					<p className="text-sm text-destructive" role="alert">{error.message}</p>
				)}


				{ready && (
					<div className="flex flex-col gap-2">
						<Label htmlFor="media-upload-alt">Description</Label>
						<Input
							aria-invalid={error?.field === "alt"}
							autoComplete="off"
							id="media-upload-alt"
							maxLength={300}
							onChange={(event) => setAlt(event.target.value)}
							placeholder="What the photo shows"
							value={alt}
						/>
						<p className="text-xs text-muted-foreground">
							Read aloud to people who can't see the photo, and used by search engines.
						</p>
						{error?.field === "alt" && (
							<p className="text-sm text-destructive" role="alert">{error.message}</p>
						)}
					</div>
				)}

				{error && error.field !== "file" && error.field !== "alt" && (
					<p className="text-sm text-destructive" role="alert">{error.message}</p>
				)}


				<div className="flex justify-end gap-2">
					<Button disabled={isSending} onClick={() => onOpenChange(false)} type="button" variant="ghost">
						Cancel
					</Button>
					<Button data-testid="media-upload-send" disabled={!ready || !alt.trim() || isSending} onClick={send} type="button">
						{isSending ? "Uploading…" : "Upload photo"}
					</Button>
				</div>

			</DialogContent>
		</Dialog>
	);
}
