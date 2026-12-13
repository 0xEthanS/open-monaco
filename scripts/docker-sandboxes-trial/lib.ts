// @/scripts/docker-sandboxes-trial/lib.ts
//
// The pure parts of the Docker Sandboxes trial (trial.ts): the list of its
// steps, its flags, hiding anything shaped like an Anthropic key before it is
// printed, and reading the plain "name=value" lines the trial's own scripts
// print inside the sandbox. Nothing here runs a program, reads a file or
// reads the environment, so it is tested by
// tests/unit/docker-sandboxes-trial.test.ts.
//
// Not part of the app.






////////////////////////////////////////////////////////////////////////////
// Anything shaped like an Anthropic key
////////////////////////////////////////////////////////////////////////////


// "sk-ant-" and then at least 20 key characters. Written once and used both
// here (a JavaScript RegExp) and inside the sandbox (grep -E), so the two
// always look for the same thing. The bracket works the same in both.
export const KEY_PATTERN_SOURCE = "sk-ant-[A-Za-z0-9_-]{20,}";

export const REDACTED = "[key-shaped value hidden]";


// The text with every key-shaped value replaced. Everything the trial prints
// or saves goes through this, whatever it came from.
export function redactKeys(text: string): string {
	return String(text ?? "").replace(new RegExp(KEY_PATTERN_SOURCE, "g"), REDACTED);
}


// How many key-shaped values the text holds (never which).
export function countKeyShaped(text: string): number {
	return (String(text ?? "").match(new RegExp(KEY_PATTERN_SOURCE, "g")) ?? []).length;
}


// The first few lines of a program's output, each cut short, keys hidden.
export function firstLines(text: string, count = 5, width = 200): string[] {
	return redactKeys(text)
		.split(/\r?\n/)
		.map((line) => line.trimEnd())
		.filter((line) => line.trim() !== "")
		.slice(0, count)
		.map((line) => (line.length > width ? `${line.slice(0, width)}…` : line));
}




////////////////////////////////////////////////////////////////////////////
// The steps
////////////////////////////////////////////////////////////////////////////


export type Verdict = "PASS" | "FAIL" | "UNSURE" | "SKIP";


export type StepInfo = {
	n: number;
	slug: string;
	title: string;
	// Its own time limit.
	limitMs: number;
	// Spends a little on the person's key: only with --model-call.
	modelCall?: boolean;
	// The UNCONFIRMED comments (or unmarked assumptions) the step settles,
	// printed when it does not pass.
	settles: string[];
};


const DH = "services/harness/providers/docker-sandboxes";


