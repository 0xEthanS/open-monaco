// @/components/data-visualization/page-tree.ts
//
// Turns the site's flat page list (path + title) and its menus (both from
// loadSitePages) into the nested elements the file tree draws.
//
// Pages on a migrated site rarely nest by address (/bathroom-remodeling/,
// not /services/bathroom-remodeling/) or by a WordPress parent, so the
// site's structure is in its main menu: Services opens onto the service
// pages, About onto the FAQ and so on. So:
//
//   1. The main menu, in its own order and nesting, named by its labels
//      (what visitors see). Each page appears once; an item that only
//      opens a submenu becomes a folder; anchors (/about/#team), outside
//      links and links to anything that is not a page are left out.
//   2. The home page first, if the menu does not already show it.
//   3. Every page the menu does not link to, in a "Not in the menu" folder,
//      nested by address and named by its own title.
//
// A site with no menu gets the address nesting for all its pages. Every
// node keeps the page's address as its id; the folders that are not pages
// have ids starting "folder:" or "menu:". The tree's own sorting is turned
// off (sort="none") so this order is kept.

import type { TreeViewElement } from "@/components/ui/file-tree";
import type { MovePageInput, NewPageMenuPlace, SiteMenu, SiteMenuItem, SitePage } from "@/services/dev-environment/types";






// The folder holding the pages the main menu does not link to.
export const OTHER_PAGES_ID = "folder:other-pages";
export const OTHER_PAGES_NAME = "Not in the menu";


// A node of the page tree. Nodes that come from the main menu also say
// where they are in it, so a new page can be put next to or under them in
// the site's own menu file (createSitePage).
export type PageNode = Omit<TreeViewElement, "children"> & {
	children?: PageNode[];
	// Unpublished: the page is new, or its content changed (SitePage.change).
	change?: "added" | "modified";
	// Something under it is new or changed, for a mark on a folder that may
	// be closed (as VS Code marks a folder holding changed files).
	changedInside?: boolean;
	menu?: {
		location: string;
		// Its position, index by index from the top of the menu.
		trail: number[];
		// Its label as the menu has it, checked before the menu is written.
		label: string;
	};
};






// ============================================
// Addresses
// ============================================
// An address as a list of its parts: "/services/roofing/" -> ["services", "roofing"].
function segmentsOf(path: string) {
	return path.split("/").filter(Boolean);
}


// What a folder that is not a page is called: its part of the address as
// the user sees it in the browser (percent-encoding decoded).
function folderName(segment: string) {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}


// The same address however it is written: no query, no last slash,
// percent-encoding decoded. "/" stays "/".
function addressKey(path: string) {
	let address = path.split("#")[0].split("?")[0];
	try {
		address = decodeURI(address);
	} catch {
		// Kept as written.
	}
	address = address.replace(/\/+$/, "");
	return address === "" ? "/" : address;
}


// The page a menu link opens, or null: an outside link, an anchor to a
// part of a page (/about/#team: the page itself is listed elsewhere), or
// a link to something that is not one of the pages (a post, an archive).
function pageForHref(href: string | null, pages: Map<string, SitePage>): SitePage | null {
	if (!href || !href.startsWith("/") || href.startsWith("//")) {
		return null;
	}
	const hash = href.indexOf("#");
	if (hash !== -1 && hash < href.length - 1) {
		return null;
	}
	return pages.get(addressKey(href)) ?? null;
}






