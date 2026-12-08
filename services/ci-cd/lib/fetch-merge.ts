import { Octokit } from "@octokit/rest";

const GITHUB_ORG = process.env.GITHUB_ORGANIZATION || "PawPawLabs";

export interface MergeParams {
	repoName: string;
	branch: string;
	base?: string;
}

export interface MergeResult {
	merged: boolean;
	alreadyUpToDate: boolean;
	sha?: string;
	message: string;
}

export async function FetchMerge({
	repoName,
	branch,
	base = "main",
}: MergeParams): Promise<MergeResult> {
	if (!branch) {
		throw new Error("A branch is required to publish.");
	}

	const token = process.env.GITHUB_PAT;
	if (!token) {
		throw new Error("GITHUB_PAT is not configured.");
	}

	const octokit = new Octokit({ auth: token });

	try {
		const res = await octokit.rest.repos.merge({
			owner: GITHUB_ORG,
			repo: repoName,
			base,
			head: branch,
			commit_message: `Publish: merge ${branch} into ${base}`,
		});

        const status: number = res.status;

		// 204 => base already contains head; nothing to merge.
        if (status === 204) {
            return {
                merged: true,
                alreadyUpToDate: true,
                message: `${base} is already up to date with ${branch}.`,
            };
        }

        // 201 => merge commit created.
        return {
            merged: true,
            alreadyUpToDate: false,
            sha: res.data.sha,
            message: `Merged ${branch} into ${base}.`,
        };
	} catch (err) {
		const status = (err as { status?: number })?.status;

		if (status === 409) {
			throw new Error(
				`Merge conflict between ${branch} and ${base}. Resolve before publishing.`
			);
		}
		if (status === 404) {
			throw new Error(
				`Repo or branch not found (${GITHUB_ORG}/${repoName}, head: ${branch}).`
			);
		}
		throw new Error(err instanceof Error ? err.message : "Merge failed.");
	}
}