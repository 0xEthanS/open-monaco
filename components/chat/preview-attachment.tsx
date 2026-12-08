"use client";

import { useState } from "react";
// biome-ignore lint/correctness/noUnusedImports: kept with the commented-out <Image> below
import Image from "next/image";
import type { Attachment } from "@/lib/types";
import { Loader } from "@/components/elements/loader";
import { CrossSmallIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";






export const PreviewAttachment = (
	{
		attachment,
		isUploading = false,
		onRemove,
	}: {
		attachment: Attachment;
		isUploading?: boolean;
		onRemove?: () => void;
	}
) => {
	const { name, url, contentType } = attachment;
	const [failed, setFailed] = useState(false);

	return (
		<div
			className="group relative size-16 overflow-hidden rounded-lg border bg-muted"
			data-testid="input-attachment-preview"
		>
			{/* A plain <img>, not next/image: an attachment is now an image
			    for the website, shown from the browser's own copy (a blob:
			    address) before it is sent and from the site's preview after,
			    and next/image refuses both. One that cannot be loaded (an old
			    chat, the preview asleep) shows the plain tile instead.
			<Image alt={name ?? "An image attachment"} className="size-full object-cover" height={64} src={url} width={64} />
			*/}
			{contentType?.startsWith("image") && url && !failed ? (
				// biome-ignore lint/performance/noImgElement: see above
				<img
					alt={name ?? "An image attachment"}
					className="size-full object-cover"
					height={64}
					onError={() => setFailed(true)}
					src={url}
					width={64}
				/>
			) : contentType?.startsWith("image") ? (
				<div className="flex size-full items-center justify-center text-muted-foreground text-xs">
					Image
				</div>
			) : (
				<div className="flex size-full items-center justify-center text-muted-foreground text-xs">
					File
				</div>
			)}

			{isUploading && (
				<div
					className="absolute inset-0 flex items-center justify-center bg-black/50"
					data-testid="input-attachment-loader"
				>
					<Loader size={16} />
				</div>
			)}

			{onRemove && !isUploading && (
				<Button
					className="absolute top-0.5 right-0.5 size-4 rounded-full p-0 opacity-0 transition-opacity group-hover:opacity-100"
					onClick={onRemove}
					size="sm"
					variant="destructive"
				>
					<CrossSmallIcon size={8} />
				</Button>
			)}

			<div className="absolute inset-x-0 bottom-0 truncate bg-linear-to-t from-black/80 to-transparent px-1 py-0.5 text-[10px] text-white">
				{name}
			</div>
		</div>
	);
};







