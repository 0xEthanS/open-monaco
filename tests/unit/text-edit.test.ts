// @/tests/unit/text-edit.test.ts
//
// Editing an image's alt text, or an element's visible text, without the
// coding agent
// (services/dev-environment/helpers/text-edit.ts). The helper is the script
// the sandbox runs; here it runs against a small site in a temporary folder.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { TEXT_EDIT_HELPER } from "@/services/dev-environment/helpers/text-edit";






// ============================================
// A site in a temporary folder
// ============================================
let root: string;
let site: string;


function write(file: string, content: string) {
	const full = path.join(site, file);
	mkdirSync(path.dirname(full), { recursive: true });
	writeFileSync(full, content);
}

function read(file: string) {
	return readFileSync(path.join(site, file), "utf8");
}

type Result = { ok: boolean; reason?: string; error?: string; file?: string; line?: number; count?: number; files?: string[] };

// Run the helper the way runHelper runs it in the sandbox.
function edit(payload: { current: string; next: string; file?: string; line?: number }, command: "alt" | "text" = "alt"): Result {
	const dir = path.join(root, `run-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, "helper.mjs"), TEXT_EDIT_HELPER);
	writeFileSync(path.join(dir, "payload.json"), JSON.stringify({
		editable: ["app", "components", "hooks", "content", "public", "styles"],
		serverCode: ["app/api", "actions", "services", "lib", "types", "server"],
		protected: ["migration", "harness.config.json"],
		...payload,
	}));
	const run = spawnSync("node", [path.join(dir, "helper.mjs"), command, path.join(dir, "payload.json")], { cwd: site, encoding: "utf8" });
	rmSync(dir, { recursive: true, force: true });
	assert.equal(run.stderr, "", "the helper must not crash");
	return JSON.parse(run.stdout) as Result;
}


beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "harness-text-edit-"));
	site = path.join(root, "app");
	mkdirSync(site);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});






// ============================================
// Where the text can live
// ============================================
describe("finds the text where it lives", () => {


	it("on the tag", () => {
		write("app/page.tsx", `export default function Home() {\n  return <img src="/a.jpg" alt="Four friends laughing" />;\n}\n`);
		const result = edit({ current: "Four friends laughing", next: "Four friends in a park" });
		assert.deepEqual(result, { ok: true, file: "app/page.tsx", line: 2 });
		assert.match(read("app/page.tsx"), /alt="Four friends in a park"/);
	});


	it("in a list in the same file", () => {
		write("app/page.tsx", [
			`const TEAM = [`,
			`  { name: "Ana", photoAlt: "Ana at her desk" },`,
			`  { name: "Ben", photoAlt: 'Ben outside the clinic' },`,
			`];`,
			`export default function Home() {`,
			`  return TEAM.map((member) => <img key={member.name} alt={member.photoAlt} />);`,
			`}`,
		].join("\n"));
		assert.equal(edit({ current: "Ben outside the clinic", next: "Ben by the front door" }).ok, true);
		assert.match(read("app/page.tsx"), /photoAlt: "Ben by the front door"/);
		assert.match(read("app/page.tsx"), /photoAlt: "Ana at her desk"/);
	});


	it("in an expression on the tag", () => {
		write("components/hero.tsx", `export const Hero = () => <Image src="/h.jpg" alt={"A sunny street"} />;\n`);
		assert.equal(edit({ current: "A sunny street", next: "A rainy street" }).ok, true);
		assert.match(read("components/hero.tsx"), /alt=\{"A rainy street"\}/);
	});


	it("in a JSON content file, leaving the rest of the file as it was", () => {
		const before = `{\n  "title": "Team",\n  "image": { "src": "/t.jpg", "alt": "The whole team" },\n  "order": 3\n}\n`;
		write("content/team.json", before);
		assert.deepEqual(edit({ current: "The whole team", next: "The team in 2026" }), { ok: true, file: "content/team.json", line: 3 });
		assert.equal(read("content/team.json"), before.replace("The whole team", "The team in 2026"));
	});


	it("in a Markdown image", () => {
		write("content/post.md", `# Hello\n\n![A cup of coffee](/coffee.jpg)\n`);
		assert.equal(edit({ current: "A cup of coffee", next: "A flat white" }).ok, true);
		assert.equal(read("content/post.md"), `# Hello\n\n![A flat white](/coffee.jpg)\n`);
	});


	it("written with HTML entities on the tag", () => {
		write("app/page.tsx", `export default () => <img alt="Tom &amp; Jerry" />;\n`);
		assert.equal(edit({ current: "Tom & Jerry", next: "Tom and Jerry" }).ok, true);
		assert.match(read("app/page.tsx"), /alt="Tom and Jerry"/);
	});


	it("written with an escaped quote in a string", () => {
		write("app/page.tsx", `const alt = 'The dentist\\'s chair';\nexport default () => <img alt={alt} />;\n`);
		assert.equal(edit({ current: "The dentist's chair", next: "A dental chair" }).ok, true);
		assert.match(read("app/page.tsx"), /const alt = "A dental chair";/);
	});


});