export const STEPS: StepInfo[] = [
	{
		n: 1, slug: "identify", title: "sbx is Docker's, and identify.ts knows it", limitMs: 90_000,
		settles: [
			`${DH}/identify.ts (DOCKER_NAME, DOCKER_COMMANDS): "UNCONFIRMED: Docker's docs show no \`--help\` or \`version\` output."`,
			`${DH}/identify.ts (DOCKER_VERSION): "UNCONFIRMED: the form of the version line is not documented."`,
		],
	},
	{
		n: 2, slug: "no-input", title: "--no-input before the subcommand", limitMs: 90_000,
		settles: [`${DH}/sbx.ts (GLOBAL): "UNCONFIRMED: the reference shows global flags before the subcommand only for --cloud."`],
	},
	{
		n: 3, slug: "policy", title: "the machine's policy reads as deny-all", limitMs: 90_000,
		settles: [
			`${DH}/sbx.ts (policyListDefaultAllowsArgs): "UNCONFIRMED: that "default" is what --created-via calls the rules \`policy init\` makes, and the JSON's shape."`,
			`${DH}/core.ts (judgeMachinePolicy): "UNCONFIRMED: see that builder in sbx.ts."`,
		],
	},
	{
		n: 4, slug: "create", title: "create with workspace, nested mount and ports", limitMs: 12 * 60_000,
		settles: [
			`${DH}/sbx.ts (createArgs): "UNCONFIRMED: whether \`create\` alone leaves the sandbox running."`,
			`${DH}/sbx.ts (createArgs): "UNCONFIRMED: that an extra workspace may be a folder inside the first one."`,
		],
	},
	{
		n: 5, slug: "ls", title: "sbx ls --json: which field means running", limitMs: 90_000,
		settles: [
			`${DH}/sbx.ts (parseListJson): "UNCONFIRMED: the ls page says the list shows status, ports and workspace, but no JSON field names for them are documented."`,
			`${DH}/core.ts (listedAsRunning): "UNCONFIRMED: no status field is documented for \`sbx ls --json\`."`,
		],
	},
	{
		n: 6, slug: "stay-up", title: "it stays up with the keep-up exec, and without it", limitMs: 5 * 60_000,
		settles: [`${DH}/core.ts (keepUp): "UNCONFIRMED: Docker's port-publish page says a local sandbox stops shortly after a command exits…"`],
	},
	{
		n: 7, slug: "mounts", title: "workspace at the same path, app folder at APP_DIR", limitMs: 3 * 60_000,
		settles: [
			`${DH}/core.ts (writeFiles): "UNCONFIRMED: that \`sbx create … claude /abs/path\` mounts it at that same path."`,
			`${DH}/sbx.ts (createArgs): "UNCONFIRMED: that an extra workspace may be a folder inside the first one."`,
		],
	},
	{
		n: 8, slug: "tools", title: "the programs the harness runs are there", limitMs: 2 * 60_000,
		settles: [`services/harness/steps/claude-code.ts (CLAUDE_CODE_RUNNER): "UNCONFIRMED: that the sandbox image has GNU coreutils' \`timeout\`."`],
	},
	{
		n: 9, slug: "network", title: "deny by default, its two hosts allowed", limitMs: 4 * 60_000,
		settles: [
			`${DH}/network.ts (sandboxAllowedHosts): "UNCONFIRMED: the docs show this only as a global rule … Check it also works with --sandbox."`,
			`${DH}/sbx.ts (policyInitDenyAllArgs): "UNCONFIRMED: … whether a denied request blocks waiting for an approval … or fails at once."`,
		],
	},
	{
		n: 10, slug: "repeat-allow", title: "the same allow rule twice", limitMs: 2 * 60_000,
		settles: [
			`${DH}/sbx.ts (policyAllowHostArgs): "UNCONFIRMED: allowing the same host twice is refused only when the opposite decision exists."`,
			`${DH}/core.ts (allowHosts): "UNCONFIRMED: whether sbx refuses an allow that already exists."`,
		],
	},
	{
		n: 11, slug: "key", title: "no model key inside the sandbox", limitMs: 4 * 60_000,
		settles: [`${DH}/network.ts (ANTHROPIC_KEY_PLACEHOLDER): "UNCONFIRMED: from a Docker kit page, not the reference: ANTHROPIC_API_KEY set to the literal "proxy-managed"."`],
	},
	{
		n: 12, slug: "model-call", title: "a model call works with the key outside", limitMs: 4 * 60_000, modelCall: true,
		settles: [
			`${DH}/network.ts (the header: the key is added by a proxy on the host)`,
			`services/harness/steps/claude-code-args.ts (AUTH_TEXT): "UNCONFIRMED: these texts come from Claude Code's own messages as seen in use."`,
		],
	},
	{
		n: 13, slug: "claude-flags", title: "Claude Code's flags behave as assumed", limitMs: 10 * 60_000, modelCall: true,
		settles: [
			`services/harness/steps/claude-code-args.ts ("--"): "UNCONFIRMED: the docs don't mention "--"."`,
			`services/harness/steps/claude-code-args.ts (--verbose): "UNCONFIRMED: that stream-json in -p mode REQUIRES --verbose."`,
			`services/harness/steps/claude-code-args.ts (--allowedTools): "UNCONFIRMED: that a comma list of scoped rules … splits only on the commas."`,
			`services/harness/steps/claude-code-args.ts (ClaudeCodeResult.usage): "UNCONFIRMED: whether "usage" on a resumed session is this run's or the conversation's."`,
		],
	},
	{
		n: 14, slug: "kill-exec", title: "ending the sbx exec client ends the command", limitMs: 2 * 60_000,
		settles: [`${DH}/run.ts (run, the time limit): "UNCONFIRMED: whether ending the \`sbx exec\` client also ends the command inside the sandbox."`],
	},
	{
		n: 15, slug: "ports", title: "published port on loopback, again after stop + open", limitMs: 5 * 60_000,
		settles: [`${DH}/core.ts (header, "Addresses"; domain) and sbx.ts (CreateOptions.publish: "Bound to loopback on the host") — not marked UNCONFIRMED, never tried`],
	},
	{
		n: 16, slug: "stop-rm", title: "stop and rm --force on a stopped sandbox", limitMs: 2 * 60_000,
		settles: [`${DH}/core.ts (remove): "Its stop may fail for one already stopped; rm --force removes it anyway." — not marked UNCONFIRMED, never tried`],
	},
];




