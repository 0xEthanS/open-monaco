// @/tests/unit/page-tree.test.ts
//
// Nesting the site's flat page list into the page tree on the site's
// dashboard (components/data-visualization/page-tree.ts).
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	addressTaken,
	anchorFromSelection,
	canAddInside,
	canDrag,
	countPages,
	dropModeAt,
	folderIds,
	mainMenu,
	moveFor,
	newPageAddress,
	OTHER_PAGES_ID,
	pageTree,
	placementFor,
	slugOf,
} from "@/components/data-visualization/page-tree";
import type { TreeViewElement } from "@/components/ui/file-tree";






// The tree as "name" / "name > child" lines, to compare at a glance.
function outline(elements: TreeViewElement[], prefix = ""): string[] {
	return elements.flatMap((element) => [
		`${prefix}${element.name}${element.id.startsWith("/") ? "" : " (folder)"}`,
		...outline(element.children ?? [], `${prefix}${element.name} > `),
	]);
}






describe("the page tree with no menu: nested by address", () => {

	it("puts a page under the page its address starts with, home first", () => {
		const tree = pageTree([
			{ path: "/services/roofing/", title: "Roofing" },
			{ path: "/about/", title: "About" },
			{ path: "/services/", title: "Services" },
			{ path: "/", title: "Home" },
		]);
		assert.deepEqual(outline(tree), ["Home", "About", "Services", "Services > Roofing"]);
		assert.equal(tree[2].type, "folder");
		assert.equal(tree[2].isPage, true);
		assert.equal(tree[2].id, "/services/");
	});

	it("stands in a folder for a part of an address that is not a page", () => {
		const tree = pageTree([
			{ path: "/locations/illinois/springfield/", title: "Springfield" },
			{ path: "/locations/illinois/riverton/", title: "Riverton" },
		]);
		assert.deepEqual(outline(tree), [
			"locations (folder)",
			"locations > illinois (folder)",
			// In address order, not the order given.
			"locations > illinois > Riverton",
			"locations > illinois > Springfield",
		]);
	});

	it("turns a stand-in folder into the page when that page comes later", () => {
		const tree = pageTree([
			{ path: "/a/b/", title: "B" },
			{ path: "/a", title: "A" },
		]);
		assert.deepEqual(outline(tree), ["A", "A > B"]);
		assert.equal(tree[0].id, "/a");
	});

	it("names a page with no title after its address", () => {
		assert.deepEqual(outline(pageTree([{ path: "/caf%C3%A9/", title: "" }])), ["café"]);
	});

	it("lists the folders to open", () => {
		const tree = pageTree([
			{ path: "/", title: "Home" },
			{ path: "/services/", title: "Services" },
			{ path: "/services/roofing/", title: "Roofing" },
			{ path: "/x/y/z/", title: "Z" },
		]);
		assert.deepEqual(folderIds(tree).sort(), ["/services/", "folder:/x/", "folder:/x/y/"]);
	});

});






// The shape of a migrated site (a made-up remodeling company): every address one
// level deep, no WordPress parents, the structure only in the menus.
const PAGES = [
	{ path: "/", title: "Home" },
	{ path: "/about-us/", title: "About Us" },
	{ path: "/areas-we-serve/", title: "Areas We Serve" },
	{ path: "/bathroom-remodeling/", title: "Bathroom Remodeling" },
	{ path: "/bathroom-remodeling-springfield-illinois/", title: "Bathroom Remodeling, Tile, and Wood Floors in Springfield, Illinois" },
	{ path: "/blog/", title: "The Remodeling Blog" },
	{ path: "/contact-us/", title: "Contact Us" },
	{ path: "/faq/", title: "FAQ" },
	{ path: "/flooring-services/", title: "Flooring Services in Springfield, Illinois" },
	{ path: "/services/", title: "Remodeling Services in Springfield, Illinois" },
	{ path: "/tile-flooring/", title: "Tile Flooring" },
];

