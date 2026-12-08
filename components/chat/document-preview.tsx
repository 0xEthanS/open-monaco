"use client";

import equal from "fast-deep-equal";
import { memo, useCallback, useMemo } from "react";
import useSWR from "swr";

import type { UIArtifact } from "@/hooks/use-artifact";
import { useArtifact } from "@/hooks/use-artifact";

import type { Document } from "@/lib/db/schema";
import { cn, fetcher } from "@/lib/utils";

import {
	DocumentToolCall,
	DocumentToolResult,
} from "@/components/chat/document";

import { 
	FileIcon, 
	FullscreenIcon, 
	LoaderIcon 
} from "@/components/icons";






/*
 * Custom ease-out with punch — cubic-bezier(0.23, 1, 0.32, 1)
 * Applied via CSS variable so sub-components inherit it.
 */
const EASE_OUT = "cubic-bezier(0.23,1,0.32,1)";






export function DocumentPreview(
	{
		output,
		isUpdated,
		count,
	}: {
		output?: any;
		isUpdated?: any;
		count: any;
	}
) {


	const countNumber = Number(count);


	const { 
		artifact, 
		setArtifact 
	} = useArtifact();


	const { 
		data: documents, 
		isLoading: isDocumentsFetching 
	} = useSWR<Document[]>(
		output ? `/api/document?id=${output.id}` : null, 
		fetcher
	);


	const previewDocument = useMemo(() => documents?.[0], [documents]);


	if (artifact.isVisible) {
		if (output) {
			return (
				<DocumentToolResult
					count={countNumber}
					result={{
						id: output.id,
						title: output.title,
						kind: output.kind,
					}}
					type="create"
				/>
			);
		}

		if (isUpdated) {
			if (!output) {
				return <LoadingSkeleton />;
			}

			return (
				<div className="bg-amber-300">
					<DocumentToolCall
						args={{
							title: output.title,
							kind: output.kind,
						}}
						type="create"
					/>
				</div>
			);
		}

	}


	if (isDocumentsFetching) {
		return <LoadingSkeleton />;
	}


	const document: Document | null = previewDocument
		? previewDocument
		: artifact.status === "streaming"
			? {
					title: artifact.title,
					kind: artifact.kind,
					content: artifact.content,
					id: artifact.documentId,
					createdAt: new Date(),
					userId: "noop",
				}
			: null;


	if (!document) {
		return <LoadingSkeleton />;
	}


	return (
		<div
			className={cn(
				"relative w-full max-w-[450px] cursor-pointer",
				"transition-[transform,box-shadow] duration-150",
				"hover:bg-muted/50",
				"active:scale-[0.98]"
			)}
			style={{ transitionTimingFunction: EASE_OUT }}
		>
			<HitboxLayer
				count={countNumber}
				result={output}
				setArtifact={setArtifact}
			/>

			<DocumentHeader
				count={countNumber}
				isStreaming={artifact.status === "streaming"}
				title={document.title}
			/>
		</div>
	);


}






/*
 * Loading skeleton — staggered pulse timing so the elements
 * don't all breathe in unison. Feels more alive.
 */
const LoadingSkeleton = () => (
	<div className="w-full max-w-[450px]">
		<div className="flex flex-row items-center justify-between gap-2 rounded-2xl border border-border/60 p-4">
			<div className="flex flex-row items-center gap-3">
				<div className="text-muted-foreground">
					<div className="size-4 animate-pulse rounded-md bg-muted-foreground/20" />
				</div>
				<div
					className="h-4 w-32 animate-pulse rounded-lg bg-muted-foreground/20"
					style={{ animationDelay: "75ms" }}
				/>
				<div
					className="h-3 w-16 animate-pulse rounded-lg bg-muted-foreground/20"
					style={{ animationDelay: "150ms" }}
				/>
			</div>
			<div className="w-8" />
		</div>
	</div>
);






const PureHitboxLayer = ({
	result,
	setArtifact,
	count,
}: {
	result: any;
	setArtifact: (
		updaterFn: UIArtifact | ((currentArtifact: UIArtifact) => UIArtifact)
	) => void;
	count: any;
}) => {
	const handleClick = useCallback(() => {
		setArtifact((artifact) =>
			artifact.status === "streaming"
				? { ...artifact, isVisible: true }
				: {
						...artifact,
						title: result.title,
						documentId: result.id,
						kind: result.kind,
						isVisible: true,
						requestedVersionIndex: count,
					}
		);
	}, [setArtifact, result, count]);

	return (
		<div
			aria-hidden="true"
			className="absolute top-0 left-0 z-10 size-full rounded-xl"
			onClick={handleClick}
			role="presentation"
		>
			<div className="flex w-full items-center justify-end p-4">
				<div
					className={cn(
						"absolute top-[13px] right-[9px] rounded-md p-2",
						"text-muted-foreground",
						"transition-[background-color,color] duration-150",
						"hover:bg-muted hover:text-foreground"
					)}
					style={{ transitionTimingFunction: EASE_OUT }}
				>
					<FullscreenIcon />
				</div>
			</div>
		</div>
	);
};






const HitboxLayer = memo(PureHitboxLayer, (prevProps, nextProps) => {
	if (!equal(prevProps.result, nextProps.result)) {
		return false;
	}
	return true;
});






const PureDocumentHeader = ({
	title,
	isStreaming,
	count,
}: {
	title: string;
	isStreaming: boolean;
	count: any;
}) => {
	const versionNumber = count + 1;

	return (
		<div className="flex flex-row items-start justify-between gap-2 rounded-2xl border border-border/60 p-4 sm:items-center">
			<div className="flex flex-row items-start gap-3 sm:items-center">
				<div className="text-muted-foreground">
					{isStreaming ? (
						<div className="animate-spin">
							<LoaderIcon />
						</div>
					) : (
						<FileIcon />
					)}
				</div>
				<div className="-translate-y-1 sm:translate-y-0">
					<span className="font-medium">{title}</span>
					<span className="ml-1.5 text-xs text-muted-foreground">
						v{versionNumber}
					</span>
				</div>
			</div>
			<div className="w-8" />
		</div>
	);
};






const DocumentHeader = memo(PureDocumentHeader, (prevProps, nextProps) => {
	if (prevProps.title !== nextProps.title) {
		return false;
	}
	if (prevProps.isStreaming !== nextProps.isStreaming) {
		return false;
	}

	return true;
});