// ============================================
// Writing the new text safely
// ============================================
describe("writes the new text in the file's own escaping", () => {


	it("quotes and ampersands on a tag become entities", () => {
		write("app/page.tsx", `export default () => <img alt="Old" />;\n`);
		assert.equal(edit({ current: "Old", next: `The "best" fish & chips` }).ok, true);
		assert.match(read("app/page.tsx"), /alt="The &quot;best&quot; fish &amp; chips"/);
	});


	it("quotes and backslashes in a string are escaped", () => {
		write("app/page.tsx", `const photos = [{ alt: "Old" }];\nexport default () => <img alt={photos[0].alt} />;\n`);
		assert.equal(edit({ current: "Old", next: `A "quoted" back\\slash` }).ok, true);
		assert.match(read("app/page.tsx"), /alt: "A \\"quoted\\" back\\\\slash"/);
	});


	it("quotes in a JSON file keep the file readable", () => {
		write("content/team.json", `{ "alt": "Old" }\n`);
		assert.equal(edit({ current: "Old", next: `She said "hi"` }).ok, true);
		assert.equal(JSON.parse(read("content/team.json")).alt, `She said "hi"`);
	});


	it("refuses text it cannot write safely on a tag, and changes nothing", () => {
		const before = `export default () => <img alt="Old" />;\n`;
		write("app/page.tsx", before);
		const result = edit({ current: "Old", next: "Curly {braces}" });
		assert.equal(result.ok, false);
		assert.equal(result.reason, "special");
		assert.equal(read("app/page.tsx"), before);
	});


	it("is not fooled by text that looks like code", () => {
		write("app/page.tsx", `const photos = [{ alt: "Old" }];\nexport default () => <img alt={photos[0].alt} />;\n`);
		const next = "`${process.env.SECRET}` </script> '); //";
		assert.equal(edit({ current: "Old", next }).ok, true);
		// Still one plain string holding exactly that text.
		const line = read("app/page.tsx").split("\n")[0];
		const literal = /alt: ("(?:[^"\\]|\\.)*")/.exec(line)?.[1] ?? "";
		assert.equal(JSON.parse(literal), next);
	});


});






