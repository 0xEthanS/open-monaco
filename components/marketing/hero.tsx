// @/components/marketing/hero.tsx
"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { NavBar } from "@/components/marketing/navbar";




const container = "w-full max-w-[1024px] px-[max(env(safe-area-inset-left),24px)] mx-auto";


const chrome = "font-mono text-xs uppercase tracking-widest text-white/90 [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]";


const dial = {
	imageFilter: "none", // image is already lifted; don't double-brighten
	vignetteInset: "inset 0 0 140px 30px rgba(0,0,0,0.28)",
	vignetteRadial: "radial-gradient(120% 120% at 50% 45%, transparent 68%, rgba(0,0,0,0.26) 100%)",
	edgeScrim: "linear-gradient(to bottom, rgba(0,0,0,0.28) 0%, transparent 18%, transparent 82%, rgba(0,0,0,0.30) 100%)",
	headlineScrim: "radial-gradient(48% 34% at 50% 44%, rgba(0,0,0,0.42) 0%, transparent 100%)",
};






export function RetroHero() {


	const [now, setNow] = useState("");
	const [url, setUrl] = useState("");


	useEffect(() => {
		const tick = () => {
			const d = new Date();
			const p = (n: number) => String(n).padStart(2, "0");
			setNow(
				`${p(d.getMonth() + 1)}/${p(d.getDate())}/${d.getFullYear()}  ` +
					`${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
			);
		};
		tick();
		const id = setInterval(tick, 1000);
		return () => clearInterval(id);
	}, []);


	const handleSubmit = () => {
		// wire to your preview route
		console.log(url);
	};




	return (
		<section className="h-dvh w-full bg-paper p-2">
			<div className="relative isolate h-full w-full overflow-hidden rounded-2xl bg-black">




				{/* Layer 0 — background */}
				<Image
					src="/images/sky-bright-small.jpg"
					alt=""
					aria-hidden
					fill
					priority
					sizes="100vw"
					className="object-cover"
					style={{ filter: dial.imageFilter }}
				/>


				{/* Layer 1 — CRT scanlines and grain */}
				<div className="crt-overlay pointer-events-none absolute inset-0 z-10 mix-blend-soft-light" />


				{/* Layer 2 — vignette and scrims: all black, so one element stacks them identically */}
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
								The web moved on.
								<br />
								Your site didn&apos;t.
							</h1>

							<p className="mx-auto mt-6 max-w-xl text-base leading-relaxed text-white/90 [text-shadow:0_1px_3px_rgba(0,0,0,0.7)]">
								We rebuild and modernize your site, then hand over the controls. Never
								wait on a developer again for a simple change.
							</p>

							{/* The signature: the one crisp, modern object in a degraded frame 
							<div className="mx-auto mt-10 flex w-full max-w-lg flex-col items-center gap-3">
								<div className="flex w-full items-center gap-2 rounded-xl border border-white/60 bg-black/35 p-2 backdrop-blur-md focus-within:border-white focus-within:ring-2 focus-within:ring-white/40">
									<label htmlFor="site-url" className="sr-only">
										Your website address
									</label>
									<input
										id="site-url"
										type="url"
										inputMode="url"
										value={url}
										onChange={(e) => setUrl(e.target.value)}
										onKeyDown={(e) => e.key === "Enter" && handleSubmit()}
										placeholder="yoursite.com"
										className="w-full bg-transparent px-3 py-2 font-mono text-sm text-white placeholder:text-white/50 focus:outline-none"
									/>
									<button
										onClick={handleSubmit}
										className="shrink-0 rounded-lg bg-white px-4 py-2 font-mono text-xs uppercase tracking-widest text-black transition-colors hover:bg-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
									>
										Preview my new site
									</button>
								</div>

								<p className="font-mono text-[11px] text-white/70 [text-shadow:0_1px_2px_rgba(0,0,0,0.7)]">
									Free preview. No account.
								</p>
							</div>
							*/}

						</div>
					</div>


					{/* Bottom chrome */}
					<div className={`${container} pb-6`}>
						<div className={`${chrome} flex items-end justify-between`}>
							<span>
								Rebuild · Edit · Publish
							</span>
							<span suppressHydrationWarning>
								{now}
							</span>
						</div>
					</div>


				</div>




			</div>
		</section>
	);
}







