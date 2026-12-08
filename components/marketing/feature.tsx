import { YouTubeEmbed } from "@/components/youtube-embed";




// Low Quality
// https://youtu.be/f86mItsquSU

// 4k
// https://youtu.be/eBryyiyuEUY

export function Feature() {


	return(
		<>


			<div className="relative mb-16 sm:mb-20">
				<div className="absolute inset-x-2 bottom-0 h-px bg-ink/15" />

				<div className="mx-auto flex w-full max-w-[1024px] px-[max(env(safe-area-inset-left),24px)]">
					<p className="relative border border-b-0 border-ink/15 bg-white px-3 py-1.5 font-mono text-xs uppercase tracking-widest text-ink-muted">
						Editing
					</p>
				</div>
			</div>




			<div className="mx-auto w-full max-w-[1024px] px-[max(env(safe-area-inset-left),24px)] pb-20 sm:pb-32">




				<h2 className="max-w-[20ch] font-serif text-[40px] leading-[1.05] text-ink sm:text-[56px]">
					With us, edits are easy and fast
				</h2>

				<p className="mt-6 max-w-[52ch] text-lg leading-relaxed text-ink-muted">
					Making changes to your website should be simple, easy, and fast.
				</p>




				<div className="mt-16 flex flex-col gap-8 md:grid md:grid-cols-12">


					{/* Copy */}
					<div className="order-2 md:order-none md:col-span-4">
						<div className="grid grid-cols-1 gap-10">


							<div>
								<h3 className="font-serif text-2xl leading-snug text-ink">
									Point and Shoot
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-muted">
									Our system lets you click on a piece of your website, tell it the
									changes you want made, and it does it for you. You can update your
									hours or your homepage in minutes.
								</p>
							</div>


							<div>
								<h3 className="font-serif text-2xl leading-snug text-ink">
									An expert always available
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-muted">
									We designed the system to act as an expert employee, just click on
									what you want to change, tell it what you want, and it brings that
									to life.
								</p>
							</div>


							<div>
								<h3 className="font-serif text-2xl leading-snug text-ink">
									Email Us
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-muted">
									If you don't want to make the changes on your own, you can also
									message us, and we'll handle everything for you.
								</p>
							</div>


						</div>
					</div>


					{/* Sticky visual, leads on mobile */}
					<div className="order-1 w-full self-start md:sticky md:top-[96px] md:order-none md:col-span-8 md:col-start-5">
						<div className="overflow-hidden rounded-2xl">
							<YouTubeEmbed videoId="eBryyiyuEUY" title="Product demo" />
						</div>
					</div>


				</div>




			</div>


		</>
	);
}







