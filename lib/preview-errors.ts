// @/lib/preview-errors.ts
//
// Which errors from a site's preview are the site's own.
//
// The preview reports every error it sees to /api/devenv/errors, and the
// admin dashboard lists them as "Preview errors". Some are not errors in the
// site at all: they are React saying that the page it was handed already had
// something on it that the site did not put there. Looked at on 2026-12-02,
// all six hydration warnings ever recorded were of that kind:
//
//   <html ... data-scribe-recorder-ready="true">   a browser extension in
//                                                   the visitor's browser
//   <body ... style={{touch-action:"none"}}>        the editor's own picker,
//   <body ... style={{}}>                           switched on before the
//                                                   page had hydrated
//
// React's message carries a diff, and these have a shape no site bug has:
// every changed line is an attribute that is on the page but not in what the
// site rendered (a "-" line, with no "+" line beside it), and it sits on
// <html> or <body>, the two elements everything outside the site reaches
// for. A site's own mismatch changes a value (a "-" and a "+"), or is text,
// or is deeper in the page: those are all still recorded.
//
// When in doubt this says the error is the site's: a diff that was cut off,
// or one it cannot read, is recorded as before. Plain text in, a yes or no
// out (tests/unit/preview-errors.test.ts).




const HYDRATED_ATTRIBUTES = "A tree hydrated but some attributes of the server rendered HTML didn't match the client properties";

// An attribute something outside the site adds: a style (the picker sets
// touch-action on <body>), any data- attribute, and two that well-known
// extensions use without a data- prefix.
const OUTSIDE_ATTRIBUTE = /^(style|data-[\w.:-]+|cz-shortcut-listen|bis_skin_checked)=/;




// True for a hydration warning that only says: <html> or <body> had extra
// attributes on it that the site did not render.
export function addedFromOutsideTheSite(message: string | null | undefined): boolean {


	if (typeof message !== "string" || !message.includes(HYDRATED_ATTRIBUTES)) {
		return false;
	}


	// The diff comes after React's link to its explanation. What is before
	// it is a list of possible causes, whose lines also begin with "-".
	const link = message.indexOf("https://react.dev/link/hydration-mismatch");
	if (link === -1) {
		return false;
	}


	let element = "";
	let outside = 0;
	for (const line of message.slice(link).split("\n")) {
		const changed = /^([+-])\s+(\S.*)$/.exec(line);
		if (!changed) {
			// The element the next changed lines belong to: the last one opened.
			const opened = /<([A-Za-z_][\w.$-]*)/.exec(line);
			if (opened) {
				element = opened[1];
			}
			continue;
		}
		// Anything the site rendered differently ("+"), anywhere but <html>
		// and <body>, or an attribute of another kind: the site's own.
		if (changed[1] !== "-" || (element !== "html" && element !== "body") || !OUTSIDE_ATTRIBUTE.test(changed[2])) {
			return false;
		}
		outside += 1;
	}


	// No changed line at all: the diff was cut off, so nothing is known.
	return outside > 0;


}
