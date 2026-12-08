// @/legacy/vercel-sandbox/harness-interface/index.ts
//
// RETIRED 2026-11-26, when the last use of Vercel Sandbox was dropped. Kept
// for reference only: nothing imports it, the `@vercel/sandbox` package is no
// longer installed, and legacy/ is left out of the type check, so this file
// is not guaranteed to compile. See legacy/README.md.
//
// @/services/harness-interface/index.ts

import { Sandbox } from "@vercel/sandbox";
import { Octokit } from "@octokit/rest";





const OPENCODE_PORT = Number(process.env.OPENCODE_PORT);
const OPENCODE_BIN = String(process.env.OPENCODE_BIN);

const GITHUB_PAT = process.env.GITHUB_PAT;
const GITHUB_ORGANIZATION = String(process.env.GITHUB_ORGANIZATION);

const AI_GATEWAY_API_KEY = process.env.AI_GATEWAY_API_KEY;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;


// Explicit Vercel Sandbox credentials. When all three are set they are used
// instead of VERCEL_OIDC_TOKEN, which expires (~12h) when pulled locally.
// Left empty, the SDK falls back to its default OIDC lookup.
const SANDBOX_CREDENTIALS =
	process.env.SANDBOX_VERCEL_TOKEN &&
	process.env.SANDBOX_VERCEL_TEAM_ID &&
	process.env.SANDBOX_VERCEL_PROJECT_ID
		? {
				token: process.env.SANDBOX_VERCEL_TOKEN,
				teamId: process.env.SANDBOX_VERCEL_TEAM_ID,
				projectId: process.env.SANDBOX_VERCEL_PROJECT_ID,
			}
		: {};


const opencodeConfig = JSON.stringify({
	$schema: "https://opencode.ai/config.json", 
	enabled_providers: [
		//'vercel', 
		'anthropic',
	],
	provider: {
		/*
		vercel: {
			options: { apiKey: AI_GATEWAY_API_KEY },
			models: { 'anthropic/claude-sonnet-4.6': {} }
		},
		*/
		anthropic: {
			options: { apiKey: ANTHROPIC_API_KEY },
			models: { "claude-sonnet-4-5": {} }
		}
	},
	model: "anthropic/claude-sonnet-4-5",
}, null, 2);





export async function runHarness(
	{
		prompt, 
		base, 
		repoName, 
		repo
	}: {
		prompt: string; 
		base: string; 
		repoName: string; 
		repo: string; 
	}
) {


	const branch = `opencode/run-${Date.now()}`;


	const sandbox = await createOpenCodeSnapshot()


	await configureGit({ sandbox });


	await initRepo({ sandbox, branch, repo });


	await configureOpenCode({ sandbox });


	const {
		password, 
		publicUrl, 
		auth
	} = await startOpenCodeServer({ sandbox });


	await handleSandboxEgress({ sandbox });








	//const server = await sandbox.runCommand({
	//	cmd: OPENCODE_BIN,
	//	args: ['serve', '--hostname', '0.0.0.0', '--port', String(OPENCODE_PORT)],
	//	env: { OPENCODE_SERVER_PASSWORD: password },
	//	detached: true,
	//});




	const headers = {
		Authorization: `Basic ${auth}`, 
		'Content-Type': 'application/json', 
	};


	const session = await fetch(
		`${publicUrl}/session`, 
		{
			method: "POST",
			headers, 
			body: JSON.stringify({
				title: "My Session",
			}),
		},
	).then(r => r.json());


	const response = await fetch(
		`${publicUrl}/session/${session.id}/message`, 
		{
			method: "POST", 
			headers, 
			body: JSON.stringify({
				model: {
					//providerID: "vercel", 
					providerID: "anthropic",
					modelID: "claude-sonnet-4-5",
				},
				parts: [{ 
					type: "text", 
					text: prompt, 
				}],
			}),
		},
	).then(r => r.json());


	const text = await response.parts
		?.filter((p:any) => p.type === "text")
		.map((p:any) => p.content || p.text)
		.join("")


	await commitAndPush({ sandbox, branch });


	const cost = response.info.cost.toFixed(6);
	const tokens = response.info.tokens.total;
	const tokenBreakdown = response.info.tokens;


	return { 
		branch, 
		text, 
		cost, 
		tokens, 
		tokenBreakdown,
	}


};


