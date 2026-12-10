// @/services/harness/git/github-app.ts
//
// Short-lived GitHub tokens that reach ONE repository, made through a GitHub
// App installed on the organisation.
//
// Why: a dev environment sandbox on Modal can only have a credential
// attached to every request it makes to github.com, not to one repository's
// addresses as on Vercel (legacy/dev-environment-vercel/network-policy.ts). The
// organisation-wide GITHUB_PAT attached that way would let the coding agent
// read or push any site's repository. A token from here can only do what it
// was made for: read one repository, or (for the length of a Publish) write
// to it, and it stops working after an hour whatever happens to it.
//
// Nothing else in the app uses this yet: Octokit and the Vercel sandbox go
// on using GITHUB_PAT.
//
// Settings (.env.local, and the deployment's environment):
//   GITHUB_APP_ID            the App's id (a number)
//   GITHUB_APP_PRIVATE_KEY   its private key: the .pem file's text, with
//                            real line breaks or with "\n" written out, or
//                            the whole file base64-encoded
//
// The App needs one permission, "Contents: Read and write", and has to be
// installed on every site repository.

import { createPrivateKey, createSign } from "node:crypto";




const ORG = process.env.GITHUB_ORGANIZATION || "PawPawLabs";
const API = "https://api.github.com";


export type RepoToken = {
    token: string;
    // When GitHub stops accepting it (an hour after it was made).
    expiresAt: number;
    write: boolean;
};




export function githubAppReady(): boolean {
    return Boolean(process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY);
}




// The private key as PEM text, however it was put in the environment.
export function normalizePrivateKey(raw: string): string {
    let key = raw.trim().replace(/^["']|["']$/g, "");
    if (!key.includes("-----BEGIN")) {
        // The whole file, base64-encoded (the usual way round a host that
        // does not keep line breaks).
        key = Buffer.from(key, "base64").toString("utf8").trim();
    }
    return key.replace(/\\n/g, "\n");
}




// The App's own proof of who it is: a JWT signed with its private key, good
// for a few minutes. GitHub allows ten; this asks for nine, and dates it a
// minute back in case the clocks disagree.
export function appJwt(appId: string, privateKey: string, now: number = Date.now()): string {
    const seconds = Math.floor(now / 1000);
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: seconds - 60, exp: seconds + 9 * 60, iss: appId })}`;
    const signature = createSign("RSA-SHA256").update(unsigned).sign(createPrivateKey(normalizePrivateKey(privateKey))).toString("base64url");
    return `${unsigned}.${signature}`;
}




async function github<T>(path: string, init: { method?: string; token: string; body?: unknown }): Promise<T> {
    const response = await fetch(`${API}${path}`, {
        method: init.method ?? "GET",
        headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${init.token}`,
            "X-GitHub-Api-Version": "2022-11-28",
            ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
    });
    // Read to the end either way.
    const text = await response.text();
    if (!response.ok) {
        throw new Error(`GitHub App: ${init.method ?? "GET"} ${path} answered ${response.status}: ${text}`.slice(0, 600));
    }
    return JSON.parse(text) as T;
}




// Which installation of the App covers a repository. It does not change, so
// it is asked once per server process.
const installations = new Map<string, number>();

async function installationFor(repoName: string, jwt: string): Promise<number> {
    const known = installations.get(repoName);
    if (known) {
        return known;
    }
    const found = await github<{ id: number }>(`/repos/${ORG}/${encodeURIComponent(repoName)}/installation`, { token: jwt });
    installations.set(repoName, found.id);
    return found.id;
}




// A token for one repository: its contents, to read or to write. Nothing
// else, and no other repository.
export async function mintRepoToken({ repoName, write = false }: { repoName: string; write?: boolean }): Promise<RepoToken> {


    const appId = process.env.GITHUB_APP_ID;
    const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
    if (!appId || !privateKey) {
        throw new Error("The GitHub App is not set up (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY), so a token for the site's repository cannot be made.");
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(repoName)) {
        throw new Error("That is not a repository name.");
    }


    const jwt = appJwt(appId, privateKey);
    const installation = await installationFor(repoName, jwt);
    const made = await github<{ token: string; expires_at: string }>(`/app/installations/${installation}/access_tokens`, {
        method: "POST",
        token: jwt,
        body: { repositories: [repoName], permissions: { contents: write ? "write" : "read" } },
    });


    return { token: made.token, expiresAt: new Date(made.expires_at).getTime(), write };


}