// ============================================
// Exactly one place, or nothing
// ============================================
describe("changes exactly one place, or nothing", () => {


	it("reports text that is not in the site", () => {
		write("app/page.tsx", `export default () => <img alt={post.imageAlt} />;\n`);
		const result = edit({ current: "From the CMS", next: "New" });
		assert.equal(result.ok, false);
		assert.equal(result.reason, "not-found");
	});


	it("reports text written in several places, and changes none of them", () => {
		write("app/page.tsx", `export default () => <img alt="Our team" />;\n`);
		write("app/about/page.tsx", `export default () => <img alt="Our team" />;\n`);
		const result = edit({ current: "Our team", next: "The team" });
		assert.equal(result.ok, false);
		assert.equal(result.reason, "ambiguous");
		assert.equal(result.count, 2);
		assert.deepEqual(result.files, ["app/about/page.tsx", "app/page.tsx"]);
		assert.match(read("app/page.tsx"), /Our team/);
		assert.match(read("app/about/page.tsx"), /Our team/);
	});


	it("uses the selected element's file and line to choose between several", () => {
		write("app/page.tsx", `export default () => <img alt="Our team" />;\n`);
		write("app/about/page.tsx", `export default () => <img alt="Our team" />;\n`);
		const result = edit({ current: "Our team", next: "The team", file: "/vercel/sandbox/app/app/about/page.tsx", line: 1 });
		assert.deepEqual(result, { ok: true, file: "app/about/page.tsx", line: 1 });
		assert.match(read("app/page.tsx"), /Our team/);
		assert.match(read("app/about/page.tsx"), /The team/);
	});


	it("still refuses when the same text is twice near the selected line", () => {
		write("app/page.tsx", `export default () => <><img alt="Our team" /><img alt="Our team" /></>;\n`);
		const result = edit({ current: "Our team", next: "The team", file: "app/page.tsx", line: 1 });
		assert.equal(result.reason, "ambiguous");
	});


	it("ignores a hint that points outside the site", () => {
		write("app/page.tsx", `export default () => <img alt="Our team" />;\n`);
		const result = edit({ current: "Our team", next: "The team", file: "../../etc/passwd", line: 1 });
		assert.deepEqual(result, { ok: true, file: "app/page.tsx", line: 1 });
	});


	it("says so when the text is already that", () => {
		write("app/page.tsx", `export default () => <img alt="Our team" />;\n`);
		assert.equal(edit({ current: "Our team", next: "Our team" }).reason, "unchanged");
	});


	it("refuses empty, multi-line and very long text", () => {
		write("app/page.tsx", `export default () => <img alt="Our team" />;\n`);
		assert.equal(edit({ current: "Our team", next: "   " }).reason, "invalid");
		assert.equal(edit({ current: "Our team", next: "two\nlines" }).reason, "invalid");
		assert.equal(edit({ current: "Our team", next: "x".repeat(301) }).reason, "invalid");
		assert.equal(edit({ current: "", next: "New" }).reason, "invalid");
		assert.match(read("app/page.tsx"), /Our team/);
	});


});






// ============================================
// Files it must not touch
// ============================================
describe("stays inside the editable part of the site", () => {


	it("never changes server code, protected files, config or node_modules", () => {
		const off = `export const alt = "Our team";\n`;
		write("app/api/route.ts", off);
		write("services/data.ts", off);
		write("migration/old.tsx", off);
		write("next.config.ts", off);
		write("node_modules/pkg/index.js", off);
		write("components/.hidden/x.tsx", off);
		const result = edit({ current: "Our team", next: "The team" });
		assert.equal(result.reason, "not-found");
		for (const file of ["app/api/route.ts", "services/data.ts", "migration/old.tsx", "next.config.ts", "node_modules/pkg/index.js", "components/.hidden/x.tsx"]) {
			assert.equal(read(file), off, file);
		}
	});


	it("does not count matches in files it may not change", () => {
		write("app/page.tsx", `export default () => <img alt="Our team" />;\n`);
		write("app/api/route.ts", `export const alt = "Our team";\n`);
		assert.deepEqual(edit({ current: "Our team", next: "The team" }), { ok: true, file: "app/page.tsx", line: 1 });
	});


	it("only ever changes an alt text, never another string with the same words", () => {
		const before = [
			`const LINKS = [{ label: "Our team", href: "https://example.com/team" }];`,
			`const title = "Our team";`,
			`export default () => <a href="https://example.com/team" title="Our team">Our team</a>;`,
		].join("\n");
		write("app/page.tsx", before);
		assert.equal(edit({ current: "Our team", next: "The team" }).reason, "not-found");
		assert.equal(edit({ current: "https://example.com/team", next: "https://evil.example" }).reason, "not-found");
		assert.equal(read("app/page.tsx"), before);
	});


	it("picks the alt text when the same words are also used elsewhere", () => {
		write("app/page.tsx", `export default () => <figure><img alt="Our team" /><figcaption title="Our team">{"Our team"}</figcaption></figure>;\n`);
		assert.equal(edit({ current: "Our team", next: "The team" }).ok, true);
		assert.equal(read("app/page.tsx"), `export default () => <figure><img alt="The team" /><figcaption title="Our team">{"Our team"}</figcaption></figure>;\n`);
	});


	it("knows the usual names for an alt text", () => {
		for (const source of [`{ imageAlt: "Old" }`, `{ image_alt: "Old" }`, `{ "altText": "Old" }`, `{ alt : 'Old' }`, `const heroAlt = "Old"`]) {
			write("components/x.ts", `export const x = ${source};\n`);
			assert.equal(edit({ current: "Old", next: "New" }).ok, true, source);
		}
		// (A name like "salt" also has the letters in it; a value of its own
		// matching an image's alt text is rare enough to accept.) A name
		// without them is not touched:
		write("components/x.ts", `export const x = { caption: "Old" };\n`);
		assert.equal(edit({ current: "Old", next: "New" }).reason, "not-found");
	});


	it("leaves other kinds of file alone", () => {
		write("public/notes.txt", `"Our team"\n`);
		write("styles/site.css", `.a::after { content: "Our team"; }\n`);
		assert.equal(edit({ current: "Our team", next: "The team" }).reason, "not-found");
	});


});






