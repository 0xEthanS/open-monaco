// lib/ci-cd/fetch-routes.ts

import { repoExists, readRepoFiles } from "@/services/ci-cd/lib/github";
import { extractRoutes } from "@/services/ci-cd/lib/routes";
import { RoutesResult } from "@/services/ci-cd/types";

export async function FetchRoutes({ repoName }: { repoName: string }): Promise<RoutesResult> {
  const exists = await repoExists(repoName);
  if (!exists) {
    throw new Error(`Repo ${repoName} not found.`);
  }

  const files = await readRepoFiles(repoName);
  const routes = extractRoutes(files);

  return {
    repo: repoName,
    routes,
    pageCount: routes.filter((r) => r.type === "page").length,
    apiCount: routes.filter((r) => r.type === "api").length,
  };
}



