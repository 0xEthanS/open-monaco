// @/services/harness/providers/docker-sandboxes/sbx.ts
//
// The command lines for Docker's `sbx` CLI (Docker Sandboxes), built as
// argument arrays. Pure: nothing here runs a program, reads a file or reads
// the environment, so every line can be tested (tests/unit/sbx-args.test.ts).
// core.ts hands these arrays to the program (run.ts) as they are, never through a
// shell, so a value with a space, a quote or a ";" stays one argument.
//
// Every value that came from outside (a sandbox name, a host, a path) is
// checked first, and a value that starts with "-" is refused, so it can never
// be read as a flag.
//
// The flags are taken from Docker's reference pages (the URL is above each
// builder), read 2026-12-11. Where the pages were silent or unclear the line
// is marked "UNCONFIRMED:" with what to check by hand on a real `sbx`. They
// were written for sbx 0.48.0 or later (SBX_MIN_VERSION in identify.ts):
// that release renamed several flags and changed `sbx ls --json`.
//
// NOTE: the `sbx` on a developer's PATH may be Vercel's sandbox CLI, which has
// nothing to do with this. identify.ts tells the two apart; check before
// running anything.




// The program's name. provider.ts may be given a full path instead.
export const SBX_PROGRAM = "sbx";


// The built-in agent the sandbox is made for (the first argument of create).
export const SBX_AGENT = "claude";


// Put before every subcommand: never prompt. A server has no one to answer,
// and a prompt would hang the call instead of failing it.
// https://docs.docker.com/reference/cli/sbx/ (global options)
// UNCONFIRMED: the reference shows global flags before the subcommand only for
// --cloud ("sbx --cloud create"). Check `sbx --no-input ls` is accepted there.
const GLOBAL = ["--no-input"];




////////////////////////////////////////////////////////////////////////////
// Checks
////////////////////////////////////////////////////////////////////////////


// sbx's own rule (create --name): 2-63 characters, letters, digits, hyphens
// or periods. Ours is narrower on purpose: lower case, digits and hyphens, no
// periods, starting and ending with a letter or digit.
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;


export function assertSandboxName(name: string): string {
	if (typeof name !== "string" || !NAME_RE.test(name)) {
		throw new Error(`Not a sandbox name sbx should be given: ${JSON.stringify(name)}`);
	}
	// "default" is reserved by sbx (create --name).
	if (name === "default") {
		throw new Error(`"default" is a reserved sandbox name`);
	}
	return name;
}


// A plain hostname, or hostname:port. No wildcards, no paths, no commas (the
// policy commands read a comma as a list of hosts), no scheme.
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_RE = new RegExp(`^${LABEL}(?:\\.${LABEL})*(?::(\\d{1,5}))?$`, "i");


export function assertHost(host: string): string {
	if (typeof host !== "string" || host.startsWith("-") || host.length > 253) {
		throw new Error(`Not a host: ${JSON.stringify(host)}`);
	}
	const match = HOST_RE.exec(host);
	if (!match) {
		throw new Error(`Not a plain hostname or hostname:port: ${JSON.stringify(host)}`);
	}
	if (match[1] !== undefined) {
		assertPort(Number(match[1]));
	}
	return host;
}


export function assertPort(port: number): number {
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`Not a port: ${port}`);
	}
	return port;
}


// The folder mounted as the workspace. Absolute, and no space or ":" in it:
// create reads "PATH:ro" and "PATH:SANDBOX_PATH", so a ":" would change what
// is mounted, and a space is refused to keep the path simple to read back.
export function assertWorkspacePath(path: string): string {
	if (typeof path !== "string" || !path.startsWith("/")) {
		throw new Error(`The workspace path must be absolute: ${JSON.stringify(path)}`);
	}
	if (/[\s:]/.test(path) || path.includes("\0")) {
		throw new Error(`The workspace path may not contain a space or ":": ${JSON.stringify(path)}`);
	}
	return path;
}


// An environment variable's name. A bare name (no "=") makes sbx copy the
// value from its own environment, so the "=" is always added by envArgs.
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;


function envArgs(env: Record<string, string> | undefined): string[] {
	const args: string[] = [];
	for (const [key, value] of Object.entries(env ?? {})) {
		if (!ENV_KEY_RE.test(key)) {
			throw new Error(`Not an environment variable name: ${JSON.stringify(key)}`);
		}
		args.push("--env", `${key}=${value}`);
	}
	return args;
}




////////////////////////////////////////////////////////////////////////////
// The sandbox's name
////////////////////////////////////////////////////////////////////////////


// The same idea as sandboxNameFor in services/harness/config.ts: lower case,
// anything else turned into "-", cut to length, "dev-" in front. Two more
// steps because sbx refuses a name that ends in "-": runs of "-" are folded
// and the ends trimmed. Not imported, so this folder stands alone.
export function sandboxNameFor(projectName: string): string {
	const slug = String(projectName)
		.toLowerCase()
		.replace(/[^a-z0-9-]/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-+/, "")
		.slice(0, 56)
		.replace(/-+$/, "");
	if (!slug) {
		throw new Error(`No sandbox name can be made from ${JSON.stringify(projectName)}`);
	}
	return assertSandboxName(`dev-${slug}`);
}




