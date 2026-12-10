// @/tests/unit/harness-boundary.test.ts
//
// services/harness is meant to be copied into another app as it is. That
// only works while it doesn't reach into this one, so:
//
//   - only app.ts (server) and preview/app.ts (browser) may import from the
//     app ("@/..."). Everything else imports from inside the folder, npm
//     packages and node: built-ins;
//   - no relative import may climb out of the folder ("../../lib/...");
//   - the npm packages it uses are the ones its README lists, so a copier
//     knows what to install.
//
// Imports are read from TypeScript's own parse of each file, so comments and
// strings don't count: the in-sandbox scripts' imports (inside String.raw
// templates) and header comments naming "@/services/..." are left alone.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";






// From the repo root, where pnpm test:unit runs.
const ROOT = path.resolve("services/harness");


// The two files that wire the harness to the app around it.
const APP_FILES = new Set(["app.ts", "preview/app.ts"]);


// The npm packages the harness uses (listed in its README).
const PACKAGES = new Set(["modal", "server-only", "react", "swr", "next"]);




function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const full = path.join(dir, name);
		if (statSync(full).isDirectory()) {
			return sourceFiles(full);
		}
		return /\.tsx?$/.test(name) ? [full] : [];
	});
}


// Every module the file names: import and export ... from, import(), and
// require(), wherever they are in the file.
function importsOf(file: string) {
	const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
	const found: string[] = [];
	const visit = (node: ts.Node) => {
		if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
			found.push(node.moduleSpecifier.text);
		}
		if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])) {
			const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
			const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
			if (isImport || isRequire) {
				found.push(node.arguments[0].text);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}


// "next/server" -> "next", "@scope/pkg/x" -> "@scope/pkg".
function packageName(spec: string) {
	const parts = spec.split("/");
	return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}




test("services/harness only reaches into the app through app.ts and preview/app.ts", () => {
	const files = sourceFiles(ROOT);
	assert.ok(files.length > 20, `expected the harness's files under ${ROOT}`);

	const problems: string[] = [];
	for (const file of files) {
		const rel = path.relative(ROOT, file).split(path.sep).join("/");
		for (const spec of importsOf(file)) {

			if (spec.startsWith(".")) {
				const target = path.resolve(path.dirname(file), spec);
				if (!target.startsWith(ROOT + path.sep) && target !== ROOT) {
					problems.push(`${rel}: "${spec}" climbs out of services/harness`);
				}
				continue;
			}

			if (spec.startsWith("node:")) {
				continue;
			}

			if (spec.startsWith("@/")) {
				if (!APP_FILES.has(rel)) {
					problems.push(`${rel}: "${spec}" imports from the app (only app.ts and preview/app.ts may)`);
				}
				continue;
			}

			if (!PACKAGES.has(packageName(spec))) {
				problems.push(`${rel}: "${spec}" is a package the harness README doesn't list`);
			}

		}
	}

	assert.deepEqual(problems, [], `\n${problems.join("\n")}\n`);
});
