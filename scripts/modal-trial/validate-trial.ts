// @/scripts/modal-trial/validate-trial.ts
//
// The new-site build check on Modal (services/ci-cd/lib/sandbox-validate.ts),
// run for real against the template a new site is actually made from, and
// against made-up sites: one that builds, one whose page imports something
// that does not exist, one with a type error, and one with a file path that
// would land outside the site. Nothing is deployed: this calls the check alone,
// not the deploy that follows it (no repository, no Vercel project).
//
// From the repository's root:
//
//   MODAL_APP_NAME=harness-trial node --import tsx --env-file=.env.local scripts/modal-trial/validate-trial.ts
//
// Not part of the app. Results are printed and saved to validate-results.json.

import { writeFileSync } from "node:fs";
import path from "node:path";

import { FILES } from "@/services/ci-cd/files";
import { validateInSandbox } from "@/services/ci-cd/lib/sandbox-validate";
import type { FileEntry } from "@/services/ci-cd/types";






const results: Record<string, unknown> = {};

function say(key: string, value: unknown) {
	results[key] = value;
	console.log(`  ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}


// A small Next.js site in TypeScript, as a new site's template is.
const site = (page: string): FileEntry[] => [
	{ path: "package.json", content: JSON.stringify({
		name: "trial-site",
		private: true,
		scripts: { dev: "next dev", build: "next build" },
		dependencies: { next: "16.0.10", react: "^19.0.0", "react-dom": "^19.0.0" },
		devDependencies: { typescript: "^5.6.0", "@types/react": "^19.0.0", "@types/node": "^22.0.0" },
	}, null, 2) },
	{ path: "tsconfig.json", content: JSON.stringify({
		compilerOptions: { target: "ES2017", lib: ["dom", "esnext"], strict: true, noEmit: true, module: "esnext", moduleResolution: "bundler", jsx: "preserve", esModuleInterop: true, skipLibCheck: true, incremental: true, plugins: [{ name: "next" }] },
		include: ["next-env.d.ts", "**/*.ts", "**/*.tsx"],
		exclude: ["node_modules"],
	}, null, 2) },
	{ path: "app/layout.tsx", content: `export default function RootLayout({ children }: { children: React.ReactNode }) {\n\treturn (<html lang="en"><body>{children}</body></html>);\n}\n` },
	{ path: "app/page.tsx", content: page },
	{ path: "components/deep/nested/note.txt", content: "a file in folders that do not exist yet\n" },
];

const GOOD = `export default function Page() {\n\treturn (<main><h1>Trial site</h1></main>);\n}\n`;
const MISSING_IMPORT = `import { Nothing } from "@/components/does-not-exist";\n\nexport default function Page() {\n\treturn (<main><Nothing /></main>);\n}\n`;
const TYPE_ERROR = `export default function Page() {\n\tconst count: number = "three";\n\treturn (<main><h1>{count}</h1></main>);\n}\n`;


async function check(label: string, files: FileEntry[]) {
	console.log(`\n▶ ${label}`);
	const started = Date.now();
	try {
		const result = await validateInSandbox(files);
		say(`${label}: seconds`, Math.round((Date.now() - started) / 100) / 10);
		say(`${label}: success`, result.success);
		if (result.error) {
			say(`${label}: error`, result.error.replace(/\s+/g, " ").slice(0, 420));
		}
		if (result.buildOutput) {
			say(`${label}: build output ends`, result.buildOutput.trim().split("\n").slice(-3).join(" | ").slice(0, 200));
		}
	} catch (error) {
		say(`${label}: threw`, `${(error as Error)?.name}: ${String((error as Error)?.message ?? error).slice(0, 400)}`);
	}
}


async function main() {
	// The files a new site is really made from (the admin's "new site" button).
	await check("the real new-site template", FILES);
	await check("a site that builds", site(GOOD));
	await check("a page that imports something missing", site(MISSING_IMPORT));
	await check("a type error", site(TYPE_ERROR));
	await check("a file path outside the site", [...site(GOOD), { path: "../outside.txt", content: "no" }]);
	writeFileSync(path.join(process.cwd(), "scripts/modal-trial/validate-results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), results }, null, "\t")}\n`);
	console.log("\nSaved to scripts/modal-trial/validate-results.json");
}

main().then(() => process.exit(0), (error) => {
	console.log(`\nStopped: ${String((error as Error)?.message ?? error).slice(0, 600)}`);
	process.exit(1);
});
