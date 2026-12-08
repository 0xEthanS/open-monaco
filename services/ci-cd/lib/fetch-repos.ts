import { listOrgRepos } from "@/services/ci-cd/lib/github";
import { ReposResult } from "@/services/ci-cd/types";

export async function FetchRepos({ account }: { account: string }): Promise<ReposResult> {
  const repos = await listOrgRepos(account);
  return {
    count: repos.length,
    repos,
  };
}

