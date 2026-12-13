// @/services/harness/providers/docker/docker.ts
//
// The command lines for the ordinary `docker` CLI, built as argument arrays.
// The plain-Docker sibling of providers/docker-sandboxes/sbx.ts, and pure in
// the same way: nothing here runs a program, reads a file or reads the
// environment, so every line can be tested (tests/unit/docker-provider.test.ts).
// core.ts hands these arrays to the program (docker-sandboxes/run.ts) as they
// are, never through a shell, so a value with a space, a quote or a ";" stays
// one argument.
//
// Every value that came from outside (a name, a path, a port) is checked
// first, and a value that starts with "-" is refused, so it can never be read
// as a flag.
//
// The flags are taken from Docker's CLI reference (the URL is above each
// builder), read 2026-12-11. The docker CLI is stable; the few places the
// pages do not settle are marked "UNCONFIRMED:".
//
// What one project (one site) is made of, every piece carrying this harness's
// label and the project's name (labelsFor), so nothing else on the machine is
// ever stopped or removed by mistake:
//
//   <name>-net    a network created --internal: no route out of it
//   <name>        the agent container, on that network only
//   <name>-proxy  the proxy container, on the default bridge (where its
//                 ports are published, on 127.0.0.1 only) and that network:
//                 the agent's only way out, the only place the model key
//                 is, and the way in to the agent's preview and opencode
//                 ports
//   <name>-tools, <name>-home   named volumes for the harness's notes
//                 (TOOLS_DIR) and the agent's home, so sessions survive a
//                 recreated container




// The program's name. provider.ts may be given a full path instead.
export const DOCKER_PROGRAM = "docker";


// The labels every object of this harness carries. Keys in reverse-DNS form
// as Docker's object-label guide asks
// (https://docs.docker.com/engine/manage-resources/labels/).
export const LABEL_OWNER = "dev.harness.owner";
export const OWNER_VALUE = "harness-docker";
export const LABEL_PROJECT = "dev.harness.project";
export const LABEL_ROLE = "dev.harness.role";
// On the proxy: the ports it publishes, "3000:41234;4096:45678" (agent
// port:host port). A proxy whose label differs (made by an older version,
// or for other ports) is made anew, with its agent.
export const LABEL_FORWARDS = "dev.harness.forwards";


// The default bridge network: the proxy's way out.
export const DEFAULT_BRIDGE = "bridge";




////////////////////////////////////////////////////////////////////////////
// Checks
////////////////////////////////////////////////////////////////////////////


// Docker's own rule for a container name is [a-zA-Z0-9][a-zA-Z0-9_.-]+. Ours
// is narrower: lower case, so names read back from `docker ps` compare as given.
const DOCKER_NAME_RE = /^[a-z0-9][a-z0-9_.-]{1,127}$/;


export function assertDockerName(name: string): string {
	if (typeof name !== "string" || !DOCKER_NAME_RE.test(name)) {
		throw new Error(`Not a name docker should be given: ${JSON.stringify(name)}`);
	}
	return name;
}


export function assertPort(port: number): number {
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`Not a port: ${port}`);
	}
	return port;
}


// A path on either side of a --mount. Absolute, and no space, ":" or ",":
// --mount is a comma-separated list of key=value pairs, so a "," would add a
// key, and ":" is kept out as in the sibling (sbx.ts) for one simple rule.
export function assertMountPath(path: string): string {
	if (typeof path !== "string" || !path.startsWith("/")) {
		throw new Error(`A mount path must be absolute: ${JSON.stringify(path)}`);
	}
	if (/[\s:,=]/.test(path) || path.includes("\0") || path.split("/").includes("..")) {
		throw new Error(`A mount path may not contain a space, ":", ",", "=" or "..": ${JSON.stringify(path)}`);
	}
	return path;
}


// An image reference: repository[:tag][@digest].
const IMAGE_RE = /^[a-z0-9][a-z0-9._/:@-]{0,254}$/;


