// @/lib/colors.ts
//
// Colour maths for the editor's colour picker: reading a colour however a
// page states it, converting between the forms the picker works in, telling
// whether text can be read against its background, and writing a colour
// change out in words for the assistant.
//
// Everything here is plain arithmetic on strings and numbers: no DOM, no
// React, so it can be tested (tests/unit/colors.test.ts) and used on either
// side.
//
// One form is used everywhere outside this file: "#RRGGBB", upper case.
// A colour's transparency is dropped (the picker edits solid colours).




export type Rgb = { r: number; g: number; b: number };
// h: 0-360, s and v: 0-100.
export type Hsv = { h: number; s: number; v: number };


const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));




// A colour as a page or a person writes it, as numbers. Understands #RGB,
// #RRGGBB (and their forms with transparency), rgb() / rgba() with commas or
// spaces, and percentages in them. Null for anything else, and for a colour
// that is mostly see-through (alpha under a half), which is no colour to
// start an edit from.
export function parseColor(input: string | null | undefined): Rgb | null {


	if (typeof input !== "string") {
		return null;
	}
	const text = input.trim().toLowerCase();


	const hex = /^#([0-9a-f]{3,8})$/.exec(text)?.[1];
	if (hex && [3, 4, 6, 8].includes(hex.length)) {
		const wide = hex.length <= 4 ? hex.split("").map((digit) => digit + digit).join("") : hex;
		if (wide.length === 8 && parseInt(wide.slice(6, 8), 16) / 255 < 0.5) {
			return null;
		}
		return {
			r: parseInt(wide.slice(0, 2), 16),
			g: parseInt(wide.slice(2, 4), 16),
			b: parseInt(wide.slice(4, 6), 16),
		};
	}


	const call = /^rgba?\(([^)]+)\)$/.exec(text)?.[1];
	if (call) {
		const parts = call.split(/[\s,/]+/).filter(Boolean);
		if (parts.length < 3) {
			return null;
		}
		const channel = (part: string) => (part.endsWith("%") ? (parseFloat(part) / 100) * 255 : parseFloat(part));
		const [r, g, b] = parts.slice(0, 3).map(channel);
		if (![r, g, b].every(Number.isFinite)) {
			return null;
		}
		if (parts[3] !== undefined) {
			const alpha = parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
			if (Number.isFinite(alpha) && alpha < 0.5) {
				return null;
			}
		}
		return { r: Math.round(clamp(r, 0, 255)), g: Math.round(clamp(g, 0, 255)), b: Math.round(clamp(b, 0, 255)) };
	}


	return null;


}


export function rgbToHex({ r, g, b }: Rgb): string {
	const pair = (value: number) => Math.round(clamp(value, 0, 255)).toString(16).padStart(2, "0");
	return `#${pair(r)}${pair(g)}${pair(b)}`.toUpperCase();
}


// Any colour parseColor understands, as "#RRGGBB". Null when it is not one.
export function toHex(input: string | null | undefined): string | null {
	const rgb = parseColor(input);
	return rgb ? rgbToHex(rgb) : null;
}




// The picker's square is saturation across and brightness down, with the
// hue on its own slider: HSV, which is what makes the square's top-right
// corner the pure colour.
export function rgbToHsv({ r, g, b }: Rgb): Hsv {
	const red = r / 255;
	const green = g / 255;
	const blue = b / 255;
	const max = Math.max(red, green, blue);
	const min = Math.min(red, green, blue);
	const delta = max - min;
	let h = 0;
	if (delta !== 0) {
		if (max === red) {
			h = ((green - blue) / delta) % 6;
		} else if (max === green) {
			h = (blue - red) / delta + 2;
		} else {
			h = (red - green) / delta + 4;
		}
		h *= 60;
		if (h < 0) {
			h += 360;
		}
	}
	return { h, s: max === 0 ? 0 : (delta / max) * 100, v: max * 100 };
}


export function hsvToRgb({ h, s, v }: Hsv): Rgb {
	const saturation = clamp(s, 0, 100) / 100;
	const value = clamp(v, 0, 100) / 100;
	const hue = ((h % 360) + 360) % 360;
	const chroma = value * saturation;
	const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
	const m = value - chroma;
	const [red, green, blue] =
		hue < 60 ? [chroma, x, 0]
		: hue < 120 ? [x, chroma, 0]
		: hue < 180 ? [0, chroma, x]
		: hue < 240 ? [0, x, chroma]
		: hue < 300 ? [x, 0, chroma]
		: [chroma, 0, x];
	return { r: Math.round((red + m) * 255), g: Math.round((green + m) * 255), b: Math.round((blue + m) * 255) };
}


export function hexToHsv(hex: string): Hsv {
	return rgbToHsv(parseColor(hex) ?? { r: 0, g: 0, b: 0 });
}


export function hsvToHex(hsv: Hsv): string {
	return rgbToHex(hsvToRgb(hsv));
}




// How strongly two colours stand apart, as the accessibility guidelines
// measure it: 1 (the same) to 21 (black on white).
export function contrastRatio(first: string, second: string): number | null {
	const a = parseColor(first);
	const b = parseColor(second);
	if (!a || !b) {
		return null;
	}
	const luminance = ({ r, g, b: blue }: Rgb) => {
		const linear = (value: number) => {
			const channel = value / 255;
			return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
		};
		return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(blue);
	};
	const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (lighter + 0.05) / (darker + 0.05);
}


// Body text needs 4.5 to be comfortably readable (WCAG AA). Under that the
// picker says so; it never refuses a colour.
export const READABLE_CONTRAST = 4.5;

