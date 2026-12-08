// @/services/ci-cd/lib/site-history.ts
//
// A site's published versions, read from GitHub: the commits on main that
// the Publish button made. Used by the "Version history" dialog in the
// editor (GET /api/devenv/versions).
//
// Which commits are publishes: the ones whose message carries the publish
// mark (PUBLISH_TRAILER in services/dev-environment/config.ts), which only
// the Publish button writes. Other systems push to main too (package
// updates and the like, some with the same git identity as the sandbox), so
// the author alone does not tell a publish from those. The author is still
// asked for (PUBLISH_AUTHOR_EMAIL) as a first pass GitHub can do itself;
// GitHub cannot filter on a message, so the mark is checked here.
//
// Publishes made before the mark existed do not carry it and are not
// listed: a site's history starts at its first publish after that.

import { Octokit } from "@octokit/rest";
import { PUBLISH_AUTHOR_EMAIL, PUBLISH_TRAILER } from "@/services/dev-environment/config";




const ORG = process.env.GITHUB_ORGANIZATION!




function getOctokit() {
    return new Octokit({ auth: process.env.GITHUB_PAT });
}




// How many versions a page of the list aims for, how many commits are asked
// of GitHub at a time, and how many of those requests one page may take
// (a main with long runs of other systems' commits between publishes).
export const VERSIONS_PER_PAGE = 30;
const COMMITS_PER_REQUEST = 100;
const REQUESTS_PER_PAGE = 5;




export type SiteVersion = {
    sha: string;
    // The first line of the publish message.
    title: string;
    // ISO date of the publish.
    date: string;
    // True for the version main is at now, i.e. the live site.
    current: boolean;
};


export type SiteVersionsPage = {
    versions: SiteVersion[];
    // What to ask for to get the versions after these (older ones), or null
    // when there are none. It is a position in GitHub's own paging, so the
    // caller passes it back as it is.
    next: number | null;
};




// Is this commit a publish? Its message has the publish mark on a line of
// its own. (Exported for tests/unit/versions.test.ts.)
export function isPublishCommit(message: string | null | undefined) {
    return String(message ?? "")
        .split("\n")
        .some((line) => line.trim() === PUBLISH_TRAILER);
}




// What the list shows for a commit message: its first line, without the
// publish mark. (Exported for tests/unit/versions.test.ts.)
export function versionTitle(message: string | null | undefined) {
    const lines = String(message ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && line !== PUBLISH_TRAILER);
    return lines[0] ?? "";
}




// A page of a site's publishes, newest first. `from` is 1 for the newest,
// or the `next` of the page before.
//
// Whole requests' worth of commits are read until the page has enough
// versions or main runs out, so a page can hold a few more than
// VERSIONS_PER_PAGE, and fewer when the request limit is reached first
// (`next` then still points on).
export async function listSiteVersions(repoName: string, from = 1): Promise<SiteVersionsPage> {


    const octokit = getOctokit();


    // What main is at now, to mark the live version. Only the newest page
    // can hold it.
    const head = from === 1
        ? await octokit.repos.listCommits({ owner: ORG, repo: repoName, sha: "main", per_page: 1 })
        : null;
    const headSha = head?.data[0]?.sha ?? null;


    const versions: SiteVersion[] = [];
    let page = from;
    let next: number | null = null;


    for (let request = 0; request < REQUESTS_PER_PAGE; request += 1) {

        const { data: commits } = await octokit.repos.listCommits({
            owner: ORG,
            repo: repoName,
            sha: "main",
            author: PUBLISH_AUTHOR_EMAIL,
            per_page: COMMITS_PER_REQUEST,
            page,
        });

        for (const commit of commits) {
            if (isPublishCommit(commit.commit.message)) {
                versions.push({
                    sha: commit.sha,
                    title: versionTitle(commit.commit.message),
                    date: commit.commit.committer?.date ?? commit.commit.author?.date ?? "",
                    current: commit.sha === headSha,
                });
            }
        }

        // A short answer is the end of main.
        next = commits.length === COMMITS_PER_REQUEST ? page + 1 : null;
        page += 1;

        if (next === null || versions.length >= VERSIONS_PER_PAGE) {
            break;
        }

    }


    return { versions, next };


}