////////////////////////////////////////////////////////////////////////////
// Lifecycle
////////////////////////////////////////////////////////////////////////////


export type CreateOptions = {
	name: string;
	// The host folder mounted as the workspace, read-write.
	workspace: string;
	// Sandbox ports to publish at creation: { host, sandbox }. Bound to
	// loopback on the host, because no host IP is given.
	publish?: { host: number; sandbox: number }[];
	// More host folders, each mounted read-write at `target` inside the
	// sandbox. The first workspace cannot be given a target; these can.
	extra?: { host: string; target: string }[];
};


// https://docs.docker.com/reference/cli/sbx/create/
// "sbx create AGENT|SANDBOX_KIT [PATH...] [flags]"; examples put the flags
// before the agent ("sbx create --name my-project claude /path/to/project").
// --no-progress replaced --quiet in 0.48.0.
// UNCONFIRMED: whether `create` alone leaves the sandbox running. The port
// publish page says a local sandbox stops shortly after a command exits
// unless it was started detached (`sbx run -d`) or an `sbx exec` is still
// attached. Check with `sbx ls` straight after a create.
// Extra workspaces are "PATH:TARGET" after the first one
// (https://docs.docker.com/ai/sandboxes/usage/, "~/shared-libs:/workspace/libs").
// UNCONFIRMED: that an extra workspace may be a folder inside the first one.
export function createArgs(options: CreateOptions): string[] {
	const name = assertSandboxName(options.name);
	const workspace = assertWorkspacePath(options.workspace);
	const publish = (options.publish ?? []).flatMap((p) => ["--publish", `${assertPort(p.host)}:${assertPort(p.sandbox)}`]);
	const extra = (options.extra ?? []).map((e) => `${assertWorkspacePath(e.host)}:${assertWorkspacePath(e.target)}`);
	return [...GLOBAL, "create", "--name", name, "--no-progress", ...publish, SBX_AGENT, workspace, ...extra];
}


export type ExecOptions = {
	name: string;
	command: string;
	args?: string[];
	cwd?: string;
	env?: Record<string, string>;
};


// https://docs.docker.com/reference/cli/sbx/exec/
// "sbx exec [flags] SANDBOX COMMAND [ARG...]". There is no detached mode:
// the call lasts as long as the command. The "--" after the sandbox is from
// https://docs.docker.com/ai/sandboxes/workflows/automation/
// ("sbx exec ci-task -- claude ..."): it stops sbx reading the command's own
// arguments as its flags.
export function execArgs(options: ExecOptions): string[] {
	const name = assertSandboxName(options.name);
	if (typeof options.command !== "string" || options.command === "") {
		throw new Error("exec needs a command");
	}
	const cwd = options.cwd === undefined ? [] : ["--workdir", assertWorkspacePath(options.cwd)];
	return [...GLOBAL, "exec", "--no-progress", ...cwd, ...envArgs(options.env), name, "--", options.command, ...(options.args ?? [])];
}


// https://docs.docker.com/reference/cli/sbx/stop/
// "sbx stop SANDBOX... [flags]"
export function stopArgs(name: string): string[] {
	return [...GLOBAL, "stop", assertSandboxName(name)];
}


// https://docs.docker.com/reference/cli/sbx/rm/
// "sbx rm [SANDBOX...] [flags]"; --force skips the prompt and removes a
// running sandbox. Removal cannot be undone.
export function removeArgs(name: string): string[] {
	return [...GLOBAL, "rm", "--force", assertSandboxName(name)];
}




////////////////////////////////////////////////////////////////////////////
// Listing
////////////////////////////////////////////////////////////////////////////


// https://docs.docker.com/reference/cli/sbx/ls/
// "sbx ls [flags]", --json. There is no filter by name, so finding one sandbox
// is this list, read by findSandbox.
export function listArgs(): string[] {
	return [...GLOBAL, "ls", "--json"];
}


export type SbxListedSandbox = {
	name: string;
	createdAt?: string;
	lastUsedAt?: string;
	detached?: boolean;
	// The whole entry as sbx gave it, for the fields not documented yet.
	raw: Record<string, unknown>;
};


// https://docs.docker.com/ai/sandboxes/workflows/automation/
// Since 0.48.0 `sbx ls --json` is an array (before, {sandboxes: [...]}), in
// snake_case. Documented fields: name, created_at, last_used_at, detached.
// The older shape is refused, not read: SBX_MIN_VERSION is 0.48.0.
// UNCONFIRMED: the ls page says the list shows status, ports and workspace,
// but no JSON field names for them are documented. Run `sbx ls --json` and
// add what is there (a running/stopped status is what the provider needs).
export function parseListJson(stdout: string): SbxListedSandbox[] {
	const data: unknown = JSON.parse(stdout);
	if (!Array.isArray(data)) {
		throw new Error("sbx ls --json did not return an array (sbx older than 0.48.0?)");
	}
	return data.map((entry) => {
		if (!entry || typeof entry !== "object" || typeof (entry as { name?: unknown }).name !== "string") {
			throw new Error(`sbx ls --json gave an entry without a name: ${JSON.stringify(entry)}`);
		}
		const raw = entry as Record<string, unknown>;
		return {
			name: raw.name as string,
			createdAt: typeof raw.created_at === "string" ? raw.created_at : undefined,
			lastUsedAt: typeof raw.last_used_at === "string" ? raw.last_used_at : undefined,
			detached: typeof raw.detached === "boolean" ? raw.detached : undefined,
			raw,
		};
	});
}