const MENUS = [
	{
		location: "nav:menu-top-nav",
		items: [
			{ label: "Home", href: "/", children: [] },
			{ label: "Services", href: "/services/", children: [
				{ label: "Bathroom Remodeling", href: "/bathroom-remodeling/", children: [] },
				{ label: "Flooring Services", href: "/flooring-services/", children: [] },
			] },
			{ label: "About Us", href: "/about-us/", children: [
				{ label: "Mission", href: "/about-us/", children: [] },
				{ label: "Areas We Serve", href: "/areas-we-serve/", children: [] },
				{ label: "Meet the Team", href: "/about-us/#meet-team", children: [] },
				{ label: "FAQ", href: "/faq", children: [] },
			] },
			{ label: "Blog", href: "/blog/", children: [] },
			{ label: "Facebook", href: "https://facebook.com/example", children: [] },
		],
	},
	{
		location: "nav:menu-footer-nav",
		items: [
			{ label: "Contact Us", href: "/contact-us/", children: [] },
			{ label: "Privacy", href: "/privacy-policy-2/", children: [] },
		],
	},
];


describe("the page tree from the site's main menu", () => {

	it("nests the pages as the menu does, named by its labels, in its order", () => {
		assert.deepEqual(outline(pageTree(PAGES, MENUS)).filter((line) => !line.startsWith("Not in the menu >")), [
			"Home",
			"Services",
			"Services > Bathroom Remodeling",
			"Services > Flooring Services",
			"About Us",
			"About Us > Areas We Serve",
			"About Us > FAQ",
			"Blog",
			"Not in the menu (folder)",
		]);
	});

	it("leaves out repeats of a page, anchors and outside links", () => {
		const lines = outline(pageTree(PAGES, MENUS));
		assert.equal(lines.some((line) => /Mission|Meet the Team|Facebook/.test(line)), false);
	});

	it("puts every page the menu does not link to in its own folder, by title", () => {
		const tree = pageTree(PAGES, MENUS);
		const other = tree.find((element) => element.id === OTHER_PAGES_ID);
		assert.deepEqual(other?.children?.map((element) => element.name), [
			"Bathroom Remodeling, Tile, and Wood Floors in Springfield, Illinois",
			"Contact Us",
			"Tile Flooring",
		]);
	});

	it("marks a page that has pages under it as a page, not a plain folder", () => {
		const tree = pageTree(PAGES, MENUS);
		const services = tree.find((element) => element.id === "/services/");
		assert.equal(services?.type, "folder");
		assert.equal(services?.isPage, true);
		assert.equal(tree.find((element) => element.id === OTHER_PAGES_ID)?.isPage, undefined);
	});

	it("lists every page exactly once", () => {
		const tree = pageTree(PAGES, MENUS);
		assert.equal(countPages(tree), PAGES.length);
	});

	it("opens the menu's folders, not the folder of pages left out", () => {
		assert.deepEqual(folderIds(pageTree(PAGES, MENUS)), ["/services/", "/about-us/"]);
	});

	it("makes a folder of an item that only opens a submenu", () => {
		const menus = [{ location: "header:main", items: [
			{ label: "Our work", href: null, children: [{ label: "Tile", href: "/tile-flooring/", children: [] }] },
		] }];
		const tree = pageTree(PAGES, menus);
		assert.deepEqual(outline(tree).slice(0, 3), ["Home", "Our work (folder)", "Our work > Tile"]);
		// It can be opened and closed: the tree disables a folder that is not selectable.
		assert.equal(tree[1].isSelectable, true);
	});

	it("puts the home page first when the menu does not show it", () => {
		const menus = [{ location: "nav:top", items: [{ label: "FAQ", href: "/faq/", children: [] }] }];
		assert.deepEqual(outline(pageTree(PAGES, menus)).slice(0, 2), ["Home", "FAQ"]);
	});

	it("follows the header or main menu, else the one linking the most pages", () => {
		const footer = { location: "footer:links", items: [
			{ label: "FAQ", href: "/faq/", children: [] },
			{ label: "Contact", href: "/contact-us/", children: [] },
		] };
		const header = { location: "header:menu-1", items: [{ label: "Blog", href: "/blog/", children: [] }] };
		assert.equal(mainMenu([footer, header], PAGES), header);
		const side = { location: "aside:x", items: [{ label: "FAQ", href: "/faq/", children: [] }] };
		assert.equal(mainMenu([side, footer], PAGES), footer);
		assert.equal(mainMenu([{ location: "nav:x", items: [{ label: "Out", href: "https://x.com/", children: [] }] }], PAGES), null);
	});

	it("falls back to the address nesting when no menu links to a page", () => {
		assert.deepEqual(pageTree(PAGES, []), pageTree(PAGES));
		assert.equal(pageTree(PAGES, []).some((element) => element.id === OTHER_PAGES_ID), false);
	});

});