export function assertImage(image: string): string {
	if (typeof image !== "string" || !IMAGE_RE.test(image)) {
		throw new Error(`Not an image reference: ${JSON.stringify(image)}`);
	}
	return image;
}


// A user for --user: a name or uid, optionally ":group". Never root.
const USER_RE = /^(?:\d+|[a-z_][a-z0-9_-]*)(?::(?:\d+|[a-z_][a-z0-9_-]*))?$/;


export function assertNonRootUser(user: string): string {
	if (typeof user !== "string" || !USER_RE.test(user)) {
		throw new Error(`Not a user: ${JSON.stringify(user)}`);
	}
	const who = user.split(":")[0];
	if (who === "root" || who === "0") {
		throw new Error("A container here never runs as root.");
	}
	return user;
}


// --memory: a number with an optional unit (b, k, m, g). --cpus: a number above 0.
export function assertMemory(memory: string): string {
	if (typeof memory !== "string" || !/^[1-9]\d*[bkmg]?$/i.test(memory)) {
		throw new Error(`Not a memory limit (like "4g"): ${JSON.stringify(memory)}`);
	}
	return memory;
}


export function assertCpus(cpus: string): string {
	if (typeof cpus !== "string" || !/^\d+(?:\.\d+)?$/.test(cpus) || Number(cpus) <= 0) {
		throw new Error(`Not a CPU count (like "2" or "1.5"): ${JSON.stringify(cpus)}`);
	}
	return cpus;
}


// An environment variable's name. --env NAME with no "=" makes docker copy
// the value from its own environment, so envArgs always adds the "=", and
// the bare form is only ever made by inheritedEnvArgs, on purpose.
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;


export function assertEnvName(key: string): string {
	if (typeof key !== "string" || !ENV_KEY_RE.test(key)) {
		throw new Error(`Not an environment variable name: ${JSON.stringify(key)}`);
	}
	return key;
}


function envArgs(env: Record<string, string> | undefined): string[] {
	const args: string[] = [];
	for (const [key, value] of Object.entries(env ?? {})) {
		args.push("--env", `${assertEnvName(key)}=${value}`);
	}
	return args;
}


// "--env NAME": the value is taken from docker's own environment
// (https://docs.docker.com/reference/cli/docker/container/run/#env: "If you
// don't specify a value, the value of the variable is taken from the current
// environment"), so it is never an argument.
function inheritedEnvArgs(names: string[]): string[] {
	return names.flatMap((name) => ["--env", assertEnvName(name)]);
}




////////////////////////////////////////////////////////////////////////////
// Names and labels
////////////////////////////////////////////////////////////////////////////


export type ProjectNames = {
	agent: string;
	proxy: string;
	network: string;
	toolsVolume: string;
	homeVolume: string;
};


// Everything one project is made of, from its sandbox name (sandboxNameFor
// in docker-sandboxes/sbx.ts). The agent container is the sandbox name
// itself, so DevSandbox.name and inspectRunning's name are the container's.
export function namesFor(project: string): ProjectNames {
	assertDockerName(project);
	return {
		agent: project,
		proxy: assertDockerName(`${project}-proxy`),
		network: assertDockerName(`${project}-net`),
		toolsVolume: assertDockerName(`${project}-tools`),
		homeVolume: assertDockerName(`${project}-home`),
	};
}


export type Role = "agent" | "proxy" | "network" | "volume" | "image";


function labelsFor(project: string | null, role: Role): string[] {
	return [
		"--label", `${LABEL_OWNER}=${OWNER_VALUE}`,
		...(project === null ? [] : ["--label", `${LABEL_PROJECT}=${assertDockerName(project)}`]),
		"--label", `${LABEL_ROLE}=${role}`,
	];
}




////////////////////////////////////////////////////////////////////////////
// The daemon and the image
////////////////////////////////////////////////////////////////////////////


