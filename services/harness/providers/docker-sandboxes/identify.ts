// @/services/harness/providers/docker-sandboxes/identify.ts
//
// Which program a command called "sbx" really is, read from the text it
// prints for `--help` and/or `version`. Two unrelated tools share the name:
// Docker's (Docker Sandboxes, the one this provider drives) and Vercel's
// sandbox CLI, which a developer may well have on their PATH. Running a
// Docker command line against Vercel's tool would do something else
// entirely, so the provider reads this answer before it runs anything.
//
// Pure: it is given the text; provider.ts runs the program.




// The release the flags in sbx.ts were checked against. 0.48.0 renamed
// several flags (create --quiet -> --no-progress, run --detached -> --detach,
// --global on secret commands deprecated) and made `sbx ls --json` an array.
// https://docs.docker.com/ai/sandboxes/workflows/automation/
export const SBX_MIN_VERSION = "0.48.0";




export type SbxIdentity =
	| { kind: "docker"; version?: string }
	| { kind: "vercel"; version?: string }
	| { kind: "unknown" };


// Vercel's `--help` begins "sandbox 2.5.8" and then "▲ sandbox [options] <command>".
const VERCEL_BANNER = /^\s*sandbox\s+v?(\d+\.\d+\.\d+)/m;
const VERCEL_USAGE = /▲\s*sandbox\b/;


// UNCONFIRMED: Docker's docs show no `--help` or `version` output. This is
// based on the reference pages: the root command lists `version` as "Show
// Docker Sandboxes version information", and the subcommands below are
// Docker's own. Run `sbx --help` and `sbx version` on a real install and pin
// these to the actual text.
const DOCKER_NAME = /Docker Sandboxes/i;
const DOCKER_COMMANDS = ["policy", "secret", "exec", "create"];


// UNCONFIRMED: the form of the version line is not documented. Accept
// "0.48.0" or "v0.48.0" on a line that mentions "version".
const DOCKER_VERSION = /version[^\n\d]*v?(\d+\.\d+\.\d+)/i;




export function identifySbx(output: string): SbxIdentity {
	const text = String(output ?? "");

	// Vercel first: its banner is specific, and its help could mention "docker".
	if (VERCEL_USAGE.test(text) || VERCEL_BANNER.test(text)) {
		return { kind: "vercel", version: VERCEL_BANNER.exec(text)?.[1] };
	}

	const commands = DOCKER_COMMANDS.filter((c) => new RegExp(`^\\s+${c}\\b`, "m").test(text)).length;
	if (DOCKER_NAME.test(text) && (commands >= 2 || DOCKER_VERSION.test(text))) {
		return { kind: "docker", version: DOCKER_VERSION.exec(text)?.[1] };
	}

	return { kind: "unknown" };
}


// -1, 0 or 1, comparing "major.minor.patch" numerically.
export function compareVersions(a: string, b: string): number {
	const pa = a.replace(/^v/, "").split(".").map(Number);
	const pb = b.replace(/^v/, "").split(".").map(Number);
	for (let i = 0; i < 3; i++) {
		const d = (pa[i] || 0) - (pb[i] || 0);
		if (d !== 0) {
			return d < 0 ? -1 : 1;
		}
	}
	return 0;
}


// Whether this is Docker's sbx, new enough for sbx.ts. An unknown version
// is not good enough: the flags changed in 0.48.0.
export function isUsableSbx(identity: SbxIdentity): boolean {
	return identity.kind === "docker" && identity.version !== undefined && compareVersions(identity.version, SBX_MIN_VERSION) >= 0;
}
