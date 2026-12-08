// @/app/layout.tsx file

import type { Metadata } from "next";
import { 
	Geist, 
	Geist_Mono, 
	Inter, 
	Instrument_Serif, 
	JetBrains_Mono, 
} from "next/font/google";
import { Toaster } from "sonner";
import { ThemeProvider } from "@/components/theme-provider";

import "./globals.css";


import { SessionProvider } from "next-auth/react";





export const metadata: Metadata = {
	metadataBase: new URL("https://www.pawpawlabs.com/"),
	title: "PawPaw Labs",
	description: "Crafting Magical Experiences",
	openGraph: {
		title: "PawPaw Labs",
		description: "Crafting Magical Experiences",
		url: "https://www.pawpawlabs.com/",
		siteName: "PawPaw Labs",
		locale: "en_US",
		type: "website",
	},
};




export const viewport = {
	maximumScale: 1, // Disable auto-zoom on mobile Safari
};




const geist = Geist({
	subsets: ["latin"],
	display: "swap",
	variable: "--font-geist",
});

const geistMono = Geist_Mono({
	subsets: ["latin"],
	display: "swap",
	variable: "--font-geist-mono",
});

// The dashboard's typeface (designs/modal/design.md). The public pages use Geist.
const inter = Inter({
	subsets: ["latin"],
	display: "swap",
	variable: "--font-inter",
});

const serif = Instrument_Serif({ 
	weight: "400", 
	subsets: ["latin"], 
	variable: "--font-serif" 
});

const mono = JetBrains_Mono({ 
	subsets: ["latin"], 
	variable: "--font-mono" 
});






const LIGHT_THEME_COLOR = "hsl(0 0% 100%)";

const DARK_THEME_COLOR = "hsl(240deg 10% 3.92%)";

const THEME_COLOR_SCRIPT = `\
(function() {
	var html = document.documentElement;
	var meta = document.querySelector('meta[name="theme-color"]');
	if (!meta) {
		meta = document.createElement('meta');
		meta.setAttribute('name', 'theme-color');
		document.head.appendChild(meta);
	}
	function updateThemeColor() {
		var isDark = html.classList.contains('dark');
		meta.setAttribute('content', isDark ? '${DARK_THEME_COLOR}' : '${LIGHT_THEME_COLOR}');
	}
	var observer = new MutationObserver(updateThemeColor);
	observer.observe(html, { attributes: true, attributeFilter: ['class'] });
	updateThemeColor();
})();`;






export default function RootLayout({
	children,
}: Readonly<{
	children: React.ReactNode;
}>) {
	return (
		<html
			className={`${geist.variable} ${geistMono.variable} ${inter.variable} ${serif.variable} ${mono.variable}`}
			// `next-themes` injects an extra classname to the body element to avoid
			// visual flicker before hydration. Hence the `suppressHydrationWarning`
			// prop is necessary to avoid the React hydration mismatch warning.
			// https://github.com/pacocoursey/next-themes?tab=readme-ov-file#with-app
			lang="en"
			suppressHydrationWarning
		>
			<head>
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: "Required"
					dangerouslySetInnerHTML={{
						__html: THEME_COLOR_SCRIPT,
					}}
				/>
			</head>
			<body className="antialiased">
				<ThemeProvider
					attribute="class"
					defaultTheme="system"
					disableTransitionOnChange
					enableSystem
				>
					
					
					<Toaster position="top-center" />
					
					
					<SessionProvider>
						{children}
					</SessionProvider>


				</ThemeProvider>
			</body>
		</html>
	);
}







