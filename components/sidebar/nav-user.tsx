"use client"

import {
	BadgeCheck,
	Bell,
	ChevronsUpDown,
	CreditCard,
	LogOut,
	Moon,
	Sun,
	Sparkles,
} from "lucide-react"
import Image from "next/image"
import { useRouter } from "next/navigation"
import type { User } from "next-auth"
import { signOut, useSession } from "next-auth/react"
import { useTheme } from "next-themes"
import {
	Avatar,
	AvatarFallback,
	AvatarImage,
} from "@/components/ui/avatar"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from "@/components/ui/sidebar"
import { guestRegex } from "@/lib/constants"






export function NavUser({
	user,
}: {
	user?: User
}) {
	const { isMobile } = useSidebar()
	const router = useRouter()
	const { data: sessionData, status } = useSession()
	const { setTheme, resolvedTheme } = useTheme()

	const isGuest = guestRegex.test(sessionData?.user?.email ?? "")

	const displayName = user?.name ?? (isGuest ? "Guest" : user?.email ?? "User")
	const displayEmail = isGuest ? "Guest" : (user?.email ?? "")
	const avatarUrl = user?.email
		? `https://avatar.vercel.sh/${user.email}`
		: undefined

	return (
		<SidebarMenu>
			<SidebarMenuItem>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<SidebarMenuButton
							size="lg"
							className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
						>
							<Avatar className="h-8 w-8 rounded-lg">
								{avatarUrl && (
									<AvatarImage src={avatarUrl} alt={displayName} />
								)}
								<AvatarFallback className="rounded-lg">
									{displayName.slice(0, 2).toUpperCase()}
								</AvatarFallback>
							</Avatar>
							<div className="grid flex-1 text-left text-sm leading-tight">
								<span className="truncate font-medium">{displayName}</span>
								<span className="truncate text-xs">{displayEmail}</span>
							</div>
							<ChevronsUpDown className="ml-auto size-4" />
						</SidebarMenuButton>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
						side={isMobile ? "bottom" : "right"}
						align="end"
						sideOffset={4}
					>
						<DropdownMenuLabel className="p-0 font-normal">
							<div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
								<Avatar className="h-8 w-8 rounded-lg">
									{avatarUrl && (
										<AvatarImage src={avatarUrl} alt={displayName} />
									)}
									<AvatarFallback className="rounded-lg">
										{displayName.slice(0, 2).toUpperCase()}
									</AvatarFallback>
								</Avatar>
								<div className="grid flex-1 text-left text-sm leading-tight">
									<span className="truncate font-medium">{displayName}</span>
									<span className="truncate text-xs">{displayEmail}</span>
								</div>
							</div>
						</DropdownMenuLabel>
						<DropdownMenuSeparator />

						{/*!isGuest && (
							<>
								<DropdownMenuGroup>
									<DropdownMenuItem>
										<Sparkles />
										Upgrade to Pro
									</DropdownMenuItem>
								</DropdownMenuGroup>
								<DropdownMenuSeparator />
							</>
						)*/}

						<DropdownMenuGroup>
							{/*!isGuest && (
								<>
									<DropdownMenuItem>
										<BadgeCheck />
										Account
									</DropdownMenuItem>
									<DropdownMenuItem>
										<CreditCard />
										Billing
									</DropdownMenuItem>
									<DropdownMenuItem>
										<Bell />
										Notifications
									</DropdownMenuItem>
								</>
							)*/}
							<DropdownMenuItem
								className="cursor-pointer"
								onSelect={() =>
									setTheme(resolvedTheme === "dark" ? "light" : "dark")
								}
							>
								{resolvedTheme === "dark" ? <Sun /> : <Moon />}
								{resolvedTheme === "light" ? "Dark mode" : "Light mode"}
							</DropdownMenuItem>
						</DropdownMenuGroup>
						<DropdownMenuSeparator />

						<DropdownMenuItem
							className="cursor-pointer"
							onSelect={() => {
								if (status === "loading") return

								if (isGuest) {
									router.push("/login")
								} else {
									signOut({ redirectTo: "/" })
								}
							}}
						>
							<LogOut />
							{isGuest ? "Login to your account" : "Sign out"}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</SidebarMenuItem>
		</SidebarMenu>
	)
}