export function hardToRead(text: string | null | undefined, background: string | null | undefined): boolean {
	if (!text || !background) {
		return false;
	}
	const ratio = contrastRatio(text, background);
	return ratio !== null && ratio < READABLE_CONTRAST;
}






// A colour's everyday name, for showing beside its code: most people cannot
// read "#2563EB", and "Blue" is enough to know which one is meant. A dozen
// names with "light" and "dark" in front; it is a label, not a measurement.
export function colorName(input: string | null | undefined): string {


	const rgb = parseColor(input);
	if (!rgb) {
		return "";
	}
	const { h, s, v } = rgbToHsv(rgb);


	// Hardly any colour in it: white, black or a grey.
	if (s < 10) {
		if (v > 93) {
			return "White";
		}
		if (v < 14) {
			return "Black";
		}
		return v > 68 ? "Light grey" : v < 38 ? "Dark grey" : "Grey";
	}
	if (v < 12) {
		return "Black";
	}


	const hue =
		h < 15 || h >= 345 ? "Red"
		: h < 42 ? "Orange"
		: h < 68 ? "Yellow"
		: h < 160 ? "Green"
		: h < 195 ? "Teal"
		: h < 255 ? "Blue"
		: h < 290 ? "Purple"
		: "Pink";


	// A dark orange is what people call brown.
	if (hue === "Orange" && v < 62) {
		return v < 35 ? "Dark brown" : "Brown";
	}
	if (v < 45) {
		return `Dark ${hue.toLowerCase()}`;
	}
	if (s < 38 && v > 80) {
		return `Light ${hue.toLowerCase()}`;
	}
	return hue;


}


// "Blue #2563EB".
export function colorLabel(input: string | null | undefined): string {
	const hex = toHex(input);
	return hex ? `${colorName(hex)} ${hex}` : "";
}


// Whether two colours are the same to the eye: the editor asked for one and
// reads back what the page now shows, and a browser may round a channel by a
// step or two on the way (a colour written as oklch(), or mixed).
export function sameColor(first: string | null | undefined, second: string | null | undefined, tolerance: number = 3): boolean {
	const a = parseColor(first);
	const b = parseColor(second);
	if (!a || !b) {
		return false;
	}
	return Math.abs(a.r - b.r) <= tolerance && Math.abs(a.g - b.g) <= tolerance && Math.abs(a.b - b.b) <= tolerance;
}






// ============================================
// A colour change, in words
// ============================================
// What the picker produces goes to the assistant as sentences in the user's
// own message: the user sees exactly what was asked, the chat's history
// keeps it, and nothing new has to travel beside the message. The wording is
// fixed, because ai/tools/harness-prompt.ts looks for it (COLOR_CHANGE_MARK,
// CHOSEN_COLOR_MARK) to add what the assistant should know about a colour
// change; tests/unit/colors.test.ts holds the two together.


export type ColorProperty = "text" | "background" | "border";

export const COLOR_PROPERTIES: ColorProperty[] = ["text", "background", "border"];

// What each is called in the editor, and in the sentence.
export const COLOR_LABELS: Record<ColorProperty, string> = {
	text: "Text",
	background: "Background",
	border: "Border",
};


export type ColorChange = {
	property: ColorProperty;
	// Null when the element had no colour of that kind to start from.
	from: string | null;
	to: string;
};


// "Change the background colour of the selected element from #D2202F to #1D4ED8."
export function colorChangeSentence(change: ColorChange): string {
	const what = COLOR_LABELS[change.property].toLowerCase();
	return change.from
		? `Change the ${what} colour of the selected element from ${change.from} to ${change.to}.`
		: `Change the ${what} colour of the selected element to ${change.to}.`;
}


// "Use this colour: #1D4ED8." / "Use these colours: #1D4ED8, #F6BB06."
export function chosenColorsSentence(colors: string[]): string {
	if (colors.length === 0) {
		return "";
	}
	return colors.length === 1 ? `Use this colour: ${colors[0]}.` : `Use these colours: ${colors.join(", ")}.`;
}


// What the bar above the message box says while a change is waiting:
// "Background: Teal → Blue".
export function colorChangeSummary(change: ColorChange): string {
	const to = colorName(change.to);
	return change.from ? `${COLOR_LABELS[change.property]}: ${colorName(change.from)} → ${to}` : `${COLOR_LABELS[change.property]}: ${to}`;
}


// A second request, for a change that did not show in the preview. The
// selection is gone by then, so the element is named by what it says.
export function colorRetrySentence(change: ColorChange, picked: string): string {
	const what = COLOR_LABELS[change.property].toLowerCase();
	const where = picked ? ` of ${picked}` : " of the element I selected before";
	return change.from
		? `That did not show: the ${what} colour${where} is still ${change.from} in the preview. Change it so that it shows ${change.to}.`
		: `That did not show in the preview. Change the ${what} colour${where} so that it shows ${change.to}.`;
}


// Which of the changes asked for the page now shows, given the element's
// colours read back after the run. Null when they could not be read (the
// page rebuilt the element, so there is nothing to compare).
export function colorChangesShown(changes: ColorChange[], now: Partial<Record<ColorProperty, string | null>> | null | undefined): boolean | null {
	if (!now) {
		return null;
	}
	return changes.every((change) => sameColor(now[change.property], change.to));
}


// The message that goes out: what the user typed, then the colour changes,
// then any colours they picked to refer to. Any part may be missing.
export function withColors(typed: string, changes: ColorChange[], chosen: string[]): string {
	return [typed.trim(), ...changes.map(colorChangeSentence), chosenColorsSentence(chosen)].filter(Boolean).join("\n\n");
}
