// @/lib/page-tools/layout-shift.ts
//
// The Layout Shift tool: which parts of the page moved by themselves after
// it started loading, and how much each one counts towards the page's
// score (Cumulative Layout Shift, one of Google's Core Web Vitals).
//
// The browser's own record of the shifts is collected inside the preview
// (toolLayoutShift in services/dev-environment/bridge-script.ts). The
// score, each element's share of it and the likely cause are worked out
// here. Plain data in, plain data out (tests/unit/page-tools.test.ts).
//
// The preview is the site running in development, so the number is a
// guide: the same elements shift on the live site, by a similar amount.




export type ShiftRect = { x: number; y: number; width: number; height: number };

export type ShiftEntry = {
	// The browser's score for this one shift.
	value: number;
	// Milliseconds since the page started loading.
	time: number;
	// Within half a second of a click or a key: not counted (the page is
	// allowed to move when the person does something).
	input: boolean;
	sources: { index: number; from: ShiftRect; to: ShiftRect }[];
};

export type ShiftElement = {
	tag: string;
	label: string;
	html: string;
	// An image, video or embedded frame.
	image: boolean;
	// It has its size set (width and height, or an aspect ratio).
	sized: boolean;
};

export type LayoutShiftResult = {
	// False in a browser that does not report shifts (Safari, Firefox).
	supported: boolean;
	path: string;
	entries: ShiftEntry[];
	elements: ShiftElement[];
};


const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const text = (value: unknown, most: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, most) : "");

function rect(raw: unknown): ShiftRect {
	const from = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	return { x: number(from.x), y: number(from.y), width: Math.max(number(from.width), 0), height: Math.max(number(from.height), 0) };
}




// What the preview sent, checked. Null when it is not an answer at all.
export function readLayoutShift(raw: unknown): LayoutShiftResult | null {


	if (!raw || typeof raw !== "object") {
		return null;
	}
	const data = raw as Record<string, unknown>;


	const elements: ShiftElement[] = [];
	for (const item of Array.isArray(data.elements) ? data.elements.slice(0, 300) : []) {
		const from = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
		elements.push({
			tag: text(from.tag, 30).toLowerCase(),
			label: text(from.label, 120),
			html: text(from.html, 220),
			image: from.image === true,
			sized: from.sized !== false,
		});
	}


	const entries: ShiftEntry[] = [];
	for (const item of Array.isArray(data.entries) ? data.entries.slice(0, 300) : []) {
		const from = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
		const sources: ShiftEntry["sources"] = [];
		for (const source of Array.isArray(from.sources) ? from.sources.slice(0, 20) : []) {
			const s = (source && typeof source === "object" ? source : {}) as Record<string, unknown>;
			if (Number.isInteger(s.index) && (s.index as number) >= 0 && (s.index as number) < elements.length) {
				sources.push({ index: s.index as number, from: rect(s.from), to: rect(s.to) });
			}
		}
		entries.push({ value: Math.max(number(from.value), 0), time: Math.max(number(from.time), 0), input: from.input === true, sources });
	}


	const path = text(data.path, 500);
	return { supported: data.supported === true, path: path.startsWith("/") ? path : "/", entries, elements };


}




// The page's score, as Google counts it: shifts less than a second apart
// form a burst (at most five seconds long), and the score is the worst
// burst. Shifts right after a click or a key are left out.
export function layoutShiftScore(entries: ShiftEntry[]): number {
	const counted = entries.filter((entry) => !entry.input).sort((a, b) => a.time - b.time);
	let worst = 0;
	let burst = 0;
	let burstStart = 0;
	let last = 0;
	for (const entry of counted) {
		if (burst > 0 && entry.time - last < 1000 && entry.time - burstStart < 5000) {
			burst += entry.value;
		} else {
			burst = entry.value;
			burstStart = entry.time;
		}
		last = entry.time;
		worst = Math.max(worst, burst);
	}
	return worst;
}


// Google's own lines: up to 0.1 is good, over 0.25 is poor.
export type ShiftRating = "good" | "needs-improvement" | "poor";

export function layoutShiftRating(score: number): ShiftRating {
	return score <= 0.1 ? "good" : score <= 0.25 ? "needs-improvement" : "poor";
}

