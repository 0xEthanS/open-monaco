// @/lib/page-tools/accessibility.ts
//
// The Accessibility Audit: what axe-core found on the page in the preview
// (toolAccessibility in services/dev-environment/bridge-script.ts), put
// into words a site owner can act on and grouped by how serious it is.
//
// axe names its rules for developers ("color-contrast", "link-name"). The
// common ones are reworded here; any other keeps axe's own sentence. Plain
// data in, plain data out (tests/unit/page-tools.test.ts).




export type Impact = "critical" | "serious" | "moderate" | "minor";

export const IMPACTS: Impact[] = ["critical", "serious", "moderate", "minor"];

export const IMPACT_LABELS: Record<Impact, string> = {
	critical: "Critical",
	serious: "Serious",
	moderate: "Moderate",
	minor: "Minor",
};


export type AccessibilityFinding = {
	// axe's rule: "image-alt".
	rule: string;
	impact: Impact;
	// axe's own sentence, used when the rule is not one reworded here.
	help: string;
	// Its place in the preview's list of elements, or -1 when the element
	// could not be found again (it cannot be shown or selected).
	index: number;
	tag: string;
	// What it says: "Book a visit" (button).
	label: string;
	html: string;
};

export type AccessibilityResult = {
	// False while the checker is still being put into the site's sandbox.
	ready: boolean;
	failed: boolean;
	path: string;
	// How many there are; findings holds at most the first 150.
	total: number;
	findings: AccessibilityFinding[];
};


const text = (value: unknown, most: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, most) : "");




// What the preview sent, checked. Null when it is not an answer at all.
export function readAccessibility(raw: unknown): AccessibilityResult | null {


	if (!raw || typeof raw !== "object") {
		return null;
	}
	const data = raw as Record<string, unknown>;
	if (data.ready !== true) {
		return { ready: false, failed: false, path: "/", total: 0, findings: [] };
	}


	const findings: AccessibilityFinding[] = [];
	for (const item of Array.isArray(data.findings) ? data.findings.slice(0, 150) : []) {
		if (!item || typeof item !== "object") {
			continue;
		}
		const from = item as Record<string, unknown>;
		const rule = text(from.rule, 80);
		if (!/^[a-z0-9-]+$/.test(rule)) {
			continue;
		}
		const impact = IMPACTS.includes(from.impact as Impact) ? (from.impact as Impact) : "minor";
		findings.push({
			rule,
			impact,
			help: text(from.help, 200),
			index: Number.isInteger(from.index) && (from.index as number) >= 0 ? (from.index as number) : -1,
			tag: text(from.tag, 30).toLowerCase(),
			label: text(from.label, 120),
			html: text(from.html, 220),
		});
	}


	const path = text(data.path, 500);
	const total = typeof data.total === "number" && Number.isFinite(data.total) ? Math.max(Math.round(data.total), findings.length) : findings.length;
	return { ready: true, failed: data.failed === true, path: path.startsWith("/") ? path : "/", total, findings };


}




// How a finding is put right:
//   alt       an image's alt text: the card on the page edits it (no credits)
//   colors    the colour picker, on that element
//   assistant a request to the assistant
export type AccessibilityFix = "alt" | "colors" | "assistant";

type Rule = {
	title: string;
	why: string;
	fix: AccessibilityFix;
	// The request, for "assistant" (and as the fallback for the others).
	ask: string;
};