// ============================================
// Nesting by address
// ============================================
// A page sits under the page whose address its own starts with:
// /services/roofing/ under /services/. Where the parent address is not a
// page itself, a plain folder named after that part of the address stands
// in. The home page comes first, then the rest in address order; it is
// never a parent (every address "starts with" /).
//
// Every page is marked isPage, so one with pages under it is drawn as a
// page that opens (chevron to open, name to select), not as a plain folder.
export function addressTree(pages: SitePage[]): TreeViewElement[] {


	const roots: TreeViewElement[] = [];
	// Every node made so far, by its address parts joined with "/".
	const nodes = new Map<string, TreeViewElement>();


	const sorted = [...pages].sort((a, b) => {
		if (a.path === "/") {
			return -1;
		}
		if (b.path === "/") {
			return 1;
		}
		return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
	});


	// The node for an address, made (as a stand-in folder) if it is not
	// there yet, along with any stand-ins above it.
	const nodeFor = (segments: string[]): TreeViewElement => {
		const key = segments.join("/");
		const found = nodes.get(key);
		if (found) {
			return found;
		}
		const node: TreeViewElement = {
			id: `folder:/${key}/`,
			name: folderName(segments.at(-1) ?? ""),
			type: "folder",
			// Selectable so it can be opened and closed: the tree disables
			// (and greys out) a folder that is not.
			isSelectable: true,
			children: [],
		};
		nodes.set(key, node);
		attach(segments, node);
		return node;
	};


	// Put a node under its parent (or at the top).
	const attach = (segments: string[], node: TreeViewElement) => {
		if (segments.length <= 1) {
			roots.push(node);
			return;
		}
		const parent = nodeFor(segments.slice(0, -1));
		parent.children = parent.children ?? [];
		parent.children.push(node);
		parent.type = "folder";
	};


	for (const page of sorted) {
		const segments = segmentsOf(page.path);
		const key = segments.join("/");
		const name = page.title || (segments.length ? folderName(segments.at(-1) ?? "") : "Home");

		if (segments.length === 0) {
			roots.push({ id: page.path, name, isSelectable: true, isPage: true });
			continue;
		}

		// A stand-in folder already made for this address: it is a page after all.
		const existing = nodes.get(key);
		if (existing) {
			existing.id = page.path;
			existing.name = name;
			existing.isPage = true;
			continue;
		}

		const node: TreeViewElement = { id: page.path, name, isSelectable: true, isPage: true };
		nodes.set(key, node);
		attach(segments, node);
	}


	return roots;


}






// ============================================
// The main menu
// ============================================
// The menu to follow: the first one in the header or named as the main
// one (the migrator writes "<region>:<menu id>", e.g. "nav:menu-top-nav",
// in page order), as long as it links to a page; otherwise the one that
// links to the most pages. Null when no menu links to any page.
export function mainMenu(menus: SiteMenu[], pages: SitePage[]): SiteMenu | null {


	const byAddress = new Map(pages.map((page) => [addressKey(page.path), page]));

	const linked = (items: SiteMenuItem[]): number =>
		items.reduce((sum, item) => sum + (pageForHref(item.href, byAddress) ? 1 : 0) + linked(item.children ?? []), 0);

	const counted = menus.map((menu) => ({ menu, count: linked(menu.items ?? []) })).filter((entry) => entry.count > 0);
	if (counted.length === 0) {
		return null;
	}

	const named = counted.find((entry) => /header|primary|main|top/i.test(entry.menu.location));
	if (named) {
		return named.menu;
	}

	return counted.reduce((best, entry) => (entry.count > best.count ? entry : best)).menu;


}






// ============================================
// The tree
// ============================================
export function pageTree(pages: SitePage[], menus: SiteMenu[] = []): PageNode[] {
	return markChanges(buildTree(pages, menus), pages);
}


// Each page node's unpublished change, and on every node above a changed
// one, changedInside.
function markChanges(tree: PageNode[], pages: SitePage[]): PageNode[] {
	const changes = new Map(pages.filter((page) => page.change).map((page) => [page.path, page.change]));
	if (changes.size === 0) {
		return tree;
	}
	const mark = (node: PageNode): boolean => {
		const change = changes.get(node.id);
		if (change) {
			node.change = change;
		}
		let inside = false;
		for (const child of node.children ?? []) {
			// Every child is marked, not just up to the first changed one.
			inside = mark(child) || inside;
		}
		if (inside) {
			node.changedInside = true;
		}
		return !!change || inside;
	};
	tree.forEach(mark);
	return tree;
}