async function createOpenCodeSnapshot() {


	// Create Sandbox
	const sandbox = await Sandbox.create({
		runtime: "node24",
		timeout: 2 * 60 * 1000, // 2 minutes
		ports: [OPENCODE_PORT], 
		resources: { 
			//vcpus: 1, // use just to get sandbox running
			vcpus: 4, //  use 4 with OpenCode
		}, 
		persistent: false,
		// networkPolicy: "deny-all",
		//snapshotExpiration: 7 * 24 * 60 * 60 * 1000, // 7 days
		//snapshotExpiration: 5 * 60 * 1000, // 4 minutes
		...SANDBOX_CREDENTIALS,
	});
	console.log("---------- Sandbox ID: ", sandbox.name);


	// The installer places the binary at "~/.opencode/bin/opencode"
	// when using "runCommand" (rather than interactive shell) the 
	// installer's "PATH" update doesn't apply, so you need the full
	// path (we defined "OPENCODE_BIN" in the setup)
	const install = await sandbox.runCommand({
		cmd: 'bash', 
		args: [
			'-c', 
			'curl -fsSL https://opencode.ai/install | bash', 
		],
		stdout: process.stdout, 
		stderr: process.stderr, 
	});


	if (install.exitCode !== 0) throw new Error("Install failed");


	const version = await sandbox.runCommand(
		OPENCODE_BIN, 
		['--version'],
	);
	console.log("---------- OpenCode version: ", await version.stdout());


	return sandbox;

}


async function configureGit({ sandbox }:any) {

	await sandbox.runCommand(
		'git', 
		['config', '--global', 'user.name', 'opencode-bot']
	);
	await sandbox.runCommand(
		'git', 
		['config', '--global', 'user.email', 'opencode-bot@users.noreply.github.com']
	);


	await sandbox.runCommand(
		'git', 
		['config', '--global', 'credential.helper', 'store']
	);
	await sandbox.writeFiles([{
		path: '/home/vercel-sandbox/.git-credentials',
		content: Buffer.from(`https://x-access-token:${GITHUB_PAT}@github.com\n`),
	}]);


}


async function initRepo({ sandbox, branch, repo }:any) {


	// Clone repo into sandbox
	const clone = await sandbox.runCommand(
		'git', 
		[
			'clone', 
			repo, 
			'.',
		],
	);


	if (clone.exitCode !== 0) {
		throw new Error(`Clone failed: ${await clone.stderr()}`);
	};


	const checkout = await sandbox.runCommand('bash', ['-c',
		`cd /vercel/sandbox && git checkout -b ${branch}`
	]);
	
	if (checkout.exitCode !== 0) throw new Error(`Branch create failed: ${await checkout.stderr()}`);






	// Check Sandbox status 
	const ls = await sandbox.runCommand(
		'ls', 
		[
			'-la', 
			'/vercel/sandbox'
		]
	);

	console.log("---------- ls command: ", await ls.stdout());


	const git = await sandbox.runCommand(
		'bash', 
		[
			'-c', 
			'cd /vercel/sandbox && git status --short && git rev-parse --show-toplevel'
		]
	);

	console.log("---------- Git Status: ", await git.stdout()); // toplevel should print /vercel/sandbox


	return;

}


async function configureOpenCode({ sandbox }:any) {


	// Write the "opencode.json" config file directly into the sandbox
	// filesystem using "sandbox.writeFiles()".
	// Configure OpenCode to use the Vercel AI Gateway as model provider
	await sandbox.writeFiles([{
		path: "/home/vercel-sandbox/.config/opencode/opencode.json",
		content: Buffer.from(opencodeConfig), 
	}]);


	return;

}


