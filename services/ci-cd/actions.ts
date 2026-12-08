"use server";

import { FetchDeploy } from "@/services/ci-cd/lib/fetch-deploy";
import type { FileEntry } from "@/services/ci-cd/types";
import { merge } from "@/services/ci-cd/pipeline";




export async function deployAction(repoName: string, files: FileEntry[]) {
  return FetchDeploy({ repoName, files });
}






export async function publishAction(repoName: string, branch: string) {
	return merge(repoName, branch);
}




