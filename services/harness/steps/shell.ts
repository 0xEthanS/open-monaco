// @/services/harness/steps/shell.ts
//
// Running shell commands in a sandbox: sh (returns the result), shOrThrow
// (throws on a non-zero exit), and shellQuote.

import "server-only";

import type { DevSandbox } from "../providers/types";






// ============================================
// Shell helper
// ============================================
export async function sh(sandbox: DevSandbox, script: string, opts: { cwd?: string; env?: Record<string, string> } = {}) {
	const result = await sandbox.runCommand({
		cmd: "bash",
		args: ["-c", script],
		cwd: opts.cwd,
		env: opts.env,
	});
	return {
		exitCode: result.exitCode,
		// trimEnd, not trim: leading whitespace is meaningful in some output
		// (`git status --porcelain` starts with " M path").
		stdout: (await result.stdout()).trimEnd(),
		stderr: (await result.stderr()).trim(),
	};
}


export async function shOrThrow(sandbox: DevSandbox, label: string, script: string, opts: { cwd?: string; env?: Record<string, string> } = {}) {
	const result = await sh(sandbox, script, opts);
	if (result.exitCode !== 0) {
		throw new Error(`${label} failed (exit ${result.exitCode}): ${result.stderr || result.stdout}`.slice(0, 2000));
	}
	return result;
}


// For use inside single quotes in a shell script.
export function shellQuote(value: string) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}
