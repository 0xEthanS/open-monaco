"use client"

import { subscribeToIframeBounds, type IframeBounds } from '@/services/harness/preview/iframe-bounds-store';

export const ATTRIBUTE_NAME = "data-react-grab";

/**
 * Copies all document stylesheets into the shadow root
 */
const injectDocumentStyles = (shadowRoot: ShadowRoot) => {
  const sheetsToAdopt: CSSStyleSheet[] = [];
  
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      if (sheet.cssRules) {
        const constructable = new CSSStyleSheet();
        const cssText = Array.from(sheet.cssRules)
          .map(rule => rule.cssText)
          .join('\n');
        constructable.replaceSync(cssText);
        sheetsToAdopt.push(constructable);
      }
    } catch (e) {
      console.debug('[react-grab] Skipping cross-origin stylesheet:', sheet.href);
    }
  }

  if (sheetsToAdopt.length > 0) {
    shadowRoot.adoptedStyleSheets = sheetsToAdopt;
  }
};

/**
 * Watches for new stylesheets being added to the document (HMR support)
 */
const watchForStyleChanges = (shadowRoot: ShadowRoot) => {
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of Array.from(mutation.addedNodes)) {
        if (
          node instanceof HTMLStyleElement ||
          (node instanceof HTMLLinkElement && node.rel === 'stylesheet')
        ) {
          setTimeout(() => injectDocumentStyles(shadowRoot), 50);
          return;
        }
      }
    }
  });

  observer.observe(document.head, { childList: true, subtree: true });
  
  return () => observer.disconnect();
};

/**
 * Updates the host element's position and size based on iframe bounds
 */
const updateHostBounds = (host: HTMLElement, bounds: IframeBounds) => {
  if (!bounds.visible) {
    host.style.display = 'none';
    return;
  }
  
  host.style.display = 'block';
  host.style.top = `${bounds.top}px`;
  host.style.left = `${bounds.left}px`;
  host.style.width = `${bounds.width}px`;
  host.style.height = `${bounds.height}px`;
};

export const mountRoot = () => {
  // Check if already mounted
  const mountedHost = document.querySelector(`[${ATTRIBUTE_NAME}]`);
  
  if (mountedHost) {
    const mountedRoot = mountedHost.shadowRoot?.querySelector(
      `[${ATTRIBUTE_NAME}]`,
    );
    if (mountedRoot instanceof HTMLDivElement && mountedHost.shadowRoot) {
      return mountedRoot;
    }
  }

  // Create host element - now positioned to match iframe bounds
  const host = document.createElement("div");
  host.setAttribute(ATTRIBUTE_NAME, "true");
  host.style.zIndex = "2147483646";
  host.style.position = "fixed";
  host.style.top = "0";
  host.style.left = "0";
  host.style.width = "100vw";
  host.style.height = "100vh";
  host.style.pointerEvents = "none";
  host.style.overflow = "hidden";
  // Initially hidden until we get bounds
  host.style.display = "none";

  // Attach shadow DOM
  const shadowRoot = host.attachShadow({ mode: "open" });

  // Inject existing document styles (Tailwind, etc.)
  injectDocumentStyles(shadowRoot);

  // Watch for HMR style updates in development
  if (process.env.NODE_ENV === 'development') {
    watchForStyleChanges(shadowRoot);
  }

  // Create React mount point
  const root = document.createElement("div");
  root.setAttribute(ATTRIBUTE_NAME, "true");
  root.style.width = "100%";
  root.style.height = "100%";
  root.style.position = "relative";
  root.style.overflow = "hidden";
  shadowRoot.appendChild(root);

  // Append to document
  const doc = document.body ?? document.documentElement;
  doc.appendChild(host);

  // Subscribe to iframe bounds changes
  const unsubscribe = subscribeToIframeBounds((bounds) => {
    updateHostBounds(host, bounds);
  });

  // Store unsubscribe for potential cleanup
  (root as any).__boundsUnsubscribe = unsubscribe;

  return root;
};

/**
 * Cleanup function to remove the mounted root and unsubscribe from bounds
 */
export const unmountRoot = () => {
  const host = document.querySelector(`[${ATTRIBUTE_NAME}]`);
  if (host) {
    const root = host.shadowRoot?.querySelector(`[${ATTRIBUTE_NAME}]`);
    if (root && (root as any).__boundsUnsubscribe) {
      (root as any).__boundsUnsubscribe();
    }
    host.remove();
  }
};