import { Sandbox } from '@e2b/code-interpreter'
import { REACT_GRAB_COMPONENT } from "./react-grab-component"
import { REACTGRAB_PROXY_SCRIPT } from "./react-grab-proxy-script"


const sandboxTimeoutMs = 10 * 60 * 1000
export const maxDuration = 60
const GITHUB_ORG = 'PawPawLabs'
const REPO_PATH = '/home/user/app'


export async function POST(req: Request) {
	try {


		const {
			repoName,
			branch = 'main',
			sandboxId: existingSandboxId,
			isCurrentVersion,
		}: {
			repoName: string;
			branch?: string;
			sandboxId?: string;
			isCurrentVersion?: boolean;
		} = await req.json();


		console.log("---------- Repo Name: ", repoName);
		console.log("---------- Existing Sandbox ID: ", existingSandboxId);
		console.log("---------- Is Current Version: ", isCurrentVersion);


		const repoUrl = `https://github.com/${GITHUB_ORG}/${repoName}.git`;


		let sandbox: Sandbox;


		let isReconnected = false;


		if (existingSandboxId) {
			try {
				sandbox = await Sandbox.connect(existingSandboxId);
				isReconnected = true;
				await sandbox.setTimeout(sandboxTimeoutMs);
			} catch (error) {
				sandbox = await Sandbox.create("nextjs-clone", {
					timeoutMs: sandboxTimeoutMs,
					secure: false,
				});
			}
		} else {
			sandbox = await Sandbox.create("nextjs-clone", {
				timeoutMs: sandboxTimeoutMs,
				secure: false,
			});
		}


		// On reconnect the repo is already cloned and the dev server is
		// already running -- just hand back the URL.
		if (!isReconnected) {


			// ============================================
			// 1. Clone the requested branch
			// ============================================
			await sandbox.git.clone(repoUrl, {
				path: REPO_PATH,
				branch,
				username: "x-access-token",
				password: process.env.GITHUB_PAT!,
			});


			// ============================================
			// 2. Install the repo's own dependencies
			// ============================================
			await sandbox.commands.run("npm install", {
				cwd: REPO_PATH,
				timeoutMs: 5 * 60 * 1000,
			});


			// ============================================
			// 3. ReactGrab dep + injection (same writes as before,
			//    now targeting the cloned repo). The bridge component uses the
			//    real react-grab package, so the previous clsx/tailwind-merge/bippy
			//    installs are no longer needed.
			// ============================================
			if (isCurrentVersion !== false) {
				await sandbox.commands.run("npm install react-grab", {
					cwd: REPO_PATH,
					timeoutMs: 60000,
				});

				// App Router: mount ReactGrab inside the repo's existing root layout.
				// (pages/_app.tsx is ignored by the App Router, which is why the old
				// injection silently did nothing.)
				const layoutCandidates = [
					"app/layout.tsx",
					"app/layout.jsx",
					"app/layout.js",
					"src/app/layout.tsx",
					"src/app/layout.jsx",
					"src/app/layout.js",
				];

				let layoutRel: string | undefined;
				let layoutSource: string | undefined;
				for (const candidate of layoutCandidates) {
					try {
						layoutSource = await sandbox.files.read(`${REPO_PATH}/${candidate}`);
						layoutRel = candidate;
						break;
					} catch {
						// not this path
					}
				}

				if (!layoutRel || layoutSource === undefined) {
					throw new Error(
						"Could not find a root layout (app/layout.* or src/app/layout.*) to mount ReactGrab into."
					);
				}

				if (!layoutSource.includes("</body>")) {
					throw new Error("Root layout has no </body> tag; cannot mount ReactGrab.");
				}

				// Co-locate the component next to the layout so a relative import works
				// regardless of the repo's path-alias (@/...) configuration.
				const appDir = layoutRel.slice(0, layoutRel.lastIndexOf("/"));
				await sandbox.files.write(`${REPO_PATH}/${appDir}/ReactGrab.tsx`, REACT_GRAB_COMPONENT);

				// Inject the import (after any leading "use client"/"use server"
				// directive) and render <ReactGrab /> just before </body>.
				const importLine = `import { ReactGrab } from "./ReactGrab";`;
				let patched = layoutSource;

				if (!patched.includes(importLine)) {
					const directive = patched.match(
						/^\s*("use client"|'use client'|"use server"|'use server');?\s*\n/
					);
					if (directive) {
						patched = patched.slice(0, directive[0].length) + importLine + "\n" + patched.slice(directive[0].length);
					} else {
						patched = importLine + "\n" + patched;
					}
				}

				const bodyIdx = patched.lastIndexOf("</body>");
				patched = patched.slice(0, bodyIdx) + "<ReactGrab />\n\t\t" + patched.slice(bodyIdx);

				await sandbox.files.write(`${REPO_PATH}/${layoutRel}`, patched);
			}


			// ============================================
			// 4. Start the dev server on an INTERNAL port (3001).
			//    This port is never exposed directly. A small proxy (step 4b)
			//    sits on the public port 3000 and launders Origin/Referer so
			//    Next's dev-origin guard treats requests as same-origin.
			//    Without this, Next 16 blocks the cross-origin /_next/* requests
			//    that arrive via the e2b.app proxy host and the app never
			//    hydrates (no client component, including ReactGrab, mounts).
			// ============================================
			await sandbox.commands.run("npm run dev", {
				cwd: REPO_PATH,
				background: true,
				timeoutMs: 0,
				envs: { PORT: "3001" },
			});


			// ============================================
			// 4b. Write and launch the header-laundering proxy on port 3000.
			//     Forwards http + websockets (HMR) to Next on 3001. No changes
			//     to the cloned repo's next.config are required.
			// ============================================
			const PROXY_PATH = "/home/user/reactgrab-proxy.mjs";
			await sandbox.files.write(PROXY_PATH, REACTGRAB_PROXY_SCRIPT);
			await sandbox.commands.run(`node ${PROXY_PATH}`, {
				cwd: "/home/user",
				background: true,
				timeoutMs: 0,
			});


			// ============================================
			// 5. Wait until Next (3001) has compiled AND the proxy (3000) is
			//    serving before returning the URL, so the iframe doesn't load a
			//    dead host. Poll the internal port first (real readiness), then
			//    confirm the public proxy path works end-to-end.
			// ============================================
			await waitForServer(sandbox, 3001);
			await waitForServer(sandbox, 3000);
		}


		const info = await sandbox.getInfo();


		return new Response(
			JSON.stringify({
				sandboxId: sandbox.sandboxId,
				template: "nextjs-clone",
				url: `https://${sandbox.getHost(3000)}`,
				isReconnected,
				endAt: info.endAt,
			}),
			{
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			}
		);


	} catch (error) {
		return new Response(
			JSON.stringify({
				error: error instanceof Error ? error.message : 'Unknown error',
				details: String(error),
			}),
			{
				status: 500,
				headers: { 'Content-Type': 'application/json' },
			}
		);
	}


}


async function waitForServer(sandbox: Sandbox, port: number, attempts = 40) {
	for (let i = 0; i < attempts; i++) {
		const res = await sandbox.commands
			.run(`curl -s -o /dev/null -w "%{http_code}" http://localhost:${port}`, {
				timeoutMs: 5000,
			})
			.catch(() => null);

		const code = res?.stdout.trim();
		if (code && code !== "000") return;

		await new Promise((r) => setTimeout(r, 1000));
	}
}


export async function DELETE(req: Request) {
	try {
		const { sandboxId } = await req.json();
		if (!sandboxId) {
			return new Response(JSON.stringify({ error: 'sandboxId required' }), { status: 400 });
		}

		const sandbox = await Sandbox.connect(sandboxId);
		await sandbox.kill();

		return new Response(JSON.stringify({ killed: true }), { status: 200 });
	} catch (error) {
		// Already-dead/expired id: nothing to kill, don't 500.
		return new Response(
			JSON.stringify({ killed: false, error: error instanceof Error ? error.message : 'Unknown error' }),
			{ status: 200 }
		);
	}
}















































