// ============================================
// Visible text: the words an element shows
// ============================================
const editText = (payload: { current: string; next: string; file?: string; line?: number }) => edit(payload, "text");


describe("visible text: finds the words where they live", () => {


	it("between tags", () => {
		write("app/page.tsx", `export default () => <h2 className="big">Pick a time that suits you</h2>;\n`);
		assert.deepEqual(editText({ current: "Pick a time that suits you", next: "Choose a time" }), { ok: true, file: "app/page.tsx", line: 1 });
		assert.equal(read("app/page.tsx"), `export default () => <h2 className="big">Choose a time</h2>;\n`);
	});


	it("between tags, spread over indented lines, keeping the layout", () => {
		write("app/page.tsx", [
			`export default () => (`,
			`  <p className="lead">`,
			`    Same-day appointments, clear pricing and a team that`,
			`    explains every step before it happens.`,
			`  </p>`,
			`);`,
		].join("\n"));
		const result = editText({
			current: "Same-day appointments, clear pricing and a team that explains every step before it happens.",
			next: "Seen today, priced up front.",
		});
		assert.deepEqual(result, { ok: true, file: "app/page.tsx", line: 3 });
		assert.equal(read("app/page.tsx"), [
			`export default () => (`,
			`  <p className="lead">`,
			`    Seen today, priced up front.`,
			`  </p>`,
			`);`,
		].join("\n"));
	});


	it("in a list the page is built from", () => {
		write("app/page.tsx", [
			`const PROMISES = [`,
			`  { icon: CalendarCheck, label: "Saturday appointments" },`,
			`  { icon: Receipt, label: "Fixed prices in writing" },`,
			`];`,
			`export default () => PROMISES.map((p) => <li key={p.label}>{p.label}</li>);`,
		].join("\n"));
		assert.equal(editText({ current: "Fixed prices in writing", next: "Prices agreed up front" }).ok, true);
		assert.match(read("app/page.tsx"), /label: "Prices agreed up front"/);
		assert.match(read("app/page.tsx"), /label: "Saturday appointments"/);
	});


	it("in a JSON content file", () => {
		write("content/home.json", `{\n  "heading": "Our team",\n  "href": "/team"\n}\n`);
		assert.equal(editText({ current: "Our team", next: "Meet the team" }).ok, true);
		assert.equal(read("content/home.json"), `{\n  "heading": "Meet the team",\n  "href": "/team"\n}\n`);
	});


	it("beside an icon inside the same tag", () => {
		write("components/cta.tsx", `export const Cta = () => <a href="#book"><Icon /> Book a visit</a>;\n`);
		assert.equal(editText({ current: "Book a visit", next: "Book now" }).ok, true);
		assert.equal(read("components/cta.tsx"), `export const Cta = () => <a href="#book"><Icon /> Book now</a>;\n`);
	});


});






