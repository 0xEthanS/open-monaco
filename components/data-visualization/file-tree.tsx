"use client"

// @/components/data-visualization/file-tree.tsx
//
// The site's pages as a tree, on the site's dashboard. The list is read from
// the site's working copy when the panel opens (loadSitePages): only its own
// pages, not blog posts, archives or other content types. They are nested
// the way the site's main menu nests them, with the pages the menu does not
// link to in a folder of their own (see page-tree.ts).
//
// The header has one labelled button, "New page", and a "..." menu for the
// occasional things (Undo, Redo, Expand all, Collapse all, Reload). They
// were five unlabelled icons before, the main one no different from the
// rest.
//
// Adding a page:
//   - "New page" always adds right below Home: the name field opens at the
//     top of the tree, and the page lands next to Home (in the menu right
//     after Home). It used to follow the selected row, as VS Code's "New
//     File" does, which a site owner could not predict.
//   - A row's "+" adds a page under that row. It and the row's "..." menu
//     (Add page inside, Remove from menu or Add to menu, Delete) show while
//     the row is hovered or selected, so they work by touch and keyboard.
//   - Either opens a name field right where the page will appear. Enter
//     adds it; Escape or clicking away cancels (adding writes to the site,
//     so a stray click must not do it). Under the field: the address
//     it will get and where it goes in the site's menu, or what is wrong.
// Adding writes the page into the site's working copy (createSitePage): an
// unpublished change, one undo step, live on Publish.
//
// Unpublished changes show the way VS Code shows changed files: a new page
// is green and marked "New", a page whose content changed is amber and
// marked "Edited", a folder holding either gets a dot (so it shows while
// closed), and the header says how many files are unpublished in all
// (changes to shared parts of the site count there, not on a page).
//
// Pages can be dragged to reorganize the site's menu, as files are dragged in
// VS Code: drop on the top or bottom edge of a row to go before or after it,
// on the middle to go into its dropdown (a closed one opens after a moment),
// or on "Not in the menu" to come out of the menu. A line or a highlight
// shows where it will land. Only the menu changes; addresses stay as they
// are (moveSitePageInMenu). One undo step.
//
// A page is designed in the editor, in a chat. The toast for a page just
// added has "Design page", and every page's "..." menu starts with "Design
// in editor": both open the editor with a new chat for the site
// (/dashboard/chat?site=...), in the same tab, so Back returns here. The
// link also carries the page (&page=<address>&title=<name>): the editor
// puts a starter line in its message box from them, unsent, and can open
// its preview there once it learns to. Adding a page never jumps to the
// editor by itself: several are often added in a row.
//
// In the editor the same panel opens in a dialog (the site name's dropdown
// in the header, see chat.tsx) with the `editor` prop. There the user is
// already where pages are designed, so nothing sends them to a new chat:
// a page just added is handed to the editor (onOpenPage), which closes the
// dialog and shows it in the preview of the chat that is open, and each
// page's menu has "Open in preview" in place of "Design in editor", which
// makes the dialog the editor's page switcher too.
//
// Every add, delete and move answers with a toast that carries Undo (the
// notes used to stack under the header and stay there). Undo and Redo, in
// the toast and in the header's menu, step the site's undo timeline, the
// same one as the editor's arrows (POST /api/devenv/history): each change
// made here is one step on it, and the menu names the step it would act on.
// The tree is read again after each.
//
// A page added by mistake can be deleted again while it is still new (not
// yet published): Delete in its row's menu, or the Delete key with it
// selected, asks first, then takes out its file, address and menu entry
// (deleteNewSitePage). A page the live site has never offers this.
//
// From the keyboard, with a row selected: Alt+Up / Alt+Down move a page
// among the menu items beside it; Delete (or Cmd/Ctrl+Backspace) asks to
// delete a new page.

import { ChevronsDownUp, ChevronsUpDown, Eye, FileIcon, FilePlus2, Loader2, MoreHorizontal, Pencil, Plus, Redo2, RotateCw, Trash2, Undo2 } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { createSitePage, deleteNewSitePage, loadSitePages, moveSitePageInMenu } from "@/app/dashboard/pages/actions"
import {
	addressTaken,
	canAddInside,
	canDrag,
	canDropInside,
	countPages,
	type DropMode,
	dropModeAt,
	findNode,
	folderIds,
	inOtherPages,
	moveFor,
	type NewPageAnchor,
	newPageAddress,
	OTHER_PAGES_ID,
	type PageNode,
	pageTree,
	placementFor,
	rootAnchor,
} from "@/components/data-visualization/page-tree"
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { File, Folder, Tree, TreeRowActions } from "@/components/ui/file-tree"
import { Skeleton } from "@/components/ui/skeleton"
import { useSiteHistory } from "@/hooks/use-site-history"
import { cn } from "@/lib/utils"
import type { MovePageInput, SiteMenu, SitePage } from "@/services/dev-environment/types"






type Status = "loading" | "ready" | "error"


