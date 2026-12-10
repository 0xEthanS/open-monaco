"use client"

// Shared store for iframe bounds - enables communication between
// Renderer (which knows iframe position) and ReactGrab (shadow DOM overlay)

export interface IframeBounds {
	top: number;
	left: number;
	width: number;
	height: number;
	visible: boolean;
}

const BOUNDS_EVENT = 'react-grab:iframe-bounds-updated';
const STORAGE_KEY = 'react-grab:iframe-bounds';

// Default bounds (full viewport fallback)
const DEFAULT_BOUNDS: IframeBounds = {
	top: 0,
	left: 0,
	width: 0,
	height: 0,
	visible: false,
};


/**
 * Get current iframe bounds - called by ReactGrab component
 */
export const getIframeBounds = (): IframeBounds => {
	// First try window object (fastest, same-tab)
	const windowBounds = (window as any).__REACT_GRAB_IFRAME_BOUNDS__;
	if (windowBounds) {
		return windowBounds;
	}
	
	// Fallback to localStorage
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		if (stored) {
			return JSON.parse(stored);
		}
	} catch (e) {
		// localStorage might be unavailable or corrupted
	}
	
	return DEFAULT_BOUNDS;
};

/**
 * Subscribe to bounds changes - called by ReactGrab component
 * Returns cleanup function
 */
export const subscribeToIframeBounds = (
	callback: (bounds: IframeBounds) => void
): (() => void) => {
	const handler = (event: Event) => {
		const customEvent = event as CustomEvent<IframeBounds>;
		callback(customEvent.detail);
	};
	
	window.addEventListener(BOUNDS_EVENT, handler);
	
	// Immediately call with current bounds
	callback(getIframeBounds());
	
	return () => {
		window.removeEventListener(BOUNDS_EVENT, handler);
	};
};

/**
 * Clear iframe bounds - called when Renderer unmounts
 */
export const clearIframeBounds = () => {
	(window as any).__REACT_GRAB_IFRAME_BOUNDS__ = undefined;
	try {
		localStorage.removeItem(STORAGE_KEY);
	} catch (e) {}
	
	// Notify listeners that bounds are cleared

};