function buildTree(pages: SitePage[], menus: SiteMenu[]): PageNode[] {


	const menu = mainMenu(menus, pages);
	if (!menu) {
		return addressTree(pages);
	}


	const byAddress = new Map(pages.map((page) => [addressKey(page.path), page]));
	const shown = new Set<string>();
	let standIns = 0;


	const fromItems = (items: SiteMenuItem[], above: number[]): PageNode[] => {
		const nodes: PageNode[] = [];
		items.forEach((item, index) => {
			const trail = [...above, index];
			const place = { location: menu.location, trail, label: item.label };
			const page = pageForHref(item.href, byAddress);
			const fresh = page && !shown.has(page.path);
			// Before the children: an item under it that links back to the
			// same page ("Mission" under "About", both /about/) is a repeat.
			if (page && fresh) {
				shown.add(page.path);
			}
			const children = fromItems(item.children ?? [], trail);

			if (page && fresh) {
				nodes.push({
					id: page.path,
					name: item.label || page.title || page.path,
					isSelectable: true,
					isPage: true,
					menu: place,
					...(children.length ? { type: "folder" as const, children } : {}),
				});
			} else if (children.length) {
				// Only opens a submenu (or links somewhere that is not a page,
				// or to a page already shown): a folder for what is under it.
				standIns += 1;
				nodes.push({
					id: `menu:${standIns}`,
					name: item.label || "Menu",
					type: "folder",
					isSelectable: true,
					menu: place,
					children,
				});
			}
		});
		return nodes;
	};


	const tree: PageNode[] = fromItems(menu.items ?? [], []);


	const home = pages.find((page) => page.path === "/");
	if (home && !shown.has(home.path)) {
		shown.add(home.path);
		tree.unshift({ id: home.path, name: home.title || "Home", isSelectable: true, isPage: true });
	}


	const rest = pages.filter((page) => !shown.has(page.path));
	if (rest.length) {
		tree.push({
			id: OTHER_PAGES_ID,
			name: OTHER_PAGES_NAME,
			type: "folder",
			isSelectable: true,
			children: addressTree(rest),
		});
	}


	return tree;


}


// The ids of every node that has children, for opening the tree. The
// "Not in the menu" folder is left closed: on a real site it is most of
// the pages, and the menu is what the owner looks for first. `all` opens
// that one too (the panel's "Expand all").
export function folderIds(elements: TreeViewElement[], all = false): string[] {
	return elements.flatMap((element) =>
		element.children?.length && (all || element.id !== OTHER_PAGES_ID) ? [element.id, ...folderIds(element.children, all)] : []
	);
}


// How many pages a tree holds (its folders that are not pages left out).
export function countPages(elements: TreeViewElement[]): number {
	return elements.reduce(
		(sum, element) =>
			sum + (element.id.startsWith("/") ? 1 : 0) + countPages(element.children ?? []),
		0
	);
}






// ============================================
// Adding a page (VS Code's "New File", for pages)
// ============================================
// Where the name field opens, and so where the page goes:
//   inside  as the first row under that node (it becomes a folder)
//   after   right after that node, beside it
// null: at the end of the top level.
export type NewPageAnchor = { id: string; mode: "inside" | "after" } | null;


// A node and the node it sits under (null at the top level).
export function findNode(tree: PageNode[], id: string, parent: PageNode | null = null): { node: PageNode; parent: PageNode | null } | null {
	for (const node of tree) {
		if (node.id === id) {
			return { node, parent };
		}
		const found = findNode(node.children ?? [], id, node);
		if (found) {
			return found;
		}
	}
	return null;
}


// Whether a page can be added under this node from its row's "+": a page
// (not the home page: everything is already "under" it), a menu heading,
// or the "Not in the menu" folder. Not a stand-in for a part of an
// address, which is not a page to put anything under.
export function canAddInside(node: PageNode) {
	if (node.id === "/") {
		return false;
	}
	return node.id.startsWith("/") || node.id.startsWith("menu:") || node.id === OTHER_PAGES_ID;
}


