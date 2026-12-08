// @/app/page.tsx

import { RetroHero } from "@/components/marketing/hero";
import { LinearCarousel } from "@/components/marketing/carousel";
import { BeforeAfter } from "@/components/marketing/before-after";
import { PageSpeed } from "@/components/marketing/page-speed";
import { Feature } from "@/components/marketing/feature";
import { Animations } from "@/components/marketing/animations";


import { Footer } from "@/components/marketing/footer";






export default function Page() {
	return (
		<div className="bg-paper">

			{/* NavBar lives inside the hero. */}
			<RetroHero />

			<LinearCarousel />

			<BeforeAfter />

			<PageSpeed />

			<Feature />

			<Animations />

			<Footer />

		</div>
	);
}







