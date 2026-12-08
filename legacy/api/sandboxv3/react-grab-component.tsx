// Thin bridge between the REAL react-grab package (running inside the sandboxed
// Next.js app) and the parent window that hosts this app in an iframe. This
// replaces the previous hand-rolled reimplementation of react-grab: the package
// now does all the grabbing/selection/source-resolution, and this component only
// wires it to the parent over postMessage so the existing contract is preserved.
//
// Wire contract (unchanged from the old component, so RendererV2 needs no edits):
//   parent -> iframe:
//     { type: "REACTGRAB_TOGGLE",    value: boolean }   activate / deactivate picker
//     { type: "REACTGRAB_HIGHLIGHT", value: boolean }   show / hide highlight on last grab
//   iframe -> parent:
//     { type: "REACTGRAB_STATE",        value: boolean }  active-state change (keeps the
//                                                          external toggle button in sync)
//     { type: "PLAIN_TEXT_CONTENT",     value: string,     react-grab's native snippet on grab
//       sourceLocation: { fileName, lineNumber, columnNumber, componentName } | null }
//                                                          from api.getSource() on the first
//                                                          grabbed element (null if unavailable)
//     { type: "REACTGRAB_GRABBED",      value: { tagName, textPreview } }  UI feedback
//
// Clipboard: react-grab copies the grabbed snippet to the clipboard as a side
// effect. We don't want that, so after react-grab performs its write we empty
// the clipboard from inside the iframe on a short delay (see clearClipboard below).
//
// route.ts writes this string to <appDir>/ReactGrab.tsx, injects
// `import { ReactGrab } from "./ReactGrab"`, and renders <ReactGrab /> before
// </body>. The only route.ts change needed is the dependency install:
//   -  npm install clsx tailwind-merge bippy
//   +  npm install react-grab
export const REACT_GRAB_COMPONENT = `"use client";

import { useEffect } from "react";

// If your parent-side listener keys the grabbed snippet on a different message
// type, change this one constant. Everything else stays the same.
const SNIPPET_MESSAGE_TYPE = "PLAIN_TEXT_CONTENT";
const PLUGIN_NAME = "iframe-postmessage-bridge";

export const ReactGrab = () => {
  useEffect(() => {
    if (typeof window === "undefined") return;

    let api = null;
    // A toggle can arrive from the parent before react-grab has finished loading;
    // we buffer the last requested state and apply it once the API is ready.
    let pendingActive = null;
    let lastGrabbed = null;
    let disposed = false;

    const post = (type, value, extra) => {
      window.parent.postMessage(Object.assign({ type: type, value: value }, extra), "*");
    };

    // Resolves the grabbed element's source via react-grab's getSource()
    // ({ filePath, lineNumber, columnNumber, componentName }) and maps it to the
    // parent's SourceLocation shape. Never rejects: no source -> null.
    const resolveSourceLocation = (el) => {
      if (!el || !api || !api.getSource) return Promise.resolve(null);
      return Promise.resolve()
        .then(() => api.getSource(el))
        .then((src) => {
          if (!src || !src.filePath) return null;
          return {
            fileName: src.filePath,
            lineNumber: src.lineNumber,
            columnNumber: src.columnNumber,
            componentName: src.componentName,
          };
        })
        .catch(() => null);
    };

    const applyActive = (active) => {
      if (!api) { pendingActive = active; return; }
      if (active) api.activate(); else api.deactivate();
    };

    // --- clipboard clearing ----------------------------------------------
    // Empties the clipboard after react-grab writes it. Tries the async API
    // first (a well-defined empty write when it is permitted), then falls back
    // to the same execCommand path react-grab itself uses -- which is what
    // actually works here, because this is a cross-origin iframe where the
    // async Clipboard API is blocked by Permissions Policy. Runs during the
    // grab gesture, so the write context is valid. Fully best-effort: any
    // failure is swallowed and never affects the grab.
    const clearClipboard = () => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText("").catch(function () {});
        }
      } catch (e) {}

      try {
        const onCopy = (e) => {
          e.preventDefault();
          if (e.clipboardData) {
            e.clipboardData.setData("text/plain", "");
            e.clipboardData.setData("text/html", "");
          }
        };
        const ta = document.createElement("textarea");
        ta.value = "";
        ta.setAttribute("aria-hidden", "true");
        ta.style.position = "fixed";
        ta.style.top = "-9999px";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.addEventListener("copy", onCopy, { capture: true, once: true });
        try {
          document.execCommand("copy");
        } finally {
          document.removeEventListener("copy", onCopy, { capture: true });
          ta.remove();
        }
      } catch (e) {}
    };

    // --- minimal highlight overlay ---------------------------------------
    // react-grab has no parent-controllable "highlight this element" API, so we
    // keep a tiny pointer-events:none box for parity with REACTGRAB_HIGHLIGHT.
    // Delete this block (and the REACTGRAB_HIGHLIGHT branch below) if unused.
    let hlBox = null;
    const positionHighlight = () => {
      if (!hlBox || !lastGrabbed || !lastGrabbed.isConnected) return;
      const r = lastGrabbed.getBoundingClientRect();
      const s = hlBox.style;
      s.top = r.top + "px";
      s.left = r.left + "px";
      s.width = r.width + "px";
      s.height = r.height + "px";
    };
    const onHighlightReflow = () => positionHighlight();
    const setHighlight = (on) => {
      if (on) {
        if (!lastGrabbed) return;
        if (!hlBox) {
          hlBox = document.createElement("div");
          hlBox.setAttribute("data-react-grab-ignore-events", "true");
          const s = hlBox.style;
          s.position = "fixed";
          s.pointerEvents = "none";
          s.zIndex = "2147483640";
          s.boxSizing = "border-box";
          s.border = "1px solid rgb(110, 231, 183)";
          s.background = "rgba(110, 231, 183, 0.08)";
          document.body.appendChild(hlBox);
        }
        positionHighlight();
        window.addEventListener("scroll", onHighlightReflow, { passive: true, capture: true });
        window.addEventListener("resize", onHighlightReflow, { passive: true });
      } else {
        window.removeEventListener("scroll", onHighlightReflow, { capture: true });
        window.removeEventListener("resize", onHighlightReflow);
        if (hlBox && hlBox.parentNode) hlBox.parentNode.removeChild(hlBox);
        hlBox = null;
      }
    };

    // --- parent -> iframe -------------------------------------------------
    // Attached synchronously so a toggle fired before react-grab loads isn't lost.
    const onMessage = (event) => {
      const data = event.data;
      if (!data || typeof data.type !== "string") return;
      if (data.type === "REACTGRAB_TOGGLE") applyActive(!!data.value);
      else if (data.type === "REACTGRAB_HIGHLIGHT") setHighlight(!!data.value);
    };
    window.addEventListener("message", onMessage);

    // --- load react-grab and wire iframe -> parent ------------------------
    // Dynamic import keeps it fully client-side; importing the package runs its
    // init side-effect, which sets window.__REACT_GRAB__ and instruments React.
    import("react-grab").then((mod) => {
      if (disposed) return;
      api = window.__REACT_GRAB__ || (mod.getGlobalApi ? mod.getGlobalApi() : null);
      if (!api) return;

      mod.registerPlugin({
        name: PLUGIN_NAME,
        hooks: {
          // Keep the external toggle button in sync for both parent-driven
          // activation and a user's native Cmd/Ctrl+C or Escape.
          onActivate: () => post("REACTGRAB_STATE", true),
          onDeactivate: () => post("REACTGRAB_STATE", false),
          // Fires once per grab with react-grab's exact copy string (all grabbed
          // elements already joined). We forward that same string to the parent;
          // the clipboard write it triggers is emptied in onAfterCopy below.
          transformCopyContent: (content, elements) => {
            const el = elements && elements[0];
            resolveSourceLocation(el).then((sourceLocation) => {
              post(SNIPPET_MESSAGE_TYPE, content, { sourceLocation: sourceLocation });
            });
            if (el) {
              lastGrabbed = el;
              const tagName = el.tagName ? el.tagName.toLowerCase() : "element";
              const textPreview = (el.textContent || "").slice(0, 50).trim();
              post("REACTGRAB_GRABBED", { tagName: tagName, textPreview: textPreview });
            }
            // Empty the clipboard shortly after react-grab writes it. A fixed
            // delay keeps this independent of react-grab's copy timing or hooks.
            setTimeout(() => clearClipboard(), 200);
            return content;
          },
        },
      });

      // Report current state, then apply any toggle buffered during load.
      post("REACTGRAB_STATE", !!api.isActive());
      if (pendingActive !== null) { applyActive(pendingActive); pendingActive = null; }
    }).catch(() => {});

    return () => {
      disposed = true;
      window.removeEventListener("message", onMessage);
      setHighlight(false);
      import("react-grab")
        .then((mod) => { if (mod.unregisterPlugin) mod.unregisterPlugin(PLUGIN_NAME); })
        .catch(() => {});
    };
  }, []);

  return null;
};

export default ReactGrab;
`;






















