////////////////////////////////////////////////////////////////////////////
// Flags
////////////////////////////////////////////////////////////////////////////


export type TrialFlags = {
	keep: boolean;
	modelCall: boolean;
	// null: every step.
	only: Set<number> | null;
	help: boolean;
};


// "--only 4,7,network" or "--only=4,7": step numbers or their slugs.
// Anything not understood throws, so a typo never runs the wrong thing.
export function parseFlags(argv: string[], steps: Pick<StepInfo, "n" | "slug">[] = STEPS): TrialFlags {
	const flags: TrialFlags = { keep: false, modelCall: false, only: null, help: false };
	const resolve = (list: string) => {
		const chosen = new Set<number>(flags.only ?? []);
		for (const part of list.split(",").map((p) => p.trim()).filter(Boolean)) {
			const step = /^\d+$/.test(part) ? steps.find((s) => s.n === Number(part)) : steps.find((s) => s.slug === part.toLowerCase());
			if (!step) {
				throw new Error(`--only: no step ${JSON.stringify(part)}. Steps: ${steps.map((s) => `${s.n} ${s.slug}`).join(", ")}`);
			}
			chosen.add(step.n);
		}
		if (chosen.size === 0) {
			throw new Error("--only needs at least one step");
		}
		flags.only = chosen;
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--keep") {
			flags.keep = true;
		} else if (arg === "--model-call") {
			flags.modelCall = true;
		} else if (arg === "--help" || arg === "-h") {
			flags.help = true;
		} else if (arg === "--only") {
			const value = argv[i + 1];
			if (value === undefined || value.startsWith("-")) {
				throw new Error("--only needs a list of steps, for example --only 4,7,network");
			}
			resolve(value);
			i++;
		} else if (arg.startsWith("--only=")) {
			resolve(arg.slice("--only=".length));
		} else {
			throw new Error(`Unknown argument ${JSON.stringify(arg)}. Flags: --keep, --model-call, --only <steps>`);
		}
	}
	return flags;
}




////////////////////////////////////////////////////////////////////////////
// Reading what the trial's scripts print inside the sandbox
////////////////////////////////////////////////////////////////////////////


// "a=1 b=two c=" -> { a: "1", b: "two", c: "" }. Values have no spaces.
export function parseKv(line: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const part of String(line ?? "").trim().split(/\s+/)) {
		const at = part.indexOf("=");
		if (at > 0) {
			out[part.slice(0, at)] = part.slice(at + 1);
		}
	}
	return out;
}


export type ScanReport = {
	sudo: boolean;
	proc1Readable: boolean;
	procsReadable: number;
	procsUnreadable: number;
	procHits: { pid: string; comm: string; count: number }[];
	fileHits: { path: string; count: number }[];
	dirs: { dir: string; status: "scanned" | "missing"; errors: number }[];
};


// The key scan (trial.ts, SCAN_SCRIPT) prints only these lines:
//   sudo=yes|no
//   proc1 readable=yes|no
//   procs readable=N unreadable=M
//   prochit PID COMM COUNT
//   hit PATH:COUNT            (grep -c's own form; the count is after the last ":")
//   dir PATH scanned errors=N | dir PATH missing
export function parseScan(stdout: string): ScanReport {
	const report: ScanReport = { sudo: false, proc1Readable: false, procsReadable: 0, procsUnreadable: 0, procHits: [], fileHits: [], dirs: [] };
	for (const raw of String(stdout ?? "").split(/\r?\n/)) {
		const line = raw.trim();
		if (line === "sudo=yes") {
			report.sudo = true;
		} else if (line.startsWith("proc1 ")) {
			report.proc1Readable = parseKv(line.slice(6)).readable === "yes";
		} else if (line.startsWith("procs ")) {
			const kv = parseKv(line.slice(6));
			report.procsReadable = Number(kv.readable) || 0;
			report.procsUnreadable = Number(kv.unreadable) || 0;
		} else if (line.startsWith("prochit ")) {
			const [, pid = "", comm = "", count = "0"] = line.split(/\s+/);
			report.procHits.push({ pid, comm, count: Number(count) || 0 });
		} else if (line.startsWith("hit ")) {
			const rest = line.slice(4);
			const at = rest.lastIndexOf(":");
			const count = at < 0 ? 0 : Number(rest.slice(at + 1)) || 0;
			if (count > 0) {
				report.fileHits.push({ path: at < 0 ? rest : rest.slice(0, at), count });
			}
		} else if (line.startsWith("dir ")) {
			const m = /^dir (\S+) (scanned|missing)(?: errors=(\d+))?$/.exec(line);
			if (m) {
				report.dirs.push({ dir: m[1], status: m[2] as "scanned" | "missing", errors: Number(m[3] ?? 0) });
			}
		}
	}
	return report;
}