// The header's "New page", as VS Code's "New File" does with what is
// selected: under a selected folder, beside a selected page, and with
// nothing selected (VS Code: a click on the empty part of the explorer) at
// the root, the top level. On a site with a menu that is the menu's top
// level, right after its last item (as with Home selected); without one,
// "Not in the menu" or the end of the list.
export function anchorFromSelection(tree: PageNode[], selectedId: string | null | undefined): NewPageAnchor {
	const found = selectedId ? findNode(tree, selectedId) : null;
	if (!found || found.node.id.startsWith("folder:/")) {
		return rootAnchor(tree);
	}
	if (found.node.children?.length) {
		return canAddInside(found.node) ? { id: found.node.id, mode: "inside" } : rootAnchor(tree);
	}
	return { id: found.node.id, mode: "after" };
}


// Where "the root" is for a new page: right below Home, at the top of the
// tree, so the name field opens where the eye starts and the new page lands
// next to Home (in the menu right after Home when Home is in it). With no
// home page: the top of the tree after the first node, else "Not in the
// menu", else the end.
export function rootAnchor(tree: PageNode[]): NewPageAnchor {
	const home = tree.find((node) => node.id === "/");
	if (home) {
		return { id: home.id, mode: "after" };
	}
	const first = tree.find((node) => node.id !== OTHER_PAGES_ID);
	if (first) {
		return { id: first.id, mode: "after" };
	}
	return findNode(tree, OTHER_PAGES_ID) ? { id: OTHER_PAGES_ID, mode: "inside" } : null;
}


// Not used while new pages get top-level addresses (see placementFor).
// // What a node means as the page a new one goes under: its address when it
// // is a page, else none (a menu heading, "Not in the menu", the top level).
// function parentAddress(node: PageNode | null): string | null {
// 	return node && node.id.startsWith("/") ? node.id : null;
// }


// What createSitePage needs for a page added at this anchor: its place in
// the site's menu (null when it stays out of the menu).
//
// `parent` is always null: a new page's address is top-level (/kitchens/)
// wherever it is added, and only the menu says it sits under Services. It
// used to go under the parent's address (/services/kitchens/), but dragging
// moves a page in the menu without touching its address, so the two left
// addresses that said one thing and the menu another. The server still
// takes a parent (createSitePage, the helper's "add"), should addresses
// ever follow the menu.
export function placementFor(tree: PageNode[], anchor: NewPageAnchor): { parent: string | null; menu: NewPageMenuPlace | null } {
	const found = anchor ? findNode(tree, anchor.id) : null;
	if (!anchor || !found) {
		return { parent: null, menu: null };
	}
	const { node } = found;
	const menuPlace = (mode: "inside" | "after"): NewPageMenuPlace | null =>
		node.menu ? { location: node.menu.location, trail: node.menu.trail, label: node.menu.label, mode } : null;
	return { parent: null, menu: menuPlace(anchor.mode) };
}


// The address part a name becomes, the way the site's helper makes it
// (the "add" command in helpers/page-seo.ts): "Café & Bar" -> "cafe-and-bar".
export function slugOf(title: string) {
	return title
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/&/g, " and ")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80)
		.replace(/-+$/g, "");
}


// The address a new page will get, for the hint under the name field.
// Whether it ends in a slash follows the site's other pages.
export function newPageAddress(pages: SitePage[], parent: string | null, title: string): string | null {
	const slug = slugOf(title);
	if (!slug) {
		return null;
	}
	const others = pages.filter((page) => page.path !== "/");
	const trailing = others.length === 0 || others.filter((page) => page.path.endsWith("/")).length * 2 >= others.length;
	const base = !parent || parent === "/" ? "" : parent.replace(/\/+$/, "");
	return `${base}/${slug}${trailing ? "/" : ""}`;
}


