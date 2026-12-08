// @/app/dashboard/pages/page.tsx

import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth/auth";
import { isAdmin } from "@/lib/auth/admin";
import { userOwnsRepo } from "@/lib/db/queries";
import { ChatHistoryPanel } from "@/components/chat-selection/chat-history-panel";
import { GoogleTagDialog } from "@/components/tracking/google-tag-dialog";
import { SitePagesTree } from "@/components/data-visualization/file-tree";
import { Button } from "@/components/ui/button";
import { PlusIcon } from "@/components/icons";






// The Google dialog's actions wake the site's environment and write into
// it, which can take a while on a cold start.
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
		// pt-6: the dashboard shell has no top padding, so the title sat right
		// under the header's border. max-w-5xl: on a wide screen a chat row
		// otherwise runs the full width, title at one edge and menu at the other.
		// (Was max-w-4xl; widened when the pages panel went beside the chats,
		// so the chat column keeps about the width it had.)
		// mx-auto: the capped column sits in the middle of the page, not against
		// the left edge with empty space beside it.
		<div className="mx-auto w-full max-w-5xl pt-6">




			<div className="mb-8 flex flex-wrap items-start justify-between gap-4">

				<div>

					<h1 className="text-2xl font-medium">
						{repoName}
					</h1>

					<p className="mt-1 text-sm text-muted-foreground">
						Describe a change and watch it happen on your site.
					</p>

				</div>

				<div className="flex flex-wrap items-center gap-2">

					{/* Google tags and Search Console verification. Sites not set up for them say so in the dialog this opens. */}
					<GoogleTagDialog repoName={repoName} />

					{/* Every page's title and description. Sites not set up for it say so on the page this opens. */}
					<Button asChild variant="outline" data-testid="site-seo-button">
						<Link href={`/dashboard/seo?site=${encodeURIComponent(repoName)}`}>
							SEO
						</Link>
					</Button>

					{/* The site's blog posts: find one to edit, or write a new one
					    (it was "Add blog post", straight to the empty form).
					    Sites that have no blog set up say so on the page this opens. */}
					<Button asChild variant="outline" data-testid="blog-posts-button">
						<Link href={`/dashboard/blog?site=${encodeURIComponent(repoName)}`}>
							Blog posts
						</Link>
					</Button>

					{/* The site's photos: what it has, to look through and copy an
					    address from. Sites that keep no list of their photos say
					    so on the page this opens. */}
					<Button asChild variant="outline" data-testid="photos-button">
						<Link href={`/dashboard/media?site=${encodeURIComponent(repoName)}`}>
							Photos
						</Link>
					</Button>

					{/* The page's main action: always here, with or without chats. */}
					<Button asChild data-testid="new-chat-button">
						<Link href={`/dashboard/chat?site=${encodeURIComponent(repoName)}`}>
							<PlusIcon />
							New chat
						</Link>
					</Button>

				</div>

			</div>




			{/* Side by side on a wide screen: chats, then the site's pages. Stacked below that. */}
			<div className="
				grid gap-8 pb-10
				lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]
				"
			>


				<div className="
					min-w-0
					"
				>
					<ChatHistoryPanel 
						user={session?.user} 
						repoName={repoName} 
					/>
				</div>


				<div className="
					min-w-0
					"
				>
					{/* The site's own pages (no blog posts or archives), read from its working copy */}
					<SitePagesTree repoName={repoName} />
				</div>


			</div>




		</div>
	);
}