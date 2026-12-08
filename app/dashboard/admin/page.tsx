// @/app/dashboard/admin/page.tsx

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { cn } from "@/lib/utils";
import { OriginalForm } from "@/components/admin/original-form-card";
import {
	Card,
	CardContent,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import {
	createRepo,
	getAdminSiteOverview,
	getAgentRuns,
	getAllUsersWithStats,
	getLatestDoctorScans,
	getPreviewErrors,
	getSandboxEvents,
	getUserCount,
} from "@/lib/db/queries";
import { deploy, repos } from "@/services/ci-cd/pipeline";
import { FILES } from "@/services/ci-cd/files";
import {
	UsersTable,
	type AdminUserRow,
} from "@/components/admin/users-table";
import {
	SitesTable,
	type AdminSiteRow,
} from "@/components/admin/sites-table";
import {
	PreviewErrorsTable,
	type AdminPreviewErrorRow,
} from "@/components/admin/preview-errors-table";
import {
	SandboxEventsTable,
	type AdminSandboxEventRow,
} from "@/components/admin/sandbox-events-table";
import {
	DoctorFindingsTable,
	type AdminDoctorFindingRow,
} from "@/components/admin/doctor-findings-table";
import { DoctorScanForm } from "@/components/admin/doctor-scan-form";
import {
	AgentRunsTable,
	type AdminAgentRunRow,
} from "@/components/admin/agent-runs-table";
import { RebuildEnvironmentForm } from "@/components/admin/rebuild-environment-form";
import { UnlinkSiteForm } from "@/components/admin/unlink-site-form";
import type { DoctorFinding } from "@/services/dev-environment/types";
import { LinkRepoForm } from "@/components/admin/link-repo-form";
import { CreateUserForm } from "@/components/admin/create-user-form";
import { toast } from "sonner";
import { deployAction, publishAction } from "@/services/ci-cd/actions";
import { NewButton } from "./new-button";
import { readRunStep } from "@/services/dev-environment/run-steps";




// The Code health section's server actions run long: a React Doctor scan
// can take a minute when it has to wake the site's sandbox first, and a fix
// is a full agent run plus its checks.
export const maxDuration = 300;


const fileName = "skate-o-rama";


const actionButtonClass = cn(
	"inline-flex items-center gap-1.5 rounded-md",
	"text-xs font-medium",
	"transition-[transform,background-color,color,opacity] duration-150",
	"active:scale-[0.97]",
	"disabled:pointer-events-none disabled:opacity-40",
	"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
	"text-muted-foreground hover:bg-muted hover:text-foreground",
);






export default async function Page() {
	const session = await auth();
	if (!session?.user) {
		redirect("/login");
	}
	if (!isAdmin(session)) {
		redirect("/");
	}

	// Preview errors come from a newer table. If it can't be read (for
	// example the migration hasn't been applied yet), the rest of the page
	// still loads and the section shows as empty.
	const [users, sites, totalUsers, previewErrors, doctorScans, agentRuns, sandboxEvents] = await Promise.all([
		getAllUsersWithStats(),
		getAdminSiteOverview(),
		getUserCount(),
		getPreviewErrors().catch(() => []),
		getLatestDoctorScans().catch(() => []),
		getAgentRuns().catch(() => []),
		// Newer still (migration 0017): empty until the deploy that adds it.
		getSandboxEvents().catch(() => []),
	]);

	// Normalize to the client row shapes. Dates become ISO strings so nothing
	// relies on Date objects surviving the server→client serialization, and the
	// per-user admin flag is computed here (server-side) via the same isAdmin
	// helper the route guard uses.
	const userRows: AdminUserRow[] = users.map((u) => ({
		id: u.id,
		email: u.email,
		// Admin (from ADMIN_EMAIL) wins over the stored account type.
		role: isAdmin({ user: { email: u.email } }) ? "admin" : u.accountType,
		siteCount: u.siteCount,
		chatCount: u.chatCount,
		messageCount: u.messageCount,
		creditBalance: u.creditBalance,
		usageCostUsd: u.usageCostUsd,
		lastActivity: u.lastActivity
			? new Date(u.lastActivity).toISOString()
			: null,
	}));

	const siteRows: AdminSiteRow[] = sites.map((s) => ({
		name: s.name,
		ownerEmail: (s.ownerEmail as string | null) ?? null,
		chatCount: s.chatCount ?? 0,
		messageCount: s.messageCount ?? 0,
		lastActivity: s.lastActivity
			? new Date(s.lastActivity).toISOString()
			: null,
		createdAt: new Date(s.createdAt).toISOString(),
	}));

	const sandboxEventRows: AdminSandboxEventRow[] = sandboxEvents.map((e) => ({
		id: e.id,
		repoName: e.repoName,
		kind: e.kind,
		source: e.source,
		message: e.message,
		count: e.count,
		firstSeenAt: new Date(e.firstSeenAt).toISOString(),
		lastSeenAt: new Date(e.lastSeenAt).toISOString(),
	}));

	const previewErrorRows: AdminPreviewErrorRow[] = previewErrors.map((e) => ({
		id: e.id,
		repoName: e.repoName,
		kind: e.kind,
		path: e.path,
		message: e.message,
		count: e.count,
		lastUserEmail: e.lastUserEmail ?? null,
		firstSeenAt: new Date(e.firstSeenAt).toISOString(),
		lastSeenAt: new Date(e.lastSeenAt).toISOString(),
	}));

	// One row per finding in each site's latest React Doctor scan. A scan
	// with no findings still gets a row, so the site shows as scanned.
	const doctorRows: AdminDoctorFindingRow[] = doctorScans.flatMap((scan) => {
		const scannedAt = new Date(scan.createdAt).toISOString();
		const findings = (scan.findings ?? []) as DoctorFinding[];
		const rows: AdminDoctorFindingRow[] = findings.map((f, index) => ({
			id: `${scan.id}:${index}`,
			repoName: scan.repoName,
			scannedAt,
			fingerprint: f.fingerprint || null,
			title: f.title || f.rule,
			message: f.message,
			help: f.help,
			rule: f.rule,
			category: f.category,
			severity: f.severity,
			filePath: f.filePath,
			line: f.line,
			note: null,
		}));
		if (rows.length === 0 || !scan.complete) {
			rows.push({
				id: `${scan.id}:note`,
				repoName: scan.repoName,
				scannedAt,
				fingerprint: null,
				title: null,
				message: null,
				help: null,
				rule: null,
				category: null,
				severity: null,
				filePath: null,
				line: null,
				note: scan.complete
					? "No findings"
					: `Scan incomplete: ${scan.skipped ?? "part of it was skipped"}`,
			});
		}
		return rows;
	});

	const agentRunRows: AdminAgentRunRow[] = agentRuns.map((r) => ({
		id: r.id,
		repoName: r.repoName,
		chatId: r.chatId,
		outcome: r.outcome,
		detail: r.detail ?? null,
		costUsd: r.costUsd ?? null,
		slowestStep: readRunStep(r.slowestStep),
		userEmail: r.userEmail ?? null,
		startedAt: new Date(r.startedAt).toISOString(),
		endedAt: r.endedAt ? new Date(r.endedAt).toISOString() : null,
	}));

	const totalMessages = siteRows.reduce(
		(sum, s) => sum + s.messageCount,
		0
	);

	// All org repo names, offered to the Link form as datalist suggestions. Not
	// filtered — every repo shows up, including ones already linked (the action
	// rejects a duplicate on submit). Best-effort: if the GitHub call fails or
	// GITHUB_ORGANIZATION isn't set, the input still works as a plain text field.
	let repoOptions: string[] = [];
	try {
		const org = process.env.GITHUB_ORGANIZATION;
		if (org) {
			const orgRepos = await repos(org);
			repoOptions = orgRepos.repos.map((r) => r.name);
		}
	} catch {
		repoOptions = [];
	}

	const userOptions = userRows.map((u) => ({ id: u.id, email: u.email }));

	return (
		<div className="flex flex-col gap-8">




			{/* Overview — page title + at-a-glance stats read as one cluster, so
			    they're spaced tighter (gap-6) and share no divider between them. */}
			<div className="flex flex-col gap-6">
				<div>
					<h1 className="text-2xl font-medium">
						Admin Panel
					</h1>
					<p className="mt-1 text-sm text-muted-foreground">
						Manage users and the websites they own.
					</p>
				</div>

				<div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
					<SummaryCard label="Registered users" value={totalUsers} />
					<SummaryCard label="Total websites" value={siteRows.length} />
					<SummaryCard label="Total messages" value={totalMessages} />
				</div>
			</div>





			<NewButton/>




			{/* Each major section is set off by a single hairline with symmetric
			    space above (gap-8) and below (pt-8) — whitespace does the work, the
			    rule just makes the break legible. */}
			<section className="flex flex-col gap-5 border-t border-border/60 pt-8">
				<div>
					<h2 className="text-lg font-medium">
						Users
					</h2>
					<p className="text-sm text-muted-foreground">
						Everyone with an account and their activity so far.
					</p>
				</div>

				<div className="grid gap-4 md:grid-cols-2">
					<CreateUserForm />
				</div>

				<UsersTable data={userRows} />
			</section>




			<section className="flex flex-col gap-5 border-t border-border/60 pt-8">
				<div>
					<h2 className="text-lg font-medium">
						Websites
					</h2>
					<p className="text-sm text-muted-foreground">
						Every site grouped under the user who owns it.
					</p>
				</div>

				<div className="grid gap-4 md:grid-cols-2">
					{/* <OriginalForm/> */}
					<LinkRepoForm repos={repoOptions} users={userOptions} />
				</div>

				<SitesTable data={siteRows} />
			</section>




			<section className="flex flex-col gap-5 border-t border-border/60 pt-8">
				<div>
					<h2 className="text-lg font-medium">
						Preview errors
					</h2>
					<p className="text-sm text-muted-foreground">
						Errors that websites raised in the preview, most recent first.
					</p>
				</div>

				<PreviewErrorsTable data={previewErrorRows} />
			</section>




			{/* What went wrong in or around a site's sandbox, which the harness
			    noticed and carried on from (sandbox-events.ts). */}
			<section className="flex flex-col gap-5 border-t border-border/60 pt-8">
				<div>
					<h2 className="text-lg font-medium">
						Sandbox events
					</h2>
					<p className="text-sm text-muted-foreground">
						Problems in a site’s sandbox that the editor noticed and carried on from, most recent first.
					</p>
				</div>

				<SandboxEventsTable data={sandboxEventRows} />
			</section>




			<section className="flex flex-col gap-5 border-t border-border/60 pt-8">
				<div>
					<h2 className="text-lg font-medium">
						Agent runs
					</h2>
					<p className="text-sm text-muted-foreground">
						Every attempt to run the coding agent on a website, most recent first.
					</p>
				</div>

				<div className="grid gap-4 md:grid-cols-2">
					<RebuildEnvironmentForm sites={siteRows.map((s) => s.name)} />
					<UnlinkSiteForm sites={siteRows.map((s) => s.name)} />
				</div>

				<AgentRunsTable data={agentRunRows} />
			</section>




			<section className="flex flex-col gap-5 border-t border-border/60 pt-8">
				<div>
					<h2 className="text-lg font-medium">
						Code health
					</h2>
					<p className="text-sm text-muted-foreground">
						React Doctor findings from each website's latest scan.
					</p>
				</div>

				<div className="grid gap-4 md:grid-cols-2">
					<DoctorScanForm sites={siteRows.map((s) => s.name)} />
				</div>

				<DoctorFindingsTable data={doctorRows} />
			</section>




		</div>
	);
}

function SummaryCard({ label, value }: { label: string; value: number }) {
	return (
		<div className="rounded-md border border-secondary bg-card p-4 dark:border-card">
			<p className="text-xs text-muted-foreground">
				{label}
			</p>
			<p className="mt-1 text-2xl font-medium tabular-nums">{value}</p>
		</div>
	);
}