export function findSandbox(list: SbxListedSandbox[], name: string): SbxListedSandbox | undefined {
	return list.find((s) => s.name === name);
}




////////////////////////////////////////////////////////////////////////////
// Ports
////////////////////////////////////////////////////////////////////////////


// https://docs.docker.com/reference/cli/sbx/port/publish/
// "sbx port publish SANDBOX SPEC..."; SPEC "[[HOST_IP:]HOST_PORT:]SANDBOX_PORT".
// No host IP, so the host side binds to loopback only. Publishing starts a
// stopped sandbox. (createArgs can also publish at creation, with --publish.)
// The command is `sbx port`; the automation page's "sbx ports" refers to its
// output rows (host_ip, host_port, sandbox_port, protocol).
export function publishPortArgs(name: string, hostPort: number, sandboxPort: number): string[] {
	return [...GLOBAL, "port", "publish", assertSandboxName(name), `${assertPort(hostPort)}:${assertPort(sandboxPort)}`];
}




////////////////////////////////////////////////////////////////////////////
// Network policy
////////////////////////////////////////////////////////////////////////////


// https://docs.docker.com/reference/cli/sbx/policy/init/
// "sbx policy init allow-all|balanced|deny-all". Locally this is the GLOBAL
// policy for every sandbox on the machine: --sandbox is cloud only here.
// UNCONFIRMED: the page calls local init "a one-time setup" and points to
// `sbx policy reset` to clear. Check what a second `init deny-all` does (refused?
// no-op?), and whether a denied request blocks waiting for an approval
// (the policy page says unmatched requests "prompt you for approval") or
// fails at once when --no-input is given.
export function policyInitDenyAllArgs(): string[] {
	return [...GLOBAL, "policy", "init", "deny-all"];
}


// https://docs.docker.com/reference/cli/sbx/policy/allow/network/
// "sbx policy allow network [--sandbox SANDBOX] RESOURCES"; --sandbox puts the
// rule on that one sandbox's local policy instead of on every sandbox.
// RESOURCES is a comma-separated list, which assertHost refuses, so this is
// always exactly one host.
// UNCONFIRMED: allowing the same host twice is refused only when the opposite
// decision exists; check whether a repeat allow errors (it affects whether an
// open can re-run this safely).
export function policyAllowHostArgs(name: string, host: string): string[] {
	return [...GLOBAL, "policy", "allow", "network", "--sandbox", assertSandboxName(name), assertHost(host)];
}


// https://docs.docker.com/reference/cli/sbx/policy/ls/
// "sbx policy ls [SANDBOX] [flags]": read-only, it changes nothing. Asked
// here for only the network rules that the machine's policy itself allows
// (--created-via default --decision allow), with no sandbox named, so the
// global ones. After `sbx policy init deny-all` there should be none; after
// `balanced` or `allow-all` there are some. core.ts warns when the list is
// not empty (checkMachinePolicy).
// UNCONFIRMED: that "default" is what --created-via calls the rules `policy
// init` makes, and the JSON's shape (read as an array of rules; anything
// else counts as "cannot tell"). Run `sbx policy ls --json --type network
// --created-via default --decision allow` after each kind of init and compare.
export function policyListDefaultAllowsArgs(): string[] {
	return [...GLOBAL, "policy", "ls", "--json", "--type", "network", "--created-via", "default", "--decision", "allow"];
}




////////////////////////////////////////////////////////////////////////////
// Secrets
////////////////////////////////////////////////////////////////////////////


// https://docs.docker.com/reference/cli/sbx/secret/set/
// "sbx secret set [SERVICE] [flags]". The value is NOT an argument: -t would
// put it in the process list. provider.ts writes it to the program's stdin,
// as in the page's "echo "$ANTHROPIC_API_KEY" | sbx secret set anthropic".
// --force overwrites without asking. --sandbox scopes it to one sandbox
// (global otherwise; --global is deprecated since 0.48.0).
// UNCONFIRMED: that a piped value is read when --no-input is also given, and
// that nothing is echoed back on stdout.
export function secretSetArgs(service: string, options: { sandbox?: string } = {}): string[] {
	if (!/^[a-z][a-z0-9-]*$/.test(service)) {
		throw new Error(`Not a secret service name: ${JSON.stringify(service)}`);
	}
	const scope = options.sandbox === undefined ? [] : ["--sandbox", assertSandboxName(options.sandbox)];
	return [...GLOBAL, "secret", "set", service, "--force", ...scope];
}