async function startOpenCodeServer({ sandbox }: any) {


	function sleep(duration: number) {
		return new Promise(r => setTimeout(r, duration));
	};


	// Start the server
	// Start the OpenCode HTTP server in the background with a password
	// for basic auth
	const password = Math.random().toString(36).slice(2);
	console.log("---------- Password: ", password);


	await sandbox.runCommand({
		cmd: 'bash',
		args: [
			'-c', 
			`OPENCODE_SERVER_PASSWORD=${password} nohup ${OPENCODE_BIN} serve --hostname 0.0.0.0 --port ${OPENCODE_PORT} > /tmp/opencode.log 2>&1 &`
		],
	});

	
	// The server needs a few seconds for the initial db migration, so
	// await it
	await sleep(8000);


	const publicUrl = sandbox.domain(OPENCODE_PORT);
	console.log("---------- Public URL: ", publicUrl);
	const auth = Buffer.from(`opencode:${password}`).toString('base64');


	const res = await fetch(
		`${publicUrl}/global/health`, 
		{
			headers: {
				Authorization: `Basic ${auth}`,
			},
		},
	);
	const health = await res.json();
	console.log("---------- Health: ", health); // { healthy: true, version: "1.2.23" }


	return {
		password, 
		publicUrl, 
		auth, 
	};


}


async function handleSandboxEgress({ sandbox }: any) {


	// Lockdown egress -- restrics outbound traffic to only the domaians
	// the agent needs. Everything else is blocked at the network level.
	await sandbox.update({
		networkPolicy: {
			allow: [
				//'ai-gateway.vercel.sh', // AI Gateway
				'api.anthropic.com', // Anthropic
				//'api.openai.com', // OpenAI
				'github.com',
			],
		},
	});


	// Verify the policy works inside the box
	const blocked = await sandbox.runCommand(
		'curl', 
		[
			'--max-time', 
			'5', 
			'https://example.com',
		],
	);

	// non-zero --- blocked
	console.log("---------- Blocked Exit Code: ", blocked.exitCode);

	
	const allowed = await sandbox.runCommand(
		'curl', 
		[
			'-sf', 
			'-o', 
			'/dev/null', 
			'--max-time', 
			'5', 
			'https://api.anthropic.com',
			//'https://ai-gateway.vercel.sh',
		],
	);

	// 0 --- allowed
	console.log("---------- Allowed Exit Code: ", allowed.exitCode);


	return;


}


async function commitAndPush({ sandbox, branch }: any) {
	const result = await sandbox.runCommand(
		'bash', 
		[
			'-c', 
			`
				cd /vercel/sandbox &&
				if ! git diff --quiet || ! git diff --cached --quiet || [ -n "$(git ls-files --others --exclude-standard)" ]; then
				git add -A &&
				git commit -m "OpenCode changes" &&
				git push -u origin ${branch} &&
				echo "PUSHED"
				else
				echo "NO_CHANGES"
				fi
			`
		]
	);
	const out = (await result.stdout()).trim();
	console.log("---------- commitAndPush:", out);
	if (result.exitCode !== 0) throw new Error(`Push failed: ${await result.stderr()}`);
	return out;
}













export async function mergeAndCleanup(
	{
		base,
		repoName,
		head
	}:{
		base: string;
		repoName: string;
		head: string;
	}
) {


	const octokit = new Octokit({ auth: process.env.GITHUB_PAT });


	try {

		const merge = await octokit.rest.repos.merge({
			owner: GITHUB_ORGANIZATION,
			repo: repoName,
			base: base,
			head: head,
			commit_message: `Merge ${head} into ${base} (OpenCode run)`,
		});

	} catch (err: any) {

		throw err;

	}


	await octokit.rest.git.deleteRef({
		owner: GITHUB_ORGANIZATION,
		repo: repoName,
		ref: `heads/${head}`,
	});


	console.log(`Deleted ${head}; only ${base} remains`);


	return { 
		merged: true, 
		head: head 
	};


}