// https://docs.docker.com/reference/cli/docker/version/
// "docker version [OPTIONS]", --format. Exits non-zero when the client
// cannot reach the daemon (it still prints the client half), so a zero exit
// with a Server part is "Docker is running".
export function versionArgs(): string[] {
	return ["version", "--format", "{{json .}}"];
}


// https://docs.docker.com/reference/cli/docker/image/inspect/
// "docker image inspect [OPTIONS] IMAGE [IMAGE...]"; non-zero when the image
// is not on this machine.
export function imageInspectArgs(tag: string): string[] {
	return ["image", "inspect", "--format", "{{.Id}}", assertImage(tag)];
}


// https://docs.docker.com/reference/cli/docker/buildx/build/ ("docker build"
// is its alias): "docker build [OPTIONS] PATH | URL | -". With "-" and the
// Dockerfile on stdin there is no build context at all
// (https://docs.docker.com/build/concepts/context/#empty-context), so
// nothing from this machine can be copied into the image by mistake.
export function imageBuildArgs(tag: string): string[] {
	return ["build", "--tag", assertImage(tag), ...labelsFor(null, "image"), "-"];
}




////////////////////////////////////////////////////////////////////////////
// Networks and volumes
////////////////////////////////////////////////////////////////////////////


// https://docs.docker.com/reference/cli/docker/network/create/
// "docker network create [OPTIONS] NETWORK"; --internal: "Containers on an
// internal network may communicate between each other, but not with any
// other network".
export function networkCreateArgs(project: string): string[] {
	return ["network", "create", "--driver", "bridge", "--internal", ...labelsFor(project, "network"), namesFor(project).network];
}


// https://docs.docker.com/reference/cli/docker/network/connect/
// "docker network connect [OPTIONS] NETWORK CONTAINER". Used once, to put
// the proxy (started on the default bridge) on the project's internal
// network too. --alias: "can be used to resolve the container by another
// name in the network being connected to". The proxy is given its own name
// as one: on a user-defined network "containers can resolve each other by
// name or alias" already (https://docs.docker.com/engine/network/drivers/bridge/,
// "Differences between user-defined bridges and the default bridge"), so
// the alias only makes sure of the name the agent's ANTHROPIC_BASE_URL and
// HTTPS_PROXY use.
export function networkConnectArgs(network: string, container: string, alias?: string): string[] {
	return [
		"network", "connect",
		...(alias === undefined ? [] : ["--alias", assertDockerName(alias)]),
		network === DEFAULT_BRIDGE ? DEFAULT_BRIDGE : assertDockerName(network),
		assertDockerName(container),
	];
}


// https://docs.docker.com/reference/cli/docker/network/rm/
export function networkRemoveArgs(network: string): string[] {
	return ["network", "rm", assertDockerName(network)];
}


// https://docs.docker.com/reference/cli/docker/volume/create/
// "docker volume create [OPTIONS] [VOLUME]". Made here, not left to `run` to
// make, so it carries the labels. Asking again for one that exists is not an
// error (the page: "Docker assumes you want to re-use the existing volume").
export function volumeCreateArgs(project: string, volume: string): string[] {
	return ["volume", "create", ...labelsFor(project, "volume"), assertDockerName(volume)];
}


// https://docs.docker.com/reference/cli/docker/volume/rm/
export function volumeRemoveArgs(volumes: string[]): string[] {
	return ["volume", "rm", "--force", ...nonEmpty(volumes).map(assertDockerName)];
}




////////////////////////////////////////////////////////////////////////////
// The two containers
////////////////////////////////////////////////////////////////////////////


export type AgentRunOptions = {
	project: string;
	image: string;
	// Non-root, "uid:gid".
	user: string;
	// The site's folder on this machine, mounted read-write at appDir.
	hostAppFolder: string;
	appDir: string;
	toolsDir: string;
	home: string;
	memory: string;
	cpus: string;
	pidsLimit: number;
	// What the agent is given (agentEnv in proxy.ts, plus HOME).
	env: Record<string, string>;
};


