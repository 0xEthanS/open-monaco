import Image from "next/image"
import {
	Carousel,
	CarouselContent,
	CarouselControls
} from "@/components/ui/custom-carousel"
import { SpeedArt, MaintenanceArt } from "@/components/marketing/card-art"
import {
	Card,
	CardContent,
	CardTitle,
	CardDescription,
} from "@/components/ui/card"




const data = [


	{
		title: "We design it.",
		body: `
			We take your existing website, provide a full redesign service and 
			site performance optimizations to update your brand's web presence,
			improving your rank in search and lead conversion from visitors.
		`, 
		src: "/images/compare-contrast.png", // 672x380
		alt: "A dated website beside its rebuilt version.",
	},


	{
		title: "Tools placing you in the driver's seat",
		body: `
			Our in-house tool allows you to make changes to any part of your 
			website on your own, at any time, and have the changes take effect 
			in minutes. Don't wait on anyone else's timeframe.
		`,
		src: "/images/editor-2.png", 
		alt: "A cursor selecting a headline, with the prompt box open beside it.",
	},


	{
		title: "Buttery Smooth Customer Experiences",
		body: `
			For us, speed and smooth animations aren't an afterthought, 
			but designed to enhance the customer experience helping them 
			better understand your brand.
		`,
		src: null,
		art: "speed" as const,
		alt: "",
	},


	{
		title: "Nothing to maintain.",
		body: `
			We handle hosting, maintenance, security. We handle all of the 
			complexity. All you have to do is, nothing.
		`,
		src: null,
		art: "maintenance" as const,
		alt: "The dashboard, showing one healthy site and no pending updates.",
	},


];






export function LinearCarousel() {




	return (
		<div
			className="pt-12 pb-20 sm:pt-16 sm:pb-32"
			style={{
				'--container-max-width': '1024px',
				'--carousel-gap': '8px',
				'--container-padding-min': '24px',
				'--container-padding': 'max(env(safe-area-inset-left),var(--container-padding-min))',
				'--pseudoblock-min-w': 'max(calc(var(--container-padding)-var(--carousel-gap)),calc(50vw-((var(--container-max-width)/2)-(var(--container-padding)-var(--carousel-gap)))))',
			} as React.CSSProperties}
		>
			

			<div className="pl-[var(--container-padding)] pr-[var(--container-padding)] mx-auto max-w-[var(--container-max-width)] w-full">




				<h2 className="max-w-[20ch] font-serif text-[40px] leading-[1.05] text-ink sm:text-[56px]">
					Everything your site needs, fast and simple.
				</h2>

				<p className="mt-6 max-w-[52ch] text-lg leading-relaxed text-ink-muted">
					We design, build, support and maintain your website. Our focus is to deliver high quality expertise, and products that just work.
				</p>




				{/* Carousel */}
				<Carousel className="mt-16">


					<CarouselContent className="
							bg-transparent
							[&>div]:bg-transparent
						"
					>
						{data.map((item, index) => (
							<div
								key={index}
								className="snap-center"
							>




								<CarouselCard {...item} />




							</div>
						))}
					</CarouselContent>


					<CarouselControls />


				</Carousel>




			</div>
		</div>
	)
}






function CarouselCard(
	{ 
		title, 
		body, 
		src, 
		art,
		alt 
	}:{
		title: string
		body: string
		src: string | null
		art?: "speed" | "maintenance"
		alt: string
	}
) {
	return (
		<Card className="
				group
				flex
				flex-col
				gap-0
				w-[336px]
				min-w-[336px]
				h-[448px]
				min-h-[448px]
				p-2
				rounded-2xl
				overflow-hidden
				border
				border-ink/10
				bg-white
				shadow-none
				transition-[transform,border-color]
				duration-200
				ease-soft
				hover:-translate-y-[2px]
				hover:border-sky/40
				motion-reduce:transition-none
				motion-reduce:hover:translate-y-0
			"
		>




			<CardMedia src={src} art={art} alt={alt} 
			/>




			<CardContent className="flex flex-1 flex-col justify-start p-4">


				<CardTitle className="font-serif text-2xl font-normal leading-snug text-ink">
					{title}
				</CardTitle>


				<CardDescription className="mt-3 text-[0.9375rem] leading-relaxed text-ink-muted">
					{body}
				</CardDescription>


			</CardContent>




		</Card>
	)
}






function CardMedia(
	{ 
		src, 
		art,
		alt 
	}:{ 
		src: string | null; 
		art?: "speed" | "maintenance"
		alt: string 
	}
) {
	return (
		<div className="relative h-[176px] w-full shrink-0 overflow-hidden rounded-lg bg-charcoal">

			{src ? (
				<Image
					src={src}
					alt={alt}
					fill
					sizes="320px"
					className="object-cover"
				/>
			) : art === "speed" ? (
				<SpeedArt />
			) : art === "maintenance" ? (
				<MaintenanceArt />
			) : (
				// No artwork yet: a crop of the hero sky
				<Image
					src="/images/sky-bright-small.jpg"
					alt=""
					aria-hidden
					fill
					sizes="320px"
					className="object-cover"
				/>
			)}

		</div>
	)
}







