// components/figures/typewriter.tsx
'use client';

import { useEffect, useRef } from 'react';




export type TypewriterMode = 'night' | 'day' | 'system';

type TypewriterProps = {
	/** night = dark with glow, day = light, system = follow the visitor's OS setting */
	mode?: TypewriterMode;
};

const THEME: Record<TypewriterMode, 'dark' | 'light' | null> = {
	night: 'dark',
	day: 'light',
	system: null,
};

// #2596be


export function Typewriter({ mode = 'night' }: TypewriterProps) {
	const ref = useRef<HTMLIFrameElement>(null);

	// The first mode goes into the URL so the figure paints in the right theme
	// with no flash. Later changes are applied live, so the iframe never reloads
	// and whatever has been typed stays on the paper.
	const initialSrc = useRef(`/figures/typewriter.html?mode=${mode}`).current;

	const applyMode = () => {
		const root = ref.current?.contentDocument?.documentElement;
		if (!root) return;
		const theme = THEME[mode];
		if (theme) root.dataset.theme = theme;
		else delete root.dataset.theme;
	};

	useEffect(applyMode, [mode]);

	return (
		<iframe
			ref={ref}
			src={initialSrc}
			title="Interactive typewriter"
			onLoad={() => {
				applyMode();
				ref.current?.contentWindow?.focus();
			}}
			style={{ width: '100%', aspectRatio: '1 / 1', border: 0, display: 'block' }}
		/>
	);
}



