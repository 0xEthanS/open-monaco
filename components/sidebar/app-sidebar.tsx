"use client"

import * as React from "react";
import type { User } from "next-auth";
import Link from "next/link";
// The site's own mark: the same Radix icon as the browser tab's (app/icon.svg).
import { LayersIcon } from "@radix-ui/react-icons";
import {
	BookOpen,
	Bot,
	Command,
	Frame,
	LifeBuoy,
	Map,
	PieChart,
	Send,
	Settings2,
	SquareTerminal,
} from "lucide-react";
import { NavMain } from "@/components/sidebar/nav-main";
import { NavProjects } from "@/components/sidebar/nav-projects";
import { NavSecondary } from "@/components/sidebar/nav-secondary";
import { NavUser } from "@/components/sidebar/nav-user";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarMenuAction,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { 
	ChevronRight, 
	type LucideIcon 
} from "lucide-react";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/components/ui/collapsible";







const data = {
	navNew: [
		{
			title: "Dashboard Home",
			url: "/dashboard",
			icon: SquareTerminal,
			isActive: false
		},
		{
			title: "Admin",
			url: "/dashboard/admin",
			icon: SquareTerminal,
			isActive: false
		},
	],
	navMain: [
		{
			title: "Playground",
			url: "#",
			icon: SquareTerminal,
			isActive: true,
			items: [
				{
					title: "History",
					url: "#",
				},
				{
					title: "Starred",
					url: "#",
				},
				{
					title: "Settings",
					url: "#",
				},
			],
		},
		{
			title: "Models",
			url: "#",
			icon: Bot,
			items: [
				{
					title: "Genesis",
					url: "#",
				},
				{
					title: "Explorer",
					url: "#",
				},
				{
					title: "Quantum",
					url: "#",
				},
			],
		},
		{
			title: "Documentation",
			url: "#",
			icon: BookOpen,
			items: [
				{
					title: "Introduction",
					url: "#",
				},
				{
					title: "Get Started",
					url: "#",
				},
				{
					title: "Tutorials",
					url: "#",
				},
				{
					title: "Changelog",
					url: "#",
				},
			],
		},
		{
			title: "Settings",
			url: "#",
			icon: Settings2,
			items: [
				{
					title: "General",
					url: "#",
				},
				{
					title: "Team",
					url: "#",
				},
				{
					title: "Billing",
					url: "#",
				},
				{
					title: "Limits",
					url: "#",
				},
			],
		},
	],
	projects: [
		{
			name: "Design Engineering",
			url: "#",
			icon: Frame,
		},
		{
			name: "Sales & Marketing",
			url: "#",
			icon: PieChart,
		},
		{
			name: "Travel",
			url: "#",
			icon: Map,
		},
	],
	navSecondary: [
		{
			title: "Support",
			url: "#",
			icon: LifeBuoy,
		},
		{
			title: "Feedback",
			url: "#",
			icon: Send,
		},
	],
}


// Maps the serializable string coming from the server component
// back to the actual lucide icon component on the client.
const iconMap = {
	SquareTerminal,
	Bot,
	BookOpen,
	Settings2,
	Frame,
	PieChart,
	Map,
	LifeBuoy,
	Send,
	Command,
} satisfies Record<string, LucideIcon>;

type NavItem = {
	title: string;
	url: string;
	icon: keyof typeof iconMap;
	isActive?: boolean;
};



export function AppSidebar(
	{ 
		user, 
		navData,
		...props 
	}: { 
		user?: User, 
		navData: { navNew: NavItem[] };
	} & React.ComponentProps<typeof Sidebar>
) {
	return (
		<Sidebar variant="inset" {...props}>




			<SidebarHeader>
				<SidebarMenu>
					<SidebarMenuItem>
						<SidebarMenuButton size="lg" asChild>


							<Link href="/dashboard">


								<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
									{/* Was the template's <Command className="size-4" />. */}
									<LayersIcon className="size-4" />
								</div>


								<div className="grid flex-1 text-left text-sm leading-tight">
									<span className="truncate font-medium">
										Paw Paw Labs
									</span>
									{/* <span className="truncate text-xs">Enterprise</span> */}
								</div>


							</Link>


						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarHeader>




			<SidebarContent>
				{/* <NavMain items={data.navMain} /> */}
				{/* <NavProjects projects={data.projects} /> */}
				{/* <NavSecondary items={data.navSecondary} className="mt-auto" /> */}




				<SidebarGroup>
					<SidebarGroupLabel>
						Nav
					</SidebarGroupLabel>
					<SidebarMenu>
						{navData.navNew.map((i: NavItem) => {
							const Icon = iconMap[i.icon];
							return (
								<Collapsible key={i.title} asChild defaultOpen={i.isActive}>
									<SidebarMenuItem>
										<SidebarMenuButton asChild tooltip={i.title}>
											<Link href={i.url}>
												{Icon ? <Icon /> : null}
												<span>
													{i.title}
												</span>
											</Link>
										</SidebarMenuButton>
									</SidebarMenuItem>
								</Collapsible>
							);
						})}
					</SidebarMenu>
				</SidebarGroup>




			</SidebarContent>




			<SidebarFooter>
				<NavUser user={user} />
			</SidebarFooter>




		</Sidebar>
	)
}