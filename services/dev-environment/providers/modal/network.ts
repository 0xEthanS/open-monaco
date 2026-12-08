// @/services/dev-environment/providers/modal/network.ts
//
// The credentials added to a Modal sandbox's requests on the way out. The
// Modal counterpart of Vercel's rules (legacy/dev-environment-vercel/network-policy.ts); data only, so it
// can be tested (tests/unit/modal-network.test.ts). provider.ts turns it
// into Modal's own objects.
//
// The same idea as on Vercel: the GitHub credential and the Anthropic key
// never exist inside the sandbox, where the coding agent and the site's own
// code run. Modal adds them to matching requests outside the container, from
// a named secret (its "outbound policy").
//
// THERE IS NO LIST OF ALLOWED HOSTS, and that is a difference from Vercel
// that matters. Modal gives a sandbox either a list of hosts it may reach or
// secrets added outside it, not both: it refuses the two together when a
// sandbox is made and refuses to add either one afterwards
// (scripts/modal-trial/policy-probe.mjs, 2026-11-27). Keeping the keys out
// of the sandbox was chosen. So a Modal sandbox can reach any host: the
// coding agent, or a site's own code, could send files anywhere or fetch
// anything. What still stands between a misled agent and that is its own
// configuration (web fetch and web search denied, shell commands limited to
// a list: writeOpencodeConfig in index.ts), which is a setting the agent
// keeps to, not a wall. If Modal comes to allow both, the list belongs back
// here (the hosts are the keys of `allow` in legacy/dev-environment-vercel/network-policy.ts).
//
// Where Modal is coarser than Vercel in what it attaches, and what stands in
// for the missing rule:
//
//   A credential is attached by DOMAIN only: no path, no method.
//
//   GitHub. Vercel attaches the organisation's token only to this site's
//   clone and push addresses. Here whatever is attached goes on every
//   request to github.com, so it is never the organisation's token: it is a
//   token that can only read this one repository (services/ci-cd/lib/
//   github-app.ts), swapped for one that can write for the length of a
//   Publish and swapped back.
//
//   Anthropic. Vercel attaches the key only to POST /v1/messages. Here it is
//   on every request to api.anthropic.com. SANDBOX_ANTHROPIC_API_KEY (a key
//   of its own, with its own spend limit) is the bound on that.




export const GITHUB_DOMAIN = "github.com";
export const ANTHROPIC_DOMAIN = "api.anthropic.com";


// The keys inside the two secrets, as the header templates name them.
export const GITHUB_SECRET_KEY = "GITHUB_BASIC";
export const ANTHROPIC_SECRET_KEY = "ANTHROPIC_API_KEY";




// The names of the two secrets on Modal. One Anthropic secret for every
// sandbox; one GitHub secret per site, because each holds a token for that
// site's repository only. The prefix keeps a trial's secrets apart.
export function modalSecretNames(sandboxName: string, prefix: string = "harness") {
	return {
		anthropic: `${prefix}-anthropic`,
		github: `${prefix}-github-${sandboxName}`,
	};
}




// What git sends for a token: HTTP Basic, user "x-access-token". Stored
// already encoded, because the header template can only drop a value in.
export function githubBasic(token: string): string {
	return Buffer.from(`x-access-token:${token}`).toString("base64");
}




export type ModalHeaderRule = {
	domain: string;
	// The named secret the value comes from.
	secret: string;
	// Header name -> template; "$KEY" is replaced with that key of the secret.
	headers: Record<string, string>;
};


// The credentials added on the way out, for one site's sandbox.
export function modalHeaderRules(sandboxName: string, prefix?: string): ModalHeaderRule[] {
	const names = modalSecretNames(sandboxName, prefix);
	return [
		{ domain: GITHUB_DOMAIN, secret: names.github, headers: { Authorization: `Basic $${GITHUB_SECRET_KEY}` } },
		{ domain: ANTHROPIC_DOMAIN, secret: names.anthropic, headers: { "x-api-key": `$${ANTHROPIC_SECRET_KEY}` } },
	];
}




// Whether the GitHub token a sandbox has should be replaced now.
//   - it is the wrong kind (a Publish needs one that can write; after it,
//     one that can only read)
//   - or it has less than `margin` left. A token lasts an hour and a sandbox
//     up to a day, so it is renewed on an open once it is getting old.
export function needsNewGithubToken(
	current: { expiresAt: number; write: boolean } | undefined,
	want: { write: boolean },
	now: number = Date.now(),
	marginMs: number = 15 * 60 * 1000
): boolean {
	if (!current) {
		return true;
	}
	if (current.write !== want.write) {
		return true;
	}
	return current.expiresAt - now < marginMs;
}
