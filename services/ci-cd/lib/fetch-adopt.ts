// services/ci-cd/lib/fetch-adopt.ts

import { repoExists } from "@/services/ci-cd/lib/github";
import { createVercelProject } from "@/services/ci-cd/lib/vercel-project";
import { AdoptResult } from "@/services/ci-cd/types";

const ORG = process.env.GITHUB_ORGANIZATION!;

// Adopt an EXISTING org repo: confirm it's actually there, then run the Vercel
// half of the pipeline (project + production deployment).
//
// Unlike FetchDeploy, there's no createRepoAndPush and no validateInSandbox
// here — the code already lives in GitHub, so there's nothing to scaffold and
// nothing to build in a sandbox first. We only need to wire it up to Vercel.
export async function FetchAdopt({
	repoName,
}: {
	repoName: string;
}): Promise<AdoptResult> {
	if (!repoName || typeof repoName !== "string") {
		throw new Error("Missing or invalid repoName.");
	}

	const exists = await repoExists(repoName);
	if (!exists) {
		throw new Error(`Repo ${ORG}/${repoName} does not exist.`);
	}

	const fullRepo = `${ORG}/${repoName}`;
	const vercelProject = await createVercelProject(repoName, fullRepo);

	return {
		repo: `https://github.com/${fullRepo}`,
		vercelProject: vercelProject.url,
		vercelProjectId: vercelProject.projectId,
		deployed: vercelProject.deployed,
	};
}