// https://docs.docker.com/reference/cli/docker/container/run/
// "docker run [OPTIONS] IMAGE [COMMAND] [ARG...]". Each hardening flag is
// on that page: --user, --cap-drop, --security-opt (no-new-privileges),
// --pids-limit, --memory, --cpus, --network, --mount, --init, --restart, -d.
//
// What is NOT here, on purpose (the test checks): --privileged, --cap-add,
// any docker socket, --network host, --pid/--ipc host, --device, and any
// published port (-p). No port is published from it: it is on an --internal
// network only, and its preview and opencode ports reach this machine
// through the proxy container (proxyRunArgs, domain() in core.ts).
//
// `sleep infinity` keeps it up: with -d the container runs until stopped,
// so no keep-up child process is needed (unlike sbx).
export function agentRunArgs(options: AgentRunOptions): string[] {
	const names = namesFor(options.project);
	if (!Number.isInteger(options.pidsLimit) || options.pidsLimit < 16) {
		throw new Error(`Not a process limit: ${options.pidsLimit}`);
	}
	return [
		"run", "--detach",
		"--name", names.agent,
		...labelsFor(options.project, "agent"),
		"--init",
		"--restart", "no",
		"--user", assertNonRootUser(options.user),
		"--cap-drop", "ALL",
		"--security-opt", "no-new-privileges",
		"--pids-limit", String(options.pidsLimit),
		"--memory", assertMemory(options.memory),
		"--cpus", assertCpus(options.cpus),
		"--network", names.network,
		"--mount", `type=bind,src=${assertMountPath(options.hostAppFolder)},dst=${assertMountPath(options.appDir)}`,
		"--mount", `type=volume,src=${names.toolsVolume},dst=${assertMountPath(options.toolsDir)}`,
		"--mount", `type=volume,src=${names.homeVolume},dst=${assertMountPath(options.home)}`,
		"--workdir", assertMountPath(options.appDir),
		...envArgs(options.env),
		assertImage(options.image),
		"sleep", "infinity",
	];
}


export type ProxyRunOptions = {
	project: string;
	image: string;
	// The script on this machine, mounted read-only at scriptPath.
	hostScriptFile: string;
	scriptPath: string;
	// Given as NAME=value: the agent's token, the app's port on the host.
	env: Record<string, string>;
	// Given as a bare NAME, the value taken from docker's own environment:
	// the model key. Never an argument.
	inheritedEnv: string[];
	// The agent ports it forwards, each published on 127.0.0.1:<hostPort>.
	publish: PortForward[];
};


export type PortForward = {
	// The agent's port (and the proxy's, inside its container).
	port: number;
	// The port on this machine's loopback.
	hostPort: number;
};


// The LABEL_FORWARDS value for a set of forwards, in the order given.
export function forwardsLabel(publish: PortForward[]): string {
	return publish.map((p) => `${assertPort(p.port)}:${assertPort(p.hostPort)}`).join(";");
}


