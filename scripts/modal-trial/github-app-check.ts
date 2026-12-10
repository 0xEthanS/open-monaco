// @/scripts/modal-trial/github-app-check.ts
//
// Is the GitHub App set up the way the Modal provider needs it
// (services/harness/git/github-app.ts)? Reads only: it asks GitHub who the App
// is, where it is installed, and makes one-hour tokens to see what they can
// and cannot reach. It writes nothing to any repository, and prints no
// secret (a token is shown as its length).
//
// From the repository's root:
//
//   node --import tsx --env-file=.env.local scripts/modal-trial/github-app-check.ts
//   node --import tsx --env-file=.env.local scripts/modal-trial/github-app-check.ts <a site's repository> <another site's repository>

import { appJwt, githubAppReady, mintRepoToken, normalizePrivateKey } from "@/services/harness/git/github-app";






const ORG = process.env.GITHUB_ORGANIZATION || "PawPawLabs";
const repos = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["new-test-repo"];


function say(label: string, value: unknown) {
	console.log(`  ${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

async function api(path: string, token: string, method: string = "GET") {
	const response = await fetch(`https://api.github.com${path}`, {
		method,
		headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
	});
	const text = await response.text();
	let body: unknown = null;
	try {
		body = JSON.parse(text);
	} catch {
		body = text.slice(0, 200);
	}
	return { status: response.status, body: body as Record<string, unknown> & unknown[] };
}

// What git itself does first: ask the repository for its refs, with the
// token as the password. 200 means a clone or fetch would work.
async function gitRefs(repo: string, token: string, service: "git-upload-pack" | "git-receive-pack") {
	const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
	const response = await fetch(`https://github.com/${ORG}/${repo}.git/info/refs?service=${service}`, { headers: { Authorization: `Basic ${basic}` } });
	await response.text();
	return response.status;
}






async function main() {


	console.log("\n▶ The settings");
	say("GITHUB_APP_ID set", Boolean(process.env.GITHUB_APP_ID));
	say("GITHUB_APP_PRIVATE_KEY set", Boolean(process.env.GITHUB_APP_PRIVATE_KEY));
	say("organisation", ORG);
	if (!githubAppReady()) {
		say("result", "NOT READY: one of the two settings is missing from .env.local");
		return;
	}
	const appId = process.env.GITHUB_APP_ID as string;
	say("app id looks like a number", /^\d+$/.test(appId.trim()));

	let key = "";
	try {
		key = normalizePrivateKey(process.env.GITHUB_APP_PRIVATE_KEY as string);
		say("private key reads as", key.split("\n")[0]);
		say("private key lines", key.split("\n").length);
	} catch (error) {
		say("private key", `could not be read: ${(error as Error).message}`);
		return;
	}


	console.log("\n▶ Does GitHub accept the App's proof of who it is?");
	let jwt = "";
	try {
		jwt = appJwt(appId.trim(), process.env.GITHUB_APP_PRIVATE_KEY as string);
	} catch (error) {
		say("signing", `FAILED: ${(error as Error).message.slice(0, 200)}`);
		return;
	}
	const app = await api("/app", jwt);
	say("GET /app", app.status);
	if (app.status !== 200) {
		say("GitHub said", JSON.stringify(app.body).slice(0, 300));
		say("result", "NOT WORKING: GitHub does not accept the id and key together (wrong id, or a key from another App)");
		return;
	}
	say("app name", app.body.name);
	say("owned by", (app.body.owner as { login?: string } | undefined)?.login ?? "?");
	say("permissions", app.body.permissions);
	say("subscribed events", app.body.events);


	console.log("\n▶ Where it is installed");
	const installations = await api("/app/installations", jwt);
	const list = Array.isArray(installations.body) ? (installations.body as { id: number; account?: { login?: string }; repository_selection?: string; suspended_at?: string | null }[]) : [];
	say("installations", list.map((one) => `${one.account?.login} (${one.repository_selection} repositories${one.suspended_at ? ", SUSPENDED" : ""})`));
	say("installed on the organisation", list.some((one) => one.account?.login?.toLowerCase() === ORG.toLowerCase()));


	for (const repo of repos) {


		console.log(`\n▶ ${repo}`);
		const installed = await api(`/repos/${ORG}/${repo}/installation`, jwt);
		say("the App covers this repository", installed.status === 200 ? "yes" : `NO (GitHub answered ${installed.status})`);
		if (installed.status !== 200) {
			continue;
		}


		let read;
		try {
			read = await mintRepoToken({ repoName: repo, write: false });
		} catch (error) {
			say("read token", `FAILED: ${(error as Error).message.slice(0, 300)}`);
			continue;
		}
		say("read token", `made (${read.token.length} characters), good for ${Math.round((read.expiresAt - Date.now()) / 60000)} minutes`);
		const reachable = await api("/installation/repositories", read.token);
		const names = ((reachable.body as unknown as { repositories?: { name: string }[] }).repositories ?? []).map((one) => one.name);
		say("repositories that token reaches", names);
		say("only this one", names.length === 1 && names[0] === repo);
		say("a clone or fetch with it", `${await gitRefs(repo, read.token, "git-upload-pack")} (200 means it works)`);
		say("a push with it", `${await gitRefs(repo, read.token, "git-receive-pack")} (should be refused: 403)`);

		// Another site's repository must be out of reach.
		const other = repos.find((name) => name !== repo);
		if (other) {
			say(`${other} with this token`, `${await gitRefs(other, read.token, "git-upload-pack")} (should be refused: 401, 403 or 404)`);
		}


		let write;
		try {
			write = await mintRepoToken({ repoName: repo, write: true });
		} catch (error) {
			say("write token", `FAILED: ${(error as Error).message.slice(0, 300)}`);
			continue;
		}
		say("write token", `made (${write.token.length} characters)`);
		say("a push with the write token", `${await gitRefs(repo, write.token, "git-receive-pack")} (200 means Publish would be allowed to push; nothing was pushed)`);


	}


}

main().then(() => process.exit(0), (error) => {
	console.log(`\nStopped: ${String((error as Error)?.message ?? error).slice(0, 400)}`);
	process.exit(1);
});
