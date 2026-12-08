"use client";

import { useCallback, useMemo } from "react";
import useSWR from "swr";

export type UIArtifact = {
  title: string;
  documentId: string;
  kind: "code";
  content: string;
  isVisible: boolean;
  status: "streaming" | "idle";
  requestedVersionIndex?: number;
  isContentDirty?: boolean;
  lastUpdatedAt?: string | null; // ISO string from document.createdAt
};

export const initialArtifactData: UIArtifact = {
  documentId: "init",
  content: "",
  kind: "code",
  title: "",
  status: "idle",
  isVisible: false,
  requestedVersionIndex: undefined,
};

export function useArtifact() {
  const { data: localArtifact, mutate: setLocalArtifact } = useSWR<UIArtifact>(
    "artifact",
    null,
    {
      fallbackData: initialArtifactData,
    }
  );

  const artifact = useMemo(() => {
    if (!localArtifact) {
      return initialArtifactData;
    }
    return localArtifact;
  }, [localArtifact]);

  const setArtifact = useCallback(
    (updaterFn: UIArtifact | ((currentArtifact: UIArtifact) => UIArtifact)) => {
      setLocalArtifact((currentArtifact) => {
        const artifactToUpdate = currentArtifact || initialArtifactData;

        if (typeof updaterFn === "function") {
          return updaterFn(artifactToUpdate);
        }

        return updaterFn;
      });
    },
    [setLocalArtifact]
  );

  return useMemo(
    () => ({
      artifact,
      setArtifact,
    }),
    [artifact, setArtifact]
  );
}
