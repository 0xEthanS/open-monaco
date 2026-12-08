// @/components/marketing/page-header.tsx

import Image from "next/image";
import { NavBar } from "@/components/marketing/navbar";




const container = "w-full max-w-[1024px] px-[max(env(safe-area-inset-left),24px)] mx-auto";


const chrome = "font-mono text-xs uppercase tracking-widest text-white/90 [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]";


// Same scrims as the home hero, so the shorter frame reads as the same object
const dial = {
	vignetteInset: "inset 0 0 140px 30px rgba(0,0,0,0.28)",
	vignetteRadial: "radial-gradient(120% 120% at 50% 45%, transparent 68%, rgba(0,0,0,0.26) 100%)",
	edgeScrim: "linear-gradient(to bottom, rgba(0,0,0,0.28) 0%, transparent 18%, transparent 82%, rgba(0,0,0,0.30) 100%)",
	headlineScrim: "radial-gradient(48% 34% at 50% 50%, rgba(0,0,0,0.42) 0%, transparent 100%)",
};






// A shorter version of the home hero for inner pages. The NavBar is white,
// so it needs to sit on the sky frame rather than on paper.
export function PageHeader({
	eyebrow,
	title,
	subtitle,
}: {
	eyebrow: string;
	title: React.ReactNode;
	subtitle?: string;
}) {
	return (
		<section className="w-full bg-paper p-2">
			<div className="relative isolate h-[480px] w-full overflow-hidden rounded-2xl bg-black sm:h-[560px]">




				{/* Layer 0 — background */}
				<Image
					src="/images/sky-bright-small.jpg"
					alt=""
					aria-hidden
					fill
					priority
					sizes="100vw"
					className="object-cover"
				/>


				{/* Layer 1 — CRT scanlines and grain */}
				<div className="crt-overlay pointer-events-none absolute inset-0 z-10 mix-blend-soft-light" />


				{/* Layer 2 — vignette and scrims */}
				<div
					className="pointer-events-none absolute inset-0 z-10"
					style={{
						boxShadow: dial.vignetteInset,
						background: `${dial.headlineScrim}, ${dial.edgeScrim}, ${dial.vignetteRadial}`,
					}}
				/>




				{/* Layer 3 — content */}
				<div className="relative z-20 flex h-full flex-col">


					<NavBar />


					<div className="flex flex-1 items-center">
						<div className={`${container} text-center`}>

							<h1 className="font-serif text-[42px] leading-[1.05] text-white sm:text-5xl md:text-7xl [text-shadow:0_2px_16px_rgba(0,0,0,0.5)]">
								{title}
							</h1>

							{subtitle && (
								<p className="mx-auto mt-6 max-w-xl text-base leading-relaxed text-white/90 [text-shadow:0_1px_3px_rgba(0,0,0,0.7)]">
									{subtitle}
								</p>
							)}

						</div>
					</div>


					{/* Bottom chrome */}
					<div className={`${container} pb-6`}>
						<div className={`${chrome} flex items-end justify-between`}>
							<span>
								{eyebrow}
							</span>
							<span>
								San Francisco, CA
							</span>
						</div>
					</div>


				</div>




			</div>
		</section>
	);
}