// https://docs.docker.com/reference/cli/docker/container/run/
// Started on the DEFAULT BRIDGE, with its ports published there; core.ts
// then connects it to the project's internal network (networkConnectArgs),
// where the agent reaches it by name, and only then checks its health.
//
// Why that order, and what the docs do and do not settle:
//   --publish 127.0.0.1:<hostPort>:<port>: "-p 127.0.0.1:80:8080/tcp" on the
//   run page (#publish) binds the host side to the loopback address only;
//   https://docs.docker.com/engine/network/port-publishing/ ("Publishing
//   ports"): with a loopback host address "only the Docker host can access
//   the published container port", and in a nat-mode network "remote hosts
//   cannot access it".
//   https://docs.docker.com/engine/network/ ("Published ports"): "Use the
//   --publish or -p flag to make a port available outside the host".
//   UNCONFIRMED: that a port is not published for a container that is only
//   on an --internal network. No docs page says so either way (network/
//   create, engine/network, drivers/bridge, port-publishing); it is how
//   Docker behaves in practice, and why the proxy, not the agent, publishes.
//   UNCONFIRMED: that ports published at `run` on the default bridge keep
//   working once the container is also connected to the internal network,
//   and that the default gateway stays the bridge's. engine/network
//   ("Connecting to multiple networks"): "The default gateway is selected by
//   Docker, and may change whenever a container's network connections
//   change"; the highest gw-priority wins (default 0). An --internal
//   network has no way out, so it is not expected to become the gateway.
//   By-hand check: `docker exec <proxy> ip route` shows the default route
//   via the bridge, and the preview opens at http://localhost:<hostPort>.
//
// --read-only (root filesystem), --add-host NAME:host-gateway ("a special
// string, which resolves to the internal IP address used by the host" on
// that page) so it can reach the app on this machine for HOST_PATH_PREFIX.
// --user node: the node image's own non-root user (it binds the forwarded
// ports, all above 1023, without any capability).
export function proxyRunArgs(options: ProxyRunOptions): string[] {
	const names = namesFor(options.project);
	if (!Array.isArray(options.publish)) {
		throw new Error("proxyRunArgs needs the ports to publish (an empty list for none).");
	}
	const publish = options.publish.flatMap((p) => {
		if (assertPort(p.port) < 1024 || assertPort(p.hostPort) < 1024) {
			throw new Error(`Refused to publish ${p.hostPort}:${p.port}: both ports must be 1024 or above.`);
		}
		return ["--publish", `127.0.0.1:${p.hostPort}:${p.port}`];
	});
	return [
		"run", "--detach",
		"--name", names.proxy,
		...labelsFor(options.project, "proxy"),
		"--label", `${LABEL_FORWARDS}=${forwardsLabel(options.publish)}`,
		"--init",
		"--restart", "no",
		"--read-only",
		"--user", "node",
		"--cap-drop", "ALL",
		"--security-opt", "no-new-privileges",
		"--pids-limit", "64",
		"--memory", "256m",
		"--network", DEFAULT_BRIDGE,
		...publish,
		"--add-host", "host.docker.internal:host-gateway",
		"--mount", `type=bind,src=${assertMountPath(options.hostScriptFile)},dst=${assertMountPath(options.scriptPath)},readonly`,
		...envArgs(options.env),
		...inheritedEnvArgs(options.inheritedEnv),
		assertImage(options.image),
		"node", options.scriptPath,
	];
}


export type ExecOptions = {
	container: string;
	command: string;
	args?: string[];
	cwd?: string;
	env?: Record<string, string>;
	user?: string;
	// Leave it running in the container and come back at once.
	detach?: boolean;
	// Keep the command's stdin open, for what the runner pipes in
	// (--interactive: "Keep STDIN open even if not attached"). How the GitHub
	// credential reaches the proxy (core.ts): on stdin, never an argument.
	// UNCONFIRMED by the page: its examples pair -i with -t for a shell, and
	// do not show stdin piped into `docker exec -i` from a program; it is
	// what -i is for. By-hand check: `echo hi | docker exec -i <c> cat`.
	interactive?: boolean;
};


// https://docs.docker.com/reference/cli/docker/container/exec/
// "docker exec [OPTIONS] CONTAINER COMMAND [ARG...]". Flags after the
// container belong to the command, so no "--" is needed. --detach: "Detached
// mode: run command in the background". Ending an attached `docker exec`
// client does not end the command inside, so long-running commands are
// started detached (startCommand in core.ts) rather than held by a child here.
export function execArgs(options: ExecOptions): string[] {
	if (typeof options.command !== "string" || options.command === "") {
		throw new Error("exec needs a command");
	}
	const cwd = options.cwd === undefined ? [] : ["--workdir", assertMountPath(options.cwd)];
	const user = options.user === undefined ? [] : ["--user", assertNonRootUser(options.user)];
	if (options.detach && options.interactive) {
		throw new Error("exec cannot be both detached and interactive");
	}
	return ["exec", ...(options.detach ? ["--detach"] : []), ...(options.interactive ? ["--interactive"] : []), ...user, ...cwd, ...envArgs(options.env), assertDockerName(options.container), options.command, ...(options.args ?? [])];
}


