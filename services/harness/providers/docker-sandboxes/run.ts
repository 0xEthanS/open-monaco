// @/services/harness/providers/docker-sandboxes/run.ts
//
// Running the sbx program. The only file of this provider that starts a child
// process. Every call is an argument array (built in sbx.ts) handed to the
// program directly, with no shell, so no value can be read as shell syntax.
//
// Two kinds of call:
//   run:   start it, wait for it to end, and hand back its exit code and
//          output. It has a time limit; when that passes the child is killed
//          and DevSandboxStuckError is thrown, as Modal's provider does.
//   start: start it and leave it running (a long-lived `sbx exec`); the
//          caller ends it with stop().
//
// SbxRunner is the interface core.ts uses, so tests can hand it a fake that
// records the calls and never runs anything.

import { spawn } from "node:child_process";

import { DevSandboxStuckError } from "../types";






export type SbxRunResult = {
	exitCode: number;
	stdout: string;
	stderr: string;
};


export type SbxStarted = {
	// Ends the child (and waits for it to go).
	stop(): Promise<void>;
	// Its exit code when it ends; -1 when it could not be started or was killed.
	exited: Promise<number>;
};


// env: more variables for this one child, put on top of sbxEnv() (so they
// win over it, and are given even when their name is one sbxEnv() strips).
// For a value that must reach the child but never be one of its arguments:
// the plain Docker provider (providers/docker/core.ts) hands the model key
// to the one `docker run` that starts its proxy this way. Never logged.
export type SbxRunOptions = { timeoutMs: number; stdin?: string; env?: Record<string, string> };


export interface SbxRunner {
	run(args: string[], options: SbxRunOptions): Promise<SbxRunResult>;
	start(args: string[]): SbxStarted;
}




// The most output kept from one stream of one call. Beyond it the rest is
// read and thrown away (so the child never blocks on a full pipe) and a note
// is added. Large enough for `sbx ls --json` and a build's log.
export const OUTPUT_CAP_BYTES = 8 * 1024 * 1024;


// How long a child is given to end after it is asked to, before it is killed.
const KILL_GRACE_MS = 5 * 1000;




// Keeps up to `cap` bytes of a stream.
function collector(cap: number) {
	const chunks: Buffer[] = [];
	let kept = 0;
	let dropped = 0;
	return {
		add(chunk: Buffer) {
			const room = cap - kept;
			if (room <= 0) {
				dropped += chunk.length;
				return;
			}
			const piece = chunk.length > room ? chunk.subarray(0, room) : chunk;
			chunks.push(piece);
			kept += piece.length;
			dropped += chunk.length - piece.length;
		},
		text() {
			const text = Buffer.concat(chunks).toString("utf8");
			return dropped > 0 ? `${text}\n[output cut: ${dropped} more bytes not kept]` : text;
		},
	};
}




// The real runner, for one program (SBX_PATH).
// What `sbx` is started with: this process's environment without any model
// credential. The app's own settings may hold a model key (for Modal, or for
// the app itself); if `sbx` took one from its environment it could be used in
// place of the stored secret, or handed into a sandbox. The key for sandboxes
// is only ever the one stored with `sbx secret set anthropic`.
export function sbxEnv(from: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
	return Object.fromEntries(Object.entries(from).filter(([name]) => !/ANTHROPIC|^CLAUDE_CODE_OAUTH/i.test(name)));
}




export function makeSbxRunner(program: string): SbxRunner {


	// ============================================
	// run: wait for the end
	// ============================================
	function run(args: string[], { timeoutMs, stdin, env }: SbxRunOptions): Promise<SbxRunResult> {
		return new Promise<SbxRunResult>((resolve, reject) => {


			const child = spawn(program, args, {
				shell: false,
				env: { ...sbxEnv(), ...env } as NodeJS.ProcessEnv,
				stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
			});
			const out = collector(OUTPUT_CAP_BYTES);
			const err = collector(OUTPUT_CAP_BYTES);
			child.stdout?.on("data", (chunk: Buffer) => out.add(chunk));
			child.stderr?.on("data", (chunk: Buffer) => err.add(chunk));


			let settled = false;
			let killTimer: ReturnType<typeof setTimeout> | undefined;
			const finish = (work: () => void) => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timer);
				work();
			};


			// Past its limit: asked to end, then killed. The caller hears at once.
			// UNCONFIRMED: whether ending the `sbx exec` client also ends the
			// command inside the sandbox. If it does not, a stuck command goes on
			// running there until the sandbox is stopped.
			const timer = setTimeout(() => {
				child.kill("SIGTERM");
				killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
				killTimer.unref();
				finish(() => reject(new DevSandboxStuckError(`sbx ${args.filter((a) => a !== "--no-input").slice(0, 2).join(" ")}`, timeoutMs)));
			}, timeoutMs);


			child.on("error", (error) => {
				finish(() => reject(new Error(`Could not run ${program}: ${error.message}`)));
			});
			child.on("close", (code, signal) => {
				clearTimeout(killTimer);
				finish(() => resolve({ exitCode: code ?? (signal ? -1 : 0), stdout: out.text(), stderr: err.text() }));
			});


			if (stdin !== undefined && child.stdin) {
				// A child that ends without reading its input is not an error here.
				child.stdin.on("error", () => undefined);
				child.stdin.end(stdin);
			}


		});
	}


	// ============================================
	// start: leave it running
	// ============================================
	// Its output is not kept: whatever it is (a server, the keep-up `sleep`)
	// writes its own logs inside the sandbox, if any.
	function start(args: string[]): SbxStarted {


		const child = spawn(program, args, { shell: false, env: sbxEnv() as NodeJS.ProcessEnv, stdio: ["ignore", "ignore", "ignore"] });


		const exited = new Promise<number>((resolve) => {
			child.on("error", (error) => {
				console.log("---------- Docker Dev Env: a long-running sbx call could not start: ", error.message);
				resolve(-1);
			});
			child.on("close", (code) => resolve(code ?? -1));
		});


		let ended = false;
		exited.then(() => {
			ended = true;
		});


		return {
			exited,
			stop: async () => {
				if (ended) {
					return;
				}
				child.kill("SIGTERM");
				const killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
				killTimer.unref();
				await exited;
				clearTimeout(killTimer);
			},
		};


	}


	return { run, start };


}
