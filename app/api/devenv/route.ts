// @/app/api/devenv/route.ts
//
// Lifecycle of a repo's dev environment (see services/dev-environment).
//   POST   { repoName } -> create/resume, start processes, pull main -> preview URL
//   PATCH  { repoName, idle? } -> heartbeat: keep the sandbox running while someone is working; idle: true says the editor has gone idle
//   DELETE { repoName } -> stop now (filesystem is snapshotted, $0 while stopped)

import { authorizeRepo, errorResponse } from "@/app/api/devenv/authorize";
import {
	heartbeat,
	openDevEnvironment,
	stopDevEnvironment,
} from "@/services/dev-environment";






// First open clones, installs and compiles (~1-2 min); later opens take seconds.
export const maxDuration = 300;






export async function POST(request: Request) {


	// editor: the id of the editor that is opening the site (see PATCH).
	const { repoName, editor } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	try {
		const info = await openDevEnvironment(authorized.repoName, editor);
		return Response.json(info);
	} catch (error) {
		return errorResponse(error);
	}


}






export async function PATCH(request: Request) {


	// idle: the editor has had no activity for its idle limit. It says so in
	// place of a heartbeat, until the sandbox has stopped
	// (services/renderer/preview-idle.ts).
	// editor: that editor's own id, so its own heartbeats are not taken for
	// another editor's when it goes idle (services/dev-environment/rest.ts).
	const { repoName, idle, editor } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	try {
		const { running } = await heartbeat(authorized.repoName, { idle: idle === true, editor });
		return Response.json({ ok: true, running });
	} catch (error) {
		return errorResponse(error);
	}


}






export async function DELETE(request: Request) {


	const { repoName } = await request.json().catch(() => ({}));


	const authorized = await authorizeRepo(repoName);
	if ("error" in authorized) {
		return authorized.error;
	}


	try {
		await stopDevEnvironment(authorized.repoName);
		return Response.json({ stopped: true });
	} catch (error) {
		return errorResponse(error);
	}


}