// The rows. Set from here rather than in components/ui/file-tree.tsx, so
// the tree component keeps its own plain look: every row (data-tree-row: a
// page's button, a folder's trigger, or the split row of a page that has
// pages under it) gets room to breathe and wraps a long title instead of
// running off the edge. Its hover buttons ("+", trash) sit right after it.
const ROWS = cn(
	// As wide as the row's icon and name, not the whole panel: the blank
	// space to the right of a name is the tree's empty space, and a click
	// there selects the root. (Full-width rows made that space part of the
	// row, so "clicking the whitespace" next to a page in About Us picked
	// that page, and New page went into About Us.)
	"[&_[data-tree-row]]:w-fit [&_[data-tree-row]]:max-w-full [&_[data-tree-row]]:items-start [&_[data-tree-row]]:gap-2 [&_[data-tree-row]]:rounded-md [&_[data-tree-row]]:px-2 [&_[data-tree-row]]:py-1.5",
	"[&_[data-tree-row]]:text-left [&_[data-tree-row]]:leading-snug [&_[data-tree-row]]:transition-colors [&_[data-tree-row]:hover]:bg-muted/70",
	"[&_[data-tree-row]_svg]:mt-0.5 [&_[data-tree-row]_svg]:shrink-0 [&_[data-tree-row]_svg]:text-muted-foreground",
	// Inside a split row: the name's own button lays out like a whole row.
	"[&_[data-tree-row]_button]:gap-2",
	// Beside its hover buttons a row shrinks (wrapping its name) rather than
	// pushing them out of the panel.
	"[&_[data-tree-row]]:min-w-0",
	// A row that can be dragged shows it on its name, not on the blank
	// space beside it.
	"[&_[data-can-drag]>[data-tree-row]]:cursor-grab",
)


// The colours of the two kinds of change, as VS Code colours changed files.
const CHANGE_TEXT = {
	added: "text-emerald-700 dark:text-emerald-400",
	modified: "text-amber-700 dark:text-amber-400",
} as const
const CHANGE_LABEL = { added: "New", modified: "Edited" } as const
const CHANGE_TITLE = {
	added: "New since the last publish",
	modified: "Changed since the last publish",
} as const

// How long a toast with an Undo (or Redo) button stays up: long enough to
// read it and reach the button. The default, 4 seconds, was gone first.
const UNDO_TOAST_MS = 8000

// After this long away, coming back to the tab reloads the list quietly, so
// an undo or a publish made in the editor shows here.
const STALE_AFTER_MS = 30 * 1000


// The tallest the tree gets before it scrolls (on its scroll area's
// viewport, the part that scrolls). Below this it is as tall as its rows
// plus the empty space after them.
const TREE_MOST_HEIGHT = "[&_[data-radix-scroll-area-viewport]]:max-h-[36rem]"


// The header's small icon buttons, as in VS Code's explorer.
const HEADER_BUTTON = "inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"


// Where the name field is open, and what has been typed into it.
type Adding = {
	anchor: NewPageAnchor
	name: string
	saving: boolean
	// From the server, after Enter. What is wrong with the name as typed
	// is worked out as it is typed (see `problem` below).
	error: string | null
}






// What the editor asks of the panel when it shows it in its dialog.
export type SitePagesEditorMode = {
	// Show this page in the editor's preview. `created`: it was just added.
	onOpenPage: (page: { path: string; title: string; created: boolean }) => void
	// Open with the name field for a new page ready (the menu's "New page").
	startWithNewPage?: boolean
}