export const SHIFT_RATING_LABELS: Record<ShiftRating, string> = {
	"good": "Good",
	"needs-improvement": "Needs improvement",
	"poor": "Poor",
};




// Why an element moved, as far as can be told from how it moved:
//   image-size  an image (or video, or frame) with no size set: the page
//               did not know how much room to leave until it loaded
//   appeared    it was not there, then it was: content put in late
//   resized     it stayed where it was and changed size: usually text
//               redrawn when the site's font arrived
//   pushed      it moved without changing: something above it grew
export type ShiftCause = "image-size" | "appeared" | "resized" | "pushed";

export const SHIFT_CAUSES: Record<ShiftCause, { title: string; ask: string }> = {
	"image-size": {
		title: "It has no size set, so the page did not know how much room to leave for it until it loaded.",
		ask: "The selected image shifts the page when it loads because it has no size set. Give it a width and height (or an aspect ratio) so its space is reserved, and keep it looking the same.",
	},
	"appeared": {
		title: "It was added after the page had already been drawn, and pushed other things out of the way.",
		ask: "The selected element appears after the page has loaded and shifts the layout. Reserve its space from the start so nothing moves, and keep it looking the same.",
	},
	"resized": {
		title: "It changed size after it was drawn. With text this is usually the site's font arriving late.",
		ask: "The selected element changes size after the page loads and shifts the layout (probably the web font arriving late). Stop the shift, for example with a fallback font that matches the web font's size, and keep it looking the same.",
	},
	"pushed": {
		title: "Something above it changed size or appeared, and pushed it.",
		ask: "The selected element is pushed out of place after the page loads because something above it changes size. Find what does and reserve its space, and keep the page looking the same.",
	},
};


export type ShiftedElement = ShiftElement & {
	// Its place in the preview's list (for showing, selecting, replaying).
	index: number;
	// Its part of the page's score, and that as a share (0 to 1).
	score: number;
	share: number;
	cause: ShiftCause;
	// Its largest move, for the replay.
	from: ShiftRect;
	to: ShiftRect;
};


const area = (r: ShiftRect) => r.width * r.height;
const moved = (from: ShiftRect, to: ShiftRect) => Math.abs(from.x - to.x) + Math.abs(from.y - to.y) + Math.abs(from.width - to.width) + Math.abs(from.height - to.height);


function causeOf(element: ShiftElement, from: ShiftRect, to: ShiftRect): ShiftCause {
	if (element.image && !element.sized) {
		return "image-size";
	}
	if (area(from) === 0 && area(to) > 0) {
		return "appeared";
	}
	const samePlace = Math.abs(from.x - to.x) < 1 && Math.abs(from.y - to.y) < 1;
	const sameSize = Math.abs(from.width - to.width) < 1 && Math.abs(from.height - to.height) < 1;
	return samePlace && !sameSize ? "resized" : "pushed";
}


// Each element that moved, with its part of the score, most first. The
// browser scores a whole shift, not each element in it, so a shift's score
// is divided among its elements by how large they are and how far they went.
export function shiftedElements(result: LayoutShiftResult): ShiftedElement[] {


	const totals = new Map<number, { score: number; from: ShiftRect; to: ShiftRect; far: number }>();
	let all = 0;


	for (const entry of result.entries) {
		if (entry.input || entry.sources.length === 0) {
			continue;
		}
		const weights = entry.sources.map((source) => Math.max(area(source.to), area(source.from), 1) * Math.max(moved(source.from, source.to), 1));
		const sum = weights.reduce((a, b) => a + b, 0);
		entry.sources.forEach((source, i) => {
			const part = entry.value * (weights[i] / sum);
			const far = moved(source.from, source.to);
			const current = totals.get(source.index);
			if (!current) {
				totals.set(source.index, { score: part, from: source.from, to: source.to, far });
			} else {
				current.score += part;
				if (far > current.far) {
					current.from = source.from;
					current.to = source.to;
					current.far = far;
				}
			}
			all += part;
		});
	}


	return [...totals.entries()]
		.map(([index, total]) => ({
			...result.elements[index],
			index,
			score: total.score,
			share: all > 0 ? total.score / all : 0,
			cause: causeOf(result.elements[index], total.from, total.to),
			from: total.from,
			to: total.to,
		}))
		.sort((a, b) => b.score - a.score);


}
