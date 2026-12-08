// @/ai/tools/harness-prompt.ts
//
// What the assistant that edits a site (opencode, in the site's sandbox) is
// told with a request: the user's words, what they selected in the preview
// (an element, a whole section, or a place for a new section), any images
// they attached, and what the assistant may and may not touch.
//
// Kept apart from ai/tools/harness-interface.ts, which runs the assistant,
// so that this file depends on nothing and tests/unit/harness-prompt.test.ts
// can load it.






export type HarnessSourceLocation = {
	fileName?: string;
	lineNumber?: number;
	columnNumber?: number;
	componentName?: string;
} | null | undefined;




// The fixed wording of what the message box's colour picker adds to a
// message (colorChangeSentence and chosenColorsSentence in lib/colors.ts,
// which this file cannot import: it depends on nothing).
// tests/unit/colors.test.ts checks the sentences against these.
export const COLOR_CHANGE_MARK = /Change the (text|background|border) colour of the selected element (from #[0-9A-Fa-f]{6} )?to #[0-9A-Fa-f]{6}\./;
export const CHOSEN_COLOR_MARK = /Use (this colour|these colours): #[0-9A-Fa-f]{6}/;


// Builds the opencode prompt from the user's chat message plus the element
// they selected in the live preview (react-grab snippet + source location).
export function buildHarnessPrompt(
	{
		message,
		selectedCodeSnippet,
		selectedSourceLocation,
	}: {
		message: any;
		selectedCodeSnippet: string | undefined;
		selectedSourceLocation: HarnessSourceLocation;
	}
) {


	const userRequest = (message?.parts ?? [])
		.filter((part: any) => part?.type === "text" && typeof part.text === "string")
		.map((part: any) => part.text)
		.join("\n")
		.trim();


	const sections = [userRequest];


	// A whole section picked in Sections mode describes itself in words
	// (where it is on the page, its outermost element, an outline of what is
	// in it), starting with "Page section": it is not markup to search for.
	// A place for a new section, chosen with Sections mode's "+": the two
	// sections it is between, described in words (bridge-script.ts).
	if (selectedCodeSnippet && selectedCodeSnippet.startsWith("New section position")) {
		sections.push([
			"The user chose a place on a page, in the live preview of the site, for a NEW section. Build the section they describe and put it exactly there. This describes the place, not code:",
			"<new_section_position>",
			selectedCodeSnippet,
			"</new_section_position>",
			"How to add it:",
			"- Find how this page is built before writing anything. Some pages are ordinary page files made of components; others are drawn from a data file that holds the page's saved markup (follow the route to the page's content file). Add the section the way that page is built, next to the sections named above.",
			"- Make it look like part of this site: take the fonts, colours, spacing, widths, heading styles and button styles from the neighbouring sections, and reuse the site's existing components and classes where the page uses them.",
			"- It must work on phones as well as wide screens.",
			"- Use only what the user gave you and what the site already says. Do not invent facts about the business (years, licences, prices, awards, names, quotes, statistics). Where something is needed and you do not have it, write an obvious placeholder in square brackets, such as [customer quote], and say in your reply what is still to be filled in.",
			"- Leave every other section of the page exactly as it is.",
		].join("\n"));
	} else if (selectedCodeSnippet && selectedCodeSnippet.startsWith("Page section ")) {
		sections.push(
			`The user selected a whole section of a page in the live preview of the site. The change relates to that section. This is a description of it, not its code: find the section in the site's files from its outermost element, its headings and its place on the page.\n<selected_section>\n${selectedCodeSnippet}\n</selected_section>`
		);
	} else if (selectedCodeSnippet) {
		sections.push(
			`The user selected this element in the live preview of the site. The change relates to it:\n<selected_code_snippet>\n${selectedCodeSnippet}\n</selected_code_snippet>`
		);
	}


	// Images the user attached for the website. The message box has already
	// added each one to the site (its uploads folder and photo library); a
	// file part's name is the image's address there.
	const attachedImages = (message?.parts ?? [])
		.filter((part: any) => part?.type === "file" && typeof part.name === "string" && /^\/[\w./%-]+$/.test(part.name) && !part.name.includes(".."))
		.map((part: any) => part.name as string);
	if (attachedImages.length > 0) {
		sections.push([
			attachedImages.length === 1
				? "The user attached an image for this change. It is already in the site, at this address:"
				: "The user attached images for this change. They are already in the site, at these addresses:",
			"<attached_images>",
			...attachedImages,
			"</attached_images>",
			"Use an image by its address exactly as written. There may be no file for it in the site's folders: the site's images can be kept in separate storage and served at these addresses. Do not look for the file. Do not move, rename, copy or re-create the files.",
			selectedCodeSnippet
				? "If the user wants the selected element's picture replaced, put the attached image there in place of the one it shows now."
				: "Put the image where the user asked.",
			"Give the image alt text that describes what it most likely shows, from the user's words and the file's name, and keep the layout around it intact (the same size constraints and classes as the picture it replaces, or as its neighbours).",
		].join("\n"));
	}


	// A colour picked in the message box's colour picker arrives as a
	// sentence in the user's own message (lib/colors.ts writes it, and the
	// two marks below are its fixed wording). The user chose it by eye, on
	// the element itself, so it is exact; and on these sites a colour is
	// often not the element's own, which is where a colour change goes wrong.
	if (COLOR_CHANGE_MARK.test(userRequest)) {
		sections.push([
			"The user picked a new colour for the selected element with a colour picker, looking at the element itself. About that change:",
			"- Use the colour exactly as written (# and six characters). Do not round it, rename it or swap it for a nearby colour the site already has.",
			"- Change only the colour named (text, background or border). Leave the element's other colours as they are, even if you think another would look better with the new one: the user was shown how the two read together when they chose. If the result may be hard to read, say so in your reply and change nothing more.",
			"- The \"from\" colour is what the browser showed for that element. It may be written another way in the site's files (a name, rgb(), oklch(), a variable, a utility class), or come from a parent or a shared rule. Find the rule that really gives this element that colour before changing anything.",
			"- Change this element only, where that can be done cleanly. If the colour comes from a rule or a component that other elements share, do not quietly change them all: change it for this element, unless the user's words ask for more.",
			"- Make the change the plainest way that is sure to show: set the property itself (color, background-color or border-color) to the new colour, in a rule for this element that is certain to win over the one it has now. Do not do it by redefining a variable for the element and hoping the existing rule picks it up: check how that rule is written first (it may use another variable, a gradient or a mixed colour), and if you cannot be sure, set the property directly.",
			"- The user saw the \"from\" colour in the preview, so the new colour must show wherever the old one did. If the site has light and dark themes and the element has that colour in only one of them, change it there and leave the other; if it has it in both, change both.",
			"- Leave the element's other states as they are (hover, pressed, focus), unless one of them would now be unreadable.",
			"- Before you finish, read back the rules that apply to this element and confirm that the property now resolves to the new colour. Do not say it is done unless you have.",
			"- In your reply, say in plain words what changed, and name anything else on the site that changed colour with it.",
		].join("\n"));
	} else if (CHOSEN_COLOR_MARK.test(userRequest)) {
		sections.push(
			"The user picked a colour with a colour picker for this request. Use it exactly as written (# and six characters): do not round it, rename it or swap it for a nearby colour the site already has."
		);
	}


	if (selectedSourceLocation?.fileName) {
		const { fileName, lineNumber, columnNumber, componentName } = selectedSourceLocation;
		const position = [lineNumber, columnNumber].filter((n) => n !== undefined && n !== null).join(":");
		const component = componentName ? ` (component \`${componentName}\`)` : "";
		sections.push(
			`The selected element is rendered from \`${fileName}${position ? `:${position}` : ""}\`${component}. Start there.`
		);
	}


	sections.push(HARNESS_SCOPE);


	return sections.filter(Boolean).join("\n\n");


}


// What the agent is for, said in every prompt so it declines other work
// instead of attempting it. This is courtesy to the user, not the security
// boundary: anything changed outside the editable part of the site is undone
// after the run whatever the agent does (EDITABLE_PATHS in
// services/dev-environment/config.ts).
export const HARNESS_SCOPE = [
	"<scope>",
	"You are editing a customer's live website on behalf of its owner, who is not a developer.",
	"You may change what visitors see: pages, components, styles, text content and images. Those live under app/, components/, hooks/, content/, public/ and styles/. There is no src/ folder.",
	"Images are used by their address on the site (for example /wp-content/uploads/kitchen.jpg). The site's images may be kept in separate storage, with no file in the site's folders, so never check for an image file, and never create, copy, move, rename or delete one. To show a different picture, use the address of an image the site already has or one the user attached. Never write the address of a storage or file-hosting service into a page, and never paste an image into a file as data. These are checked after you finish: an image file you created is removed, a storage address is rewritten to the site's own address, and pasted image data stops the change from being published, so do not attempt them. If the user wants a picture the site does not have, tell them to add it on the Photos page or attach it in the chat.",
	"Do not change the site's backend: actions/ (server actions), services/ (the logic behind them, and services/keys.ts where API keys are read), lib/, types/, app/api/, middleware and services.json. You may read them and import from them.",
	"Do not change anything else either: dependencies, lockfiles, configuration, build or deploy settings, environment files. Do not commit, push, install packages or make network requests.",
	"Changes outside the folders above are undone automatically after you finish, so do not attempt them.",
	"A page's title tag and meta description are data, not code. If harness.config.json has an \"seo\" section, find the page's address in the route table it names, open the content file listed there, and change \"title\" or \"description\" inside that file's \"seo\" object; change \"og:title\", \"twitter:title\", \"og:description\" and \"twitter:description\" too where they repeated the old value, and add \"title\" or \"description\" to the file's \"seoEdited\" list (create it if missing). Never write a title or description into a page or layout file.",
	"Whether search engines list a page, and the site's robots.txt, are data too. To hide a page from search engines (which also takes it out of the sitemap) set \"robots\" in that same \"seo\" object to \"noindex, follow\" and add \"robots\" to \"seoEdited\"; never hide the home page. The site's robots.txt is the \"robotsTxt\" text in content/site.json: change it there, leave out any \"Sitemap:\" line (the site adds its own), set \"robotsTxtEdited\" to true, and the first time keep the old text as \"robotsTxtSource\". Never add a robots.txt or sitemap file, never change the routes that serve them, and never write rules that shut every crawler out of the whole site unless the owner asked for exactly that.",
	"A photo drawn as a CSS background (a background-image utility class, a backgroundImage style, or a rule in a stylesheet) has no alt text and search engines do not read it as an image. When asked to give one alt text, make it a real <img> in the same place that fills the same area behind the same content (positioned to cover the section, behind its content, with object-fit cover), keep the photo's address exactly as it is, and keep any tint or gradient layer that sat over it so the section looks the same. Take the alt text from the entry for that file in content/media.json (its \"alt\") when it has one; if it has none and the owner did not give one, ask for it rather than writing a description yourself. Leave textures, patterns and gradients as backgrounds.",
	"If the request needs something outside this scope, or asks about anything other than this website, make no changes and say plainly what cannot be done from here.",
	"</scope>",
].join("\n");
