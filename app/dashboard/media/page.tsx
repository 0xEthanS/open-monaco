// @/app/dashboard/media/page.tsx

import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { userOwnsRepo } from "@/lib/db/queries";
import { MediaLibrary } from "@/components/media/media-library";






// Listing wakes the site's environment and reads in it, which can take a
// while on a cold start.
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

				<h1 className="mt-2 text-2xl font-medium">
					Photos
				</h1>

				<p className="text-muted-foreground">
					The photos and images your site has. Click one to see its details and copy its address.
				</p>

			</div>

			<MediaLibrary repoName={repoName} />

		</div>
	);
}
