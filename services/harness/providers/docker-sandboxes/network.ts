// @/services/harness/providers/docker-sandboxes/network.ts
//
// The one secret a Docker Sandboxes sandbox uses, and the hosts it may reach.
// The Docker Sandboxes counterpart of providers/modal/network.ts; data only,
// so it can be tested (tests/unit/sbx-args.test.ts). provider.ts turns it
// into `sbx` command lines (sbx.ts).
//
// The Anthropic key never exists inside the sandbox, where the coding agent
// and the site's own code run. It is stored on the host (`sbx secret set
// anthropic`, kept in the macOS Keychain), the sandbox's environment holds
// only a placeholder, and a proxy on the host adds the real key to requests
// going to Anthropic's hosts, outside the sandbox.
// https://docs.docker.com/ai/sandboxes/configuration/credentials/
//
// THERE IS A LIST OF ALLOWED HOSTS, unlike on Modal: Docker Sandboxes has
// both the outside-added key and a deny-by-default network. The machine's
// policy is set to deny everything (`sbx policy init deny-all`, which is
// global), and each sandbox is given only its own hosts with rules scoped to
// it (`--sandbox`). Rules match the name a connection gives (TLS SNI or HTTP
// Host); the policy page lists a few cases where a denied host can still be
// reached, such as connections the proxy does not decrypt.
// https://docs.docker.com/ai/sandboxes/security/policy/
//
// What this does NOT protect against:
//
//   Spending. The agent cannot read the key, but anything in the sandbox can
//   send requests to api.anthropic.com and the proxy will add the key to
//   them. So the key stored here is a dedicated one, with its own spend
//   limit (as SANDBOX_ANTHROPIC_API_KEY is on Modal), never the main key.
//
//   Passthrough. A kit can turn on OAuth "passthrough", which sends the real
//   token into the sandbox. That defeats all of the above: do not use it, and
//   do not sign Claude Code in with a subscription (`/login` inside the
//   sandbox) either. Only the API key stored with `sbx secret set` is used.
//
//   The other hosts the key goes to. The proxy adds the Anthropic key to
//   requests for console.anthropic.com, claude.ai and mcp-proxy.anthropic.com
//   as well; they are left out of the allow-list, so they are not reachable.




// The service name `sbx secret set` takes for Anthropic (Claude).
// https://docs.docker.com/reference/cli/sbx/secret/set/
export const ANTHROPIC_SECRET_SERVICE = "anthropic";


// What the sandbox's environment holds instead of the key.
// UNCONFIRMED: from a Docker kit page, not the reference: ANTHROPIC_API_KEY
// set to the literal "proxy-managed". Check with `sbx exec NAME -- env`.
export const ANTHROPIC_KEY_ENV = "ANTHROPIC_API_KEY";
export const ANTHROPIC_KEY_PLACEHOLDER = "proxy-managed";


export const ANTHROPIC_DOMAIN = "api.anthropic.com";


// The host name a sandbox uses to reach a service on the host machine.
// https://docs.docker.com/ai/sandboxes/workflows/development/
export const HOST_FROM_SANDBOX = "host.docker.internal";




// The address the agent inside the sandbox calls for the app's compiler.
export function compilerUrlFromSandbox(hostPort: number): string {
	return `http://${HOST_FROM_SANDBOX}:${hostPort}`;
}


// The hosts one sandbox may reach, each given to
// `sbx policy allow network --sandbox NAME <host>`.
//
// The compiler runs on the host. The sandbox calls it as
// host.docker.internal:PORT, but the proxy turns that into localhost before
// it checks the policy, so the rule must name "localhost:PORT"; a rule for
// host.docker.internal does not match. Loopback is otherwise blocked, so the
// port keeps every other service on the host out of reach.
// https://docs.docker.com/ai/sandboxes/workflows/development/
// UNCONFIRMED: the docs show this only as a global rule
// ("sbx policy allow network localhost:11434"). Check it also works with
// --sandbox, from inside the sandbox: curl http://host.docker.internal:PORT
export function sandboxAllowedHosts(compilerHostPort: number): string[] {
	if (!Number.isInteger(compilerHostPort) || compilerHostPort < 1 || compilerHostPort > 65535) {
		throw new Error(`Not a port: ${compilerHostPort}`);
	}
	return [ANTHROPIC_DOMAIN, `localhost:${compilerHostPort}`];
}
