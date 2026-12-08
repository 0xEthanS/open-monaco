import { Typewriter } from "@/components/figures/typewriter";






export function Animations() {
	return (
		<div className="px-2">
			<div className="overflow-hidden rounded-2xl bg-charcoal">
				<div className="mx-auto w-full max-w-[1024px] px-[max(env(safe-area-inset-left),24px)] py-20 sm:py-32">




					<div className="grid grid-cols-1 gap-y-12 lg:grid-cols-12 lg:grid-rows-[auto_1fr] lg:gap-x-8">


						{/* Header */}
						<div className="lg:col-span-5">
							<h2 className="font-serif text-[40px] leading-[1.05] text-paper sm:text-[56px]">
								We create magical experiences
							</h2>

							<p className="mt-6 max-w-[52ch] text-lg leading-relaxed text-paper/75">
								We create customer experiences that let your customers see your brand in a new light
							</p>
						</div>


						{/* Visual, sits between header and copy on mobile */}
						<div className="mx-auto -mt-8 w-full max-w-[560px] lg:col-span-7 lg:col-start-6 lg:row-span-2 lg:row-start-1 lg:mt-0 lg:max-w-none lg:self-center">
							<div className="overflow-hidden rounded-2xl">
								<Typewriter />
							</div>
						</div>


						{/* Copy */}
						<div className="grid grid-cols-1 gap-10 lg:col-span-5">


							<div>
								<h3 className="font-serif text-2xl leading-snug text-paper">
									Try Using the Typewriter
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-paper/75">
									Click on it and try typing away
								</p>
							</div>


							<div>
								<h3 className="font-serif text-2xl leading-snug text-paper">
									Engaging Experiences
								</h3>
								<p className="mt-3 text-[0.9375rem] leading-relaxed text-paper/75">
									We help you shape unique experiences to showcase your brand. We can
									help you show your visitors rather than tell them. As an example
									we built a fully functional typewriter below that you can type on
									from your keyboard. Please, play around with it.
								</p>
							</div>


						</div>


					</div>




				</div>
			</div>
		</div>
	);
}