export type ProbeResult = {
	via: string;
	exit: number;
	// 0 when no HTTP answer came back.
	httpCode: number;
	seconds: number;
	body: string;
	err: string;
};


// The request script (trial.ts, PROBE_SCRIPT) prints three lines:
//   via=curl exit=N result=CODE SECONDS
//   body=…
//   err=…
export function parseProbe(stdout: string): ProbeResult | null {
	const lines = String(stdout ?? "").split(/\r?\n/);
	const head = lines.find((line) => line.startsWith("via="));
	if (!head) {
		return null;
	}
	const m = /^via=(\S+) exit=(-?\d+) result=(\d+)\s+([\d.]+)/.exec(head.trim());
	if (!m) {
		return null;
	}
	const after = (prefix: string) => (lines.find((line) => line.startsWith(prefix)) ?? prefix).slice(prefix.length).trim();
	return { via: m[1], exit: Number(m[2]), httpCode: Number(m[3]), seconds: Number(m[4]), body: after("body="), err: after("err=") };
}


// The tools Claude Code says it has, from its system/init line; null when
// there is no such line.
export function initTools(stdout: string): string[] | null {
	for (const raw of String(stdout ?? "").split(/\r?\n/)) {
		const text = raw.trim();
		if (!text.startsWith("{")) {
			continue;
		}
		try {
			const line = JSON.parse(text) as { type?: string; subtype?: string; tools?: unknown };
			if (line.type === "system" && line.subtype === "init" && Array.isArray(line.tools)) {
				return line.tools.filter((tool): tool is string => typeof tool === "string");
			}
		} catch {
			// not a whole JSON line
		}
	}
	return null;
}


// The first string field of a `sbx ls --json` entry whose value looks like a
// state ("running", "stopped", …), for when core.ts's own reading (a
// "status" or "state" field) finds nothing. running: null when there is none.
export function guessRunningField(raw: Record<string, unknown>): { key?: string; value?: string; running: boolean | null } {
	const preferred = ["status", "state"];
	const keys = [...preferred.filter((k) => k in raw), ...Object.keys(raw).filter((k) => !preferred.includes(k))];
	for (const key of keys) {
		const value = raw[key];
		if (typeof value === "string" && /^(running|up|started|stopped|exited|paused|created|starting|stopping|down)$/i.test(value.trim())) {
			return { key, value, running: /^(running|up|started)$/i.test(value.trim()) };
		}
		if (typeof value === "boolean" && /^(running|is_running|up)$/i.test(key)) {
			return { key, value: String(value), running: value };
		}
	}
	return { running: null };
}




////////////////////////////////////////////////////////////////////////////
// The summary
////////////////////////////////////////////////////////////////////////////


export type StepResult = {
	n: number;
	title: string;
	verdict: Verdict;
	sentence: string;
};


export function formatSummary(results: StepResult[], width = 100): string {
	// Hidden before anything is cut, so no piece of a key is left.
	const rows = results.map((r) => [String(r.n), r.verdict, r.title, redactKeys(r.sentence)]);
	const w0 = Math.max(1, ...rows.map((r) => r[0].length));
	const w1 = Math.max(6, ...rows.map((r) => r[1].length));
	const w2 = Math.max(4, ...rows.map((r) => r[2].length));
	const room = Math.max(20, width - w0 - w1 - w2 - 6);
	const pad = (text: string, size: number) => text + " ".repeat(Math.max(0, size - text.length));
	const lines = [`${pad("#", w0)}  ${pad("result", w1)}  ${pad("step", w2)}`, "-".repeat(Math.min(width, w0 + w1 + w2 + 4 + room))];
	for (const [n, verdict, title, sentence] of rows) {
		const said = sentence.length > room ? `${sentence.slice(0, room - 1)}…` : sentence;
		lines.push(`${pad(n, w0)}  ${pad(verdict, w1)}  ${pad(title, w2)}  ${said}`);
	}
	return lines.join("\n");
}
