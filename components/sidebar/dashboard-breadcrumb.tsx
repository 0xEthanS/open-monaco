"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { formatDistance } from "date-fns";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { cn } from "@/lib/utils";
import { useArtifact } from "@/hooks/use-artifact";
import { useDashboardHeaderSiteMenu } from "@/components/chat/dashboard-header-actions";


/*
 * Custom ease-out curve — same as artifact-actions toolbar.
 * See: https://easing.dev — cubic-bezier(0.23, 1, 0.32, 1)
 */
const EASE_OUT = "cubic-bezier(0.23,1,0.32,1)";


const linkClass = cn(
	"transition-[color,opacity] duration-150",
	"active:scale-[0.97]",
	"active:transition-[transform,color,opacity] active:duration-100",
);






export function DashboardBreadcrumb() {

	const pathname = usePathname();
	const searchParams = useSearchParams();
	const site = searchParams.get("site");


	const crumbs = useMemo(() => {
		if (pathname === "/dashboard") {
			return [
				{
					href: "/dashboard",
					label: "Dashboard"
				}
			]
		} else if (pathname === "/dashboard/pages") {
			return [
				{
					href: "/dashboard",
					label: "Dashboard"
				}, 
				{
					href: `/dashboard/pages?site=${site}`,
					label: `${site}`
				},
			]
		} else if (pathname === "/dashboard/chat") {
			return [
				{
					href: "/dashboard",
					label: "Dashboard"
				}, 
				{
					href: `/dashboard/pages?site=${site}`,
					label: `${site}`
				},
				{
					href: "/dashboard/chat",
					label: "New Chat"
				}
			]
		} else if (pathname.includes("/dashboard/chat/")) {
			return [
				{
					href: "/dashboard",
					label: "Dashboard"
				}, 
				{
					href: `/dashboard/pages?site=${site}`,
					label: `${site}`
				},
				{
					href: `${pathname}?site=${site}`,
					label: "Editor"
				}
			]
		} else {
			return [
				{
					href: "/dashboard",
					label: "Dashboard"
				}
			]
		}
	}, [pathname, site])










	const { artifact } = useArtifact();

	// In the editor the site's name is an underlined link with a hover card
	// ("New page"), handed over by <Chat/>. Elsewhere it is null and the
	// name stays a plain link.
	const siteMenu = useDashboardHeaderSiteMenu();

	const [showArtifact, setShowArtifact] = useState(false);

	// Fade in the artifact info after mount to avoid a pop
	useEffect(() => {
		if (artifact.isVisible) {
			const id = requestAnimationFrame(() => setShowArtifact(true));
			return () => cancelAnimationFrame(id);
		}
		setShowArtifact(false);
	}, [artifact.isVisible]);






	return (
		<Breadcrumb>
			<BreadcrumbList>




				{crumbs.map((crumb, index) => {
					const isLast = index === crumbs.length - 1;

					return (
						<span key={crumb.label} className="contents">
							{index > 0 && (
								<BreadcrumbSeparator className="hidden md:block" />
							)}
							<BreadcrumbItem className={index === 0 ? "hidden md:block" : ""}>
								{siteMenu && site && crumb.label === site ? (
									siteMenu
								) : isLast ? (
									<BreadcrumbPage>
										{crumb.label}
									</BreadcrumbPage>
								) : (
									<BreadcrumbLink
										href={crumb.href ?? "#"}
										className={linkClass}
										style={{ transitionTimingFunction: EASE_OUT }}
									>
										{crumb.label}
									</BreadcrumbLink>
								)}
							</BreadcrumbItem>
						</span>
					);
				})}




				{artifact.isVisible && (
					<>
						<BreadcrumbSeparator className="hidden md:block" />
						<BreadcrumbItem>
							<div
								className={cn(
									"flex items-baseline gap-2 min-w-0",
									"transition-opacity duration-200",
									showArtifact ? "opacity-100" : "opacity-0",
								)}
								style={{ transitionTimingFunction: EASE_OUT }}
							>
								<span className="truncate text-sm font-medium leading-tight">
									{artifact.title}
								</span>
								{artifact.isContentDirty ? (
									<span className="shrink-0 text-xs text-muted-foreground/50">
										Saving…
									</span>
								) : artifact.lastUpdatedAt ? (
									<span className="shrink-0 text-xs text-muted-foreground/50">
										<span className="mr-1.5 select-none">·</span>
										{formatDistance(
											new Date(artifact.lastUpdatedAt),
											new Date(),
											{ addSuffix: true }
										)}
									</span>
								) : null}
							</div>
						</BreadcrumbItem>
					</>
				)}




			</BreadcrumbList>
		</Breadcrumb>
	);
}