// Whether that address is already one of the pages (however it is written).
export function addressTaken(pages: SitePage[], address: string) {
	const key = addressKey(address);
	return pages.some((page) => addressKey(page.path) === key);
}






// ============================================
// Dragging a page (VS Code's drag and drop, for the menu)
// ============================================
// Dragging only moves a page in the site's menu: its order, which dropdown
// it is in, or whether it is in the menu at all ("Not in the menu").
// Addresses never change. See moveSitePageInMenu.
//
// Dropped on a row:
//   top quarter     before it          bottom quarter  after it
//   middle          into its dropdown (not Home's: nothing goes under Home)
// On "Not in the menu", or any page in it: out of the menu.
export type DropMode = "inside" | "before" | "after";


// The nodes from the top of the tree down to this one, itself included.
export function pathTo(tree: PageNode[], id: string): PageNode[] | null {
	for (const node of tree) {
		if (node.id === id) {
			return [node];
		}
		const below = pathTo(node.children ?? [], id);
		if (below) {
			return [node, ...below];
		}
	}
	return null;
}


// Whether a node is the "Not in the menu" folder or inside it.
export function inOtherPages(tree: PageNode[], id: string) {
	return !!pathTo(tree, id)?.some((node) => node.id === OTHER_PAGES_ID);
}


// What can be picked up: anything in the menu (a page or a heading), and a
// page in "Not in the menu" (to put it in). Not the "Not in the menu"
// folder itself, nor a stand-in for part of an address.
export function canDrag(tree: PageNode[], id: string) {
	const node = findNode(tree, id)?.node;
	if (!node || node.id === OTHER_PAGES_ID || node.id.startsWith("folder:")) {
		return false;
	}
	return !!node.menu || (node.id.startsWith("/") && inOtherPages(tree, node.id));
}


// Whether a row can take a page into its dropdown.
export function canDropInside(tree: PageNode[], id: string) {
	const node = findNode(tree, id)?.node;
	return !!node && (node.id === OTHER_PAGES_ID || (!!node.menu && node.id !== "/"));
}


// What moveSitePageInMenu needs for dropping one row on another, or null
// when that drop is not allowed (or would change nothing).
export function moveFor(tree: PageNode[], draggedId: string, targetId: string, mode: DropMode): MovePageInput | null {


	if (!canDrag(tree, draggedId) || draggedId === targetId) {
		return null;
	}
	const dragged = findNode(tree, draggedId)?.node;
	const target = findNode(tree, targetId)?.node;
	if (!dragged || !target) {
		return null;
	}
	const from = dragged.menu ? { location: dragged.menu.location, trail: dragged.menu.trail, label: dragged.menu.label } : null;
	// A heading has no page; the helper only reads the address for a page
	// that is not in the menu yet.
	const path = dragged.id.startsWith("/") ? dragged.id : "/";


	// Out of the menu: only something in it, with nothing under it.
	if (target.id === OTHER_PAGES_ID || inOtherPages(tree, target.id)) {
		if (!from || dragged.children?.length) {
			return null;
		}
		return { from, path, to: null };
	}


	// Next to or into an item of the menu, but never into itself or
	// anything under it, and nothing into Home.
	if (!target.menu || pathTo(tree, target.id)?.some((node) => node.id === dragged.id)) {
		return null;
	}
	if (mode === "inside" && !canDropInside(tree, target.id)) {
		return null;
	}
	return { from, path, to: { location: target.menu.location, trail: target.menu.trail, label: target.menu.label, mode } };


}


// Which part of a row the pointer is over, as a drop: fraction is how far
// down the row it is (0 top, 1 bottom).
export function dropModeAt(fraction: number, insideAllowed: boolean): DropMode {
	if (!insideAllowed) {
		return fraction < 0.5 ? "before" : "after";
	}
	return fraction < 0.25 ? "before" : fraction > 0.75 ? "after" : "inside";
}