describe("where a new page goes", () => {

	const tree = () => pageTree(PAGES, MENUS);

	it("goes under a selected folder, beside a selected page, and at the root with nothing selected", () => {
		assert.deepEqual(anchorFromSelection(tree(), "/services/"), { id: "/services/", mode: "inside" });
		assert.deepEqual(anchorFromSelection(tree(), "/bathroom-remodeling/"), { id: "/bathroom-remodeling/", mode: "after" });
		assert.deepEqual(anchorFromSelection(tree(), OTHER_PAGES_ID), { id: OTHER_PAGES_ID, mode: "inside" });
		// The root: right below Home, at the top of the tree.
		assert.deepEqual(anchorFromSelection(tree(), undefined), { id: "/", mode: "after" });
		assert.deepEqual(anchorFromSelection(tree(), null), { id: "/", mode: "after" });
	});

	it("puts a page added at the root on the menu's top level, right after Home", () => {
		const placement = placementFor(tree(), anchorFromSelection(tree(), null));
		assert.equal(placement.parent, null);
		assert.deepEqual(placement.menu, { location: "nav:menu-top-nav", trail: [0], label: "Home", mode: "after" });
		assert.deepEqual(placementFor(tree(), anchorFromSelection(tree(), "/")).parent, null);
	});

	it("has the root right below Home on a site with no menu too", () => {
		assert.deepEqual(anchorFromSelection(pageTree(PAGES, []), null), { id: "/", mode: "after" });
		const onlyOther = pageTree(PAGES, [{ location: "nav:x", items: [{ label: "FAQ", href: "/faq/", children: [] }] }]).filter((node) => node.id === OTHER_PAGES_ID);
		assert.deepEqual(anchorFromSelection(onlyOther, null), { id: OTHER_PAGES_ID, mode: "inside" });
	});

	it("under a page in the menu: in its dropdown, with a top-level address", () => {
		assert.deepEqual(placementFor(tree(), { id: "/services/", mode: "inside" }), {
			parent: null,
			menu: { location: "nav:menu-top-nav", trail: [1], label: "Services", mode: "inside" },
		});
	});

	it("beside a page in a dropdown: right after it in the menu, with a top-level address", () => {
		assert.deepEqual(placementFor(tree(), { id: "/flooring-services/", mode: "after" }), {
			parent: null,
			menu: { location: "nav:menu-top-nav", trail: [1, 1], label: "Flooring Services", mode: "after" },
		});
	});

	it("counts menu positions as the menu file has them, repeats and outside links included", () => {
		// FAQ is the fourth item under About Us, after Mission (a repeat) and an anchor.
		assert.deepEqual(placementFor(tree(), { id: "/faq/", mode: "after" }).menu?.trail, [2, 3]);
	});

	it("in \"Not in the menu\": the top level, outside the menu", () => {
		assert.deepEqual(placementFor(tree(), { id: OTHER_PAGES_ID, mode: "inside" }), { parent: null, menu: null });
		assert.deepEqual(placementFor(tree(), { id: "/contact-us/", mode: "after" }), { parent: null, menu: null });
		assert.deepEqual(placementFor(tree(), null), { parent: null, menu: null });
	});

	it("offers the row's + on pages, menu headings and \"Not in the menu\", not on the home page", () => {
		const nodes = tree();
		assert.equal(canAddInside(nodes.find((node) => node.id === "/")!), false);
		assert.equal(canAddInside(nodes.find((node) => node.id === "/services/")!), true);
		assert.equal(canAddInside(nodes.find((node) => node.id === OTHER_PAGES_ID)!), true);
		assert.equal(canAddInside({ id: "folder:/locations/", name: "locations" }), false);
	});

	it("shows the address the page will get, and whether it is taken", () => {
		assert.equal(slugOf("Café & Bar  Menu!"), "cafe-and-bar-menu");
		assert.equal(newPageAddress(PAGES, "/services/", "Kitchen Remodeling"), "/services/kitchen-remodeling/");
		assert.equal(newPageAddress(PAGES, null, "Gallery"), "/gallery/");
		assert.equal(newPageAddress([{ path: "/a", title: "A" }, { path: "/b", title: "B" }], null, "Gallery"), "/gallery");
		assert.equal(newPageAddress(PAGES, null, "!!!"), null);
		assert.equal(addressTaken(PAGES, "/faq"), true);
		assert.equal(addressTaken(PAGES, "/gallery/"), false);
	});

});