// (Was FileTreeDemo, from the tree component's demo it started as.)
export function SitePagesTree({ repoName, editor }: { repoName: string; editor?: SitePagesEditorMode }) {


	const [status, setStatus] = useState<Status>("loading")
	const [pages, setPages] = useState<SitePage[]>([])
	const [menus, setMenus] = useState<SiteMenu[]>([])
	const [error, setError] = useState<string | null>(null)
	// Every file changed since the last publish, page or not.
	const [unpublished, setUnpublished] = useState<string[]>([])
	const loadedAt = useRef(0)

	// The site's undo timeline, for Undo and Redo. Read again whenever the
	// tree is (a ref, so `apply` below stays the same function).
	const { history, set: setHistory, refresh: refreshHistory } = useSiteHistory(repoName)
	const refreshHistoryRef = useRef(refreshHistory)
	refreshHistoryRef.current = refreshHistory
	const [stepping, setStepping] = useState<"undo" | "redo" | null>(null)

	// The tree's open folders and selected row, kept here so adding a page
	// can open the folder it goes in and select the new page.
	const [expanded, setExpanded] = useState<string[] | null>(null)
	// null: nothing selected, which means the root.
	const [selected, setSelected] = useState<string | null>(null)
	// The root was picked by clicking the tree's empty space: the box is
	// outlined until a row is picked or the panel loses focus.
	const [rootSelected, setRootSelected] = useState(false)

	const [adding, setAdding] = useState<Adding | null>(null)

	// Deleting a new page: the page asked about, whether it is under way,
	// and what went wrong.
	const [deleting, setDeleting] = useState<{ node: PageNode; busy: boolean; error: string | null } | null>(null)

	// Dragging: the row picked up, where it would land, and whether a move
	// is under way.
	const [dragId, setDragId] = useState<string | null>(null)
	const [drop, setDrop] = useState<{ id: string; mode: DropMode } | null>(null)
	const [moving, setMoving] = useState(false)
	// Hovering a closed folder while dragging opens it after a moment.
	const openTimer = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null)


	// ============================================
	// Loading
	// ============================================
	// mode (see loadSitePages): "after" one of the panel's own changes is
	// the usual reload; "full" also syncs with main; "quiet" never starts a
	// stopped environment.
	const load = useCallback(async (mode: "full" | "after" | "quiet" = "after") => {
		const result = await loadSitePages(repoName, mode).catch(() => null)
		loadedAt.current = Date.now()
		if (!result) {
			return { ok: false as const, error: "Couldn't load the site's pages. Try again in a moment." }
		}
		return result
	}, [repoName])

	// What a load brought back, into state.
	const apply = useCallback((result: Awaited<ReturnType<typeof load>>) => {
		if (result.ok) {
			setPages(result.pages)
			setMenus(result.menus ?? [])
			setUnpublished(result.unpublished ?? [])
			setStatus("ready")
			refreshHistoryRef.current()
		} else {
			setError(result.error)
			setStatus("error")
		}
	}, [])

	useEffect(() => {
		let cancelled = false
		setStatus("loading")
		load("full").then((result) => {
			if (!cancelled) {
				apply(result)
			}
		})
		return () => {
			cancelled = true
		}
	}, [load, apply])

	const refresh = async () => {
		setAdding(null)
		setStatus("loading")
		apply(await load("full"))
	}

	// Back on the tab after a while: reload without the skeleton, unless a
	// name is being typed (the field would lose its place).
	const addingRef = useRef(adding)
	addingRef.current = adding
	useEffect(() => {
		const onVisible = () => {
			if (document.visibilityState !== "visible") {
				return
			}
			if (addingRef.current || Date.now() - loadedAt.current < STALE_AFTER_MS) {
				return
			}
			load("quiet").then((result) => {
				if (result.ok && !addingRef.current) {
					apply(result)
				}
			})
		}
		document.addEventListener("visibilitychange", onVisible)
		return () => document.removeEventListener("visibilitychange", onVisible)
	}, [load, apply])


	const elements = useMemo(() => pageTree(pages, menus), [pages, menus])
	const count = useMemo(() => countPages(elements), [elements])

	// The menu's folders open at first; after that, what the user opened.
	useEffect(() => {
		if (status === "ready" && expanded === null) {
			setExpanded(folderIds(elements))
		}
	}, [status, elements, expanded])




	// ============================================
	// Undo and redo
	// ============================================
	// What it acted on is named from the server's answer (after an undo, the
	// step it can now redo), so a toast's Undo pressed later still says the
	// right thing. stepRef: a toast outlives the render that made it.
	const step = async (action: "undo" | "redo") => {
		if (stepping || moving || adding?.saving || deleting?.busy) {
			return
		}
		setStepping(action)
		const id = toast.loading(action === "undo" ? "Undoing…" : "Redoing…")
		try {
			const response = await fetch("/api/devenv/history", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ repoName, action }),
			})
			const result = await response.json().catch(() => ({}))
			if (!response.ok) {
				throw new Error(result.error || `Could not ${action}.`)
			}
			setHistory(result)
			apply(await load())
			const label: string | undefined = action === "undo" ? result.redoLabel : result.undoLabel
			toast.success(`${action === "undo" ? "Undid" : "Redid"}: ${label ?? "the last change"}`, {
				id,
				duration: UNDO_TOAST_MS,
				action: action === "undo"
					? { label: "Redo", onClick: () => stepRef.current("redo") }
					: { label: "Undo", onClick: () => stepRef.current("undo") },
			})
		} catch (err) {
			toast.error(err instanceof Error ? err.message : `Could not ${action}.`, { id })
			refreshHistory()
		} finally {
			setStepping(null)
		}
	}
	const stepRef = useRef(step)
	stepRef.current = step

	// The editor, with a new chat for this site, told which page it is for.
	const router = useRouter()
	const editorHref = (path: string, title: string) =>
		`/dashboard/chat?site=${encodeURIComponent(repoName)}&page=${encodeURIComponent(path)}&title=${encodeURIComponent(title)}`

	// The Undo a toast carries after a change made here.
	const undoAction = { label: "Undo", onClick: () => stepRef.current("undo") }




	// ============================================
	// Adding a page
	// ============================================
	const startAdding = (anchor: NewPageAnchor) => {
		if (adding?.saving) {
			return
		}
		setAdding({ anchor, name: "", saving: false, error: null })
		// The folder it goes in opens, so the field shows.
		if (anchor?.mode === "inside") {
			setExpanded((current) => (current?.includes(anchor.id) ? current : [...(current ?? []), anchor.id]))
		}
	}

	// The editor's "New page": the name field is open as soon as the pages
	// are in. Once, however often the effect runs.
	const startedWithNewPage = useRef(false)
	// biome-ignore lint/correctness/useExhaustiveDependencies: startAdding is this render's; only the first ready render matters.
	useEffect(() => {
		if (!editor?.startWithNewPage || status !== "ready" || startedWithNewPage.current) {
			return
		}
		startedWithNewPage.current = true
		startAdding(rootAnchor(elements))
	}, [editor?.startWithNewPage, status, elements])

	const placement = useMemo(
		() => (adding ? placementFor(elements, adding.anchor) : null),
		[adding, elements]
	)
	const address = adding && placement ? newPageAddress(pages, placement.parent, adding.name) : null

	// What is wrong with the name as typed, shown as it is typed (VS Code
	// does the same for a file name that is taken).
	const problem = (() => {
		if (!adding || !adding.name.trim()) {
			return null
		}
		if (!address) {
			return "Use some letters or numbers in the name: it becomes the page's address."
		}
		if (addressTaken(pages, address)) {
			return `There is already a page at ${address}. Choose a different name.`
		}
		if (adding.name.trim().length > 120) {
			return "A page name must be at most 120 characters."
		}
		return null
	})()

	// Where it goes in the site's menu, in words, for the hint.
	const menuHint = (() => {
		if (!placement?.menu) {
			return "Not in the site's menu"
		}
		const label = placement.menu.label || "the menu item"
		return placement.menu.mode === "inside" ? `Added to the site's menu under ${label}` : `Added to the site's menu after ${label}`
	})()

	const commit = async () => {
		if (!adding || adding.saving) {
			return
		}
		const title = adding.name.trim()
		if (!title) {
			setAdding(null)
			return
		}
		if (problem || !placement) {
			return
		}

		setAdding({ ...adding, saving: true, error: null })
		// In the editor the preview goes to the page at once, so the answer
		// waits until the site serves it.
		const result = await createSitePage(repoName, { title, ...placement, waitUntilServed: !!editor }).catch(() => null)
		if (!result || !result.ok) {
			setAdding((current) => current && { ...current, saving: false, error: result?.error ?? "That page could not be added. Try again in a moment." })
			return
		}

		// The tree again, from the site as it is now, with the new page in it.
		const reloaded = await load()
		if (reloaded.ok) {
			apply(reloaded)
		}
		setAdding(null)
		setSelected(result.path)
		// The next step for a new page is designing it, so that is the toast's
		// main button; Undo sits beside it. (A click on either closes the
		// toast, so it does not follow the user into the editor.)
		// In the editor there is nowhere to send the user: the page opens in
		// the preview of the chat they are in, and the toast keeps only Undo.
		if (editor) {
			toast.success(`Added ${result.title}`, {
				description: `${result.path} · Not live until you publish.`,
				action: undoAction,
				duration: UNDO_TOAST_MS,
			})
			editor.onOpenPage({ path: result.path, title: result.title, created: true })
			return
		}
		const href = editorHref(result.path, result.title)
		toast.success(`Added ${result.title}`, {
			description: `${result.path} · Not live until you publish.`,
			action: { label: "Design page", onClick: () => router.push(href) },
			cancel: undoAction,
			duration: UNDO_TOAST_MS,
		})
	}

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Enter") {
			event.preventDefault()
			commit()
		} else if (event.key === "Escape") {
			event.preventDefault()
			if (!adding?.saving) {
				setAdding(null)
			}
		}
	}

	// Clicking away closes the field without adding anything. (It used to
	// add the page, as VS Code does for a file. Here that writes to the site:
	// a click on Reload, Undo or anywhere else with a name typed made a page
	// nobody asked for.) A save already under way carries on.
	const onBlur = () => {
		if (!adding || adding.saving) {
			return
		}
		setAdding(null)
	}


	// The name field, drawn where the page will appear.
	const field = adding && (
		<div className="px-2 py-1" data-testid="new-page-field" key="new-page-field">
			<div className="flex items-center gap-2">
				<span aria-hidden="true" className="size-4 shrink-0" />
				{adding.saving ? (
					<Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
				) : (
					<FileIcon className="size-4 shrink-0 text-muted-foreground" />
				)}
				<input
					aria-describedby="new-page-hint"
					aria-invalid={!!(problem || adding.error)}
					aria-label="New page name"
					autoFocus
					className={cn(
						"h-7 w-full min-w-0 rounded-sm border bg-background px-1.5 text-sm outline-none ring-1 transition-colors",
						problem || adding.error ? "border-destructive ring-destructive/40" : "border-ring ring-ring/30",
						adding.saving && "opacity-60",
					)}
					disabled={adding.saving}
					maxLength={200}
					onBlur={onBlur}
					onChange={(event) => setAdding({ ...adding, name: event.target.value, error: null })}
					onKeyDown={onKeyDown}
					placeholder="Page name"
					spellCheck={false}
					value={adding.name}
				/>
			</div>
			<div className="ml-12 mt-1" id="new-page-hint">
				{problem || adding.error ? (
					<p className="rounded-sm border border-destructive/50 bg-destructive/10 px-2 py-1 text-xs text-destructive">
						{problem || adding.error}
					</p>
				) : (
					<p className="text-xs leading-snug text-muted-foreground">
						{adding.saving ? "Adding the page…" : (
							<>
								{address ?? "The address comes from the name"}
								<span className="block">{menuHint}</span>
							</>
						)}
					</p>
				)}
			</div>
		</div>
	)


	// ============================================
	// Deleting a new page
	// ============================================
	// Only a page that is new since the last publish, with nothing under it
	// (the server checks both again).
	const canDelete = (node: PageNode | undefined) =>
		!!node && node.change === "added" && !node.children?.length

	const askToDelete = (node: PageNode) => {
		if (adding?.saving || !canDelete(node)) {
			return
		}
		setDeleting({ node, busy: false, error: null })
	}

	const confirmDelete = async () => {
		if (!deleting || deleting.busy) {
			return
		}
		const { node } = deleting
		setDeleting({ ...deleting, busy: true, error: null })
		const result = await deleteNewSitePage(repoName, node.id).catch(() => null)
		if (!result || !result.ok) {
			setDeleting({ node, busy: false, error: result?.error ?? "That page could not be deleted. Try again in a moment." })
			return
		}
		const reloaded = await load()
		apply(reloaded)
		setDeleting(null)
		setSelected(null)
		toast.success(`Deleted ${node.name}`, { action: undoAction, duration: UNDO_TOAST_MS })
	}

	// The panel's keys, with a row selected and no name being typed:
	//   Delete, or Cmd/Ctrl+Backspace (VS Code's on a Mac): ask to delete a
	//     new page. Plain Backspace does nothing: it is too easy to hit.
	//   Alt+Up / Alt+Down: move the page up or down among the items beside
	//     it in the menu, the keyboard's way to do what dragging does. It
	//     stays within its dropdown and never leaves the menu.
	const onTreeKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		if (event.target instanceof HTMLInputElement || adding) {
			return
		}
		// Keys pressed in an open menu belong to the menu.
		if ((event.target as Element).closest?.("[role=menu]")) {
			return
		}
		const found = selected ? findNode(elements, selected) : null
		if (!found) {
			return
		}

		if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
			if (moving || stepping || deleting) {
				return
			}
			const beside = found.parent?.children ?? elements
			const other = beside[beside.indexOf(found.node) + (event.key === "ArrowUp" ? -1 : 1)]
			if (!other || other.id === OTHER_PAGES_ID || inOtherPages(elements, other.id)) {
				return
			}
			const target = { id: other.id, mode: (event.key === "ArrowUp" ? "before" : "after") as DropMode }
			if (!moveFor(elements, found.node.id, target.id, target.mode)) {
				return
			}
			event.preventDefault()
			doMove(found.node.id, target)
			return
		}

		const deleteKey = event.key === "Delete" || (event.key === "Backspace" && (event.metaKey || event.ctrlKey))
		if (deleteKey && canDelete(found.node)) {
			event.preventDefault()
			askToDelete(found.node)
		}
	}


	// ============================================
	// Dragging to reorganize the menu
	// ============================================
	const clearOpenTimer = () => {
		if (openTimer.current) {
			clearTimeout(openTimer.current.timer)
		}
		openTimer.current = null
	}

	const endDrag = () => {
		clearOpenTimer()
		setDragId(null)
		setDrop(null)
	}

	// One move in the site's menu, however it was asked for (a drop, the
	// keyboard, a row's menu).
	const performMove = async (move: MovePageInput, node: PageNode) => {
		if (moving) {
			return
		}
		setMoving(true)
		const id = toast.loading(`Moving ${node.name}…`)
		const result = await moveSitePageInMenu(repoName, move).catch(() => null)
		if (!result || !result.ok) {
			// The menu changed since this tree was loaded (another tab, the
			// editor): load it again so the next move starts from what is there.
			if (result?.reason === "special") {
				apply(await load())
			}
			setMoving(false)
			toast.error(result?.error ?? "That move could not be made. Try again in a moment.", { id })
			return
		}
		apply(await load())
		setMoving(false)
		if (node.id.startsWith("/")) {
			setSelected(node.id)
		}
		toast.success(
			move.to
				? move.from
					? `Moved ${node.name}` : `Put ${node.name} in the menu` : `Took ${node.name} out of the menu`,
			{ id, description: "Only the menu changed. The page's address is the same.", action: undoAction, duration: UNDO_TOAST_MS },
		)
	}

	const doMove = async (draggedId: string, target: { id: string; mode: DropMode }) => {
		const move = moveFor(elements, draggedId, target.id, target.mode)
		const dragged = findNode(elements, draggedId)?.node
		endDrag()
		if (!move || !dragged) {
			return
		}
		await performMove(move, dragged)
	}

	// Dragging follows the pointer itself (pointerdown, then moves past a few
	// pixels, then pointerup over a row), not the browser's HTML5 drag and
	// drop: with that, the drop event never arrived in a real browser, so a
	// dragged page never moved. Where it lands is the row under the pointer
	// on release (document.elementFromPoint), marked while dragging.
	const DRAG_START_PX = 4
	const pressRef = useRef<{ id: string; x: number; y: number; active: boolean } | null>(null)
	const [ghost, setGhost] = useState<{ x: number; y: number; name: string } | null>(null)

	// The drop for the pointer at (x, y), or null where nothing can land.
	const dropAt = (draggedId: string, x: number, y: number): { id: string; mode: DropMode } | null => {
		const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drag-id]")
		const id = row?.dataset.dragId
		if (!row || !id) {
			return null
		}
		let target: { id: string; mode: DropMode }
		if (inOtherPages(elements, id)) {
			// A page in "Not in the menu" stands for the folder: out of the menu.
			target = { id: OTHER_PAGES_ID, mode: "inside" }
		} else {
			const rect = row.getBoundingClientRect()
			const fraction = rect.height ? (y - rect.top) / rect.height : 0.5
			target = { id, mode: dropModeAt(fraction, canDropInside(elements, id)) }
		}
		return moveFor(elements, draggedId, target.id, target.mode) ? target : null
	}

	// What the pointer does while a row is pressed or being dragged, as of
	// the latest render (it reads the tree and the open folders). Kept in a
	// ref so the window listeners below are attached once, not taken off
	// and put back on every render.
	const pointer = useRef<{ move: (event: PointerEvent) => void; finish: (commit: boolean, event?: PointerEvent) => void }>({
		move: () => undefined,
		finish: () => undefined,
	})

	pointer.current.move = (event) => {
		const press = pressRef.current
		if (!press) {
			return
		}
		if (!press.active) {
			if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_START_PX) {
				return
			}
			press.active = true
			setDragId(press.id)
			document.body.style.userSelect = "none"
			document.body.style.cursor = "grabbing"
		}
		event.preventDefault()
		const name = findNode(elements, press.id)?.node.name ?? ""
		setGhost({ x: event.clientX, y: event.clientY, name })
		const target = dropAt(press.id, event.clientX, event.clientY)
		setDrop((current) => (current?.id === target?.id && current?.mode === target?.mode ? current : target))
		// Open a closed folder held over its middle.
		const closed = !!target && !!findNode(elements, target.id)?.node.children?.length && !expanded?.includes(target.id)
		if (target?.mode === "inside" && closed) {
			if (openTimer.current?.id !== target.id) {
				clearOpenTimer()
				const id = target.id
				openTimer.current = {
					id,
					timer: setTimeout(() => {
						setExpanded((current) => (current?.includes(id) ? current : [...(current ?? []), id]))
						openTimer.current = null
					}, 600),
				}
			}
		} else if (openTimer.current && openTimer.current.id !== target?.id) {
			clearOpenTimer()
		}
	}

	pointer.current.finish = (commit, event) => {
		const press = pressRef.current
		pressRef.current = null
		if (!press?.active) {
			return
		}
		document.body.style.userSelect = ""
		document.body.style.cursor = ""
		// The click that follows the release is part of the drag, not a
		// click on whatever is under the pointer.
		const swallow = (click: MouseEvent) => {
			click.stopPropagation()
			click.preventDefault()
		}
		window.addEventListener("click", swallow, { capture: true, once: true })
		setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0)
		const target = commit && event ? dropAt(press.id, event.clientX, event.clientY) : null
		setGhost(null)
		if (target) {
			doMove(press.id, target)
		} else {
			endDrag()
		}
	}

	useEffect(() => {
		const onMove = (event: PointerEvent) => pointer.current.move(event)
		const onUp = (event: PointerEvent) => pointer.current.finish(true, event)
		const onCancel = () => pointer.current.finish(false)
		const onKey = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape" && pressRef.current?.active) {
				pointer.current.finish(false)
			}
		}

		window.addEventListener("pointermove", onMove)
		window.addEventListener("pointerup", onUp)
		window.addEventListener("pointercancel", onCancel)
		window.addEventListener("keydown", onKey)
		return () => {
			window.removeEventListener("pointermove", onMove)
			window.removeEventListener("pointerup", onUp)
			window.removeEventListener("pointercancel", onCancel)
			window.removeEventListener("keydown", onKey)
			// Leaving the page in the middle of a drag: give the page its text
			// selection and cursor back, and drop the folder-opening timer.
			if (pressRef.current?.active) {
				document.body.style.userSelect = ""
				document.body.style.cursor = ""
			}
			pressRef.current = null
			if (openTimer.current) {
				clearTimeout(openTimer.current.timer)
			}
			openTimer.current = null
		}
	}, [])

	// A row's part in dragging: pressing its name can start a drag, it says
	// which page it is (data-drag-id) for finding the drop, and it shows a
	// drop. data-can-drag puts the grab cursor on the name only (see ROWS).
	const rowDrag = (node: PageNode): React.HTMLAttributes<HTMLDivElement> => {
		const busy = moving || !!adding || !!deleting || !!stepping
		const landing = drop && drop.id === node.id ? drop.mode : null
		return {
			"data-drag-id": node.id,
			// Keeps the row's "+" and menu showing while it is selected.
			"data-selected": selected === node.id ? "" : undefined,
			"data-can-drag": canDrag(elements, node.id) && !busy ? "" : undefined,
			className: cn(
				"rounded-md",
				dragId === node.id && "opacity-40",
				landing === "before" && "shadow-[inset_0_2px_0_0_var(--primary)]",
				landing === "after" && "shadow-[inset_0_-2px_0_0_var(--primary)]",
				landing === "inside" && "bg-primary/10 ring-1 ring-inset ring-primary/60",
			),
			onPointerDown: (event) => {
				if (event.button !== 0 || busy || !canDrag(elements, node.id)) {
					return
				}
				// From the row's icon and name only: the blank space beside it is
				// the tree's empty space (a click there selects the root), and
				// the row's own buttons ("+", trash) are not a grip either.
				if (!(event.target as Element).closest("[data-tree-row]")) {
					return
				}
				// The innermost row only: a folder's row holds no other rows, but
				// keep a press from also counting for anything around it.
				event.stopPropagation()
				pressRef.current = { id: node.id, x: event.clientX, y: event.clientY, active: false }
			},
		} as React.HTMLAttributes<HTMLDivElement>
	}


	// The "+" on a row: a new page under it.
	const addButton = (node: PageNode) =>
		canAddInside(node) && !adding?.saving ? (
			<button
				aria-label={`New page under ${node.name}`}
				className={ROW_BUTTON}
				data-testid="row-new-page"
				onClick={(event) => {
					event.stopPropagation()
					startAdding({ id: node.id, mode: "inside" })
				}}
				title={`New page under ${node.name}`}
				type="button"
			>
				<Plus className="size-3.5" />
			</button>
		) : null


	// A page's "..." menu: what can be done with it, in words. The items a
	// page cannot use stay in the list, greyed, with the reason under them.
	const ROW_BUTTON = "inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
	const rowMenu = (node: PageNode) => {
		if (!node.id.startsWith("/") || adding?.saving) {
			return null
		}
		const busy = moving || !!stepping || !!deleting
		const hasPagesUnder = !!node.children?.length
		// Out of the menu: straight from its place in it. Into the menu: after
		// its last top-level item.
		const lastInMenu = [...elements].reverse().find((entry) => entry.menu)
		const intoMenu = !node.menu && lastInMenu ? moveFor(elements, node.id, lastInMenu.id, "after") : null
		const outOfMenu: MovePageInput | null = node.menu
			? { from: { location: node.menu.location, trail: node.menu.trail, label: node.menu.label }, path: node.id, to: null }
			: null
		const deletable = canDelete(node)
		return (
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<button
						aria-label={`Actions for ${node.name}`}
						className={ROW_BUTTON}
						data-testid="row-menu"
						title="More actions"
						type="button"
					>
						<MoreHorizontal className="size-3.5" />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent
					align="end"
					className="w-60"
					// "Add page inside" opens the name field, which takes the focus;
					// handing it back to this button would close the field again.
					onCloseAutoFocus={(event) => event.preventDefault()}
				>
					{editor ? (
						<DropdownMenuItem
							data-testid="row-open"
							onSelect={() => editor.onOpenPage({ path: node.id, title: node.name, created: false })}
						>
							<Eye />
							Open in preview
						</DropdownMenuItem>
					) : (
						<DropdownMenuItem asChild>
							<Link data-testid="row-design" href={editorHref(node.id, node.name)}>
								<Pencil />
								Design in editor
							</Link>
						</DropdownMenuItem>
					)}
					<DropdownMenuSeparator />
					{canAddInside(node) && (
						<DropdownMenuItem onSelect={() => startAdding({ id: node.id, mode: "inside" })}>
							<FilePlus2 />
							Add page inside
						</DropdownMenuItem>
					)}
					{outOfMenu && (
						<DropdownMenuItem disabled={busy || hasPagesUnder} onSelect={() => performMove(outOfMenu, node)}>
							<span className="flex flex-col">
								Remove from menu
								{hasPagesUnder && <span className="text-xs text-muted-foreground">Move the pages under it first</span>}
							</span>
						</DropdownMenuItem>
					)}
					{!node.menu && (
						<DropdownMenuItem disabled={busy || !intoMenu} onSelect={() => intoMenu && performMove(intoMenu, node)}>
							Add to menu
						</DropdownMenuItem>
					)}
					<DropdownMenuSeparator />
					<DropdownMenuItem
						className={deletable ? "text-destructive focus:text-destructive" : undefined}
						disabled={busy || !deletable}
						onSelect={() => askToDelete(node)}
					>
						<Trash2 />
						<span className="flex flex-col">
							Delete
							{!deletable && (
								<span className="text-xs text-muted-foreground">
									{node.change === "added" ? "Delete the pages under it first" : "Published pages can't be deleted here"}
								</span>
							)}
						</span>
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		)
	}


	// The mark at the end of a row: "New" / "Edited" for a changed page, a
	// dot for a folder with changes under it.
	const changeBadge = (node: PageNode) => {
		if (node.change) {
			return (
				<span
					className={cn("ml-auto shrink-0 self-center text-[11px] font-medium leading-none", CHANGE_TEXT[node.change])}
					data-change={node.change}
					title={CHANGE_TITLE[node.change]}
				>
					{CHANGE_LABEL[node.change]}
				</span>
			)
		}
		if (node.changedInside) {
			return (
				<span
					aria-label="Has unpublished changes inside"
					className="ml-auto size-1.5 shrink-0 self-center rounded-full bg-amber-500"
					data-change="inside"
					role="img"
					title="Has unpublished changes inside"
				/>
			)
		}
		return null
	}


	// The tree, drawn here (not from `elements` inside Tree) so the name
	// field and the rows' "+" can sit among the rows.
	const renderNodes = (nodes: PageNode[]): React.ReactNode[] =>
		nodes.flatMap((node) => {
			const out: React.ReactNode[] = []
			const children = node.children ?? []
			const fieldInside = adding?.anchor?.id === node.id && adding.anchor.mode === "inside"
			const add = addButton(node)
			const menu = rowMenu(node)
			const actions = add || menu ? <>{add}{menu}</> : null
			const badge = changeBadge(node)
			const tint = node.change ? CHANGE_TEXT[node.change] : undefined

			if (children.length || fieldInside) {
				out.push(
					<Folder
						actions={actions}
						badge={badge}
						className={tint}
						element={node.name}
						isPage={node.isPage}
						isSelectable={node.isSelectable}
						key={node.id}
						rowProps={rowDrag(node)}
						value={node.id}
					>
						{fieldInside && field}
						{renderNodes(children)}
					</Folder>
				)
			} else {
				const drag = rowDrag(node)
				out.push(
					<div
						key={node.id}
						{...drag}
						className={cn("group/row relative flex items-start", drag.className)}
						data-has-actions={actions ? "" : undefined}
					>
						<File className={tint} isSelectable={node.isSelectable} value={node.id}>
							<span>{node.name}</span>
							{badge}
						</File>
						{actions && <TreeRowActions>{actions}</TreeRowActions>}
					</div>
				)
			}

			if (adding?.anchor?.id === node.id && adding.anchor.mode === "after") {
				out.push(field)
			}
			return out
		})




	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the keys (Alt+arrows, Delete) are shortcuts for the rows inside, which are the focusable things; the section only hears them bubble.
		// biome-ignore lint/a11y/noNoninteractiveElementInteractions: as above.
		<section
			// In the editor's dialog the dialog is the card.
			className={cn("flex w-full flex-col overflow-hidden rounded-md border border-secondary bg-card dark:border-card", editor && "rounded-none border-0 bg-transparent")}
			data-testid="site-pages"
			onKeyDown={onTreeKeyDown}
		>


			{/* pr-12 in the dialog: room for the dialog's own close button. */}
			<div className={cn("flex items-start justify-between gap-3 border-b px-5 py-4", editor && "pr-12")}>
				<div className="min-w-0">
					<h2 className="text-sm font-medium">
						Pages
						{status === "ready" && count > 0 && (
							<span className="ml-2 font-normal tabular-nums text-muted-foreground">{count}</span>
						)}
					</h2>
					<p className="mt-0.5 text-xs text-muted-foreground">
						Arranged as your site&apos;s menu shows them.
					</p>
					{status === "ready" && unpublished.length > 0 && editor && (
						// Already in the editor, where Publish is: not a link.
						<span
							className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300"
							data-testid="unpublished-changes"
						>
							<span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
							{unpublished.length} unpublished {unpublished.length === 1 ? "change" : "changes"}
						</span>
					)}
					{status === "ready" && unpublished.length > 0 && !editor && (
						<Link
							className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-500/20 dark:text-amber-300"
							data-testid="unpublished-changes"
							href={`/dashboard/chat?site=${encodeURIComponent(repoName)}`}
							title={`Not live yet:\n${unpublished.slice(0, 12).join("\n")}${unpublished.length > 12 ? "\n…" : ""}\n\nReview and publish them from the editor.`}
						>
							<span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
							{unpublished.length} unpublished {unpublished.length === 1 ? "change" : "changes"}
						</Link>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-1">
					<Button
						className="h-8 gap-1.5 px-2.5"
						data-testid="new-page-button"
						disabled={status !== "ready" || !!adding?.saving}
						// Always right below Home, whatever is selected.
						onClick={() => startAdding(rootAnchor(elements))}
						// Keeps the focus where it is, so a click here with the
						// field open does not first close it through its blur.
						onMouseDown={(event) => event.preventDefault()}
						size="sm"
						type="button"
					>
						<Plus className="size-4" />
						New page
					</Button>
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<button
								aria-label="More actions"
								className={HEADER_BUTTON}
								data-testid="pages-menu"
								title="More actions"
								type="button"
							>
								<MoreHorizontal className="size-4" />
							</button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="w-64">
							<DropdownMenuItem
								data-testid="pages-undo"
								disabled={status !== "ready" || !history?.canUndo || !!stepping || moving || !!adding?.saving}
								onSelect={() => step("undo")}
							>
								<Undo2 />
								<span className="truncate">Undo{history?.undoLabel ? `: ${history.undoLabel}` : ""}</span>
							</DropdownMenuItem>
							<DropdownMenuItem
								data-testid="pages-redo"
								disabled={status !== "ready" || !history?.canRedo || !!stepping || moving || !!adding?.saving}
								onSelect={() => step("redo")}
							>
								<Redo2 />
								<span className="truncate">Redo{history?.redoLabel ? `: ${history.redoLabel}` : ""}</span>
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem disabled={status !== "ready"} onSelect={() => setExpanded(folderIds(elements, true))}>
								<ChevronsUpDown />
								Expand all
							</DropdownMenuItem>
							<DropdownMenuItem disabled={status !== "ready"} onSelect={() => setExpanded([])}>
								<ChevronsDownUp />
								Collapse all
							</DropdownMenuItem>
							<DropdownMenuItem disabled={status === "loading" || !!adding?.saving} onSelect={refresh}>
								<RotateCw />
								Reload pages
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</div>


			<AlertDialog
				onOpenChange={(open) => {
					if (!open && !deleting?.busy) {
						setDeleting(null)
					}
				}}
				open={!!deleting}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete &ldquo;{deleting?.node.name}&rdquo;?</AlertDialogTitle>
						<AlertDialogDescription>
							This page was added since the last publish, so it isn&apos;t on the live site. Its address
							({deleting?.node.id}){deleting?.node.menu ? " and its place in the site's menu" : ""} go with it.
							You can undo this from the editor.
						</AlertDialogDescription>
					</AlertDialogHeader>
					{deleting?.error && (
						<p className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
							{deleting.error}
						</p>
					)}
					<AlertDialogFooter>
						<AlertDialogCancel disabled={deleting?.busy}>Cancel</AlertDialogCancel>
						<AlertDialogAction
							className="bg-destructive text-white hover:bg-destructive/90"
							data-testid="confirm-delete-page"
							disabled={deleting?.busy}
							onClick={(event) => {
								// Kept open until it is done, to show an error if there is one.
								event.preventDefault()
								confirmDelete()
							}}
						>
							{deleting?.busy ? "Deleting…" : "Delete page"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>


			{/* A click on the empty part selects the root, as in VS Code.
			    The box grows with the pages (scrolling only past TREE_MOST_HEIGHT),
			    so the empty space after the last row is on screen. It used to be
			    a fixed height the rows filled, which left no empty space to click
			    without scrolling: the blank-looking right side of a row is still
			    that row, so a click there selected a page (one in About Us, say)
			    and New page went beside it instead of at the root. */}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: a click on the tree's empty space deselects, as in a file explorer; everything that can be done by keyboard is on the rows and buttons inside. */}
			{/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: as above. */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: as above; there is no key for "click the empty space". */}
			<div
				className={cn(
					"min-h-40 outline-none transition-shadow duration-100",
					rootSelected && "ring-1 ring-inset ring-ring/70",
				)}
				data-root-selected={rootSelected ? "" : undefined}
				data-testid="site-pages-tree"
				onBlur={(event) => {
					if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
						setRootSelected(false)
					}
				}}
				onClick={(event) => {
					if (status !== "ready") {
						return
					}
					const target = event.target as Element
					// (React sends a click in a row's menu up through here too,
					// though the menu is drawn outside the tree.)
					if (target.closest("[data-tree-row], button, input, a, [role=menu], [data-testid=new-page-field]")) {
						return
					}
					setSelected(null)
					setRootSelected(true)
					event.currentTarget.focus()
				}}
				tabIndex={-1}
			>


				{status === "loading" && (
					<div className="flex flex-col gap-3 p-5">
						<Skeleton className="h-5 w-24" />
						<Skeleton className="h-5 w-40" />
						<Skeleton className="ml-6 h-5 w-44" />
						<Skeleton className="ml-6 h-5 w-36" />
						<Skeleton className="h-5 w-32" />
						<Skeleton className="ml-6 h-5 w-40" />
						<Skeleton className="h-5 w-28" />
					</div>
				)}


				{status === "error" && (
					<p className="flex h-64 items-center justify-center px-8 text-center text-sm text-muted-foreground">
						{error}
					</p>
				)}


				{status === "ready" && elements.length === 0 && !adding && (
					<p className="flex h-64 items-center justify-center px-8 text-center text-sm text-muted-foreground">
						This site has no pages listed yet.
					</p>
				)}


				{status === "ready" && (elements.length > 0 || adding) && (
					<Tree
						className={cn("py-3", TREE_MOST_HEIGHT, ROWS)}
						expandedItems={expanded ?? []}
						onExpandedItemsChange={setExpanded}
						onSelectedIdChange={(id) => {
							setSelected(id)
							setRootSelected(false)
						}}
						selectedId={selected}
					>
						{renderNodes(elements)}
						{/* Nothing selected and no "Not in the menu" folder: at the end. */}
						{adding && !adding.anchor && field}
						{/* Empty space after the last row, so there is always somewhere
						    to click to select the root, even when the rows fill the box. */}
						<div aria-hidden="true" className="h-14 shrink-0" data-testid="site-pages-root-space" />
					</Tree>
				)}


			</div>


			{/* The page being dragged, following the pointer. */}
			{ghost && (
				<div
					aria-hidden="true"
					className="pointer-events-none fixed z-50 rounded-md border bg-popover px-2 py-1 text-xs font-medium"
					style={{ left: ghost.x + 12, top: ghost.y + 8 }}
				>
					{ghost.name}
				</div>
			)}


		</section>
	)
}
