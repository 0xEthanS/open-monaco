// @/components/marketing/navbar.tsx

import Link from "next/link";

const chrome =
	"font-mono text-xs uppercase tracking-widest text-white/90 [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]";

export function NavBar() {
	return (
		<div className="w-full max-w-[1024px] px-[max(env(safe-area-inset-left),24px)] mx-auto">
			<div className="flex h-16 items-center justify-between border-b border-white/20">




				<Link href="/" className={`${chrome} transition-colors hover:text-white`}>
					Pawpaw Labs
				</Link>




				<nav className={`${chrome} flex items-center gap-6`}>


					{/*
					<Link
						href="/about"
						className="transition-colors hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70"
					>
						About
					</Link>


					<Link
						href="/contact"
						className="transition-colors hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70"
					>
						Contact
					</Link>
					*/}


					
					<Link
						href="/dashboard"
						className="transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70"
					>
						Dashboard
					</Link>
					

					{/*
					<Link
						href="/dashboard"
						className="transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70"
					>
						Dashboard
					</Link>
					*/}


				</nav>




			</div>
		</div>
	);
}