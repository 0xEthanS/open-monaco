// @/app/dashboard/admin/actions.ts
"use server";

import { z } from "zod";
import { ACCOUNT_TYPES, type AccountType } from "@/lib/credits";
import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { adopt } from "@/services/ci-cd/pipeline";
import {
	createRepo,
	createUser,
	getRepoByName,
	unlinkRepo,
	chargeHarnessRun,
	getUser,
	saveDoctorScan,
} from "@/lib/db/queries";
import { fixDoctorFinding, rebuildDevEnvironment, runDoctorScan } from "@/services/dev-environment";

// Single authorization gate for every admin action below. Server Actions are
// POST endpoints that execute regardless of what the UI renders, so each one
// must verify the caller server-side — the admin page's redirect does not
// protect them. Returns the session only for an admin, otherwise null.
//
// NOT exported on purpose: a "use server" file turns every export into a
// callable endpoint, and this is an internal helper, not an action.
async function getAdminSession() {
	const session = await auth();
	return isAdmin(session) ? session : null;
}

export type LinkRepoState = {
	status: "idle" | "success" | "error";
	message?: string;
};

// Admin-only: take an existing GitHub org repo, deploy it to Vercel, and record
// which user owns it. This is a server action (an independent POST endpoint), so
// it re-checks admin authorization itself — the page guard alone isn't enough.
export async function linkRepoToUser(
	_prev: LinkRepoState,
	formData: FormData
): Promise<LinkRepoState> {
	const session = await getAdminSession();
	if (!session) {
		return { status: "error", message: "You're not authorized to do that." };
	}

	const repoName = String(formData.get("repoName") ?? "").trim();
	const userId = String(formData.get("userId") ?? "").trim();

	if (!repoName || !userId) {
		return {
			status: "error",
			message: "Pick both a repository and a user.",
		};
	}

	// Guard against double-linking before we touch Vercel, so a repo that's
	// already owned doesn't spin up a second Vercel project.
	const existing = await getRepoByName(repoName);
	if (existing) {
		return {
			status: "error",
			message: `${repoName} is already linked to a user.`,
		};
	}

	let deployed = true;

	try {
		// Launch into Vercel first (this also verifies the repo really exists in
		// the org), then record ownership — mirrors the "real sites only" ordering
		// of the create-new-site flow.
		const adopted = await adopt(repoName);
		deployed = adopted.deployed;
		await createRepo({ name: repoName, userId });
	} catch (error) {
		return {
			status: "error",
			message:
				error instanceof Error
					? error.message
					: "Something went wrong linking the repository.",
		};
	}

	revalidatePath("/dashboard/admin");
	revalidatePath("/dashboard");

	return {
		status: "success",
		message: deployed
			? `Linked ${repoName} and deployed it.`
			: `Linked ${repoName}. It was already live on Vercel, so nothing was redeployed.`,
	};
}

const newUserSchema = z.object({
	email: z.string().email(),
	password: z.string().min(6),
	// "regular" or "preview" (lib/credits.ts). Admin is not an account
	// type: it comes from ADMIN_EMAIL, so it cannot be chosen here.
	accountType: z.enum(ACCOUNT_TYPES),
});

export type CreateUserState = {
	status: "idle" | "success" | "error" | "user_exists" | "invalid_data";
	message?: string;
};

