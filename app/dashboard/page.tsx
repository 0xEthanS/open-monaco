// @/app/dashboard/page.tsx

import Link from "next/link";
import { redirect } from "next/navigation";
import { cn } from "@/lib/utils";
import {
	Card,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { getAllReposWithOwners, getReposByUserId } from "@/lib/db/queries";

// Self-contained styles. Motion only touches transform/opacity (GPU-friendly),
// hover-lift is gated behind a real pointer, and everything degrades under
// prefers-reduced-motion. Press feedback lives here too so the cards feel alive.
const styles = `
	@keyframes sites-enter {
		from { opacity: 0; transform: translateY(10px) scale(0.98); }
		to   { opacity: 1; transform: translateY(0) scale(1); }
	}
	@keyframes sites-fade {
		from { opacity: 0; }
		to   { opacity: 1; }
	}

	.sites-animate {
		animation: sites-enter 450ms cubic-bezier(0.23, 1, 0.32, 1) both;
	}

	.sites-card {
		transition:
			transform 200ms cubic-bezier(0.23, 1, 0.32, 1),
			border-color 200ms ease,
			box-shadow 200ms ease;
		will-change: transform;
	}

	.sites-arrow {
		opacity: 0;
		transform: translateX(-4px);
		transition:
			opacity 180ms ease,
			transform 200ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	/* Only lift on devices that can actually hover; taps don't leave a stuck state. */
	@media (hover: hover) and (pointer: fine) {
		.sites-card-link:hover .sites-card { transform: translateY(-3px); }
		.sites-card-link:hover .sites-arrow { opacity: 1; transform: translateX(0); }
	}

	/* Press feedback. Declared after :hover so it wins while the card is held. */
	.sites-card-link:active .sites-card {
		transform: scale(0.98);
		transition-duration: 120ms;
	}

	@media (prefers-reduced-motion: reduce) {
		.sites-animate { animation: sites-fade 300ms ease both; }
		.sites-card, .sites-arrow { transition-property: opacity, border-color, box-shadow; }
		.sites-card-link:hover .sites-card,
		.sites-card-link:active .sites-card { transform: none; }
		.sites-arrow { opacity: 1; transform: none; }
	}
`;

const GlobeIcon = ({ className }: { className?: string }) => (
	<svg
		xmlns="http://www.w3.org/2000/svg"
		width="16"
		height="16"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="2"
		strokeLinecap="round"
		strokeLinejoin="round"
		className={className}
		aria-hidden="true"
	>
		<circle cx="12" cy="12" r="10" />
		<path d="M2 12h20" />
		<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
	</svg>
);

const ArrowIcon = () => (
	<svg
		xmlns="http://www.w3.org/2000/svg"
		width="16"
		height="16"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="2"
		strokeLinecap="round"
		strokeLinejoin="round"
		className="sites-arrow shrink-0 text-muted-foreground"
		aria-hidden="true"
	>
		<path d="M5 12h14" />
		<path d="m12 5 7 7-7 7" />
	</svg>
);

export default async function Page() {
	const session = await auth();

	if (!session?.user) {
		redirect("/login");
	}

	// An admin sees every site, each labelled with its owner, so they can open
	// a user's site to debug it. Everyone else sees only the sites they own.
	// Opening a site is already allowed for admins (see authorizeRepo).
	const repos: { name: string; createdAt: Date; ownerEmail?: string | null }[] = isAdmin(session)
		? await getAllReposWithOwners()
		: await getReposByUserId({ userId: session.user.id });


	const sites = repos.map((r) => ({
		name: r.name,
		createdAt: r.createdAt,
		ownerEmail: (r.ownerEmail ?? null) as string | null,
		chatCount: null as number | null,
		messageCount: null as number | null,
		lastActivity: null as Date | null,
	}));

	return (
		<div>
			<style href="sites-page-styles" precedence="default">
				{styles}
			</style>

			<div className="sites-animate mb-8">
				<div className="flex items-center gap-2.5">
					<h1 className="text-2xl font-medium">My Sites</h1>
					{sites.length > 0 && (
						<span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
							{sites.length}
						</span>
					)}
				</div>
				<p className="mt-1 text-sm text-muted-foreground">
					Select a website to manage its pages.
				</p>
			</div>

			{sites.length === 0 ? (
				<div
					className="sites-animate flex flex-col items-center justify-center rounded-xl border border-dashed py-16 text-center"
					style={{ animationDelay: "60ms" }}
				>
					<div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
						<GlobeIcon className="h-5 w-5" />
					</div>
					<p className="text-sm font-medium">No sites yet</p>
					<p className="mt-1 text-sm text-muted-foreground">
						Your websites will appear here once they&apos;re added.
					</p>
				</div>
			) : (
				<div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
					{sites.map((site, index) => (
						<Link
							href={`/dashboard/pages?site=${site.name}`}
							key={site.name}
							className="sites-card-link sites-animate block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
							style={{ animationDelay: `${Math.min(index * 40 + 60, 400)}ms` }}
						>
							<Card
								className={cn(
									"sites-card h-full cursor-pointer border bg-card",
									"hover:border-primary/50",
								)}
							>
								<CardHeader>
									<div className="flex items-center justify-between gap-3">
										<div className="flex min-w-0 items-center gap-2.5">
											<span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
												<GlobeIcon />
											</span>
											<CardTitle className="truncate text-base">
												{site.name}
											</CardTitle>
										</div>
										<ArrowIcon />
									</div>
									{site.ownerEmail && (
										<CardDescription className="pt-1">
											Owner: {site.ownerEmail}
										</CardDescription>
									)}
								</CardHeader>

								<CardFooter className="text-xs text-muted-foreground">
									Added {new Date(site.createdAt).toLocaleDateString()}
								</CardFooter>
							</Card>
						</Link>
					))}
				</div>
			)}
		</div>
	);
}