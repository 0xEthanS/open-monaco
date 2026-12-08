// services/ci-cd/lib/vercel-project.ts
//
// The Vercel half of the pipeline: a project wired to a GitHub repo, and a
// production deployment of its main branch.
//
// This calls Vercel's REST API directly instead of going through @vercel/sdk.
// The SDK validates every response against a schema baked into the version we
// have installed, and throws ResponseValidationError when Vercel returns a
// value that schema doesn't know yet. That is what broke "Link & deploy": new
// projects come back with nodeVersion "26.x", the SDK (1.19.40) only allows up
// to "24.x", so createProject threw AFTER Vercel had created the project. The
// deployment was never started and ownership was never recorded, and every
// retry then failed because the project already existed. Reading only the
// fields we need can't break that way.




const VERCEL_API = "https://api.vercel.com";




type VercelProject = {
	id: string;
	name: string;
	// Present once the project has a production deployment.
	targets?: { production?: { url?: string; alias?: string[] } | null } | null;
};




// One request to Vercel's REST API, scoped to the team. Returns the status and
// the parsed body; callers decide what a non-2xx means.
async function vercelFetch(
	path: string,
	init: { method?: string; body?: unknown } = {}
): Promise<{ status: number; ok: boolean; body: any }> {
	const url = new URL(path, VERCEL_API);
	url.searchParams.set("teamId", process.env.VERCEL_TEAM_ID!);

	const response = await fetch(url, {
		method: init.method ?? "GET",
		headers: {
			Authorization: `Bearer ${process.env.VERCEL_TOKEN!}`,
			"Content-Type": "application/json",
		},
		body: init.body === undefined ? undefined : JSON.stringify(init.body),
	});

	const body = await response.json().catch(() => null);

	return { status: response.status, ok: response.ok, body };
}


function vercelError(action: string, result: { status: number; body: any }) {
	const message = result.body?.error?.message ?? `status ${result.status}`;
	return new Error(`Vercel could not ${action}: ${message}`);
}




// ============================================
// 1. Get the project, or create it
// ============================================
// Looking it up first makes this safe to run again: a project that already
// exists (created by hand, or by an earlier attempt that failed part-way) is
// reused instead of failing with "already exists".
async function getOrCreateProject(
	projectName: string,
	githubRepo: string
): Promise<{ project: VercelProject; created: boolean }> {
	const existing = await vercelFetch(`/v9/projects/${encodeURIComponent(projectName)}`);

	if (existing.ok) {
		// console.log("---------- Vercel Project Reused: ", projectName);
		return { project: existing.body as VercelProject, created: false };
	}
	if (existing.status !== 404) {
		throw vercelError(`look up the project ${projectName}`, existing);
	}


	const created = await vercelFetch("/v11/projects", {
		method: "POST",
		body: {
			name: projectName,
			framework: "nextjs",
			gitRepository: {
				repo: githubRepo,
				type: "github",
			},
		},
	});

	if (!created.ok) {
		throw vercelError(`create the project ${projectName}`, created);
	}

	return { project: created.body as VercelProject, created: true };
}




// ============================================
// 2. Deploy main to production
// ============================================
async function deployMain(projectName: string, githubRepo: string): Promise<string> {
	const [org, repo] = githubRepo.split("/");

	const deployment = await vercelFetch("/v13/deployments", {
		method: "POST",
		body: {
			name: projectName,
			target: "production",
			gitSource: {
				type: "github",
				repo,
				ref: "main",
				org,
			},
		},
	});

	if (!deployment.ok) {
		throw vercelError(`deploy ${githubRepo}`, deployment);
	}

	return `https://${deployment.body.url}`;
}




export async function createVercelProject(
	projectName: string,
	githubRepo: string
): Promise<{ projectId: string; url: string; deployed: boolean }> {
	const { project, created } = await getOrCreateProject(projectName, githubRepo);


	// A project that already has a production deployment is left as it is:
	// linking a site that is already live should not trigger another build.
	const production = project.targets?.production;
	if (!created && production) {
		const host = production.alias?.[0] ?? production.url;
		return {
			projectId: project.id,
			url: `https://${host ?? `${projectName}.vercel.app`}`,
			deployed: false,
		};
	}


	const url = await deployMain(projectName, githubRepo);

	return {
		projectId: project.id,
		url,
		deployed: true,
	};
}
