// @/legacy/dev-environment-vercel/network-policy.ts
//
// RETIRED 2026-11-26 with the Vercel provider beside it (vercel.ts); nothing
// else imports it. Kept for reference, and because it is the record of which
// hosts a sandbox needs and which requests carry a credential: Modal's rules
// (services/dev-environment/providers/modal/network.ts) are coarser, and the
// list of hosts would come from here if Modal comes to allow one.
//
// Egress for the dev environment. Secrets are injected by the sandbox
// firewall on the way out ("credential brokering"), so the GitHub token and
// the Anthropic key never exist inside the sandbox. Everything not listed is
// blocked. Verified in the Phase 0 spike (MIGRATION-DEV-ENVIRONMENT.md §8).


import { GITHUB_ORG } from "@/services/dev-environment/config";





type NetworkMatcher = { exact?: string; startsWith?: string; regex?: string };
type NetworkRule = {
	match?: {
		path?: NetworkMatcher;
		method?: string[];
		queryString?: { key?: NetworkMatcher; value?: NetworkMatcher }[];
	};
	transform?: { headers: Record<string, string> }[];
};






// Credentials are attached only to the exact requests that need them, so a
// secret can't be borrowed for anything else from inside the sandbox:
//
//   GitHub     only this site's own repository, and only to read it (clone,
//              fetch). The token is one organisation-wide token, so without
//              the path rule a sandbox could read or push any customer's
//              repository. Pushing is added for the length of a Publish
//              (allowPush) and removed again, so nothing can push to main
//              except Publish.
//   Anthropic  only POST /v1/messages, the one call the agent makes.
//              SANDBOX_ANTHROPIC_API_KEY, when set, is used instead of the
//              app's own key, so sandbox usage can have its own spend limit.
//
// Requests to those hosts that don't match are still allowed, just without
// the credential.
export function buildNetworkPolicy({ repoName, allowPush = false }: { repoName?: string; allowPush?: boolean } = {}) {


	const githubAuth = Buffer.from(`x-access-token:${process.env.GITHUB_PAT ?? ""}`).toString("base64");
	const githubHeaders = [{ headers: { authorization: `Basic ${githubAuth}` } }];
	// git over HTTPS makes two kinds of request per operation: a GET of
	// info/refs naming the service, then a POST to the service.
	const repoPath = repoName ? `/${GITHUB_ORG}/${repoName}.git/` : null;
	const gitService = (service: "git-upload-pack" | "git-receive-pack"): NetworkRule[] => repoPath ? [
		{
			match: {
				method: ["GET"],
				path: { exact: `${repoPath}info/refs` },
				queryString: [{ key: { exact: "service" }, value: { exact: service } }],
			},
			transform: githubHeaders,
		},
		{
			match: { method: ["POST"], path: { exact: `${repoPath}${service}` } },
			transform: githubHeaders,
		},
	] : [];


	const anthropicKey = process.env.SANDBOX_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY || "";


	const allow: Record<string, NetworkRule[]> = {

		// git clone / fetch of this site's repo (credentials injected);
		// push only while a Publish is in flight
		"github.com": [...gitService("git-upload-pack"), ...(allowPush ? gitService("git-receive-pack") : [])],
		"codeload.github.com": [],
		"*.githubusercontent.com": [],
		// opencode's installer looks up the latest release here (no credentials)
		"api.github.com": [],

		// package installs
		"registry.npmjs.org": [],

		// opencode: installer, model catalogue, and the model API (key injected)
		"opencode.ai": [],
		// models.opencode.ai: fetched on every `opencode serve` start; while it is
		// unreachable, authenticated requests (incl. /global/health) hang.
		"*.opencode.ai": [],
		"models.dev": [],
		"api.anthropic.com": [{
			match: { method: ["POST"], path: { exact: "/v1/messages" } },
			transform: [{ headers: { "x-api-key": anthropicKey } }],
		}],

		// next/font/google fetches these at dev time
		"fonts.googleapis.com": [],
		"fonts.gstatic.com": [],

	};


	// Per-deployment extras a site needs while running in dev (its own API,
	// CMS, image hosts...). Comma-separated, no credentials.
	for (const domain of (process.env.DEV_ENV_EXTRA_ALLOWED_DOMAINS ?? "").split(",")) {
		const trimmed = domain.trim();
		if (trimmed && !allow[trimmed]) {
			allow[trimmed] = [];
		}
	}


	return { allow };


}