// https://docs.docker.com/reference/cli/docker/container/start/
export function startArgs(containers: string[]): string[] {
	return ["start", ...nonEmpty(containers).map(assertDockerName)];
}


// https://docs.docker.com/reference/cli/docker/container/stop/
// The container and its volumes stay; `docker start` brings it back.
export function stopArgs(containers: string[]): string[] {
	return ["stop", ...nonEmpty(containers).map(assertDockerName)];
}


// https://docs.docker.com/reference/cli/docker/container/rm/
// --force removes a running one too. Anonymous volumes only with -v, which
// is not given: the named ones are removed by name (volumeRemoveArgs).
export function removeContainersArgs(containers: string[]): string[] {
	return ["rm", "--force", ...nonEmpty(containers).map(assertDockerName)];
}


function nonEmpty(list: string[]): string[] {
	if (!Array.isArray(list) || list.length === 0) {
		throw new Error("Nothing named");
	}
	return list;
}




////////////////////////////////////////////////////////////////////////////
// Listing
////////////////////////////////////////////////////////////////////////////


export type Kind = "container" | "volume" | "network";


// https://docs.docker.com/reference/cli/docker/container/ls/ (--all,
// --no-trunc, --filter label=KEY=VALUE, --format "{{json .}}": one JSON
// object a line), https://docs.docker.com/reference/cli/docker/volume/ls/ and
// https://docs.docker.com/reference/cli/docker/network/ls/ (the same
// --filter and --format).
// UNCONFIRMED: that two label filters must BOTH match (the pages show one).
// It does not matter for safety: parseJsonLines' caller keeps only entries
// whose own labels name this harness and this project (ownedBy).
export function listArgs(kind: Kind, project: string): string[] {
	const filters = ["--filter", `label=${LABEL_OWNER}=${OWNER_VALUE}`, "--filter", `label=${LABEL_PROJECT}=${assertDockerName(project)}`];
	const format = ["--format", "{{json .}}"];
	if (kind === "container") {
		return ["ps", "--all", "--no-trunc", ...filters, ...format];
	}
	return [kind, "ls", ...filters, ...format];
}


export type DockerListed = {
	name: string;
	// Containers only: "running", "exited", "created", …
	state?: string;
	labels: Record<string, string>;
	raw: Record<string, unknown>;
};


// One JSON object a line. Containers give "Names" (comma-joined when a
// container has more than one), volumes and networks "Name"; all give
// "Labels" as one "k=v,k=v" string.
export function parseJsonLines(stdout: string): DockerListed[] {
	return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
		const raw = JSON.parse(line) as Record<string, unknown>;
		const rawName = typeof raw.Names === "string" ? raw.Names.split(",")[0] : raw.Name;
		if (typeof rawName !== "string" || rawName === "") {
			throw new Error(`docker gave an entry without a name: ${line.slice(0, 200)}`);
		}
		return {
			name: rawName,
			state: typeof raw.State === "string" ? raw.State.toLowerCase() : undefined,
			labels: parseLabels(raw.Labels),
			raw,
		};
	});
}


function parseLabels(value: unknown): Record<string, string> {
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
	}
	if (typeof value !== "string" || value === "") {
		return {};
	}
	const labels: Record<string, string> = {};
	for (const pair of value.split(",")) {
		const at = pair.indexOf("=");
		if (at > 0) {
			labels[pair.slice(0, at)] = pair.slice(at + 1);
		}
	}
	return labels;
}


// Whether an entry is this harness's, for this project.
export function ownedBy(entry: DockerListed, project: string): boolean {
	return entry.labels[LABEL_OWNER] === OWNER_VALUE && entry.labels[LABEL_PROJECT] === project;
}
