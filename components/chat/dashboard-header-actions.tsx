"use client";

import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";




type DashboardHeaderActionsContextValue = {
	actions: ReactNode;
	setActions: (node: ReactNode) => void;
	// The element <DashboardHeaderAnchor/> draws over the header, for things
	// that are positioned in the header from further down the page (the grip
	// tab above the editor's divider, see preview-resize-handle.tsx).
	anchor: HTMLElement | null;
	setAnchor: (element: HTMLElement | null) => void;
	// What stands in for the site's name in the breadcrumb while a page that
	// has more to offer there is open: the editor puts the name there as an
	// underlined link with a hover card ("New page"). Null: the plain link.
	siteMenu: ReactNode;
	setSiteMenu: (node: ReactNode) => void;
};




const DashboardHeaderActionsContext = createContext<DashboardHeaderActionsContextValue | null>(null);




export function DashboardHeaderActionsProvider({
	children,
}: {
	children: ReactNode;
}) {
	const [actions, setActions] = useState<ReactNode>(null);
	const [anchor, setAnchor] = useState<HTMLElement | null>(null);
	const [siteMenu, setSiteMenu] = useState<ReactNode>(null);

	const value = useMemo(
		() => ({
			actions,
			setActions,
			anchor,
			setAnchor,
			siteMenu,
			setSiteMenu,
		}),
		[actions, anchor, siteMenu]
	);

	return (
		<DashboardHeaderActionsContext.Provider value={value}>
			{children}
		</DashboardHeaderActionsContext.Provider>
	);
}




function useDashboardHeaderActions() {
	const ctx = useContext(DashboardHeaderActionsContext);
	if (!ctx) {
		throw new Error(
			"useDashboardHeaderActions must be used within a DashboardHeaderActionsProvider"
		);
	}
	return ctx;
}




export function DashboardHeaderActionsSlot() {
	const { actions } = useDashboardHeaderActions();

	return (
		<div className="ml-auto flex items-center gap-1 px-4">
			{actions}
		</div>
	);
}




// An empty layer over the whole header (the header is "relative"). It takes
// no clicks itself. Kept in state through a ref callback, not looked up by
// id: the header is replaced while the page streams in, and a lookup made
// too early holds on to the one that was thrown away.
export function DashboardHeaderAnchor() {
	const { setAnchor } = useDashboardHeaderActions();

	return (
		<div
			className="pointer-events-none absolute inset-0"
			ref={setAnchor}
		/>
	);
}




// The layer above, or null outside the dashboard.
export function useDashboardHeaderAnchor() {
	return useContext(DashboardHeaderActionsContext)?.anchor ?? null;
}




// Put this page's own control where the site's name is in the breadcrumb
// (see siteMenu above). Works like <DashboardHeaderActions/>: the children
// are drawn in the header, but belong to the page that rendered this, so
// they can use its state.
export function DashboardHeaderSiteMenu({ children }: { children: ReactNode }) {
	const { setSiteMenu } = useDashboardHeaderActions();

	useEffect(() => {
		setSiteMenu(children);
		return () => setSiteMenu(null);
	}, [children, setSiteMenu]);

	return null;
}




// The breadcrumb's side of it: what to draw for the site's name, or null.
export function useDashboardHeaderSiteMenu() {
	return useContext(DashboardHeaderActionsContext)?.siteMenu ?? null;
}




export function DashboardHeaderActions({ children }: { children: ReactNode }) {
	const { setActions } = useDashboardHeaderActions();

	useEffect(() => {
		setActions(children);
		return () => setActions(null);
	}, [children, setActions]);

	return null;
}







