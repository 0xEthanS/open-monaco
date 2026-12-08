import { repoExists, readRepoFiles } from "@/services/ci-cd/lib/github";
import { CloneResult } from "@/services/ci-cd/types";



const ORG = process.env.GITHUB_ORGANIZATION!




export async function FetchClone({ repoName }: { repoName: string }): Promise<CloneResult> {
  const exists = await repoExists(repoName);
  if (!exists) {
    throw new Error(`Repo ${ORG}/${repoName} does not exist.`);
  }

  const files = await readRepoFiles(repoName);

  return {
    repo: `${ORG}/${repoName}`,
    filesCount: files.length,
    paths: files.map((f) => f.path),
    files,
  };
}