const RULES: Record<string, Rule> = {
	"image-alt": {
		title: "Image with no description",
		why: "Someone using a screen reader hears nothing for this image, and search engines cannot tell what it shows.",
		fix: "alt",
		ask: "Add alt text that describes the selected image.",
	},
	"input-image-alt": {
		title: "Image button with no description",
		why: "A screen reader cannot say what this button does.",
		fix: "assistant",
		ask: "Add alt text to the selected image button that says what it does.",
	},
	"role-img-alt": {
		title: "Image with no description",
		why: "Someone using a screen reader hears nothing for this image.",
		fix: "assistant",
		ask: "Give the selected image a text description (an aria-label).",
	},
	"svg-img-alt": {
		title: "Image with no description",
		why: "Someone using a screen reader hears nothing for this image.",
		fix: "assistant",
		ask: "Give the selected SVG image a text description (a title or an aria-label).",
	},
	"color-contrast": {
		title: "Text that is hard to read",
		why: "The text and its background are too close in colour for many people to read comfortably.",
		fix: "colors",
		ask: "The selected text is hard to read against its background. Change its colour so the contrast is at least 4.5 to 1, staying close to the site's colours.",
	},
	"link-name": {
		title: "Link with no text",
		why: "A screen reader says only \"link\", so there is no telling where it goes. Usually it is an icon or a picture with nothing to read.",
		fix: "assistant",
		ask: "The selected link has no text a screen reader can read. Add an aria-label that says where it goes.",
	},
	"button-name": {
		title: "Button with no text",
		why: "A screen reader says only \"button\", so there is no telling what it does. Usually it is an icon with nothing to read.",
		fix: "assistant",
		ask: "The selected button has no text a screen reader can read. Add an aria-label that says what it does.",
	},
	"label": {
		title: "Form field with no label",
		why: "A screen reader cannot say what to type here, and clicking the field's name does not put the cursor in it.",
		fix: "assistant",
		ask: "The selected form field has no label. Give it one that is tied to the field.",
	},
	"select-name": {
		title: "Dropdown with no label",
		why: "A screen reader cannot say what this choice is for.",
		fix: "assistant",
		ask: "The selected dropdown has no label. Give it one that is tied to the field.",
	},
	"html-has-lang": {
		title: "The page does not say what language it is in",
		why: "Screen readers guess the language and may read the page with the wrong pronunciation.",
		fix: "assistant",
		ask: "Set the language of the site's pages (the lang attribute on the html element).",
	},
	"html-lang-valid": {
		title: "The page's language is not a real one",
		why: "Screen readers may read the page with the wrong pronunciation.",
		fix: "assistant",
		ask: "The lang attribute on the html element is not a valid language code. Correct it.",
	},
	"document-title": {
		title: "The page has no title",
		why: "The browser tab is blank and a screen reader cannot say which page this is.",
		fix: "assistant",
		ask: "Give this page a title.",
	},
	"frame-title": {
		title: "Embedded content with no name",
		why: "A screen reader cannot say what this embedded map, video or form is before going into it.",
		fix: "assistant",
		ask: "The selected embedded frame has no title. Add a title attribute that says what it is.",
	},
	"meta-viewport": {
		title: "Zooming is turned off",
		why: "People who need larger text cannot pinch to zoom on a phone.",
		fix: "assistant",
		ask: "The site stops people zooming on a phone. Remove user-scalable=no and any maximum-scale below 5 from the viewport settings.",
	},
	"list": {
		title: "A list that is not built as one",
		why: "A screen reader cannot say how many items there are or move between them.",
		fix: "assistant",
		ask: "The selected list is not marked up correctly. Make every item in it a proper list item.",
	},
	"listitem": {
		title: "A list item outside a list",
		why: "A screen reader cannot tell it belongs to a list.",
		fix: "assistant",
		ask: "The selected list item is not inside a list. Put it in one.",
	},
	"nested-interactive": {
		title: "A button or link inside another",
		why: "Keyboards and screen readers cannot reach the inner one reliably.",
		fix: "assistant",
		ask: "The selected element is a button or link with another one inside it. Separate them, and keep it looking the same.",
	},
	"aria-hidden-focus": {
		title: "Something hidden that can still be tabbed to",
		why: "Keyboard users land on something a screen reader says nothing about.",
		fix: "assistant",
		ask: "The selected element is hidden from screen readers but can still take the keyboard focus. Make the two agree.",
	},
	"duplicate-id-aria": {
		title: "Two parts of the page share one name",
		why: "A label or description may be read for the wrong field.",
		fix: "assistant",
		ask: "The selected element's id is used more than once on the page. Make each id unique and keep labels pointing at the right element.",
	},
	"link-in-text-block": {
		title: "Link that only its colour sets apart",
		why: "People who cannot tell the colours apart cannot see that it is a link.",
		fix: "assistant",
		ask: "The selected link is told apart from the text around it by colour alone. Underline it.",
	},
};


// A finding in words. For a rule not reworded above, axe's own sentence.
export function accessibilityWords(finding: Pick<AccessibilityFinding, "rule" | "help">): Rule {
	const rule = RULES[finding.rule];
	if (rule) {
		return rule;
	}
	const help = finding.help || finding.rule.replace(/-/g, " ");
	return {
		title: help.charAt(0).toUpperCase() + help.slice(1),
		why: "An automated check flagged this against the accessibility guidelines (WCAG).",
		fix: "assistant",
		ask: `Fix this accessibility problem on the selected element: ${help} (the check is called "${finding.rule}").`,
	};
}




export type AccessibilityGroup = {
	impact: Impact;
	// One per rule, most findings first.
	rules: { rule: string; words: Rule; findings: AccessibilityFinding[] }[];
	count: number;
};

// Grouped by how serious, then by rule. Groups with nothing are left out.
export function groupAccessibility(findings: AccessibilityFinding[]): AccessibilityGroup[] {
	return IMPACTS
		.map((impact) => {
			const mine = findings.filter((finding) => finding.impact === impact);
			const byRule = new Map<string, AccessibilityFinding[]>();
			for (const finding of mine) {
				byRule.set(finding.rule, [...(byRule.get(finding.rule) ?? []), finding]);
			}
			const rules = [...byRule.entries()]
				.map(([rule, list]) => ({ rule, words: accessibilityWords(list[0]), findings: list }))
				.sort((a, b) => b.findings.length - a.findings.length);
			return { impact, rules, count: mine.length };
		})
		.filter((group) => group.count > 0);
}
