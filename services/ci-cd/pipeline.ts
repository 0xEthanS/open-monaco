import { FetchClone } from "@/services/ci-cd/lib/fetch-clone";
import { FetchRepos } from "@/services/ci-cd/lib/fetch-repos";
import { FetchRoutes } from "@/services/ci-cd/lib/fetch-routes";
import { FetchDeploy } from "@/services/ci-cd/lib/fetch-deploy";
import { FetchAdopt } from "@/services/ci-cd/lib/fetch-adopt";
import { FetchMerge, type MergeResult } from "@/services/ci-cd/lib/fetch-merge";
import { 
	FileEntry, 
	repoEntry,
	DeployResult,
	AdoptResult,
	CloneResult, 
	ReposResult, 
	RouteEntry, 
	RoutesResult, 
} from "@/services/ci-cd/types";






export async function deploy(repoName: string, files: FileEntry[]): Promise<DeployResult> {
  return FetchDeploy({ repoName, files });
}


// Adopt an existing org repo (no scaffolding/build) and deploy it to Vercel.
export async function adopt(repoName: string): Promise<AdoptResult> {
  return FetchAdopt({ repoName });
}


export async function clone(repoName: string): Promise<CloneResult> {
  return FetchClone({ repoName });
}


export async function repos(account: string): Promise<ReposResult> {
	return FetchRepos({ account })
}


export async function routes(repoName: string): Promise<RoutesResult> {
  return FetchRoutes({ repoName });
}


export async function merge(
	repoName: string,
	branch: string,
	base = "main"
): Promise<MergeResult> {
	return FetchMerge({ repoName, branch, base });
}