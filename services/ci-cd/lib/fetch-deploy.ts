// lib/ci-cd/fetch-deploy.ts

import { validateInSandbox } from "@/services/ci-cd/lib/sandbox-validate";
import { repoExists, createRepoAndPush } from "@/services/ci-cd/lib/github";
import { createVercelProject } from "@/services/ci-cd/lib/vercel-project";
import type { FileEntry } from "@/services/ci-cd/types";
import { DeployResult } from "@/services/ci-cd/types";




const ORG = process.env.GITHUB_ORGANIZATION!;




export async function FetchDeploy({
	repoName,
	files,
}: {
	repoName: string;
	files: FileEntry[];
}): Promise<DeployResult> {

	//console.log("---------- RepoName: ", repoName);


	if (!repoName || typeof repoName !== "string") {
		throw new Error("Missing or invalid repoName.");
	}
	if (!Array.isArray(files) || files.length === 0) {
		throw new Error("Missing or empty files array.");
	}

	const exists = await repoExists(repoName);
	if (exists) {
		throw new Error(`Repo ${ORG}/${repoName} already exists.`);
	}

	const validation = await validateInSandbox(files);
	if (!validation.success) {
		throw new Error(`Sandbox validation failed: ${validation.error}`);
	}

	const fullRepo = await createRepoAndPush(repoName, files);
	const vercelProject = await createVercelProject(repoName, fullRepo);

	return {
		repo: `https://github.com/${fullRepo}`,
		vercelProject: vercelProject.url,
		vercelProjectId: vercelProject.projectId,
		filesCount: files.length,
		paths: files.map((f) => f.path),
	};
}







