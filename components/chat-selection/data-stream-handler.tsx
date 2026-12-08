"use client";

import { useEffect } from "react";
import { useSWRConfig } from "swr";
import { unstable_serialize } from "swr/infinite";
import { initialArtifactData, useArtifact } from "@/hooks/use-artifact";
import { useDataStream } from "@/components/data-stream-provider";
import { getChatHistoryPaginationKey } from "@/components/chat-selection/sidebar-history";






export function DataStreamHandler() {
	const { dataStream, setDataStream } = useDataStream();
	const { mutate } = useSWRConfig();
	const { artifact, setArtifact } = useArtifact();

	useEffect(() => {
		if (!dataStream?.length) {
			return;
		}

		const newDeltas = dataStream.slice();
		setDataStream([]);

		for (const delta of newDeltas) {
			if (delta.type === "data-chat-title") {
				mutate(unstable_serialize(getChatHistoryPaginationKey));
				continue;
			}

			setArtifact((draftArtifact) => {
				if (!draftArtifact) {
					return { 
						...initialArtifactData, 
						status: "streaming" 
					};
				}

				switch (delta.type) {
					case "data-codeDelta":
						return {
							...draftArtifact,
							content: delta.data,
							isVisible:
								draftArtifact.status === "streaming" &&
								draftArtifact.content.length > 300 &&
								draftArtifact.content.length < 310
									? true
									: draftArtifact.isVisible,
							status: "streaming",
						};

					case "data-id":
						return {
							...draftArtifact,
							documentId: delta.data,
							status: "streaming",
						};

					case "data-title":
						return {
							...draftArtifact,
							title: delta.data,
							status: "streaming",
						};

					case "data-kind":
						return {
							...draftArtifact,
							kind: delta.data,
							status: "streaming",
						};

					case "data-clear":
						return {
							...draftArtifact,
							content: "",
							status: "streaming",
						};

					case "data-finish":
						return {
							...draftArtifact,
							status: "idle",
						};

					default:
						return draftArtifact;
				}
			});
		}
	}, [dataStream, setArtifact, artifact, setDataStream, mutate]);

	return null;
}







