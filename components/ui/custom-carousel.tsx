"use client"

import * as React from "react"
import { ArrowLeft, ArrowRight } from "lucide-react"
import { cn } from "@/lib/utils"




type ScrollState = {
	scrollPrev: () => void;
	scrollNext: () => void;
	canScrollNext: boolean;
	canScrollPrev: boolean;
	scrollContainerRef: React.RefObject<HTMLDivElement | null>;
};

// Create context for sharing scroll state
const CarouselContext = React.createContext<ScrollState | null>(null);

function useScroll() {
	const scrollContainerRef = React.useRef<HTMLDivElement>(null);
	const [canScrollPrev, setCanScrollPrev] = React.useState(false);
	const [canScrollNext, setCanScrollNext] = React.useState(true);

	const checkScrollButtons = React.useCallback(() => {
		if (!scrollContainerRef.current) return;
		
		const { scrollLeft, scrollWidth, clientWidth } = scrollContainerRef.current;
		setCanScrollPrev(scrollLeft > 0);
		setCanScrollNext(scrollLeft < scrollWidth - clientWidth - 1);
	}, []);

	React.useEffect(() => {
		const container = scrollContainerRef.current;
		if (!container) return;

		checkScrollButtons();
		container.addEventListener('scroll', checkScrollButtons);
		
		return () => container.removeEventListener('scroll', checkScrollButtons);
	}, [checkScrollButtons]);

	const scrollPrev = () => {
		if (!scrollContainerRef.current) return;
		const itemWidth = 336 + 8; // item width + gap
		scrollContainerRef.current.scrollBy({ 
			left: -itemWidth, 
			behavior: 'smooth' 
		});
	};

	const scrollNext = () => {
		if (!scrollContainerRef.current) return;
		const itemWidth = 336 + 8; // item width + gap
		scrollContainerRef.current.scrollBy({ 
			left: itemWidth, 
			behavior: 'smooth' 
		});
	};

	return { 
		scrollPrev, 
		scrollNext, 
		canScrollNext, 
		canScrollPrev, 
		scrollContainerRef
	};
}




function Carousel({ children, className }: { children: React.ReactNode; className?: string }) {
	// Create the scroll state once at the top level
	const scrollState = useScroll();

	return (
		<CarouselContext.Provider value={scrollState}>
			<div className={cn(
				"mt-12 relative w-screen left-1/2 right-1/2 -ml-[50vw] -mr-[50vw]", 
				className
			)}>
				{children}
			</div>
		</CarouselContext.Provider>
	);
}




function CarouselContent({
	children, 
	className, 
}: {
	children: React.ReactNode;
	className?: string;
}) {
	// Get the shared scroll state from context
	const scrollState = React.useContext(CarouselContext);
	
	if (!scrollState) {
		throw new Error('CarouselContent must be used within a Carousel');
	}

	const { scrollContainerRef } = scrollState;

	return (
		<div 
			ref={scrollContainerRef as React.RefObject<HTMLDivElement>}
			className={cn(
				`py-1 overflow-x-scroll overflow-y-hidden overscroll-x-contain snap-always snap-x snap-mandatory [scrollbar-width:none] 
					[-ms-overflow-style:none] 
					[&::-webkit-scrollbar]:hidden
				`, 
				className
			)}
		>
			<div className="grid grid-flow-col gap-[var(--carousel-gap)] min-w-fit before:content-[''] before:block before:m-0 before:min-w-[max(calc(var(--container-padding)-var(--carousel-gap)),calc(50vw-((var(--container-max-width)/2)-(var(--container-padding)-var(--carousel-gap)))))] after:content-[''] after:block after:m-0 after:min-w-[max(calc(var(--container-padding)-var(--carousel-gap)),calc(50vw-((var(--container-max-width)/2)-(var(--container-padding)-var(--carousel-gap)))))]">
				{children}
			</div>
		</div>
	);
}





function CarouselControls() {
	// Get the shared scroll state from context
	const scrollState = React.useContext(CarouselContext);
	
	if (!scrollState) {
		throw new Error('CarouselControls must be used within a Carousel');
	}

	const { 
		scrollPrev, 
		scrollNext, 
		canScrollPrev, 
		canScrollNext
	} = scrollState;

	const button = "w-12 h-12 rounded-full bg-white border border-ink/10 flex items-center justify-center transition-[transform,border-color,opacity] duration-200 ease-soft";

	return (
		<div className="flex justify-center gap-2 mt-8">
			<button
				onClick={scrollPrev}
				disabled={!canScrollPrev}
				className={`${button} ${
					canScrollPrev
						? 'hover:border-sky/40 active:scale-[0.97]'
						: 'opacity-40 cursor-not-allowed'
				}`}
				aria-label="Previous slide"
			>
				<ArrowLeft className="w-5 h-5 text-ink" />
			</button>

			<button
				onClick={scrollNext}
				disabled={!canScrollNext}
				className={`${button} ${
					canScrollNext
						? 'hover:border-sky/40 active:scale-[0.97]'
						: 'opacity-40 cursor-not-allowed'
				}`}
				aria-label="Next slide"
			>
				<ArrowRight className="w-5 h-5 text-ink" />
			</button>
		</div>
	);
}




export {
    Carousel, 
    CarouselContent, 
    CarouselControls
}