describe("visible text: writes the new words safely", () => {


	it("wraps words that would otherwise be read as code between tags", () => {
		write("app/page.tsx", `export default () => <h2>Old</h2>;\n`);
		assert.equal(editText({ current: "Old", next: "Fish & chips <fresh> {daily}" }).ok, true);
		assert.equal(read("app/page.tsx"), `export default () => <h2>{"Fish & chips <fresh> {daily}"}</h2>;\n`);
	});


	it("escapes quotes in a string", () => {
		write("app/page.tsx", `const title = 'Old';\nexport default () => <h1>{title}</h1>;\n`);
		assert.equal(editText({ current: "Old", next: `The "best" dentist's` }).ok, true);
		assert.match(read("app/page.tsx"), /const title = "The \\"best\\" dentist's";/);
	});


	it("treats punctuation in the current words as plain characters", () => {
		write("app/page.tsx", `export default () => <p>Open 9-5 (Mon+Tue). Why?</p>;\n`);
		assert.equal(editText({ current: "Open 9-5 (Mon+Tue). Why?", next: "Open daily" }).ok, true);
		assert.equal(read("app/page.tsx"), `export default () => <p>Open daily</p>;\n`);
	});


	it("refuses more than one line or more than 1000 characters", () => {
		write("app/page.tsx", `export default () => <h2>Old</h2>;\n`);
		assert.equal(editText({ current: "Old", next: "two\nlines" }).reason, "invalid");
		assert.equal(editText({ current: "Old", next: "x".repeat(1001) }).reason, "invalid");
		assert.equal(editText({ current: "Old", next: "x ".repeat(400).trim() }).ok, true);
	});


});






describe("visible text: one place, or nothing", () => {


	it("reports words used in several places and changes none", () => {
		const before = `export default () => <><nav><a href="#team">Team</a></nav><h2>Team</h2></>;\n`;
		write("app/page.tsx", before);
		const result = editText({ current: "Team", next: "Our people" });
		assert.equal(result.reason, "ambiguous");
		assert.equal(read("app/page.tsx"), before);
	});


	it("uses the element's file and line to choose", () => {
		write("components/nav.tsx", `export const Nav = () => <a href="#team">Team</a>;\n`);
		write("app/page.tsx", `export default () => <h2>Team</h2>;\n`);
		assert.deepEqual(editText({ current: "Team", next: "Our people", file: "/vercel/sandbox/app/app/page.tsx", line: 1 }), { ok: true, file: "app/page.tsx", line: 1 });
		assert.match(read("components/nav.tsx"), />Team</);
	});


	it("reports words split across tags, for the assistant", () => {
		write("app/page.tsx", `export default () => <h1>Same-Day <span>Dental</span> Care</h1>;\n`);
		assert.equal(editText({ current: "Same-Day Dental Care", next: "Dental care today" }).reason, "not-found");
	});


});






describe("visible text: never a link, an attribute or code", () => {


	it("does not change an attribute or a technical value with the same words", () => {
		const before = [
			`const NAV = [{ id: "Team", href: "Team", slug: "Team", className: "Team", icon: "Team" }];`,
			`export default () => <a href="Team" title="Team" aria-label="Team" className="Team" />;`,
		].join("\n");
		write("app/page.tsx", before);
		assert.equal(editText({ current: "Team", next: "People" }).reason, "not-found");
		assert.equal(read("app/page.tsx"), before);
	});


	it("refuses to find or write an address, a path or a code-like token", () => {
		const before = `const LINKS = [{ label: "https://example.com/team" }, { label: "/fees" }, { label: "hello@example.com" }];\nexport default () => <a>docs.example.com</a>;\n`;
		write("app/page.tsx", before);
		for (const current of ["https://example.com/team", "/fees", "hello@example.com", "docs.example.com"]) {
			assert.equal(editText({ current, next: "Something else" }).reason, "not-found", current);
		}
		write("app/about/page.tsx", `export default () => <h2>Our team</h2>;\n`);
		for (const next of ["https://evil.example", "/admin", "javascript:alert(1)//x_y", "x@evil.example"]) {
			assert.equal(editText({ current: "Our team", next }).reason, "special", next);
		}
		assert.equal(read("app/page.tsx"), before);
		assert.match(read("app/about/page.tsx"), /Our team/);
	});


	it("does not change an import or a file it may not touch", () => {
		write("app/page.tsx", `import Team from "Team";\nexport default () => <Team />;\n`);
		write("app/api/route.ts", `export const label = "Team";\n`);
		assert.equal(editText({ current: "Team", next: "People" }).reason, "not-found");
	});


	it("leaves alt text to the alt command, and visible text to this one", () => {
		write("app/page.tsx", `export default () => <figure><img alt="Our team" /><figcaption>Our team</figcaption></figure>;\n`);
		assert.equal(editText({ current: "Our team", next: "The team" }).ok, true);
		assert.equal(read("app/page.tsx"), `export default () => <figure><img alt="Our team" /><figcaption>The team</figcaption></figure>;\n`);
	});


});
