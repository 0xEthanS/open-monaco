// @/services/ci-cd/lib/sandbox-validate.ts
//
// The check a new site's files go through before it is deployed
// (FetchDeploy in fetch-deploy.ts): put them in a throwaway sandbox, install
// their packages and build them. A build catches TypeScript errors, missing
// imports and bad configs before a repository and a Vercel project exist.
//
// It runs in a Modal sandbox. Until 2026-11-26 it ran in a Vercel one; that
// version is kept in legacy/vercel-sandbox/sandbox-validate.ts. What it
// checks and what it answers are the same.
//
// The sandbox is made for the one check and ended whatever happens: no name,
// no saved files, no secrets, nothing exposed. It starts from the image the
// dev environment uses (Node and pnpm are already in it), in the same Modal
// app.
//
// Settings: MODAL_TOKEN_ID and MODAL_TOKEN_SECRET (read by the SDK), and
// MODAL_APP_NAME (default "harness-dev-env").

import type { FileEntry } from "@/services/ci-cd/types";
import { MODAL_IMAGE_BASE, modalImageCommands } from "@/services/dev-environment/providers/modal/image";




interface ValidationResult {
    success: boolean;
    error?: string;
    buildOutput?: string;
};


const APP_NAME = process.env.MODAL_APP_NAME || "harness-dev-env";


// Where the site is put inside the sandbox.
export const VALIDATE_DIR = "/work/site";
const BUNDLE_FILE = "/work/files.json";


// The whole sandbox, and each of its two steps. A site's first install and
// build take about a minute between them (scripts/modal-trial/validate-trial.ts);
// these leave room for a large one, and stay inside the five minutes the
// admin page's request is allowed.
const SANDBOX_LIFETIME_MS = 5 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 2 * 60 * 1000;
const BUILD_TIMEOUT_MS = 2.5 * 60 * 1000;


// A build wants more than the dev environment's request; it is only for a minute or two.
const RESOURCES = { cpu: 2, memoryMiB: 4096 };


// The pnpm a site is installed and built with when it does not name one
// itself (the template in files.ts does not). Without this the sandbox would
// fetch whatever pnpm is newest, and the newest refuses an install outright
// when a dependency has a build script nobody has approved (sharp, which
// Next brings in): a brand-new site failed its check for that alone
// (scripts/modal-trial/validate-trial.ts). Pinned, the check means the same
// thing next month as it does today. It is the version this app itself uses.
export const DEFAULT_PNPM = "9.12.3";


// How much of a step's output is handed back in an error.
const OUTPUT_LIMIT = 6000;




// A file's place under VALIDATE_DIR, or null when the path would land
// anywhere else (an absolute path, a ".." step, an empty or odd name). The
// files come from the admin's own templates, but they become paths in a
// machine, so they are checked all the same.
export function sitePathFor(filePath: string): string | null {
    if (typeof filePath !== "string" || filePath.length === 0 || filePath.length > 400) {
        return null;
    }
    const cleaned = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
    if (cleaned.startsWith("/") || cleaned.includes("\0")) {
        return null;
    }
    const parts = cleaned.split("/");
    if (parts.some((part) => part === "" || part === "." || part === "..")) {
        return null;
    }
    return `${VALIDATE_DIR}/${cleaned}`;
}


// Run inside the sandbox by Node: writes every file of the bundle to its
// place. One upload and one command, where one request per file would be
// hundreds. The bundle is { "<absolute path>": "<content>" }.
// No backticks and no dollar-brace in it (tests/unit/sandbox-validate.test.ts
// parses and runs it).
export const UNPACK_SCRIPT = String.raw`
const fs = require("fs");
const path = require("path");
// The bundle's path is the last argument: with "node -e" there is no script
// path before it, so it is not where a script file would find it.
const bundle = JSON.parse(fs.readFileSync(process.argv[process.argv.length - 1], "utf8"));
let count = 0;
for (const file of Object.keys(bundle)) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bundle[file]);
  count += 1;
}
console.log("wrote " + count + " files");
`;


