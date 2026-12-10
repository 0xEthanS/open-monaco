// @/services/harness/sandbox-scripts/fresh-styles-script.ts
//
// Loaded into the site's dev server (NODE_OPTIONS --require, see startNextDev
// in steps/processes.ts) so that a change to a stylesheet always shows in the preview.
//
// The problem it fixes (found 2026-11-27 on new-test-repo: Next 16.2.10 with
// Turbopack, Tailwind 4.3 through @tailwindcss/postcss): after a change to
// app/globals.css the dev server went on serving the stylesheet as it was
// before the change about half the time, until the file changed again.
//
// Why: Tailwind's PostCSS plugin keeps its compiled stylesheet for as long as
// the file's modified time is the one it saw last, and compiles afresh only
// when that time has moved. In a sandbox one save reaches Turbopack as more
// than one file event, so it often runs the plugin twice for one change. The
// first run records the new modified time; the second finds the time
// unchanged, keeps what it had compiled before the change, and its answer is
// the one served. Every stale result measured had two runs, every good one
// had one (scripts/modal-trial/real-site-watch.ts, with the reads traced).
//
// The fix: when that plugin reads a stylesheet's modified time, it never gets
// the same answer twice, so it compiles from what it is handed every time.
// Nothing else is touched: only fs.statSync, only for .css files, only when
// the call comes from @tailwindcss. A site without Tailwind is unaffected.
// The cost is that Tailwind compiles in full on each change instead of
// reusing its last result, which is a fraction of a second on these sites.
//
// With it: 16 of 16 changes showed, against 3 to 5 of 8 without. If a later
// Tailwind fixes this itself, this file can go (remove it from startNextDev).
//
// CommonJS, because --require takes nothing else. A String.raw template: no
// backticks and no dollar-brace in it (tests/unit/sandbox-scripts.test.ts).






export const FRESH_STYLES_FILE = "fresh-styles.cjs";


export const FRESH_STYLES_SCRIPT = String.raw`
const fs = require("fs");

const realStatSync = fs.statSync;
let turn = 0;

fs.statSync = function (file) {
	const stats = realStatSync.apply(this, arguments);
	try {
		if (stats && typeof file === "string" && file.endsWith(".css") && String(new Error().stack).includes("@tailwindcss")) {
			// Whole milliseconds are the file's own; the fraction is ours and
			// differs from one read to the next.
			turn = (turn % 900) + 1;
			stats.mtimeMs = Math.floor(stats.mtimeMs) + turn / 1000;
		}
	} catch (error) {
		// The real answer is still a good one.
	}
	return stats;
};
`;
