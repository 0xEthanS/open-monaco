// @/app/dashboard/layout.tsx file

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { isAdmin } from "@/lib/auth/admin";
import { auth } from "@/lib/auth/auth";
import { AppSidebar } from "@/components/sidebar/app-sidebar";
import { Separator } from "@/components/ui/separator";
import {
	SidebarInset,
	SidebarProvider,
	SidebarTrigger,
} from "@/components/ui/sidebar";
import { DashboardBreadcrumb } from "@/components/sidebar/dashboard-breadcrumb";

import {
	DashboardHeaderActionsProvider,
	DashboardHeaderAnchor,
	DashboardHeaderActionsSlot,
} from "@/components/chat/dashboard-header-actions";




const navDataReg = {
	navNew: [
		{
			title: "Dashboard Home",
			url: "/dashboard",
			icon: "SquareTerminal" as const,
			isActive: false
		},
	],
};


const navDataAdmin = {
	navNew: [
		{
			title: "Dashboard Home",
			url: "/dashboard",
			icon: "SquareTerminal" as const,
			isActive: false
		},
		{
			title: "Admin",
			url: "/dashboard/admin",
			icon: "SquareTerminal" as const,
			isActive: false
		},
	],
};






export default function Layout({ children }: { children: React.ReactNode }) {
	return (
		<>
			{/*
				Marks the page as a dashboard screen. The dashboard's colours,
				font and corner sizes (app/globals.css, the two blocks that
				test for [data-dashboard]) apply only while this is on the
				page, so the public pages keep their own. It shows nothing.
			*/}
			<span data-dashboard="" hidden />
			<Suspense fallback={<div className="flex h-dvh" />}>
				<DashboardShell>
					{children}
				</DashboardShell>
			</Suspense>
		</>
	);
}






async function DashboardShell({ children }: { children: React.ReactNode }) {

	const [session, cookieStore] = await Promise.all([auth(), cookies()]);

	if (!session) {
		redirect("/login");
	}

	const admin = isAdmin(session);

	let navData; 

	if (admin) {
		navData = navDataAdmin;
	} else {
		navData = navDataReg;
	}




	const isCollapsed = cookieStore.get("sidebar_state")?.value !== "true";




	return (
		<DashboardHeaderActionsProvider>
			<SidebarProvider defaultOpen={!isCollapsed}>
				<AppSidebar user={session?.user} navData={navData} />
				<SidebarInset>
					<header
						// "relative" is for <DashboardHeaderAnchor/> below.
						className="relative flex h-16 shrink-0 items-center gap-2 border-b border-border/50 transition-colors duration-150"
						style={{ transitionTimingFunction: "cubic-bezier(0.23,1,0.32,1)" }}
					>
						<div className="flex min-w-0 items-center gap-2 px-4">
							<SidebarTrigger className="-ml-1 active:scale-[0.97] transition-[transform,color] duration-150" />
							<Separator
								orientation="vertical"
								className="mr-2 data-[orientation=vertical]:h-4"
							/>
							<Suspense fallback={null}>
								<DashboardBreadcrumb />
							</Suspense>
						</div>
						<DashboardHeaderActionsSlot />
						<DashboardHeaderAnchor />
					</header>
					<div className="flex flex-1 flex-col gap-4 p-4 pt-0">
						{children}
					</div>
				</SidebarInset>
			</SidebarProvider>
		</DashboardHeaderActionsProvider>
	);
}