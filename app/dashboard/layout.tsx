// @/app/dashboard/layout.tsx file


import { Suspense } from "react";

import { Separator } from "@/components/ui/separator";
import { DashboardBreadcrumb } from "@/components/sidebar/dashboard-breadcrumb";

import {
	DashboardHeaderActionsProvider,
	DashboardHeaderAnchor,
	DashboardHeaderActionsSlot,
} from "@/components/chat/dashboard-header-actions";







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






async function DashboardShell(
	{ 
		children 
	}:{ 
		children: React.ReactNode 
	}
) {


	// The two wrappers give the dashboard its height. They used to come from
	// <SidebarProvider/> (flex min-h-svh) and <SidebarInset/> (main, flex-1
	// flex-col). The editor fills its box with "absolute inset-0", so without
	// them it collapses to nothing.
	return (
		<DashboardHeaderActionsProvider>
		<div className="flex min-h-svh w-full">
		<main className="relative flex w-full flex-1 flex-col bg-background">
			<header
				// "relative" is for <DashboardHeaderAnchor/> below.
				className="relative flex h-16 shrink-0 items-center gap-2 border-b border-border/50 transition-colors duration-150"
				style={{ transitionTimingFunction: "cubic-bezier(0.23,1,0.32,1)" }}
			>
				<div className="flex min-w-0 items-center gap-2 px-4">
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
		</main>
		</div>
		</DashboardHeaderActionsProvider>
	);
}