// The start of a pnpm command for these files: the site's own pnpm when its
// package.json names one ("packageManager": "pnpm@…", which corepack then
// honours), the pinned default otherwise.
export function pnpmFor(files: FileEntry[]): string[] {
    const manifest = files.find((file) => file.path.replace(/^\.\//, "") === "package.json");
    let named = "";
    try {
        named = String(JSON.parse(manifest?.content ?? "{}").packageManager ?? "");
    } catch {
        named = "";
    }
    return /^pnpm@\d/.test(named) ? ["pnpm"] : ["corepack", `pnpm@${DEFAULT_PNPM}`];
}


function tail(text: string): string {
    const trimmed = text.trim();
    return trimmed.length > OUTPUT_LIMIT ? `…${trimmed.slice(-OUTPUT_LIMIT)}` : trimmed;
}




export async function validateInSandbox(
    files: FileEntry[]
): Promise<ValidationResult> {


    // Every path is settled before anything is started.
    const bundle: Record<string, string> = {};
    for (const file of files) {
        const place = sitePathFor(file.path);
        if (!place) {
            return { success: false, error: `"${String(file.path).slice(0, 120)}" is not a path a site's file can have.` };
        }
        bundle[place] = file.content;
    }


    // Loaded here, not at the top: only a deploy needs the Modal SDK.
    const { ModalClient } = await import("modal");
    const modal = new ModalClient();
    const app = await modal.apps.fromName(APP_NAME, { createIfMissing: true });
    const image = await modal.images.fromRegistry(MODAL_IMAGE_BASE).dockerfileCommands(modalImageCommands()).build(app);


    const sandbox = await modal.sandboxes.create(app, image, {
        timeoutMs: SANDBOX_LIFETIME_MS,
        workdir: "/work",
        ...RESOURCES,
        tags: { app: "harness-ui", purpose: "validate" },
    });


    // One step: run it, and read everything it printed to the end.
    const run = async (command: string[], timeoutMs: number, workdir?: string) => {
        const step = await sandbox.exec(command, {
            workdir,
            timeoutMs,
            stdout: "pipe",
            stderr: "pipe",
            // pnpm comes through corepack, which would otherwise stop to ask
            // before fetching it; and a build must not wait on a prompt.
            env: { COREPACK_ENABLE_DOWNLOAD_PROMPT: "0", CI: "1", NEXT_TELEMETRY_DISABLED: "1" },
        });
        const [stdout, stderr, exitCode] = await Promise.all([step.stdout.readText(), step.stderr.readText(), step.wait()]);
        return { stdout, stderr, exitCode };
    };


    try {


        // Write all files
        await sandbox.filesystem.writeText(JSON.stringify(bundle), BUNDLE_FILE);
        const unpack = await run(["node", "-e", UNPACK_SCRIPT, BUNDLE_FILE], 60 * 1000);
        if (unpack.exitCode !== 0) {
            return { success: false, error: `The files could not be written:\n${tail(unpack.stderr || unpack.stdout)}` };
        }


        // Install deps
        const pnpm = pnpmFor(files);
        const install = await run([...pnpm, "install"], INSTALL_TIMEOUT_MS, VALIDATE_DIR);
        if (install.exitCode !== 0) {
            return { success: false, error: `pnpm install failed:\n${tail(install.stderr || install.stdout)}` };
        };


        // Build - this catches Typescript errors, missing imports, bad configs
        const build = await run([...pnpm, "run", "build"], BUILD_TIMEOUT_MS, VALIDATE_DIR);
        if (build.exitCode !== 0) {
            return {
                success: false,
                error: `Build failed:\n${tail(build.stderr || build.stdout)}`,
            };
        };


        return { success: true, buildOutput: build.stdout };


    } finally {
        await sandbox.terminate().catch((error) => console.log("---------- Validate Sandbox Not Ended: ", error));
    }


}