// Admin-only: create an account for someone during manual onboarding. Unlike the
// public `register` action, this does NOT sign the new user in — the admin keeps
// their own session — and it doesn't consult whatever gate closes public sign-up,
// since onboarding through the dashboard is the intended path while that's off.
export async function createUserAsAdmin(
	_prev: CreateUserState,
	formData: FormData
): Promise<CreateUserState> {
	const session = await getAdminSession();
	if (!session) {
		return { status: "error", message: "You're not authorized to do that." };
	}

	let email: string;
	let password: string;
	let accountType: AccountType;
	try {
		const parsed = newUserSchema.parse({
			email: formData.get("email"),
			password: formData.get("password"),
			// A form sent without the field (an older page still open)
			// makes a regular account, as before.
			accountType: formData.get("accountType") ?? "regular",
		});
		email = parsed.email;
		password = parsed.password;
		accountType = parsed.accountType;
	} catch (error) {
		if (error instanceof z.ZodError) {
			return {
				status: "invalid_data",
				message:
					"Enter a valid email, a password of at least 6 characters, and an account type.",
			};
		}
		return { status: "error", message: "Couldn't read the form." };
	}

	try {
		const [existing] = await getUser(email);
		if (existing) {
			return {
				status: "user_exists",
				message: `${email} already has an account.`,
			};
		}

		await createUser(email, password, accountType);
	} catch (_error) {
		return { status: "error", message: "Failed to create the account." };
	}

	revalidatePath("/dashboard/admin");

	return { status: "success", message: `Created a ${accountType} account for ${email}.` };
}




export type DoctorScanState = {
	status: "idle" | "success" | "error";
	message?: string;
};

// Admin-only: run React Doctor over a linked site's working copy and save
// the findings. It only reads the site's code. It does wake the site's
// sandbox if it is stopped (the sandbox stops again on its own).
export async function scanSiteWithDoctor(
	_prev: DoctorScanState,
	formData: FormData
): Promise<DoctorScanState> {
	const session = await getAdminSession();
	if (!session) {
		return { status: "error", message: "You're not authorized to do that." };
	}

	const repoName = String(formData.get("repoName") ?? "").trim();
	if (!repoName) {
		return { status: "error", message: "Pick a website to scan." };
	}

	// Only sites linked in the app: the name becomes a sandbox name.
	const linked = await getRepoByName(repoName);
	if (!linked) {
		return { status: "error", message: `"${repoName}" isn't a linked website.` };
	}

	try {
		const scan = await runDoctorScan(repoName);
		await saveDoctorScan({ repoName, scan });

		revalidatePath("/dashboard/admin");

		const total = scan.findings.length;
		return {
			status: "success",
			message: scan.complete
				? `Scanned ${repoName}: ${total} finding${total === 1 ? "" : "s"} in ${scan.analyzedFileCount} files.`
				: `Scanned ${repoName}, but the scan was incomplete: ${scan.skipped ?? "part of it was skipped"}`,
		};
	} catch (error) {
		console.log("---------- Doctor Scan Error: ", error);
		return {
			status: "error",
			message: error instanceof Error ? error.message : "The scan failed.",
		};
	}
}




// Admin-only: ask the agent to fix one React Doctor finding on a site. The
// fix is kept only if it passes every check in fixDoctorFinding; otherwise it
// is undone. A kept fix stays in the site's working copy as an unpublished
// change. The agent's real cost is recorded against the admin's usage, never
// the site owner's credits.
export async function fixDoctorFindingAction(
	_prev: DoctorScanState,
	formData: FormData
): Promise<DoctorScanState> {
	const session = await getAdminSession();
	if (!session?.user?.id) {
		return { status: "error", message: "You're not authorized to do that." };
	}

	const repoName = String(formData.get("repoName") ?? "").trim();
	const fingerprint = String(formData.get("fingerprint") ?? "").trim();
	if (!repoName || !fingerprint) {
		return { status: "error", message: "Pick a finding to fix." };
	}

	const linked = await getRepoByName(repoName);
	if (!linked) {
		return { status: "error", message: `"${repoName}" isn't a linked website.` };
	}

	try {
		const result = await fixDoctorFinding({ repoName, fingerprint });

		if (result.cost) {
			await chargeHarnessRun({
				userId: session.user.id,
				credits: 0,
				usageCostUsd: result.cost,
			}).catch((error) => console.log("---------- Doctor Fix Cost Error: ", error));
		}

		if (result.status === "busy") {
			return { status: "error", message: result.reasons.join(" ") };
		}

		if (result.status === "rejected") {
			return {
				status: "error",
				message: `"${result.finding.title}" on ${repoName} was not fixed, and nothing was changed. ${result.reasons.join(" ")}`,
			};
		}

		if (result.scanAfter) {
			await saveDoctorScan({ repoName, scan: result.scanAfter });
		}

		revalidatePath("/dashboard/admin");

		return {
			status: "success",
			message: `Fixed "${result.finding.title}" on ${repoName}. The change (${result.changedFiles.join(", ")}) is unpublished: review and publish it from the site's chat page.`,
		};
	} catch (error) {
		console.log("---------- Doctor Fix Error: ", error);
		return {
			status: "error",
			message: error instanceof Error ? error.message : "The fix failed.",
		};
	}
}




