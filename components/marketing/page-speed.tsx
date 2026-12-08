import { AnalogLens } from "../animejs/analog-lens";






export function PageSpeed() {
	return (
		<>


			<div className="relative mb-16 sm:mb-20">
				<div className="absolute inset-x-2 bottom-0 h-px bg-ink/15" />

				<div className="mx-auto flex w-full max-w-[1024px] px-[max(env(safe-area-inset-left),24px)]">
					<p className="relative border border-b-0 border-ink/15 bg-white px-3 py-1.5 font-mono text-xs uppercase tracking-widest text-ink-muted">
						Speed
					</p>
				</div>
			</div>




			<div className="mx-auto w-full max-w-[1024px] px-[max(env(safe-area-inset-left),24px)] pb-20 sm:pb-32">




				<h2 className="max-w-[20ch] font-serif text-[40px] leading-[1.05] text-ink sm:text-[56px]">
					Sites need to be fast to convert leads
				</h2>

				<p className="mt-6 max-w-[52ch] text-lg leading-relaxed text-ink-muted">
					A good website is more than something beautiful on a screen or the raw information you are trying to convey to your customers. Load times are some of the most important metrics for converting leads and customers.
				</p>




				<div className="mt-16 flex flex-col gap-8 md:grid md:grid-cols-12">


					{/* Copy */}
					<div className="order-2 md:order-none md:col-span-4">
						<div className="grid grid-cols-1 gap-10">


							<div>
								<h3 className="font-serif text-2xl leading-snug text-ink">
									Fast websites drive more leads
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-muted">
									When your webpages load slowly, visitors are more likely to navigate
									away from your website, and never convert to customers or leads. Google
									Lighthouse scores measure this effect, which determines where Google places you in search.
								</p>
							</div>


							<div>
								<h3 className="font-serif text-2xl leading-snug text-ink">
									Your site has to feel fast
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-muted">
									A good website needs a feel to it, things need to feel snappy and
									like they happen fast. This is related to your Google Lighthouse
									score, but not directly measured by it, this is how visitors
									perceive the speed of your website. The perceived speed is what
									determines if a visitor navigates away.
								</p>
							</div>


							<div>
								<h3 className="font-serif text-2xl leading-snug text-ink">
									Give visitors a polished experience
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-muted">
									A site that feels fast and premium to the customer leads to visitors
									that stay on your website longer. The duration of a visit is another
									metric Google uses to rank your website higher in search, and gives
									visitors more chances to convert to leads and customers.
								</p>
							</div>


						</div>
					</div>


					{/* Sticky visual, leads on mobile */}
					<div className="order-1 w-full self-start md:sticky md:top-[96px] md:order-none md:col-span-8 md:col-start-5">
						<AnalogLens ink="var(--color-ink)" paper="var(--color-paper)" />
					</div>


				</div>




			</div>


		</>
	);
}