describe("unpublished changes in the tree", () => {

	it("marks a new or changed page, and every folder above it", () => {
		const pages = PAGES.map((page) =>
			page.path === "/flooring-services/" ? { ...page, change: "added" as const }
			: page.path === "/contact-us/" ? { ...page, change: "modified" as const }
			: page
		);
		const tree = pageTree(pages, MENUS);
		const services = tree.find((node) => node.id === "/services/");
		assert.equal(services?.change, undefined);
		assert.equal(services?.changedInside, true);
		assert.equal(services?.children?.find((node) => node.id === "/flooring-services/")?.change, "added");
		const other = tree.find((node) => node.id === OTHER_PAGES_ID);
		assert.equal(other?.changedInside, true);
		assert.equal(other?.children?.find((node) => node.id === "/contact-us/")?.change, "modified");
		assert.equal(tree.find((node) => node.id === "/about-us/")?.changedInside, undefined);
	});

	it("leaves an unchanged site unmarked", () => {
		const marked = (nodes: ReturnType<typeof pageTree>): boolean =>
			nodes.some((node) => node.change || node.changedInside || marked(node.children ?? []));
		assert.equal(marked(pageTree(PAGES, MENUS)), false);
	});

});






describe("dragging a page in the menu", () => {

	const tree = () => pageTree(PAGES, MENUS);

	it("moves a page from one dropdown into another", () => {
		assert.deepEqual(moveFor(tree(), "/faq/", "/services/", "inside"), {
			from: { location: "nav:menu-top-nav", trail: [2, 3], label: "FAQ" },
			path: "/faq/",
			to: { location: "nav:menu-top-nav", trail: [1], label: "Services", mode: "inside" },
		});
	});

	it("moves a page before or after another", () => {
		assert.equal(moveFor(tree(), "/blog/", "/", "after")?.to?.mode, "after");
		assert.deepEqual(moveFor(tree(), "/blog/", "/services/", "before")?.to?.trail, [1]);
	});

	it("takes a page out of the menu, and puts one from \"Not in the menu\" in", () => {
		assert.deepEqual(moveFor(tree(), "/blog/", OTHER_PAGES_ID, "inside"), {
			from: { location: "nav:menu-top-nav", trail: [3], label: "Blog" }, path: "/blog/", to: null,
		});
		assert.deepEqual(moveFor(tree(), "/blog/", "/contact-us/", "before")?.to, null);
		assert.deepEqual(moveFor(tree(), "/contact-us/", "/services/", "inside"), {
			from: null, path: "/contact-us/",
			to: { location: "nav:menu-top-nav", trail: [1], label: "Services", mode: "inside" },
		});
	});

	it("refuses a move that makes no sense", () => {
		// Into itself or something under it.
		assert.equal(moveFor(tree(), "/services/", "/services/", "inside"), null);
		assert.equal(moveFor(tree(), "/services/", "/flooring-services/", "inside"), null);
		// Into Home's dropdown.
		assert.equal(moveFor(tree(), "/faq/", "/", "inside"), null);
		// A page with pages under it, out of the menu.
		assert.equal(moveFor(tree(), "/services/", OTHER_PAGES_ID, "inside"), null);
		// A page already out of the menu, out of it again.
		assert.equal(moveFor(tree(), "/contact-us/", "/tile-flooring/", "after"), null);
		// The folder itself.
		assert.equal(canDrag(tree(), OTHER_PAGES_ID), false);
	});

	it("reads the drop from where the pointer is on the row", () => {
		assert.equal(dropModeAt(0.1, true), "before");
		assert.equal(dropModeAt(0.5, true), "inside");
		assert.equal(dropModeAt(0.9, true), "after");
		assert.equal(dropModeAt(0.4, false), "before");
		assert.equal(dropModeAt(0.6, false), "after");
	});

});