export type RebuildEnvironmentState = {
	status: "idle" | "success" | "error";
	message?: string;
};

// Admin-only: delete a site's dev environment so the next open builds a new
// one from the published site. For a sandbox that is itself broken. Anything
// unpublished on the site is lost, which is why the form asks twice.
export async function rebuildEnvironmentAction(
	_prev: RebuildEnvironmentState,
	formData: FormData
): Promise<RebuildEnvironmentState> {
	const session = await getAdminSession();
	if (!session) {
		return { status: "error", message: "You're not authorized to do that." };
	}

	const repoName = String(formData.get("repoName") ?? "").trim();
	if (!repoName) {
		return { status: "error", message: "Pick a website." };
	}

	const linked = await getRepoByName(repoName);
	if (!linked) {
		return { status: "error", message: `"${repoName}" isn't a linked website.` };
	}

	try {
		const result = await rebuildDevEnvironment(repoName);

		revalidatePath("/dashboard/admin");

		return {
			status: "success",
			message: result.existed
				? `${repoName}'s environment was deleted. A new one is built from the published site the next time the site is opened.`
				: `${repoName} has no environment yet; one is built the first time the site is opened.`,
		};
	} catch (error) {
		console.log("---------- Rebuild Environment Error: ", error);
		return {
			status: "error",
			message: error instanceof Error ? error.message : "The rebuild failed.",
		};
	}
}




export type UnlinkSiteState = {
	status: "idle" | "success" | "error";
	message?: string;
};

// Admin-only: take a site away from its owner. Deletes the site's dev
// environment, every chat about it, and the row that says who owns it. The
// GitHub repository and the Vercel project are not touched: this only undoes
// what "Link a repo" recorded here. Nothing can be brought back, which is why
// the form asks twice.
export async function unlinkSiteAction(
	_prev: UnlinkSiteState,
	formData: FormData
): Promise<UnlinkSiteState> {
	const session = await getAdminSession();
	if (!session) {
		return { status: "error", message: "You're not authorized to do that." };
	}

	const repoName = String(formData.get("repoName") ?? "").trim();
	if (!repoName) {
		return { status: "error", message: "Pick a website." };
	}

	const linked = await getRepoByName(repoName);
	if (!linked) {
		return { status: "error", message: `"${repoName}" isn't a linked website.` };
	}

	// The environment first. If it cannot be reached (its repository may
	// already be gone), the site is unlinked all the same and the message
	// says the environment was left.
	let environment = "Its environment was deleted.";
	try {
		const result = await rebuildDevEnvironment(repoName);
		if (!result.existed) {
			environment = "It had no environment.";
		}
	} catch (error) {
		console.log("---------- Unlink Site, Environment Error: ", error);
		environment = "Its environment could not be deleted and may still exist.";
	}

	try {
		const result = await unlinkRepo({ name: repoName });

		revalidatePath("/dashboard/admin");
		revalidatePath("/dashboard");

		return {
			status: "success",
			message: `${repoName} was unlinked and ${result.deletedChats} chat${result.deletedChats === 1 ? "" : "s"} deleted. ${environment}`,
		};
	} catch (error) {
		console.log("---------- Unlink Site Error: ", error);
		return {
			status: "error",
			message: error instanceof Error ? error.message : "The site could not be unlinked.",
		};
	}
}
