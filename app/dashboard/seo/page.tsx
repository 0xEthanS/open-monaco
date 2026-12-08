// @/app/dashboard/seo/page.tsx

import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { userOwnsRepo } from "@/lib/db/queries";
import { RobotsTxtDialog } from "@/components/seo/robots-txt-dialog";
import { SitemapDialog } from "@/components/seo/sitemap-dialog";
import { SeoTable } from "@/components/seo/seo-table";






// Listing and saving wake the site's environment and read or write in it,
// which can take a while on a cold start.
export const maxDuration = 120;






export default async function Page({
	searchParams,
}:{
	searchParams: Promise<{ [key: string]: string }>;
}) {


	const repoName = (await searchParams).site;

	const session = await auth();

	if (!session?.user || !repoName) {
		notFound();
	}

	if (
		!isAdmin(session) &&
		!(await userOwnsRepo({ userId: session.user.id, repoName }))
	) {
		notFound();
	}




	return (
		<div className="pt-6">

			<div className="mb-6">

				<Link
					href={`/dashboard/pages?site=${encodeURIComponent(repoName)}`}
					className="text-sm text-muted-foreground transition-colors hover:text-foreground"
				>
					← {repoName}
				</Link>

				<div className="mt-2 flex items-start justify-between gap-4">

					<div className="min-w-0 flex-1">
						<h1 className="text-2xl font-medium">
							SEO
						</h1>

						<p className="text-muted-foreground">
							The title and description search engines show for each page of your site, and your site’s robots.txt and sitemap. A change stays unpublished until you publish your changes.
						</p>
					</div>

					{/* Site-wide: the rules for search engines' crawlers. */}
					<div className="flex gap-2">
						<RobotsTxtDialog repoName={repoName} source="dashboard" />
						{/* Read-only: the pages in the site's sitemap. */}
						<SitemapDialog repoName={repoName} source="dashboard" />
					</div>

				</div>

			</div>

			<SeoTable repoName={repoName} />

		</div>
	);
}
