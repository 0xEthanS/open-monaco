import { Compare } from "@/components/ui/compare";






export function BeforeAfter() {
	return (
		<>


			<div className="relative mb-16 sm:mb-20">
				<div className="absolute inset-x-2 bottom-0 h-px bg-ink/15" />

				<div className="mx-auto flex w-full max-w-[1024px] px-[max(env(safe-area-inset-left),24px)]">
					<p className="relative border border-b-0 border-ink/15 bg-white px-3 py-1.5 font-mono text-xs uppercase tracking-widest text-ink-muted">
						Design
					</p>
				</div>
			</div>




			<div className="mx-auto w-full max-w-[1024px] px-[max(env(safe-area-inset-left),24px)] pb-20 sm:pb-32">




				<h2 className="max-w-[20ch] font-serif text-[40px] leading-[1.05] text-ink sm:text-[56px]">
					For us, design isn't an afterthought
				</h2>

				<p className="mt-6 max-w-[52ch] text-lg leading-relaxed text-ink-muted">
					Better design doesn't just make your brand look more professional, it makes information easier to find, ensures visitors stay longer, and increases leads.
				</p>




				<div className="mt-16 flex flex-col gap-8 md:grid md:grid-cols-12">


					{/* Copy */}
					<div className="order-2 md:order-none md:col-span-4">
						<div className="grid grid-cols-1 gap-10">


							<div>
								<h3 className="font-serif text-2xl leading-snug text-ink">
									Beauty Matters
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-muted">
									We're devoted to crafting better customer interactions. The details
									matter, nothing is too small to get right. Beautiful sites keep
									visitors longer, converting more leads, and rank higher in Google.
								</p>
							</div>


							<div>
								<h3 className="font-serif text-2xl leading-snug text-ink">
									How readable is your site?
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-muted">
									Your website is built to generate leads, better design helps your
									visitors get to know you and assist them in where they need to go,
									whether that is your address on a way to an appointment or getting
									in contact with you.
								</p>
							</div>


							<div>
								<h3 className="font-serif text-2xl leading-snug text-ink">
									Improve Accessibility
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-muted">
									Accessibility is an overlooked aspect of design, it's how readable
									and usable your site is. It's not just for the users, Google gives
									it a score, and this affects how high you appear on searches.
								</p>
							</div>


						</div>
					</div>


					{/* Sticky visual, leads on mobile */}
					<div className="order-1 w-full self-start md:sticky md:top-[96px] md:order-none md:col-span-8 md:col-start-5">

						<div className="overflow-hidden rounded-2xl">
							<Compare
								className="h-auto w-full aspect-[16/10]"
								firstImage="/images/old-1.png"
								firstImageClassName="rounded-none object-cover object-left-top"
								secondImage="/images/new-1.png"
								secondImageClassname="rounded-none object-cover object-left-top"
								slideMode="hover"
							/>
						</div>

						<div className="mt-4 grid grid-cols-2 text-center font-mono text-xs uppercase tracking-widest text-ink-muted">
							<span>Before</span>
							<span>After</span>
						</div>

					</div>


				</div>




			</div>


		</>
	);
}







