// @/services/dev-environment/bridge-script.ts
//
// Plain-JS port of REACT_GRAB_COMPONENT (app/api/sandboxv3/react-grab-component.tsx).
// Served by the harness proxy as /__harness/bridge.js right after react-grab's
// global bundle, so nothing is written into the user's repo.
//
// Wire contract (unchanged, so Chat/RendererV2 need no parent-side changes):
//   parent -> iframe:
//     { type: "REACTGRAB_TOGGLE",    value: boolean }
//     { type: "REACTGRAB_HIGHLIGHT", value: boolean }
//     { type: "HARNESS_DEVTOOLS",    value: boolean }  show Next's dev tools (admins only)
//     { type: "HARNESS_SEO_MODE",    value: boolean }  SEO card follows the mouse while the picker is on
//     { type: "HARNESS_SECTIONS_MODE", value: boolean } outline whole page sections; a click selects one
//     { type: "HARNESS_SECTION_BUILDING", value: boolean } a new section is being built at the place last chosen
//     { type: "HARNESS_SECTION_SHOW", value: { index } } scroll to that section and point it out (the new one)
//     { type: "HARNESS_EDIT_RESULT", value: { id, ok, reason?, error?, assistFee? } }  answer to HARNESS_EDIT_REQUEST
//     { type: "HARNESS_PAGE_REQUEST", value: { id } }  which page is showing? answered with HARNESS_PAGE { id, path }
//     { type: "HARNESS_COLOR_PREVIEW", value: { property: "text" | "background" | "border", color: "#RRGGBB" } | null }
//                                                      show the selected element in that colour (nothing is saved); null puts it back
//     { type: "HARNESS_COLOR_CHECK", value: { id } }  what colours does the selected element have now? answered with
//                                                      HARNESS_COLOR_COLORS { id, colors } (colors null when it is no longer on the page)
//     { type: "HARNESS_TOOL_RUN", value: { id, tool: "open-graph" | "accessibility" | "layout-shift" } }
//                                                      run a page tool; answered with HARNESS_TOOL_RESULT { id, tool, result }
//     { type: "HARNESS_TOOL_SHOW", value: { tool, index } }    scroll to a finding's element and outline it
//     { type: "HARNESS_TOOL_SELECT", value: { tool, index, card? } }  select a finding's element, as a pick does (card: open its SEO card)
//     { type: "HARNESS_TOOL_REPLAY", value: { tool, index, from, to } }  Layout Shift: show the element moving
//   iframe -> parent:
//     { type: "HARNESS_TOOL_RESULT", value: { id, tool, result } }  what a page tool found (see "Page tools")
//     { type: "HARNESS_TOOL_GONE", value: { tool, index } }    that finding's element is no longer on the page
//     { type: "HARNESS_SECTIONS_STATE", value: boolean } Sections mode ended in here (Escape, a section picked)
//     { type: "HARNESS_BRIDGE_READY", value: true }    sent on every page load
//     { type: "HARNESS_PAGE_CHANGED", value: { path } } the site moved to another page without loading one
//     { type: "HARNESS_ACTIVITY",    value: true }     someone is using the preview (at most once a minute)
//     { type: "PREVIEW_ERROR",       value: { kind, message, path } }
//     { type: "REACTGRAB_STATE",     value: boolean }  on change only, not on load
//     { type: "PLAIN_TEXT_CONTENT",  value: string,
//       sourceLocation: { fileName, lineNumber, columnNumber, componentName } | null }
//       colors?: { text, background, border }           the picked element's own colours, each "#RRGGBB" or null
//       picked?: string                                  what was picked, in words: "Book a visit" (button)
//       picture?: boolean                                its background is a picture or gradient, not one colour
//       palette?: string[]                               the colours this page uses most, "#RRGGBB", most used first
//     { type: "REACTGRAB_GRABBED",   value: { tagName, textPreview } }
//     { type: "HARNESS_EDIT_REQUEST", value: { id, kind: "alt" | "text", current, next },
//       sourceLocation }                              change this text in the site's files (no agent)
//     { type: "HARNESS_EDIT_ASSIST",  value: { kind: "alt" | "text", current, next } }  put the request in the chat's message box
//     { type: "HARNESS_EDIT_ASSIST",  value: { kind: "background", current: null, next: <file name> } }  the same, for a photo drawn as a CSS background
//
// String.raw keeps the source verbatim; it must not contain backticks or "${".

export const BRIDGE_SCRIPT = String.raw`
(function () {
  if (window.__HARNESS_BRIDGE__) return;
  window.__HARNESS_BRIDGE__ = true;

  var PLUGIN_NAME = "iframe-postmessage-bridge";
  var api = null;
  var pendingActive = null;
  var lastGrabbed = null;

  function post(type, value, extra) {
    window.parent.postMessage(Object.assign({ type: type, value: value }, extra || {}), "*");
  }


  // ---- react-grab's iframe marker ----
  // react-grab tags every same-origin iframe with this attribute as soon as
  // it appears, which is before React hydrates. React then reports a
  // hydration mismatch on every page that has an iframe. react-grab only
  // ever sets and removes the attribute, it never reads it, so ignoring the
  // set costs nothing. This runs before the page's body is parsed.
  var FRAME_MARKER = "data-react-grab-same-origin-frame";
  var frameSetAttribute = HTMLIFrameElement.prototype.setAttribute;
  HTMLIFrameElement.prototype.setAttribute = function (name, value) {
    if (name === FRAME_MARKER) return;
    return frameSetAttribute.call(this, name, value);
  };


  // ---- Next's dev tools (the corner indicator and the error overlay) ----
  // Both live in one <nextjs-portal> element. Hidden from the start, before
  // Next adds it, so a regular user never sees it flash; the parent sends
  // HARNESS_DEVTOOLS true for an admin. Hiding is cosmetic: the errors are
  // still reported to the parent below.
  var DEVTOOLS_STYLE_ID = "__harness-hide-devtools";
  function setDevtoolsVisible(visible) {
    var style = document.getElementById(DEVTOOLS_STYLE_ID);
    if (visible) {
      if (style && style.parentNode) style.parentNode.removeChild(style);
      return;
    }
    if (style) return;
    style = document.createElement("style");
    style.id = DEVTOOLS_STYLE_ID;
    style.textContent = "nextjs-portal { display: none !important; }";
    (document.head || document.documentElement).appendChild(style);
  }
  setDevtoolsVisible(false);


  // ---- Errors in the previewed site, reported to the parent ----
  // Uncaught errors, rejected promises and console.error (which is where
  // React and Next's dev overlay report). Each distinct message is sent
  // once per page load, and at most MAX_REPORTED of them.
  var MAX_REPORTED = 20;
  var reported = {};
  var reportedCount = 0;
  function describe(value) {
    try {
      if (value && value.stack && typeof value.stack === "string") {
        return value.message ? String(value.message) : value.stack;
      }
      if (typeof value === "string") return value;
      return JSON.stringify(value);
    } catch (e) {
      return String(value);
    }
  }
  function reportError(kind, message) {
    message = String(message || "").slice(0, 2000);
    if (!message || reported[message] || reportedCount >= MAX_REPORTED) return;
    reported[message] = true;
    reportedCount += 1;
    post("PREVIEW_ERROR", { kind: kind, message: message, path: location.pathname });
  }
  window.addEventListener("error", function (event) {
    // Resource load failures (img, script) have no message; skip them.
    if (!event || !event.message) return;
    reportError("error", event.error ? describe(event.error) : event.message);
  });
  window.addEventListener("unhandledrejection", function (event) {
    reportError("unhandledrejection", describe(event && event.reason));
  });
  var originalConsoleError = console.error;
  console.error = function () {
    try {
      var parts = [];
      for (var i = 0; i < arguments.length; i++) parts.push(describe(arguments[i]));
      reportError("console.error", parts.join(" "));
    } catch (e) {}
    return originalConsoleError.apply(console, arguments);
  };

  // Turning the picker on waits until React has taken over the page. The
  // picker puts a style on the page's body (touch-action: none). If that
  // happens while React is still starting the page up, React finds an
  // attribute the server did not send and logs a hydration warning (seen as
  // "1 Issue" in the dev tools, when Select was clicked in the first second
  // of a page load). So a request that comes early is kept and applied
  // later.
  //
  // "Taken over" is read off the body itself: React marks every element it
  // has checked with a property whose name starts with __reactFiber, and
  // the body gets its mark at the moment its attributes are compared. (Just
  // waiting for the page's load event was tried first and was not enough:
  // in the dev server React starts after it.) A page that never gets the
  // mark (not a React page, or one that failed to start) stops waiting a
  // few seconds after it has loaded.
  var settled = false;
  var waitingActive = null;
  (function () {
    var GIVE_UP_MS = 5000;
    var loadedAt = 0;
    function reactHasBody() {
      var body = document.body;
      if (!body) return false;
      for (var key in body) {
        if (key.indexOf("__reactFiber") === 0) return true;
      }
      return false;
    }
    function settle() {
      settled = true;
      if (waitingActive !== null) {
        var wanted = waitingActive;
        waitingActive = null;
        applyActive(wanted);
      }
    }
    function check() {
      if (document.readyState === "complete" && !loadedAt) loadedAt = Date.now();
      if (reactHasBody() || (loadedAt && Date.now() - loadedAt > GIVE_UP_MS)) settle();
      else setTimeout(check, 100);
    }
    check();
  })();

  function applyActive(active) {
    if (!api) { pendingActive = active; return; }
    // Too early (see above). The last request wins: off after on is off.
    if (!settled) { waitingActive = active; return; }
    if (active) api.activate(); else api.deactivate();
  }

  // react-grab copies every grab to the user's clipboard; empty it again.
  // execCommand is what works inside a cross-origin iframe.
  function clearClipboard() {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText("").catch(function () {});
      }
    } catch (e) {}
    try {
      var onCopy = function (e) {
        e.preventDefault();
        if (e.clipboardData) {
          e.clipboardData.setData("text/plain", "");
          e.clipboardData.setData("text/html", "");
        }
      };
      var ta = document.createElement("textarea");
      ta.value = "";
      ta.setAttribute("aria-hidden", "true");
      ta.style.position = "fixed";
      ta.style.top = "-9999px";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.addEventListener("copy", onCopy, { capture: true, once: true });
      try { document.execCommand("copy"); }
      finally {
        document.removeEventListener("copy", onCopy, { capture: true });
        ta.remove();
      }
    } catch (e) {}
  }

  function resolveSourceLocation(el) {
    if (!el || !api || !api.getSource) return Promise.resolve(null);
    return Promise.resolve()
      .then(function () { return api.getSource(el); })
      .then(function (src) {
        if (!src || !src.filePath) return null;
        return {
          fileName: src.filePath,
          lineNumber: src.lineNumber,
          columnNumber: src.columnNumber,
          componentName: src.componentName
        };
      })
      .catch(function () { return null; });
  }

  // ---- The picker's look, for everything drawn here ----
  // react-grab draws its own highlight softly: one magenta, a 1px border at
  // half strength, a fill at 8%, corners that follow the element's, and a
  // fade. What this script draws itself (the selected element's box, the
  // section outline and its buttons, the "new section" flash, the page
  // tools' outline) used to be hard 2px boxes in three unrelated colours
  // (near-black, mint green, amber), and looked crude beside it. They now
  // share the picker's values, read from react-grab 0.2.0:
  //   colour   rgb(210, 57, 192), or its display-p3 form where the screen has it
  //   border   1px at 0.5      fill   0.08      glow   inset, at 0.15
  //   fade     opacity 125ms ease-out
  //   panels   white (or #161616 in dark mode) with a soft drop shadow
  // If react-grab changes its look, change it here, and in the design file
  // every new tool is meant to follow: .claude/skills/preview-tool-design/design.md
  var LOOK_P3 = false;
  try { LOOK_P3 = !!(window.matchMedia && window.matchMedia("(color-gamut: p3)").matches); } catch (e) {}
  function lookColor(alpha) {
    return LOOK_P3 ? "color(display-p3 0.84 0.19 0.78 / " + alpha + ")" : "rgba(210, 57, 192, " + alpha + ")";
  }
  // The glow inside a box. react-grab's is 50px; on something small that
  // would fill it, so it is kept to a third of the box's shorter side.
  function lookGlow(rect) {
    var blur = Math.round(Math.min(50, Math.max(Math.min(rect.width, rect.height) / 3, 6)));
    return "inset 0 0 " + blur + "px " + lookColor(0.15);
  }
  // An outline round something on the page.
  function lookBox(s) {
    s.boxSizing = "border-box";
    s.border = "1px solid " + lookColor(0.5);
    s.background = lookColor(0.08);
    s.transition = "opacity 125ms ease-out";
  }
  // Its corners are the element's own.
  function lookRadius(s, el) {
    try { s.borderRadius = getComputedStyle(el).borderRadius || "0"; } catch (e) {}
  }
  // A line or a filled button in the picker's colour, with a soft glow.
  function lookAccent(s) {
    s.color = "#fff";
    s.background = lookColor(1);
    s.border = "0";
    s.boxShadow = "0 2px 10px " + lookColor(0.35);
  }
  // The picker's panel colours, light or dark as the browser is (react-grab
  // follows prefers-color-scheme for its own panels).
  function lookPalette() {
    var dark = false;
    try { dark = !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches); } catch (e) {}
    return dark
      ? { bg: "#161616", text: "#fafafa", muted: "#a1a1aa", border: "rgba(255, 255, 255, 0.1)", surface: "rgba(255, 255, 255, 0.06)", hover: "rgba(255, 255, 255, 0.1)", warn: "#f87171" }
      : { bg: "#fff", text: "#18181b", muted: "#71717a", border: "rgba(0, 0, 0, 0.08)", surface: "rgba(0, 0, 0, 0.04)", hover: "rgba(0, 0, 0, 0.05)", warn: "#dc2626" };
  }
  var LOOK_SHADOW = "0 2px 12px rgba(0, 0, 0, 0.12)";
  // A label or a quiet button: the picker's panel.
  function lookPanel(s) {
    var palette = lookPalette();
    s.color = palette.text;
    s.background = palette.bg;
    s.border = "1px solid " + palette.border;
    s.boxShadow = LOOK_SHADOW;
  }
  // The same values for a card, whose styles are a stylesheet in a shadow
  // root and cannot be set one property at a time: put this first in the
  // stylesheet and use var(--look-...) in the rules.
  function lookCss() {
    var palette = lookPalette();
    return ":host, [data-harness-seo-card], [data-harness-seo-selection] {"
      + " --look-bg: " + palette.bg + "; --look-text: " + palette.text + "; --look-muted: " + palette.muted + ";"
      + " --look-border: " + palette.border + "; --look-surface: " + palette.surface + "; --look-hover: " + palette.hover + ";"
      + " --look-warn: " + palette.warn + "; --look-shadow: " + LOOK_SHADOW + ";"
      + " --look-accent: " + lookColor(1) + "; --look-accent-glow: " + lookColor(0.35) + "; }";
  }
  // Appear, as the picker's highlight does.
  function lookFadeIn(el) {
    el.style.opacity = "0";
    var show = function () { el.style.opacity = "1"; };
    if (window.requestAnimationFrame) requestAnimationFrame(function () { requestAnimationFrame(show); }); else setTimeout(show, 16);
  }

  // Highlight box for REACTGRAB_HIGHLIGHT (react-grab has no API for it).
  var hlBox = null;
  // Set when what is selected is a place between two sections (Sections
  // mode's "+"), not an element: the highlight is then a bar along that
  // edge of lastGrabbed ("top" or "bottom"), not a box round it.
  var hlEdge = null;
  function positionHighlight() {
    if (!hlBox || !lastGrabbed || !lastGrabbed.isConnected) return;
    var r = lastGrabbed.getBoundingClientRect();
    if (hlEdge) {
      hlBox.style.top = ((hlEdge === "top" ? r.top : r.bottom) - 2) + "px";
      hlBox.style.left = r.left + "px";
      hlBox.style.width = r.width + "px";
      hlBox.style.height = "4px";
      hlBox.style.border = "0";
      hlBox.style.borderRadius = "2px";
      hlBox.style.background = lookColor(1);
      hlBox.style.boxShadow = "0 0 10px " + lookColor(0.45);
      return;
    }
    // Was a mint green line: 1px solid rgb(110, 231, 183) over the same at 0.08.
    hlBox.style.border = "1px solid " + lookColor(0.5);
    hlBox.style.background = lookColor(0.08);
    hlBox.style.boxShadow = lookGlow(r);
    lookRadius(hlBox.style, lastGrabbed);
    hlBox.style.top = r.top + "px";
    hlBox.style.left = r.left + "px";
    hlBox.style.width = r.width + "px";
    hlBox.style.height = r.height + "px";
  }
  function setHighlight(on) {
    if (on) {
      if (!lastGrabbed) return;
      if (!hlBox) {
        hlBox = document.createElement("div");
        hlBox.setAttribute("data-react-grab-ignore-events", "true");
        var s = hlBox.style;
        s.position = "fixed";
        s.pointerEvents = "none";
        s.zIndex = "2147483640";
        lookBox(s);
        document.body.appendChild(hlBox);
        lookFadeIn(hlBox);
      }
      positionHighlight();
      window.addEventListener("scroll", positionHighlight, { passive: true, capture: true });
      window.addEventListener("resize", positionHighlight, { passive: true });
    } else {
      // Not selected any more, so nothing to show SEO for.
      selClose();
      window.removeEventListener("scroll", positionHighlight, { capture: true });
      window.removeEventListener("resize", positionHighlight);
      if (hlBox && hlBox.parentNode) hlBox.parentNode.removeChild(hlBox);
      hlBox = null;
    }
  }

  // ============================================
  // SEO mode
  // ============================================
  // While the picker is on and the parent has sent HARNESS_SEO_MODE true, a
  // small card follows the mouse. The top half is about the element under
  // the mouse (heading level, alt text, link target); the bottom half is
  // about the whole page (title tag, meta description, heading counts).
  // react-grab keeps drawing its highlight, and a click still selects the
  // element for the chat, so "add alt text to this" works straight away.
  //
  // It reads what the preview renders right now, unpublished changes
  // included. The card lives in a shadow root so the site's CSS cannot
  // restyle it, and it is built with textContent only (never innerHTML): it
  // shows text taken from the page.
  var seoOn = false;
  var seoHost = null;
  var seoCard = null;
  var seoHookEl = null;
  var seoHookAt = 0;
  var seoLastEl = null;
  var seoLastAt = 0;
  var seoPage = null;
  var seoPageAt = 0;
  var seoBackgrounds = 0;
  var seoBackgroundsAt = 0;
  var SEO_TITLE_MAX = 60;
  var SEO_DESCRIPTION_MAX = 160;

  function seoText(value, max) {
    value = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    return value.length > max ? value.slice(0, max - 1) + "…" : value;
  }

  function seoImageName(img) {
    var src = img.currentSrc || img.getAttribute("src") || "";
    try {
      var url = new URL(src, location.href);
      // next/image serves /_next/image?url=<the real file>
      var inner = url.searchParams.get("url");
      if (inner) url = new URL(inner, location.href);
      var parts = url.pathname.split("/");
      return decodeURIComponent(parts[parts.length - 1] || "");
    } catch (e) {
      return "";
    }
  }

  // How many photos the page draws as CSS backgrounds: files, not SVG
  // graphics, gradients or inline data, on something big enough to be a
  // picture. They have no alt text, so the page summary counts them apart
  // from its images. Reading every element's style is the slow part of this
  // script, so it looks at a bounded number of them and at most every five
  // seconds.
  function seoCountBackgrounds() {
    var now = Date.now();
    if (seoBackgroundsAt && now - seoBackgroundsAt < 5000) return seoBackgrounds;
    var all = document.body ? document.body.getElementsByTagName("*") : [];
    var seen = {};
    var count = 0;
    for (var i = 0; i < all.length && i < 3000; i++) {
      var el = all[i];
      if (el.offsetWidth < 120 || el.offsetHeight < 120) continue;
      if (el.closest && el.closest("[data-react-grab], [data-react-grab-ignore-events], nextjs-portal")) continue;
      var value = "";
      try { value = getComputedStyle(el).backgroundImage || ""; } catch (e) {}
      if (value.indexOf("url(") === -1) continue;
      var match = /url\((["']?)([^"')]+)\1\)/.exec(value);
      if (!match || /^data:/i.test(match[2]) || /\.svg(\?|#|$)/i.test(match[2])) continue;
      if (seen[match[2]]) continue;
      seen[match[2]] = true;
      count += 1;
    }
    seoBackgrounds = count;
    seoBackgroundsAt = now;
    return count;
  }

  // The page as a whole. Re-read at most once a second while hovering.
  function seoReadPage() {
    var now = Date.now();
    if (seoPage && now - seoPageAt < 1000) return seoPage;
    var description = document.querySelector('meta[name="description"]');
    var headings = document.querySelectorAll("h1, h2, h3, h4, h5, h6");
    var counts = { h1: 0, h2: 0, h3: 0 };
    var skipped = null;
    var previous = 0;
    for (var i = 0; i < headings.length; i++) {
      var tag = headings[i].tagName.toLowerCase();
      var level = Number(tag.charAt(1));
      if (counts[tag] !== undefined) counts[tag] += 1;
      if (!skipped && previous && level > previous + 1) skipped = "H" + previous + " to H" + level;
      previous = level;
    }
    var images = document.querySelectorAll("img");
    var missingAlt = 0;
    for (var j = 0; j < images.length; j++) {
      if (!images[j].hasAttribute("alt")) missingAlt += 1;
    }
    seoPage = {
      title: seoText(document.title, 500),
      description: description ? seoText(description.getAttribute("content"), 1000) : null,
      counts: counts,
      skipped: skipped,
      images: images.length,
      missingAlt: missingAlt,
      backgrounds: seoCountBackgrounds()
    };
    seoPageAt = now;
    return seoPage;
  }

  // The last heading that starts before this element (or contains it).
  function seoNearestHeading(el) {
    var headings = document.querySelectorAll("h1, h2, h3, h4, h5, h6");
    var found = null;
    for (var i = 0; i < headings.length; i++) {
      var position = el.compareDocumentPosition(headings[i]);
      if (headings[i] === el || (position & Node.DOCUMENT_POSITION_PRECEDING) || (position & Node.DOCUMENT_POSITION_CONTAINS)) {
        found = headings[i];
      }
    }
    return found;
  }

  function seoHolds(el, x, y) {
    var box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  }

  // The photo at a point when the element there is not the photo itself.
  // Page builders lay an empty layer over an image (a shadow, a tint, a
  // hover effect), so the element under the mouse is that layer and the
  // <img> is its neighbour: look a few levels up for an image drawn at the
  // same spot. This is worked out from where things are on the page, since
  // elementsFromPoint sees nothing while the picker is on.
  function seoImageAt(el, x, y) {
    if (typeof x !== "number" || typeof y !== "number") return null;
    var best = null;
    var bestArea = 0;
    var node = el;
    for (var depth = 0; depth < 4 && node && node !== document.body && node !== document.documentElement; depth++) {
      var images = node.querySelectorAll("img");
      for (var i = 0; i < images.length && i < 200; i++) {
        if (!seoHolds(images[i], x, y)) continue;
        var box = images[i].getBoundingClientRect();
        var area = box.width * box.height;
        if (!best || area < bestArea) { best = images[i]; bestArea = area; }
      }
      if (best) return best;
      node = node.parentElement;
    }
    return null;
  }

  // The file a photo set as a CSS background comes from, for the element
  // at a point or what it sits in. Such a photo is decoration to a search
  // engine: it has no alt text and cannot be given one. The photo is often
  // on an empty layer laid behind a section's content (a child of the
  // section, not the section itself), so each level's own layers are
  // checked too.
  function seoBackgroundFile(node, x, y) {
    var value = "";
    try { value = getComputedStyle(node).backgroundImage || ""; } catch (e) {}
    var match = /url\((["']?)([^"')]+)\1\)/.exec(value);
    if (!match || /^data:/i.test(match[2]) || /\.svg(\?|#|$)/i.test(match[2]) || !seoHolds(node, x, y)) return null;
    try {
      var parts = new URL(match[2], location.href).pathname.split("/");
      return decodeURIComponent(parts[parts.length - 1] || "") || "(unnamed)";
    } catch (e) {
      return "(unnamed)";
    }
  }
  function seoBackgroundAt(el, x, y) {
    if (typeof x !== "number" || typeof y !== "number") return null;
    var node = el;
    for (var depth = 0; depth < 12 && node && node !== document.documentElement; depth++) {
      var own = seoBackgroundFile(node, x, y);
      if (own) return own;
      var layers = node.children || [];
      for (var i = 0; i < layers.length && i < 40; i++) {
        if (layers[i].childElementCount > 0) continue;
        var behind = seoBackgroundFile(layers[i], x, y);
        if (behind) return behind;
      }
      node = node.parentElement;
    }
    return null;
  }

  // Rows for the element under the mouse: [label, value, isWarning]. With
  // the point the mouse is at, a photo that is under the element (covered
  // by a layer) or behind it (a CSS background) is reported too.
  function seoReadElement(el, x, y) {
    var rows = [];
    var tag = el.tagName.toLowerCase();
    rows.push(["Element", "<" + tag + ">", false]);

    var heading = el.closest("h1, h2, h3, h4, h5, h6");
    var image = tag === "img" ? el : null;
    var link = el.closest("a[href]");

    var covered = false;
    if (!image && !heading) {
      image = seoImageAt(el, x, y);
      covered = !!image;
    }
    if (covered) rows.push(["Image", "Under this layer", false]);

    if (heading) {
      var headingText = seoText(heading.textContent, 90);
      rows.push(["Heading", heading.tagName.toUpperCase(), false]);
      rows.push(["Text", headingText || "Empty heading", !headingText]);
    }

    if (image) {
      if (!image.hasAttribute("alt")) rows.push(["Alt text", "Missing", true]);
      else if (!image.getAttribute("alt").trim()) rows.push(["Alt text", "Empty (treated as decorative)", false]);
      else rows.push(["Alt text", seoText(image.getAttribute("alt"), 140), false]);
      var name = seoImageName(image);
      if (name) rows.push(["File", seoText(name, 60), false]);
    }

    if (link) {
      var linkText = seoText(link.textContent, 70);
      if (!linkText) {
        var inner = link.querySelector("img[alt]");
        linkText = seoText(link.getAttribute("aria-label") || (inner ? inner.getAttribute("alt") : ""), 70);
      }
      rows.push(["Link text", linkText || "No text", !linkText]);
      rows.push(["Goes to", seoText(link.getAttribute("href"), 70), false]);
      var rel = link.getAttribute("rel");
      if (rel && /nofollow/i.test(rel)) rows.push(["Rel", "nofollow", false]);
    }

    if (!heading && !image && !el.closest("a[href], p, li, button, label, figcaption, blockquote")) {
      var behind = seoBackgroundAt(el, x, y);
      if (behind) {
        rows.push(["Background photo", seoText(behind, 60), false]);
        rows.push(["Alt text", "None. A background photo cannot have alt text, and search engines do not read it as an image.", false]);
      }
    }

    if (!heading && !image) {
      var nearest = seoNearestHeading(el);
      if (nearest) {
        rows.push(["Under heading", nearest.tagName.toUpperCase() + " · " + seoText(nearest.textContent, 70), false]);
      }
      var inside = el.querySelectorAll("img");
      if (inside.length) {
        var missing = 0;
        for (var i = 0; i < inside.length; i++) {
          if (!inside[i].hasAttribute("alt")) missing += 1;
        }
        rows.push(["Images inside", inside.length + (missing ? ", " + missing + " missing alt text" : ", all have alt text"), missing > 0]);
      }
    }
    return rows;
  }

  // Rows for the page, problems marked.
  function seoPageRows(page) {
    var rows = [];
    if (!page.title) rows.push(["Title tag", "Missing", true]);
    else rows.push(["Title tag", seoText(page.title, 90) + "  (" + page.title.length + " characters" + (page.title.length > SEO_TITLE_MAX ? ", may be cut off in results" : "") + ")", page.title.length > SEO_TITLE_MAX]);
    if (!page.description) rows.push(["Meta description", "Missing", true]);
    else rows.push(["Meta description", seoText(page.description, 120) + "  (" + page.description.length + " characters" + (page.description.length > SEO_DESCRIPTION_MAX ? ", may be cut off in results" : "") + ")", page.description.length > SEO_DESCRIPTION_MAX]);
    var h1Problem = page.counts.h1 === 0 ? ", the page has no H1" : page.counts.h1 > 1 ? ", more than one H1" : "";
    rows.push(["Headings", "H1 × " + page.counts.h1 + " · H2 × " + page.counts.h2 + " · H3 × " + page.counts.h3 + h1Problem, !!h1Problem]);
    if (page.skipped) rows.push(["Heading order", "Skips a level (" + page.skipped + ")", true]);
    if (page.images) rows.push(["Images", page.images + (page.missingAlt ? ", " + page.missingAlt + " missing alt text" : ", all have alt text"), page.missingAlt > 0]);
    if (page.backgrounds) rows.push(["Background photos", page.backgrounds + " (cannot have alt text; search engines do not read them as images)", false]);
    return rows;
  }

  // Shared by the card that follows the mouse (SEO mode) and the card for a
  // selected element (below).
  var SEO_CARD_CSS = [
    ".card { all: initial; display: block; box-sizing: border-box; width: max-content; max-width: 340px; padding: 10px 12px;",
    // The picker's panel (lookCss). It was always dark: #18181b with a
    // heavy 0 8px 24px shadow, grey #a1a1aa labels and a pink #fda4af warning.
    "  font: 12px/1.45 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; color: var(--look-text);",
    "  background: var(--look-bg); border: 1px solid var(--look-border); border-radius: 10px; box-shadow: var(--look-shadow); }",
    ".section + .section { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--look-border); }",
    ".title { font-size: 10px; letter-spacing: 0.04em; text-transform: uppercase; color: var(--look-muted); margin-bottom: 4px; }",
    ".row { display: flex; gap: 8px; align-items: baseline; }",
    ".row + .row { margin-top: 2px; }",
    ".label { flex: none; width: 104px; color: var(--look-muted); }",
    ".value { min-width: 0; overflow-wrap: anywhere; }",
    ".warn .value { color: var(--look-warn); }"
  ].join("\n");

  function seoEnsureCard() {
    if (seoCard) return;
    seoHost = document.createElement("div");
    seoHost.setAttribute("data-harness-seo-card", "true");
    seoHost.setAttribute("data-react-grab-ignore-events", "true");
    var hostStyle = seoHost.style;
    hostStyle.position = "fixed";
    hostStyle.top = "0";
    hostStyle.left = "0";
    hostStyle.zIndex = "2147483647";
    hostStyle.pointerEvents = "none";
    hostStyle.display = "none";
    var root = seoHost.attachShadow ? seoHost.attachShadow({ mode: "open" }) : seoHost;
    var style = document.createElement("style");
    style.textContent = lookCss() + "\n" + SEO_CARD_CSS;
    seoCard = document.createElement("div");
    seoCard.className = "card";
    root.appendChild(style);
    root.appendChild(seoCard);
    (document.body || document.documentElement).appendChild(seoHost);
  }

  function seoSection(title, rows) {
    var section = document.createElement("div");
    section.className = "section";
    var heading = document.createElement("div");
    heading.className = "title";
    heading.textContent = title;
    section.appendChild(heading);
    for (var i = 0; i < rows.length; i++) {
      var row = document.createElement("div");
      row.className = rows[i][2] ? "row warn" : "row";
      var label = document.createElement("span");
      label.className = "label";
      label.textContent = rows[i][0];
      var value = document.createElement("span");
      value.className = "value";
      value.textContent = rows[i][1];
      row.appendChild(label);
      row.appendChild(value);
      section.appendChild(row);
    }
    return section;
  }

  function seoRender(el) {
    seoEnsureCard();
    while (seoCard.firstChild) seoCard.removeChild(seoCard.firstChild);
    if (el) seoCard.appendChild(seoSection("This element", seoReadElement(el, seoX, seoY)));
    seoCard.appendChild(seoSection("This page", seoPageRows(seoReadPage())));
  }

  // Beside the cursor, flipped to the other side near the right and bottom
  // edges so it never leaves the preview.
  function seoPlace(x, y) {
    if (!seoHost) return;
    seoHost.style.display = "block";
    var width = seoHost.offsetWidth;
    var height = seoHost.offsetHeight;
    var left = x + 18;
    var top = y + 22;
    if (left + width > window.innerWidth - 8) left = x - width - 14;
    if (top + height > window.innerHeight - 8) top = y - height - 14;
    seoHost.style.transform = "translate(" + Math.max(8, left) + "px, " + Math.max(8, top) + "px)";
  }

  // What the mouse is over. react-grab's own answer first, so the card and
  // the highlight always agree. It is also the only one that works while
  // the picker is on: react-grab then sets pointer-events: none on the whole
  // page, and elementsFromPoint (the fallback below) sees nothing but <html>.
  function seoElementAt(x, y) {
    try {
      var state = api && api.getState ? api.getState() : null;
      if (state && state.targetElement && state.targetElement.isConnected) return state.targetElement;
    } catch (e) {}
    if (seoHookEl && seoHookEl.isConnected && Date.now() - seoHookAt < 400) return seoHookEl;
    var stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [document.elementFromPoint(x, y)];
    for (var i = 0; i < stack.length; i++) {
      var el = stack[i];
      if (!el || el === document.documentElement || el === document.body) continue;
      if (el === seoHost || el === hlBox) continue;
      if (el.tagName && el.tagName.toLowerCase() === "nextjs-portal") continue;
      if (el.closest && el.closest("[data-react-grab], [data-react-grab-ignore-events]")) continue;
      return el;
    }
    return null;
  }

  var seoX = 0;
  var seoY = 0;
  var seoSettle = null;
  function seoUpdate() {
    if (!seoOn) return;
    var el = seoElementAt(seoX, seoY);
    var now = Date.now();
    if (el !== seoLastEl || now - seoLastAt > 1000) {
      seoLastEl = el;
      seoLastAt = now;
      try { seoRender(el); } catch (e) {}
    }
    seoPlace(seoX, seoY);
  }
  function seoMove(event) {
    if (!seoOn) return;
    seoX = event.clientX;
    seoY = event.clientY;
    seoUpdate();
    // react-grab works out its target after this listener has run, so look
    // once more when the mouse comes to rest: otherwise the card can show
    // the element the mouse just left.
    if (seoSettle) clearTimeout(seoSettle);
    seoSettle = setTimeout(seoUpdate, 90);
  }

  function seoHide() {
    if (seoHost) seoHost.style.display = "none";
  }

  function seoLeave(event) {
    if (!event.relatedTarget) seoHide();
  }

  function setSeoMode(on) {
    on = !!on;
    if (on === seoOn) return;
    seoOn = on;
    if (on) {
      seoPage = null;
      seoLastEl = null;
      window.addEventListener("mousemove", seoMove, { passive: true, capture: true });
      document.addEventListener("mouseout", seoLeave, { passive: true, capture: true });
    } else {
      if (seoSettle) clearTimeout(seoSettle);
      seoSettle = null;
      window.removeEventListener("mousemove", seoMove, { capture: true });
      document.removeEventListener("mouseout", seoLeave, { capture: true });
      if (seoHost && seoHost.parentNode) seoHost.parentNode.removeChild(seoHost);
      seoHost = null;
      seoCard = null;
    }
  }


  // ============================================
  // Sections mode
  // ============================================
  // A third way to point at the page, beside the picker and SEO mode: whole
  // page sections (a hero, a list of services, an FAQ, a call to action)
  // instead of single elements. While the parent has sent
  // HARNESS_SECTIONS_MODE true, the section under the mouse is outlined and
  // named ("Section 3 of 12 · Our process"), and a click selects it for the
  // chat the way a picked element is selected. It is the ground the next
  // feature stands on (putting a new section between two), so the list of
  // sections and their order is the thing that matters here, not what kind
  // of section each one is.
  //
  // What a section is: the site does not say, so it is read off the page.
  // Start at the page's main content, step down through every wrapper that
  // holds only one visible thing, and the visible things side by side at
  // the first level that has more than one are the sections. On a migrated
  // page-builder page that lands on the builder's own sections; on a
  // hand-built page, on its <section> elements; on a post, on its hero, body
  // and footer blocks. The header and footer are outside the main content
  // and are left alone. It is a rule of thumb: a page that is one undivided
  // block is one section. A site can mark its sections itself with
  // data-harness-section, and those are used instead when there are any.
  //
  // It does not use the picker (react-grab stays off), so the page keeps its
  // own mouse behaviour until a section is clicked; that click is taken
  // before the page sees it. The outline is ours, drawn above the page and
  // out of the mouse's way.
  var sectionsOn = false;
  var secBox = null;
  var secLabel = null;
  var secTools = null;
  var secEl = null;
  // The place of the outlined section in the list, for its buttons.
  var secIndex = -1;
  var secCache = null;
  var secCacheAt = 0;
  var SEC_SKIP = { SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, NOSCRIPT: 1, TEMPLATE: 1, "NEXTJS-PORTAL": 1, "NEXT-ROUTE-ANNOUNCER": 1 };

  // How the mode looks. Near-black and white, like the editor around the
  // preview, not a colour of its own: an accent colour sat badly on
  // customers' sites (it was a purple; on a red and blue site it looked like
  // part of neither). Every dark line carries a thin white edge, so it shows
  // on a dark photo as well as on a white page.
  // ---- Colours of the picked element ----
  // The editor shows a picked element's colours as swatches and lets the
  // user try another (the colour picker, components/chat/color-picker.tsx).
  // Two things happen here: the element's colours are read when it is
  // picked, and a colour being tried is shown on it. Showing is an inline
  // style on the element in this preview only: nothing is written to the
  // site's files, and "null" puts every one back exactly as it was.
  var COLOR_CSS = { text: "color", background: "background-color", border: "border-color" };
  var colorSaved = {};
  var colorEl = null;
  // A colour the browser reports in another form (lab(), oklch(), color()):
  // drawn on a one-pixel canvas and read back, which gives its red, green and
  // blue whatever it was written as.
  var colorCanvas = null;
  function colorByDrawing(value) {
    var text = String(value || "").trim();
    if (!text || text === "transparent" || text === "none") return null;
    try {
      if (!colorCanvas) {
        colorCanvas = document.createElement("canvas");
        colorCanvas.width = 1;
        colorCanvas.height = 1;
      }
      var ctx = colorCanvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      // A value the canvas does not understand leaves the fill as it was:
      // set to something first, so that can be told.
      ctx.fillStyle = "#010203";
      ctx.fillStyle = text;
      if (ctx.fillStyle === "#010203" && text.toLowerCase() !== "#010203") return null;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillRect(0, 0, 1, 1);
      var px = ctx.getImageData(0, 0, 1, 1).data;
      if (px[3] < 128) return null;
      var hex = "#";
      for (var i = 0; i < 3; i++) hex += (px[i] < 16 ? "0" : "") + px[i].toString(16);
      return hex.toUpperCase();
    } catch (e) {
      return null;
    }
  }
  function colorHex(value) {
    // A computed colour is "rgb(r, g, b)" or "rgba(r, g, b, a)".
    var m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,\/]+([\d.]+%?))?\s*\)$/.exec(String(value || "").trim());
    if (!m) return colorByDrawing(value);
    if (m[4] !== undefined) {
      var alpha = m[4].slice(-1) === "%" ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      // Mostly see-through is no colour to start from.
      if (alpha < 0.5) return null;
    }
    var hex = "#";
    for (var i = 1; i <= 3; i++) {
      var n = Math.max(0, Math.min(255, Math.round(parseFloat(m[i]))));
      hex += (n < 16 ? "0" : "") + n.toString(16);
    }
    return hex.toUpperCase();
  }
  // An element's style as it is at rest. It is picked with the mouse on it,
  // so its own computed style is its hover style (a button that changes
  // colour under the mouse would report that colour, and a fade may be half
  // way through). A copy of it, put beside it for a moment, has the same
  // rules and no mouse on it. Only the element itself is copied, not what is
  // inside it. Returns the values needed, not the live style object.
  function colorRestStyle(el) {
    var copy = null;
    try {
      copy = el.cloneNode(false);
      copy.removeAttribute("id");
      copy.setAttribute("aria-hidden", "true");
      copy.setAttribute("data-react-grab-ignore-events", "");
      copy.style.setProperty("transition", "none", "important");
      copy.style.setProperty("animation", "none", "important");
      copy.style.setProperty("position", "absolute", "important");
      copy.style.setProperty("visibility", "hidden", "important");
      copy.style.setProperty("pointer-events", "none", "important");
      el.parentNode.insertBefore(copy, el.nextSibling);
      var live = getComputedStyle(copy);
      var out = { color: live.color, backgroundColor: live.backgroundColor, backgroundImage: live.backgroundImage };
      var sides = ["Top", "Right", "Bottom", "Left"];
      for (var i = 0; i < sides.length; i++) {
        out["border" + sides[i] + "Width"] = live["border" + sides[i] + "Width"];
        out["border" + sides[i] + "Style"] = live["border" + sides[i] + "Style"];
        out["border" + sides[i] + "Color"] = live["border" + sides[i] + "Color"];
      }
      return out;
    } catch (e) {
      // No copy could be made (no parent, an odd element): its own style.
      try { return getComputedStyle(el); } catch (e2) { return null; }
    } finally {
      try { if (copy && copy.parentNode) copy.parentNode.removeChild(copy); } catch (e) {}
    }
  }
  function colorsOf(el) {
    var out = { text: null, background: null, border: null };
    if (!el || el.nodeType !== 1) return out;
    var style = colorRestStyle(el);
    if (!style) return out;
    out.text = colorHex(style.color);
    // Its own background, or the nearest one behind it. A picture or a
    // gradient on the way is not one colour, so there is none to show.
    var node = el;
    for (var depth = 0; node && node.nodeType === 1 && depth < 40; depth++) {
      var bg;
      // The element itself at rest; what is behind it as it is.
      try { bg = node === el ? style : getComputedStyle(node); } catch (e) { break; }
      if (bg.backgroundImage && bg.backgroundImage !== "none") break;
      var solid = colorHex(bg.backgroundColor);
      if (solid) { out.background = solid; break; }
      node = node.parentElement;
    }
    // A border only when one is drawn.
    var sides = ["Top", "Right", "Bottom", "Left"];
    for (var s = 0; s < sides.length; s++) {
      var width = parseFloat(style["border" + sides[s] + "Width"]) || 0;
      var kind = style["border" + sides[s] + "Style"];
      if (width > 0 && kind && kind !== "none" && kind !== "hidden") {
        var edge = colorHex(style["border" + sides[s] + "Color"]);
        if (edge) { out.border = edge; break; }
      }
    }
    return out;
  }
  // Whether an element's background (its own, or the first one behind it)
  // is a picture or a gradient: there is then no one colour to change.
  function colorPicture(el) {
    var node = el;
    for (var depth = 0; node && node.nodeType === 1 && depth < 40; depth++) {
      var bg;
      try { bg = node === el ? (colorRestStyle(node) || getComputedStyle(node)) : getComputedStyle(node); } catch (e) { return false; }
      if (bg.backgroundImage && bg.backgroundImage !== "none") return true;
      if (colorHex(bg.backgroundColor)) return false;
      node = node.parentElement;
    }
    return false;
  }
  // What was picked, in words a person would use: what it says, and what
  // kind of thing it is. For the heading of the editor's colour panel.
  function colorPicked(el) {
    if (!el || el.nodeType !== 1) return "";
    var tag = (el.tagName || "").toLowerCase();
    var cls = String(el.getAttribute("class") || "").toLowerCase();
    var kind = "part of the page";
    if (tag === "button" || /(^|[\s_-])(btn|button)([\s_-]|$)/.test(cls) || el.getAttribute("role") === "button") kind = "button";
    else if (tag === "a") kind = "link";
    else if (/^h[1-6]$/.test(tag)) kind = "heading";
    else if (tag === "p" || tag === "span" || tag === "li" || tag === "blockquote") kind = "text";
    else if (tag === "img" || tag === "picture" || tag === "svg") kind = "image";
    else if (tag === "section" || tag === "header" || tag === "footer" || tag === "nav" || tag === "main" || tag === "article") kind = "section";
    else if (tag === "input" || tag === "textarea" || tag === "select") kind = "form field";
    var says = "";
    try { says = String(el.innerText || el.getAttribute("aria-label") || el.getAttribute("alt") || "").replace(/\s+/g, " ").trim(); } catch (e) {}
    if (says.length > 40) says = says.slice(0, 39).trim() + "…";
    return says ? "\"" + says + "\" (" + kind + ")" : "A " + kind;
  }
  // The colours this page uses most: its text, its backgrounds and its
  // drawn borders, counted over what is on the page (a few hundred elements
  // at most, so a long page costs no more than a short one). Offered first
  // in the colour picker, since the colour someone wants is usually one the
  // site already has.
  function colorPalette() {
    var counts = {};
    var all;
    try { all = document.body.querySelectorAll("*"); } catch (e) { return []; }
    var step = Math.max(1, Math.ceil(all.length / 500));
    for (var i = 0; i < all.length; i += step) {
      var el = all[i];
      // Not the harness's own overlays.
      if (el.closest && el.closest("[data-react-grab-ignore-events]")) continue;
      var style;
      try { style = getComputedStyle(el); } catch (e) { continue; }
      if (style.display === "none" || style.visibility === "hidden") continue;
      var found = [colorHex(style.backgroundColor), colorHex(style.color)];
      if ((parseFloat(style.borderTopWidth) || 0) > 0 && style.borderTopStyle !== "none") found.push(colorHex(style.borderTopColor));
      for (var f = 0; f < found.length; f++) {
        // A background counts double: it is the larger area.
        if (found[f]) counts[found[f]] = (counts[found[f]] || 0) + (f === 0 ? 2 : 1);
      }
    }
    return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, 10);
  }
  // Everything the editor is told about a picked element's colours.
  function colorDetails(el) {
    return { colors: colorsOf(el), picked: colorPicked(el), picture: colorPicture(el), palette: colorPalette() };
  }
  // The selected element's colours as they are now: asked for after a
  // change, to see whether it shows. Whatever was being tried is taken off
  // first, so this reads the site and not the preview of the change.
  function colorCheck(value) {
    colorPreviewClear();
    var id = value && value.id;
    var el = lastGrabbed && lastGrabbed.isConnected ? lastGrabbed : null;
    post("HARNESS_COLOR_COLORS", { id: id, colors: el ? colorsOf(el) : null });
  }
  function colorPreviewClear() {
    if (colorEl) {
      // The colours first, with the site's own colour fade still held off,
      // and only then the fade: otherwise the element would fade from the
      // tried colour back to its own, and anything reading its colour in
      // that moment (colorCheck) would read the tried one.
      var prop;
      for (prop in colorSaved) {
        if (prop === "transition") continue;
        var saved = colorSaved[prop];
        try {
          if (saved.value) colorEl.style.setProperty(prop, saved.value, saved.priority);
          else colorEl.style.removeProperty(prop);
        } catch (e) {}
      }
      // Make the browser apply that before the fade comes back.
      try { void colorEl.offsetWidth; } catch (e) {}
      var fade = colorSaved["transition"];
      if (fade) {
        try {
          if (fade.value) colorEl.style.setProperty("transition", fade.value, fade.priority);
          else colorEl.style.removeProperty("transition");
        } catch (e) {}
      }
    }
    colorSaved = {};
    colorEl = null;
  }
  function colorPreview(value) {
    if (!value) { colorPreviewClear(); return; }
    var css = COLOR_CSS[value.property];
    if (!css || !/^#[0-9a-fA-F]{6}$/.test(String(value.color || ""))) return;
    if (!lastGrabbed || !lastGrabbed.isConnected) return;
    // Another element was picked since: what was tried on the last one goes.
    if (colorEl && colorEl !== lastGrabbed) colorPreviewClear();
    colorEl = lastGrabbed;
    // The site may fade its colours (a button's hover): with that left on,
    // the element would trail behind the picker as it is dragged.
    if (!colorSaved["transition"]) {
      colorSaved["transition"] = { value: colorEl.style.getPropertyValue("transition"), priority: colorEl.style.getPropertyPriority("transition") };
      colorEl.style.setProperty("transition", "none", "important");
    }
    if (!colorSaved[css]) {
      colorSaved[css] = { value: colorEl.style.getPropertyValue(css), priority: colorEl.style.getPropertyPriority(css) };
    }
    // important: the site's own rule for this element may be important too.
    colorEl.style.setProperty(css, value.color, "important");
    if (hlBox) positionHighlight();
  }

  var SEC_INK = "#18181b";
  var SEC_PAPER = "#fafafa";
  var SEC_TINT = "rgba(24, 24, 27, 0.05)";
  var SEC_EDGE = "0 0 0 1px rgba(255, 255, 255, 0.9)";
  var SEC_LIFT = "0 0 0 1px rgba(255, 255, 255, 0.9), 0 2px 8px rgba(0, 0, 0, 0.28)";
  var SEC_FONT = "600 12px/1 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";

  // A plus sign drawn as two bars, not typed as a "+": a typed one sits where
  // its font puts it, which is never quite the middle of a small round button.
  function secPlusIcon(size, color) {
    var icon = document.createElement("span");
    var i = icon.style;
    i.position = "relative";
    i.display = "block";
    i.flex = "none";
    i.width = size + "px";
    i.height = size + "px";
    var across = document.createElement("span");
    var up = document.createElement("span");
    var bars = [across.style, up.style];
    for (var n = 0; n < bars.length; n++) {
      bars[n].position = "absolute";
      bars[n].background = color || SEC_PAPER;
      bars[n].borderRadius = "1px";
    }
    across.style.left = "0";
    across.style.top = (size / 2 - 1) + "px";
    across.style.width = size + "px";
    across.style.height = "2px";
    up.style.top = "0";
    up.style.left = (size / 2 - 1) + "px";
    up.style.width = "2px";
    up.style.height = size + "px";
    icon.appendChild(across);
    icon.appendChild(up);
    return icon;
  }
  // A button of the mode: an optional plus sign and a few words, centred.
  // accent: filled with the picker's colour (the "+" between sections, which
  // has to be found on any page). Otherwise a quiet panel.
  function secFillButton(el, plus, words, accent) {
    while (el.firstChild) el.removeChild(el.firstChild);
    var b = el.style;
    b.display = "flex";
    b.alignItems = "center";
    b.justifyContent = "center";
    b.gap = "6px";
    b.boxSizing = "border-box";
    b.font = SEC_FONT;
    // Were near-black with a white ring (SEC_INK, SEC_LIFT).
    if (accent) lookAccent(b); else lookPanel(b);
    b.whiteSpace = "nowrap";
    b.cursor = "pointer";
    b.userSelect = "none";
    if (plus) el.appendChild(secPlusIcon(10, b.color));
    if (words) {
      var text = document.createElement("span");
      text.textContent = words;
      el.appendChild(text);
    }
  }

  function secVisible(el) {
    if (SEC_SKIP[el.tagName]) return false;
    if (el.hasAttribute("data-react-grab-ignore-events") || el.hasAttribute("data-harness-sections")) return false;
    var rect = el.getBoundingClientRect();
    if (rect.height < 24 || rect.width < 200) return false;
    var style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && style.position !== "fixed";
  }

  function secChildren(el) {
    var found = [];
    for (var i = 0; i < el.children.length; i++) {
      if (secVisible(el.children[i])) found.push(el.children[i]);
    }
    return found;
  }

  // The page's sections, top to bottom. Read again at most twice a second.
  function secFind() {
    var now = Date.now();
    if (secCache && now - secCacheAt < 500) return secCache;
    var marked = document.querySelectorAll("[data-harness-section]");
    var list = [];
    if (marked.length > 0) {
      for (var i = 0; i < marked.length; i++) {
        if (secVisible(marked[i])) list.push(marked[i]);
      }
    } else {
      var root = document.querySelector("main") || document.body;
      for (var depth = 0; depth < 40; depth++) {
        var children = secChildren(root);
        if (children.length === 1) root = children[0];
        else { list = children; break; }
      }
      // Nothing side by side anywhere: the whole of the content is one.
      if (list.length === 0 && root !== document.body) list = [root];
    }
    secCache = list;
    secCacheAt = now;
    return list;
  }

  // The section a point of the page is in, with its place in the list.
  function secAt(x, y) {
    var target = document.elementFromPoint(x, y);
    if (!target) return null;
    var list = secFind();
    for (var i = 0; i < list.length; i++) {
      if (list[i] === target || list[i].contains(target)) return { el: list[i], index: i, total: list.length };
    }
    return null;
  }

  // A section's first heading, for its name.
  function secHeading(el) {
    var heading = el.querySelector("h1, h2, h3, h4");
    // innerText, so a line break inside the heading reads as a space.
    return heading ? seoText(heading.innerText || heading.textContent, 60) : "";
  }

  function secEnsureBox() {
    if (secBox) return;
    secBox = document.createElement("div");
    secBox.setAttribute("data-harness-sections", "true");
    secBox.setAttribute("data-react-grab-ignore-events", "true");
    var s = secBox.style;
    s.position = "fixed";
    s.pointerEvents = "none";
    s.zIndex = "2147483641";
    // Was 2px of near-black with a white ring inside and out.
    lookBox(s);
    s.display = "none";
    secLabel = document.createElement("div");
    var l = secLabel.style;
    l.position = "absolute";
    // A panel just inside the corner (it was a black tab flush with it).
    l.top = "6px";
    l.left = "6px";
    l.maxWidth = "calc(100% - 12px)";
    l.boxSizing = "border-box";
    l.padding = "3px 8px";
    l.font = "500 12px/1.4 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
    lookPanel(l);
    l.borderRadius = "6px";
    l.whiteSpace = "nowrap";
    l.overflow = "hidden";
    l.textOverflow = "ellipsis";
    secBox.appendChild(secLabel);
    // Two buttons on the outlined section, at its top right: "Edit" (the
    // same as clicking the section) and "Add below" (the same as the "+"
    // under it). They say out loud what a click does, for someone who looks
    // at the section and not at the gap. Unlike the rest of the outline the
    // mouse can touch them; a click on one is read in secClick.
    secTools = document.createElement("div");
    var t = secTools.style;
    t.position = "absolute";
    t.top = "6px";
    t.right = "6px";
    t.display = "flex";
    t.gap = "6px";
    t.pointerEvents = "auto";
    // [what it does, its words, whether it carries a plus sign]
    var actions = [["edit", "Edit section", false], ["add-below", "Add below", true]];
    for (var i = 0; i < actions.length; i++) {
      var action = document.createElement("div");
      action.setAttribute("data-harness-section-action", actions[i][0]);
      action.setAttribute("role", "button");
      secFillButton(action, actions[i][2], actions[i][1]);
      action.style.height = "26px";
      action.style.padding = "0 10px";
      action.style.borderRadius = "6px";
      secTools.appendChild(action);
    }
    secBox.appendChild(secTools);
    (document.body || document.documentElement).appendChild(secBox);
  }

  // "+" on every boundary between sections, and above the first and below
  // the last: where a new section can go. They are the only part of this
  // mode the mouse can touch; a click on one is read in secClick. Drawn
  // again whenever the page moves, for the boundaries in view.
  var secPlusLayer = null;
  var secPlusOver = -1;
  function secDrawPlus() {
    if (!sectionsOn) return;
    var list = secFind();
    if (!secPlusLayer) {
      secPlusLayer = document.createElement("div");
      secPlusLayer.setAttribute("data-harness-sections", "true");
      secPlusLayer.setAttribute("data-react-grab-ignore-events", "true");
      var layer = secPlusLayer.style;
      layer.position = "fixed";
      layer.top = "0";
      layer.left = "0";
      layer.width = "0";
      layer.height = "0";
      layer.zIndex = "2147483642";
      (document.body || document.documentElement).appendChild(secPlusLayer);
    }
    while (secPlusLayer.firstChild) secPlusLayer.removeChild(secPlusLayer.firstChild);
    if (list.length === 0) return;
    // Boundary k is above section k; the last one is below the last section.
    for (var k = 0; k <= list.length; k++) {
      var rect = (k < list.length ? list[k] : list[list.length - 1]).getBoundingClientRect();
      var y = k < list.length ? rect.top : rect.bottom;
      if (y < 14 || y > window.innerHeight - 14) continue;
      var over = k === secPlusOver;
      if (over) {
        var line = document.createElement("div");
        var ls = line.style;
        ls.position = "fixed";
        ls.top = (y - 1) + "px";
        ls.left = Math.max(rect.left, 0) + "px";
        ls.width = Math.min(rect.width, window.innerWidth) + "px";
        ls.height = "2px";
        ls.background = lookColor(1);
        ls.borderRadius = "1px";
        ls.boxShadow = "0 0 10px " + lookColor(0.45);
        ls.pointerEvents = "none";
        secPlusLayer.appendChild(line);
      }
      var button = document.createElement("div");
      button.setAttribute("data-harness-section-plus", String(k));
      button.setAttribute("role", "button");
      button.setAttribute("aria-label", "Add a section here");
      button.title = "Add a section here";
      secFillButton(button, true, over ? "Add a section here" : "", true);
      var bs = button.style;
      bs.position = "fixed";
      bs.top = (y - 13) + "px";
      bs.left = (Math.max(rect.left, 0) + Math.min(rect.width, window.innerWidth) / 2) + "px";
      bs.transform = "translateX(-50%)";
      bs.height = "26px";
      bs.minWidth = "26px";
      bs.padding = over ? "0 12px" : "0";
      bs.borderRadius = "13px";
      bs.pointerEvents = "auto";
      secPlusLayer.appendChild(button);
    }
  }
  // The boundary a "+" under the mouse stands for, or -1.
  function secPlusAt(target) {
    var button = target && target.closest ? target.closest("[data-harness-section-plus]") : null;
    return button ? Number(button.getAttribute("data-harness-section-plus")) : -1;
  }

  var secX = -1;
  var secY = -1;
  function secDraw() {
    if (!sectionsOn) return;
    // Over a "+": that is what the click will act on, so no section is
    // outlined behind it.
    var under = secX < 0 ? null : document.elementFromPoint(secX, secY);
    // Over one of the outlined section's own buttons: the outline stays as
    // it is (the mouse is no longer "in" the section, but on it).
    if (under && secTools && secTools.contains(under) && secEl && secEl.isConnected) return;
    var plus = secPlusAt(under);
    if (plus !== secPlusOver) {
      secPlusOver = plus;
      secDrawPlus();
    }
    if (plus !== -1) {
      secEl = null;
      if (secBox) secBox.style.display = "none";
      return;
    }
    var found = secX < 0 ? null : secAt(secX, secY);
    if (!found) {
      secEl = null;
      if (secBox) secBox.style.display = "none";
      return;
    }
    secEnsureBox();
    secEl = found.el;
    secIndex = found.index;
    var rect = found.el.getBoundingClientRect();
    // Kept inside the window, so the name shows even when the section's own
    // top is scrolled out of view.
    var top = Math.max(rect.top, 0);
    var bottom = Math.min(rect.bottom, window.innerHeight);
    secBox.style.top = top + "px";
    secBox.style.left = Math.max(rect.left, 0) + "px";
    secBox.style.width = Math.min(rect.width, window.innerWidth) + "px";
    secBox.style.height = Math.max(bottom - top, 0) + "px";
    secBox.style.boxShadow = lookGlow({ width: Math.min(rect.width, window.innerWidth), height: Math.max(bottom - top, 0) });
    lookRadius(secBox.style, found.el);
    secBox.style.display = "block";
    var heading = secHeading(found.el);
    secLabel.textContent = "Section " + (found.index + 1) + " of " + found.total + (heading ? " · " + heading : "");
  }
  function secMove(event) {
    secX = event.clientX;
    secY = event.clientY;
    secDraw();
  }
  function secLeave(event) {
    if (!event.relatedTarget) {
      secX = -1;
      secDraw();
    }
  }
  function secScroll() {
    secCache = null;
    secDraw();
    secDrawPlus();
  }

  // What the chat is told about a selected section: where it is on the
  // page, its opening tag, and an outline of what is in it. Not its whole
  // markup, which runs to thousands of lines. Starts with "Page section",
  // which is how the message box knows to call it a section.
  function secDescribe(found) {
    var el = found.el;
    var lines = [];
    var heading = secHeading(el);
    lines.push("Page section " + (found.index + 1) + " of " + found.total + " on " + location.pathname + (heading ? ': "' + heading + '"' : ""));
    var open = "<" + el.tagName.toLowerCase();
    if (el.id) open += ' id="' + seoText(el.id, 80) + '"';
    var className = typeof el.className === "string" ? el.className : "";
    if (className) open += ' class="' + seoText(className, 200) + '"';
    lines.push("Its outermost element: " + open + ">");
    var headings = el.querySelectorAll("h1, h2, h3, h4");
    if (headings.length) {
      lines.push("Headings in it:");
      for (var i = 0; i < headings.length && i < 10; i++) {
        lines.push("  " + headings[i].tagName.toLowerCase() + ": " + seoText(headings[i].innerText || headings[i].textContent, 90));
      }
      if (headings.length > 10) lines.push("  and " + (headings.length - 10) + " more");
    }
    var counts = [];
    var images = el.querySelectorAll("img").length;
    var links = el.querySelectorAll("a[href]").length;
    var buttons = el.querySelectorAll("button, input[type=submit], [role=button]").length;
    var fields = el.querySelectorAll("input:not([type=hidden]):not([type=submit]), textarea, select").length;
    if (images) counts.push(images + (images === 1 ? " image" : " images"));
    if (links) counts.push(links + (links === 1 ? " link" : " links"));
    if (buttons) counts.push(buttons + (buttons === 1 ? " button" : " buttons"));
    if (fields) counts.push(fields + (fields === 1 ? " form field" : " form fields"));
    if (counts.length) lines.push("It holds " + counts.join(", ") + ".");
    var words = seoText(el.innerText || el.textContent, 400);
    if (words) lines.push("Its text starts: " + words);
    var before = found.index > 0 ? secHeading(secFind()[found.index - 1]) : "";
    var after = found.index < found.total - 1 ? secHeading(secFind()[found.index + 1]) : "";
    if (found.index === 0) lines.push("It is the first section of the page.");
    else if (before) lines.push('The section before it: "' + before + '"');
    if (found.index === found.total - 1) lines.push("It is the last section of the page.");
    else if (after) lines.push('The section after it: "' + after + '"');
    return lines.join("\n");
  }

  // A short account of a neighbouring section, for a new section's place.
  function secBrief(el) {
    var open = "<" + el.tagName.toLowerCase();
    var className = typeof el.className === "string" ? el.className : "";
    if (className) open += ' class="' + seoText(className, 160) + '"';
    var heading = secHeading(el);
    var words = seoText(el.innerText || el.textContent, 160);
    return open + ">" + (heading ? ', headed "' + heading + '"' : "") + (words ? ". Its text starts: " + words : "");
  }

  // What the chat is told about a place for a new section: which two
  // sections it is between. Starts with "New section position", which is how
  // the message box and the assistant's instructions know what it is.
  function secDescribePlace(k) {
    var list = secFind();
    var before = k > 0 ? list[k - 1] : null;
    var after = k < list.length ? list[k] : null;
    var where = !before ? "at the top of the page, before the first section"
      : !after ? "at the bottom of the page, after the last section"
      : "between section " + k + " and section " + (k + 1) + " of " + list.length;
    var lines = ["New section position on " + location.pathname + ": " + where];
    if (before) lines.push("The section before it (section " + k + " of " + list.length + "): " + secBrief(before));
    if (after) lines.push("The section after it (section " + (k + 1) + " of " + list.length + "): " + secBrief(after));
    return lines.join("\n");
  }

  // A click on a section selects it; a click on a "+" selects the place
  // between two. Taken before the page sees it, so a link or a button
  // inside the section does not act.
  function secClick(event) {
    if (!sectionsOn) return;
    var plus = secPlusAt(event.target);
    var found = null;
    // One of the outlined section's own buttons: "Edit" is that section,
    // "Add below" is the place under it.
    var action = event.target && event.target.closest ? event.target.closest("[data-harness-section-action]") : null;
    if (action && secEl && secEl.isConnected && secIndex >= 0) {
      if (action.getAttribute("data-harness-section-action") === "add-below") plus = secIndex + 1;
      else found = { el: secEl, index: secIndex, total: secFind().length };
    } else if (plus === -1) {
      found = secAt(event.clientX, event.clientY);
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();
    if (plus !== -1) {
      var list = secFind();
      if (list.length === 0 || plus > list.length) return;
      // The place is kept as an edge of one of its neighbours, which is
      // what the highlight follows as the page scrolls.
      var below = plus < list.length;
      lastGrabbed = below ? list[plus] : list[list.length - 1];
      hlEdge = below ? "top" : "bottom";
      // Remembered after the highlight has gone, for the "building" bar.
      secPlace = { el: lastGrabbed, edge: hlEdge };
      var place = secDescribePlace(plus);
      var insertIndex = plus;
      resolveSourceLocation(plus > 0 ? list[plus - 1] : list[0]).then(function (sourceLocation) {
        // insertIndex: where the new section will be in the list, so the
        // parent can ask for it to be shown once it is built.
        post("PLAIN_TEXT_CONTENT", place, { sourceLocation: sourceLocation, insertIndex: insertIndex });
      });
      setSectionsMode(false);
      post("HARNESS_SECTIONS_STATE", false);
      return;
    }
    if (!found) return;
    hlEdge = null;
    // The same path a picked element takes: the parent shows it as
    // selected and asks for the highlight back (REACTGRAB_HIGHLIGHT), which
    // is drawn round lastGrabbed.
    colorPreviewClear();
    lastGrabbed = found.el;
    var content = secDescribe(found);
    var sectionColors = colorDetails(found.el);
    resolveSourceLocation(found.el).then(function (sourceLocation) {
      post("PLAIN_TEXT_CONTENT", content, Object.assign({ sourceLocation: sourceLocation }, sectionColors));
    });
    setSectionsMode(false);
    post("HARNESS_SECTIONS_STATE", false);
  }
  // The press and release that make up that click, so the page does not
  // react to those either (a slider that starts dragging on mouse down).
  function secSwallow(event) {
    if (!sectionsOn) return;
    event.preventDefault();
    event.stopPropagation();
  }
  function secKey(event) {
    if (!sectionsOn || event.key !== "Escape") return;
    setSectionsMode(false);
    post("HARNESS_SECTIONS_STATE", false);
  }

  // ---- While a new section is being built, and once it is there ----
  // The assistant takes a minute or two to build a section. Meanwhile a bar
  // sits on the place that was chosen ("Building your section…"), so it is
  // plain that the request was taken and where the section will land. It is
  // drawn over the page, never put into it. When the section is there the
  // parent asks for it to be shown: the page scrolls to it and it is
  // outlined for a few seconds.
  var secPlace = null;
  var secBuild = null;
  function secPlaceBuild() {
    if (!secBuild) return;
    if (!secPlace || !secPlace.el || !secPlace.el.isConnected) {
      secBuild.style.display = "none";
      return;
    }
    var rect = secPlace.el.getBoundingClientRect();
    var y = secPlace.edge === "top" ? rect.top : rect.bottom;
    if (y < 0 || y > window.innerHeight) {
      secBuild.style.display = "none";
      return;
    }
    secBuild.style.display = "block";
    secBuild.style.top = (y - 2) + "px";
    secBuild.style.left = Math.max(rect.left, 0) + "px";
    secBuild.style.width = Math.min(rect.width, window.innerWidth) + "px";
  }
  function setSectionBuilding(on) {
    if (!on || !secPlace) {
      window.removeEventListener("scroll", secPlaceBuild, { capture: true });
      window.removeEventListener("resize", secPlaceBuild);
      if (secBuild && secBuild.parentNode) secBuild.parentNode.removeChild(secBuild);
      secBuild = null;
      return;
    }
    if (secBuild) return;
    secBuild = document.createElement("div");
    secBuild.setAttribute("data-harness-sections", "true");
    secBuild.setAttribute("data-react-grab-ignore-events", "true");
    var b = secBuild.style;
    b.position = "fixed";
    b.height = "4px";
    b.zIndex = "2147483641";
    b.pointerEvents = "none";
    b.borderRadius = "2px";
    b.background = lookColor(1);
    b.boxShadow = "0 0 10px " + lookColor(0.45);
    var pill = document.createElement("div");
    pill.textContent = "Building your section…";
    var p = pill.style;
    p.position = "absolute";
    p.top = "-12px";
    p.left = "50%";
    p.transform = "translateX(-50%)";
    p.padding = "4px 14px";
    p.borderRadius = "14px";
    p.font = "600 12px/1.4 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
    lookAccent(p);
    p.whiteSpace = "nowrap";
    secBuild.appendChild(pill);
    (document.body || document.documentElement).appendChild(secBuild);
    // A slow pulse, where the browser can do one, so it reads as working.
    try {
      if (secBuild.animate) secBuild.animate([{ opacity: 1 }, { opacity: 0.55 }, { opacity: 1 }], { duration: 1600, iterations: Infinity });
    } catch (e) {}
    window.addEventListener("scroll", secPlaceBuild, { passive: true, capture: true });
    window.addEventListener("resize", secPlaceBuild, { passive: true });
    secPlaceBuild();
  }

  // Scroll to a section and outline it for a few seconds: the new one, once
  // it is built. Waits until React has the page, as the rest of the mode does.
  function secShow(index, tries) {
    tries = tries || 0;
    if (!settled) {
      if (tries < 60) setTimeout(function () { secShow(index, tries + 1); }, 150);
      return;
    }
    secCache = null;
    var list = secFind();
    var el = list[Number(index)];
    if (!el) return;
    try { el.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (e) { el.scrollIntoView(); }
    var flash = document.createElement("div");
    flash.setAttribute("data-harness-sections", "true");
    flash.setAttribute("data-react-grab-ignore-events", "true");
    var f = flash.style;
    f.position = "fixed";
    f.pointerEvents = "none";
    f.zIndex = "2147483641";
    lookBox(f);
    lookRadius(f, el);
    var tag = document.createElement("div");
    tag.textContent = "New section";
    var g = tag.style;
    g.position = "absolute";
    g.top = "6px";
    g.left = "6px";
    g.padding = "3px 8px";
    g.font = "600 12px/1.4 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
    lookPanel(g);
    g.borderRadius = "6px";
    flash.appendChild(tag);
    (document.body || document.documentElement).appendChild(flash);
    var follow = function () {
      if (!el.isConnected) return;
      var rect = el.getBoundingClientRect();
      var top = Math.max(rect.top, 0);
      f.top = top + "px";
      f.left = Math.max(rect.left, 0) + "px";
      f.width = Math.min(rect.width, window.innerWidth) + "px";
      f.height = Math.max(Math.min(rect.bottom, window.innerHeight) - top, 0) + "px";
      f.boxShadow = lookGlow({ width: Math.min(rect.width, window.innerWidth), height: Math.max(Math.min(rect.bottom, window.innerHeight) - top, 0) });
    };
    follow();
    lookFadeIn(flash);
    var timer = setInterval(follow, 50);
    setTimeout(function () {
      clearInterval(timer);
      if (flash.parentNode) flash.parentNode.removeChild(flash);
    }, 4000);
  }

  function setSectionsMode(on) {
    on = !!on;
    // Not before React has taken over the page: the outline is an element
    // added to the body (see "settled" above).
    if (on && !settled) {
      setTimeout(function () { if (!sectionsOn) setSectionsMode(true); }, 150);
      return;
    }
    if (on === sectionsOn) return;
    sectionsOn = on;
    if (on) {
      secCache = null;
      secX = -1;
      window.addEventListener("mousemove", secMove, { passive: true, capture: true });
      document.addEventListener("mouseout", secLeave, { passive: true, capture: true });
      window.addEventListener("scroll", secScroll, { passive: true, capture: true });
      window.addEventListener("resize", secScroll, { passive: true });
      window.addEventListener("click", secClick, { capture: true });
      window.addEventListener("mousedown", secSwallow, { capture: true });
      window.addEventListener("mouseup", secSwallow, { capture: true });
      window.addEventListener("keydown", secKey, { capture: true });
      document.documentElement.style.cursor = "pointer";
      secPlusOver = -1;
      secDrawPlus();
    } else {
      window.removeEventListener("mousemove", secMove, { capture: true });
      document.removeEventListener("mouseout", secLeave, { capture: true });
      window.removeEventListener("scroll", secScroll, { capture: true });
      window.removeEventListener("resize", secScroll);
      window.removeEventListener("click", secClick, { capture: true });
      window.removeEventListener("mousedown", secSwallow, { capture: true });
      window.removeEventListener("mouseup", secSwallow, { capture: true });
      window.removeEventListener("keydown", secKey, { capture: true });
      document.documentElement.style.cursor = "";
      if (secBox && secBox.parentNode) secBox.parentNode.removeChild(secBox);
      secBox = null;
      secLabel = null;
      secTools = null;
      secEl = null;
      secIndex = -1;
      if (secPlusLayer && secPlusLayer.parentNode) secPlusLayer.parentNode.removeChild(secPlusLayer);
      secPlusLayer = null;
    }
  }


  // ============================================
  // SEO for the selected element
  // ============================================
  // Right after an element is selected, react-grab shows its own "Copied"
  // label for a moment. Beside it this draws a small pill with an "SEO"
  // button, which stays for SEL_PILL_MS. The button swaps the pill for a
  // card with that one element's SEO details (the "This element" rows of
  // SEO mode, nothing about the page). It does not turn SEO mode on.
  //
  // The pill is ours, not part of react-grab's label: react-grab draws its
  // interface in a closed shadow root that outside code cannot reach.
  //
  // The pill and the card exist only while the element is selected. They
  // close with the highlight (REACTGRAB_HIGHLIGHT false: the selection chip
  // removed, the message sent), when another element is selected, when the
  // picker is turned on again, and when the element leaves the page. The
  // card also has its own close button.
  var SEL_PILL_MS = 5000;
  var selEl = null;
  var selHost = null;
  var selBody = null;
  var selMode = null;       // null | "pill" | "card"
  var selTimer = null;
  var selClickX = 0;

  // Where the mouse is: react-grab centres its label under the element at
  // the cursor, and the pill goes just to the right of it. Taken from
  // mousemove, because react-grab swallows the click's own events while the
  // picker is on (a pointerdown listener here never fired).
  var selMouseX = 0;
  var selMouseY = 0;
  var selClickY = 0;
  window.addEventListener("mousemove", function (event) {
    selMouseX = event.clientX;
    selMouseY = event.clientY;
  }, { passive: true, capture: true });

  function selClearTimer() {
    if (selTimer) clearTimeout(selTimer);
    selTimer = null;
  }

  function selClose() {
    selClearTimer();
    window.removeEventListener("scroll", selPlace, { capture: true });
    window.removeEventListener("resize", selPlace);
    if (selHost && selHost.parentNode) selHost.parentNode.removeChild(selHost);
    selHost = null;
    selBody = null;
    selMode = null;
    selEl = null;
    // An answer to a save from a card that is gone has nowhere to go.
    editPending = null;
  }

  function selFadeOut() {
    selClearTimer();
    if (!selHost || selMode !== "pill") return;
    selHost.style.opacity = "0";
    selTimer = setTimeout(function () {
      if (selMode === "pill") selClose();
    }, 220);
  }

  function selEnsureHost() {
    if (selHost) return;
    selHost = document.createElement("div");
    selHost.setAttribute("data-harness-seo-selection", "true");
    selHost.setAttribute("data-react-grab-ignore-events", "true");
    var hostStyle = selHost.style;
    hostStyle.position = "fixed";
    hostStyle.top = "0";
    hostStyle.left = "0";
    hostStyle.zIndex = "2147483647";
    hostStyle.transition = "opacity 200ms ease";
    var root = selHost.attachShadow ? selHost.attachShadow({ mode: "open" }) : selHost;
    var style = document.createElement("style");
    style.textContent = lookCss() + "\n" + SEO_CARD_CSS + "\n" + [
      ".pill { all: initial; display: inline-flex; align-items: center; cursor: pointer; padding: 3px 9px;",
      "  font: 500 12px/1.5 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; color: var(--look-text);",
      "  background: var(--look-bg); border: 1px solid var(--look-border); border-radius: 999px; box-shadow: var(--look-shadow); }",
      ".pill:hover { background-image: linear-gradient(var(--look-hover), var(--look-hover)); }",
      ".pills { display: flex; gap: 6px; }",
      ".pill:focus-visible, .close:focus-visible { outline: 2px solid var(--look-accent); outline-offset: 1px; }",
      ".card { position: relative; padding-right: 30px; }",
      ".close { all: initial; position: absolute; top: 6px; right: 6px; width: 20px; height: 20px; cursor: pointer;",
      "  display: flex; align-items: center; justify-content: center; border-radius: 6px; color: var(--look-muted);",
      "  font: 14px/1 ui-sans-serif, system-ui, sans-serif; }",
      ".close:hover { background: var(--look-hover); color: var(--look-text); }",
      ".edit { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--look-border); margin-right: -22px; }",
      ".edit-note { color: var(--look-muted); font-size: 11px; line-height: 1.45; margin-right: 22px; }",
      ".edit-label { display: block; margin-bottom: 4px; color: var(--look-muted); font-size: 10px; letter-spacing: 0.06em; text-transform: uppercase; }",
      ".edit-input { all: initial; box-sizing: border-box; display: block; width: 100%; min-height: 44px; padding: 6px 8px; resize: vertical;",
      "  font: 12px/1.45 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; color: var(--look-text);",
      "  background: var(--look-surface); border: 1px solid var(--look-border); border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; }",
      ".edit-input:focus { border-color: var(--look-accent); }",
      ".edit-input:disabled { opacity: 0.6; }",
      ".edit-row { display: flex; align-items: center; gap: 8px; margin-top: 6px; }",
      ".edit-save, .edit-assist { all: initial; cursor: pointer; padding: 4px 10px; border-radius: 6px;",
      "  font: 500 12px/1.5 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; }",
      // Save is the card's one filled button: the picker's colour (lookAccent).
      ".edit-save { color: #fff; background: var(--look-accent); box-shadow: 0 2px 10px var(--look-accent-glow); }",
      ".edit-save:hover { filter: brightness(1.08); }",
      ".edit-save:disabled { opacity: 0.5; cursor: default; box-shadow: none; }",
      ".edit-assist { margin-top: 6px; color: var(--look-text); border: 1px solid var(--look-border); }",
      ".edit-assist:hover { background: var(--look-hover); }",
      ".edit-save:focus-visible, .edit-assist:focus-visible { outline: 2px solid var(--look-accent); outline-offset: 1px; }",
      ".edit-status { min-width: 0; color: var(--look-muted); font-size: 11px; line-height: 1.4; }",
      ".edit-status.warn { color: var(--look-warn); }",
      ".edit-note { margin-top: 6px; color: var(--look-muted); font-size: 11px; line-height: 1.45; }"
    ].join("\n");
    selBody = document.createElement("div");
    root.appendChild(style);
    root.appendChild(selBody);
    (document.body || document.documentElement).appendChild(selHost);
    window.addEventListener("scroll", selPlace, { passive: true, capture: true });
    window.addEventListener("resize", selPlace, { passive: true });
  }

  // The pill: on the row react-grab's label uses (under the element, or
  // above it when there is no room below), just right of the click. The
  // card: under the element's left edge, above it when there is no room,
  // and in the top-right corner when the element fills the screen.
  function selPlace() {
    if (!selHost || !selEl) return;
    if (!selEl.isConnected) { selClose(); return; }
    var rect = selEl.getBoundingClientRect();
    var width = selHost.offsetWidth;
    var height = selHost.offsetHeight;
    var left;
    var top;
    if (selMode === "pill") {
      // react-grab's label is about 85px wide, centred on the cursor, and
      // sits 12px under the element.
      left = selClickX + 50;
      top = rect.bottom + 12;
      if (top + height > window.innerHeight - 8) top = rect.top - height - 12;
      if (top < 8) top = Math.min(Math.max(rect.top + 8, 8), window.innerHeight - height - 8);
    } else {
      left = rect.left;
      top = rect.bottom + 10;
      if (top + height > window.innerHeight - 8) top = rect.top - height - 10;
      if (top < 8) { top = 8; left = window.innerWidth - width - 8; }
    }
    left = Math.min(Math.max(left, 8), Math.max(window.innerWidth - width - 8, 8));
    selHost.style.transform = "translate(" + Math.round(left) + "px, " + Math.round(top) + "px)";
  }

  // ---- Editing text from the card ----
  // The card has a field for the words the selected element shows ("text")
  // and, for an image, one for its alt text ("alt"). Save asks the parent
  // (HARNESS_EDIT_REQUEST) to change it in the site's files directly, with
  // no agent run; the answer comes back as HARNESS_EDIT_RESULT. When the
  // text cannot be changed that way (it is missing, is written in several
  // places, or does not live in the site's files), the card offers the
  // assistant: HARNESS_EDIT_ASSIST puts the request in the chat's message
  // box for the user to send. Nothing is sent, and no credits are used,
  // from in here.
  var editSeq = 0;
  var editPending = null;   // { id, done } for the request in flight

  var EDIT_REASONS = {
    "missing": "This image has no alt text in the code yet, so adding one needs the assistant.",
    "not-found": "This text is not written in your site's files in one piece, so changing it needs the assistant.",
    "ambiguous": "This text is written in more than one place, so the assistant has to pick the right one.",
    "special": "That text has characters the assistant has to add for you."
  };

  function editResult(result) {
    if (!editPending || !result || result.id !== editPending.id) return;
    var pending = editPending;
    editPending = null;
    pending.done(result);
  }

  // The image a selection is about. Often the picker cannot land on the
  // <img> itself, because text or a tint is laid over it (a hero photo):
  // then it is the one image inside the selected element, or the image
  // lying under the point that was clicked.
  function selImageFor(el) {
    if (!el || !el.tagName) return null;
    if (el.tagName.toLowerCase() === "img") return el;
    var inside = el.querySelectorAll("img");
    if (inside.length === 1) return inside[0];
    if (inside.length > 1 || !document.elementsFromPoint) return null;
    var stack = document.elementsFromPoint(selClickX, selClickY);
    for (var i = 0; i < stack.length; i++) {
      if (stack[i] && stack[i].tagName && stack[i].tagName.toLowerCase() === "img") return stack[i];
    }
    return null;
  }

  // The words an element shows that are its own: exactly one piece of text
  // directly inside it, with nothing else inside that shows text (an icon
  // beside it is fine). A heading with a styled word in the middle, or a
  // whole section, has no single piece to edit and gets no field: select
  // the part itself, or ask in the chat.
  function selOwnText(el) {
    if (!el || !el.childNodes || !el.tagName) return null;
    var tag = el.tagName.toLowerCase();
    if (tag === "img" || tag === "input" || tag === "textarea" || tag === "select" || tag === "svg" || tag === "script" || tag === "style") return null;
    var found = null;
    for (var i = 0; i < el.childNodes.length; i++) {
      var node = el.childNodes[i];
      if (node.nodeType === 3) {
        var text = (node.nodeValue || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        if (found !== null) return null;
        found = text;
      } else if (node.nodeType === 1 && (node.textContent || "").trim()) {
        return null;
      }
    }
    return found && found.length <= 1000 ? found : null;
  }

  function selAltEditor(image, notSelected) {
    return selEditor({
      kind: "alt",
      target: image,
      current: image.hasAttribute("alt") ? image.getAttribute("alt") : null,
      label: notSelected ? "Alt text of the image here" : "Edit alt text",
      name: "Alt text",
      placeholder: "Describe the image",
      maxLength: 300,
      empty: "Type the alt text first.",
      same: "That is already the alt text."
    });
  }

  function selTextEditor(el, text) {
    return selEditor({
      kind: "text",
      target: el,
      current: text,
      label: "Edit text",
      name: "Text",
      placeholder: "",
      maxLength: 1000,
      empty: "Type the text first.",
      same: "That is already the text."
    });
  }

  function selEditor(options) {
    var image = options.target;
    var current = options.current;

    var wrap = document.createElement("div");
    wrap.className = "edit";
    var label = document.createElement("label");
    label.className = "edit-label";
    label.textContent = options.label;
    var input = document.createElement("textarea");
    input.className = "edit-input";
    input.rows = 2;
    input.maxLength = options.maxLength;
    input.value = current || "";
    input.placeholder = options.placeholder;
    input.setAttribute("aria-label", options.name);
    input.setAttribute("data-edit", options.kind);
    var row = document.createElement("div");
    row.className = "edit-row";
    var save = document.createElement("button");
    save.className = "edit-save";
    save.type = "button";
    save.textContent = "Save";
    var status = document.createElement("span");
    status.className = "edit-status";
    status.setAttribute("role", "status");
    var extra = document.createElement("div");

    function setStatus(text, warn) {
      status.textContent = text || "";
      status.className = warn ? "edit-status warn" : "edit-status";
    }
    function clearExtra() {
      while (extra.firstChild) extra.removeChild(extra.firstChild);
    }
    function busy(on) {
      save.disabled = on;
      input.disabled = on;
    }

    function offerAssistant(reason, next, fee) {
      clearExtra();
      var note = document.createElement("div");
      note.className = "edit-note";
      note.textContent = EDIT_REASONS[reason];
      var assist = document.createElement("button");
      assist.className = "edit-assist";
      assist.type = "button";
      assist.textContent = "Ask the assistant" + (fee ? " (" + fee + " credits)" : "");
      assist.addEventListener("click", function (event) {
        event.stopPropagation();
        post("HARNESS_EDIT_ASSIST", { kind: options.kind, current: current, next: next });
        clearExtra();
        setStatus("Added to the message box. Press send there to ask.");
      });
      extra.appendChild(note);
      extra.appendChild(assist);
      selPlace();
    }

    function submit() {
      if (editPending) return;
      var next = input.value.replace(/\s+/g, " ").trim();
      clearExtra();
      if (!next) { setStatus(options.empty, true); return; }
      if (current !== null && next === current.replace(/\s+/g, " ").trim()) { setStatus(options.same); return; }
      busy(true);
      setStatus("Saving…");
      var id = ++editSeq;
      var timer = setTimeout(function () {
        editResult({ id: id, ok: false, error: "That took too long. Try again." });
      }, 60000);
      editPending = {
        id: id,
        done: function (result) {
          clearTimeout(timer);
          busy(false);
          if (result.ok) {
            current = next;
            setStatus("Saved. You can undo it with the Undo arrow.");
          } else if (EDIT_REASONS[result.reason]) {
            setStatus("");
            offerAssistant(result.reason, next, result.assistFee);
          } else {
            setStatus(result.error || "Could not save that.", true);
          }
          selPlace();
        }
      };
      resolveSourceLocation(image).then(function (sourceLocation) {
        post("HARNESS_EDIT_REQUEST", { id: id, kind: options.kind, current: current, next: next }, { sourceLocation: sourceLocation });
      });
    }

    // Typing in the field is not for the site's own shortcuts.
    ["keydown", "keyup", "keypress"].forEach(function (name) {
      input.addEventListener(name, function (event) { event.stopPropagation(); });
    });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    });
    save.addEventListener("click", function (event) {
      event.stopPropagation();
      submit();
    });

    row.appendChild(save);
    row.appendChild(status);
    wrap.appendChild(label);
    wrap.appendChild(input);
    wrap.appendChild(row);
    wrap.appendChild(extra);
    return wrap;
  }

  function selBackgroundNote(file) {
    var wrap = document.createElement("div");
    wrap.className = "edit";
    var label = document.createElement("div");
    label.className = "edit-label";
    label.textContent = "Background photo";
    var note = document.createElement("div");
    note.className = "edit-note";
    note.textContent = "This photo is a background, so it has no alt text and search engines do not read it as an image. The assistant can make it a real image with alt text, looking the same.";
    var assist = document.createElement("button");
    assist.className = "edit-assist";
    assist.type = "button";
    assist.setAttribute("data-edit", "background-assist");
    assist.textContent = "Ask the assistant";
    assist.addEventListener("click", function (event) {
      event.stopPropagation();
      post("HARNESS_EDIT_ASSIST", { kind: "background", current: null, next: file });
    });
    wrap.appendChild(label);
    wrap.appendChild(note);
    wrap.appendChild(assist);
    return wrap;
  }

  // focus: "text" puts the cursor in the text field (the Edit text button).
  function selShowCard(focus) {
    if (!selEl || !selEl.isConnected) { selClose(); return; }
    selClearTimer();
    selMode = "card";
    selHost.style.opacity = "1";
    while (selBody.firstChild) selBody.removeChild(selBody.firstChild);
    var card = document.createElement("div");
    card.className = "card";
    var rows = [];
    try { rows = seoReadElement(selEl, selClickX, selClickY); } catch (e) {}
    card.appendChild(seoSection("SEO for this element", rows));
    // The text field is switched off for now: a direct edit can reach text
    // the site's data harness manages (blog posts and other served data),
    // and nothing stops that yet. Everything behind it is still in place;
    // uncomment this block and the "Edit text" button in selShowPill to
    // bring it back. The alt text field below stays on.
    // var ownText = null;
    // try { ownText = selOwnText(selEl); } catch (e) {}
    // if (ownText) {
    //   try { card.appendChild(selTextEditor(selEl, ownText)); } catch (e) {}
    // }
    var image = null;
    try { image = selImageFor(selEl); } catch (e) {}
    if (image) {
      try { card.appendChild(selAltEditor(image, image !== selEl)); } catch (e) {}
    } else {
      // A photo drawn as a CSS background: there is no alt text to edit.
      // Say so, and offer the one thing that helps: the assistant can make
      // it a real image. The request goes to the chat's message box, unsent.
      var backdrop = null;
      try { backdrop = selEl.closest("h1, h2, h3, h4, h5, h6, a[href], p, li, button, label, figcaption, blockquote") ? null : seoBackgroundAt(selEl, selClickX, selClickY); } catch (e) {}
      if (backdrop) {
        try { card.appendChild(selBackgroundNote(backdrop)); } catch (e) {}
      }
    }
    var close = document.createElement("button");
    close.className = "close";
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.textContent = "\u00d7";
    close.addEventListener("click", function (event) {
      event.stopPropagation();
      selClose();
    });
    card.appendChild(close);
    selBody.appendChild(card);
    selPlace();
    if (focus === "text") {
      var field = card.querySelector("[data-edit=text]");
      if (field) {
        try { field.focus(); field.select(); } catch (e) {}
      }
    }
  }

  function selShowPill(el) {
    selClose();
    if (!el || !el.isConnected) return;
    selEl = el;
    selClickX = selMouseX;
    selClickY = selMouseY;
    selEnsureHost();
    selMode = "pill";
    var pill = document.createElement("button");
    pill.className = "pill";
    pill.type = "button";
    pill.textContent = "SEO";
    pill.setAttribute("aria-label", "Show SEO details for the selected element");
    pill.addEventListener("click", function (event) {
      event.stopPropagation();
      selShowCard();
    });
    // Beside it, when the element has words of its own: straight to
    // editing them.
    var pills = document.createElement("div");
    pills.className = "pills";
    // Switched off for now, with the text field in selShowCard (see there).
    // var ownText = null;
    // try { ownText = selOwnText(el); } catch (e) {}
    // if (ownText) {
    //   var editPill = document.createElement("button");
    //   editPill.className = "pill";
    //   editPill.type = "button";
    //   editPill.textContent = "Edit text";
    //   editPill.setAttribute("aria-label", "Edit the text of the selected element");
    //   editPill.addEventListener("click", function (event) {
    //     event.stopPropagation();
    //     selShowCard("text");
    //   });
    //   pills.appendChild(editPill);
    // }
    pills.appendChild(pill);
    // The countdown waits while the mouse is on the pills.
    pills.addEventListener("mouseenter", selClearTimer);
    pills.addEventListener("mouseleave", function () {
      if (selMode !== "pill") return;
      selClearTimer();
      selTimer = setTimeout(selFadeOut, 1500);
    });
    selBody.appendChild(pills);
    selPlace();
    selTimer = setTimeout(selFadeOut, SEL_PILL_MS);
  }


  // Attached immediately so a toggle sent before react-grab is ready isn't lost.
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || typeof data.type !== "string") return;
    if (data.type === "REACTGRAB_TOGGLE") applyActive(!!data.value);
    else if (data.type === "REACTGRAB_HIGHLIGHT") setHighlight(!!data.value);
    else if (data.type === "HARNESS_DEVTOOLS") setDevtoolsVisible(!!data.value);
    else if (data.type === "HARNESS_SEO_MODE") setSeoMode(!!data.value);
    else if (data.type === "HARNESS_SECTIONS_MODE") setSectionsMode(!!data.value);
    else if (data.type === "HARNESS_SECTION_BUILDING") setSectionBuilding(!!data.value);
    else if (data.type === "HARNESS_SECTION_SHOW") secShow(data.value && data.value.index);
    else if (data.type === "HARNESS_COLOR_PREVIEW") colorPreview(data.value);
    else if (data.type === "HARNESS_COLOR_CHECK") colorCheck(data.value);
    else if (data.type === "HARNESS_TOOL_RUN") toolRun(data.value);
    else if (data.type === "HARNESS_TOOL_SHOW") toolShow(data.value);
    else if (data.type === "HARNESS_TOOL_SELECT") toolSelect(data.value);
    else if (data.type === "HARNESS_TOOL_REPLAY") toolReplay(data.value);
    else if (data.type === "HARNESS_EDIT_RESULT") editResult(data.value);
    // Which page the preview is on: the address only. The parent looks the
    // page up itself; nothing else from here is trusted.
    else if (data.type === "HARNESS_PAGE_REQUEST") post("HARNESS_PAGE", { id: data.value && data.value.id, path: location.pathname });
  });
  // The parent answers with HARNESS_DEVTOOLS. Sent on every page load, since
  // a navigation inside the preview starts this script again.
  post("HARNESS_BRIDGE_READY", true);

  // Someone is using the preview. The parent only keeps the sandbox running
  // while there is activity (services/renderer/preview-idle.ts), and what
  // happens in here never reaches it by itself: this page is another origin.
  // Nothing about the event is sent, and at most one message a minute.
  (function () {
    var ACTIVITY_GAP_MS = 60 * 1000;
    var lastSent = 0;
    function active() {
      var now = Date.now();
      if (now - lastSent < ACTIVITY_GAP_MS) return;
      lastSent = now;
      post("HARNESS_ACTIVITY", true);
    }
    ["pointerdown", "keydown", "wheel", "mousemove", "touchstart"].forEach(function (name) {
      window.addEventListener(name, active, { passive: true, capture: true });
    });
    window.addEventListener("scroll", active, { passive: true, capture: true });
  })();

  // Someone can see the preview. The proxy in the sandbox ends the sandbox
  // when these calls stop for a couple of minutes and nothing else is using
  // it (the watchdog in proxy-script.ts), so a closed or hidden tab, a
  // sleeping computer and a lost connection all stop the billing without
  // anything having to reach the server. Sent only while the tab is on
  // screen, and at once when it comes back. Nothing is sent with it.
  (function () {
    var SEEN_EVERY_MS = 20 * 1000;
    function seen() {
      if (document.visibilityState !== "visible") return;
      try {
        fetch("/__harness/beat", { method: "POST", cache: "no-store" })
          .then(function (response) { return response.text(); })
          .catch(function () {});
      } catch (error) {}
    }
    seen();
    setInterval(seen, SEEN_EVERY_MS);
    document.addEventListener("visibilitychange", seen);
  })();

  // A link the site follows in place (Next's own navigation) does not load
  // a page, so this script is not started again and the parent would never
  // hear of it. The address is watched instead: the history calls a site
  // makes are passed on exactly as they were, and the parent is told once
  // the address has really changed. Only the address is sent.
  (function () {
    var lastPath = location.pathname;
    function pathChanged() {
      if (location.pathname === lastPath) return;
      lastPath = location.pathname;
      post("HARNESS_PAGE_CHANGED", { path: lastPath });
    }
    ["pushState", "replaceState"].forEach(function (name) {
      var original = history[name];
      if (typeof original !== "function") return;
      history[name] = function () {
        var result = original.apply(this, arguments);
        setTimeout(pathChanged, 0);
        return result;
      };
    });
    window.addEventListener("popstate", function () { setTimeout(pathChanged, 0); });
  })();

  // ============================================
  // Page tools
  // ============================================
  // The checks behind the editor's "Page tools" menu (components/chat/
  // page-tools.tsx): Open Graph, Accessibility Audit and Layout Shift. The
  // editor cannot read this page (another origin), so each check is run
  // here when it asks (HARNESS_TOOL_RUN) and what was found is sent back
  // (HARNESS_TOOL_RESULT). What a finding means, and how it is worded, is
  // decided out there (lib/page-tools/*): this side only collects.
  //
  // An element cannot be sent, so each check keeps the elements it found in
  // a list and sends their places in it. The editor then asks by place:
  //   HARNESS_TOOL_SHOW    scroll to it and outline it for a moment
  //   HARNESS_TOOL_SELECT  select it, exactly as a pick does, so a request
  //                        to the assistant (or the alt text card) is about it
  //   HARNESS_TOOL_REPLAY  Layout Shift: move an outline from where it was
  //                        to where it is
  // HARNESS_TOOL_GONE answers any of them when the page has since rebuilt
  // the element. A new run replaces the list.
  var TOOL_MAX = 150;
  var toolEls = { "accessibility": [], "layout-shift": [] };

  // Part of the editor's own drawing (the picker, the cards, the outlines),
  // or Next's dev overlay: never something to report on.
  var TOOL_OWN = "[data-react-grab-ignore-events], [data-harness-tool], [data-harness-sections], [data-harness-seo-selection], nextjs-portal";
  function toolOwn(el) {
    try { return !el || !el.closest || !!el.closest(TOOL_OWN); } catch (e) { return true; }
  }

  // What an element is, for a list: its tag, what it says, a little of its HTML.
  function toolBrief(el) {
    var label = "";
    try { label = String(colorPicked(el) || ""); } catch (e) {}
    var html = "";
    try { html = String(el.outerHTML || "").replace(/\s+/g, " ").slice(0, 220); } catch (e) {}
    return { tag: el.tagName ? el.tagName.toLowerCase() : "element", label: label.slice(0, 120), html: html };
  }

  function toolElement(value) {
    var list = value && toolEls[value.tool];
    var el = list ? list[Number(value.index)] : null;
    if (el && el.isConnected) return el;
    post("HARNESS_TOOL_GONE", { tool: value && value.tool, index: value && value.index });
    return null;
  }

  // One outline at a time, which follows its element as the page scrolls.
  var toolBox = null;
  var toolBoxTimers = [];
  function toolBoxClear() {
    toolBoxTimers.forEach(function (timer) { clearTimeout(timer); clearInterval(timer); });
    toolBoxTimers = [];
    if (toolBox && toolBox.parentNode) toolBox.parentNode.removeChild(toolBox);
    toolBox = null;
  }
  function toolBoxMake() {
    toolBoxClear();
    toolBox = document.createElement("div");
    toolBox.setAttribute("data-harness-tool", "true");
    toolBox.setAttribute("data-react-grab-ignore-events", "true");
    var s = toolBox.style;
    s.position = "fixed";
    s.pointerEvents = "none";
    s.zIndex = "2147483641";
    // Was amber: 2px solid #f59e0b with a white ring.
    lookBox(s);
    (document.body || document.documentElement).appendChild(toolBox);
    lookFadeIn(toolBox);
    return toolBox;
  }
  function toolBoxAt(rect, dx, dy, dw, dh) {
    if (!toolBox) return;
    toolBox.style.left = (rect.left + dx) + "px";
    toolBox.style.top = (rect.top + dy) + "px";
    toolBox.style.width = Math.max(rect.width + dw, 2) + "px";
    toolBox.style.height = Math.max(rect.height + dh, 2) + "px";
    toolBox.style.boxShadow = lookGlow({ width: Math.max(rect.width + dw, 2), height: Math.max(rect.height + dh, 2) });
  }

  function toolShow(value) {
    var el = toolElement(value);
    if (!el) return;
    try { el.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (e) { el.scrollIntoView(); }
    toolBoxMake();
    lookRadius(toolBox.style, el);
    var follow = function () { if (el.isConnected) toolBoxAt(el.getBoundingClientRect(), 0, 0, 0, 0); };
    follow();
    toolBoxTimers.push(setInterval(follow, 50));
    toolBoxTimers.push(setTimeout(toolBoxClear, 3500));
  }

  // The same path a picked element takes (see transformCopyContent below):
  // the parent shows it as selected and asks for the highlight back.
  function toolSelect(value) {
    var el = toolElement(value);
    if (!el) return;
    toolBoxClear();
    hlEdge = null;
    colorPreviewClear();
    selClose();
    lastGrabbed = el;
    try { el.scrollIntoView({ block: "center" }); } catch (e) {}
    var content = "Element: " + toolBrief(el).html;
    var pickedColors = colorDetails(el);
    resolveSourceLocation(el).then(function (sourceLocation) {
      post("PLAIN_TEXT_CONTENT", content, Object.assign({ sourceLocation: sourceLocation }, pickedColors));
    });
    // The pill that offers the alt text and text editors, as after a pick.
    // For a missing image description the card is opened straight away:
    // it is where the alt text is written.
    setTimeout(function () {
      if (!el.isConnected) return;
      selShowPill(el);
      if (value.card) selShowCard(true);
    }, 60);
  }

  // Layout Shift: an outline that starts where the element was and moves to
  // where it is, twice. The places recorded are the window's at the time,
  // and the page may have scrolled since, so only how far it moved is used.
  function toolReplay(value) {
    var el = toolElement(value);
    if (!el) return;
    var from = value.from || {};
    var to = value.to || {};
    var num = function (n) { return typeof n === "number" && isFinite(n) ? n : 0; };
    var dx = num(from.x) - num(to.x);
    var dy = num(from.y) - num(to.y);
    var dw = num(from.width) - num(to.width);
    var dh = num(from.height) - num(to.height);
    try { el.scrollIntoView({ block: "center" }); } catch (e) {}
    toolBoxMake();
    lookRadius(toolBox.style, el);
    var before = function () {
      if (!toolBox || !el.isConnected) return;
      toolBox.style.transition = "none";
      toolBoxAt(el.getBoundingClientRect(), dx, dy, dw, dh);
    };
    var after = function () {
      if (!toolBox || !el.isConnected) return;
      toolBox.style.transition = "left 700ms cubic-bezier(0.23, 1, 0.32, 1), top 700ms cubic-bezier(0.23, 1, 0.32, 1), width 700ms cubic-bezier(0.23, 1, 0.32, 1), height 700ms cubic-bezier(0.23, 1, 0.32, 1)";
      toolBoxAt(el.getBoundingClientRect(), 0, 0, 0, 0);
    };
    before();
    toolBoxTimers.push(setTimeout(after, 500));
    toolBoxTimers.push(setTimeout(before, 1900));
    toolBoxTimers.push(setTimeout(after, 2400));
    toolBoxTimers.push(setTimeout(toolBoxClear, 4200));
  }


  // ---- Open Graph: the tags a link preview is made from ----
  // The picture is loaded here to learn its size and whether it loads at
  // all. A site without its address set writes the picture's address as
  // localhost, which loads for nobody: it is tried at this page's own
  // address so it can still be shown, and marked.
  function toolOpenGraph(done) {
    var tags = {};
    var metas = document.querySelectorAll("meta[property], meta[name]");
    for (var i = 0; i < metas.length; i++) {
      var key = String(metas[i].getAttribute("property") || metas[i].getAttribute("name") || "").toLowerCase();
      if (!/^(og:|twitter:|description$)/.test(key) || tags[key] !== undefined) continue;
      tags[key] = String(metas[i].getAttribute("content") || "").slice(0, 1000);
    }
    var canonical = document.querySelector("link[rel='canonical']");
    var data = {
      path: location.pathname,
      host: location.host,
      title: String(document.title || "").slice(0, 1000),
      tags: tags,
      canonical: canonical ? String(canonical.getAttribute("href") || "").slice(0, 1000) : null,
      image: null
    };
    var src = tags["og:image"] || tags["twitter:image"] || "";
    if (!src) return done(data);
    var url = null;
    try { url = new URL(src, location.href); } catch (e) {}
    if (!url) {
      data.image = { src: src, url: "", local: false, relative: true, ok: false, width: 0, height: 0 };
      return done(data);
    }
    var local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
    var shown = local ? location.origin + url.pathname + url.search : url.href;
    var img = new Image();
    var finished = false;
    var end = function (ok) {
      if (finished) return;
      finished = true;
      data.image = {
        src: src, url: shown, local: local, relative: !/^https?:\/\//i.test(src), ok: ok,
        width: ok ? img.naturalWidth : 0, height: ok ? img.naturalHeight : 0
      };
      done(data);
    };
    img.onload = function () { end(true); };
    img.onerror = function () { end(false); };
    setTimeout(function () { end(false); }, 5000);
    img.src = shown;
  }


  // ---- Accessibility Audit: axe-core, loaded only when it is asked for ----
  // The proxy serves it from the tools folder (/__harness/axe.js), where
  // ensureProcesses installs it. A sandbox that has only just been given it
  // answers "not ready" until the install has finished.
  var axeLoading = null;
  function toolLoadAxe() {
    if (window.axe && window.axe.run) return Promise.resolve(true);
    if (axeLoading) return axeLoading;
    axeLoading = new Promise(function (resolve) {
      var script = document.createElement("script");
      script.src = "/__harness/axe.js";
      script.setAttribute("data-harness-tool", "true");
      script.onload = function () { resolve(!!(window.axe && window.axe.run)); };
      script.onerror = function () { axeLoading = null; resolve(false); };
      (document.head || document.documentElement).appendChild(script);
    });
    return axeLoading;
  }
  // axe refuses to start while it is running ("Axe is already running"),
  // and the editor may ask twice at once (the panel opening, then the page
  // settling). Whoever asks during a run gets that run's answer.
  var axeRun = null;
  function toolAccessibility(done) {
    if (!axeRun) {
      axeRun = new Promise(function (resolve) { toolAccessibilityRun(resolve); });
      axeRun.then(function () { axeRun = null; });
    }
    axeRun.then(done);
  }
  function toolAccessibilityRun(done) {
    toolLoadAxe().then(function (ready) {
      if (!ready) return done({ ready: false });
      var skip = TOOL_OWN.split(", ").map(function (selector) { return [selector]; });
      return window.axe.run(
        { exclude: skip },
        { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }, resultTypes: ["violations"] }
      ).then(function (results) {
        var els = [];
        var findings = [];
        var total = 0;
        (results.violations || []).forEach(function (violation) {
          (violation.nodes || []).forEach(function (node) {
            var target = node.target && node.target.length === 1 && typeof node.target[0] === "string" ? node.target[0] : null;
            var el = null;
            try { el = target ? document.querySelector(target) : null; } catch (e) {}
            if (el && toolOwn(el)) return;
            total += 1;
            if (findings.length >= TOOL_MAX) return;
            var brief = el ? toolBrief(el) : { tag: "", label: "", html: String(node.html || "").replace(/\s+/g, " ").slice(0, 220) };
            var index = -1;
            if (el) { index = els.length; els.push(el); }
            findings.push({
              rule: String(violation.id || ""),
              impact: String(node.impact || violation.impact || "minor"),
              help: String(violation.help || "").slice(0, 200),
              index: index, tag: brief.tag, label: brief.label, html: brief.html
            });
          });
        });
        toolEls["accessibility"] = els;
        done({ ready: true, path: location.pathname, total: total, findings: findings });
      });
    }).catch(function (error) {
      // Why, for the editor's log: a page it fails on is worth knowing about.
      done({ ready: true, failed: true, error: String((error && error.message) || error).slice(0, 300) });
    });
  }


  // ---- Layout Shift: recorded from the moment the page starts loading ----
  // The browser reports each time something on the page moves by itself,
  // with the elements that moved and where from and to. Chrome and Edge do;
  // Safari and Firefox do not, and the editor says so.
  var lsSupported = false;
  var lsEntries = [];
  // The preview being made wider or narrower (the editor's drag handle, the
  // browser window) moves everything, and the browser reports that as a
  // shift too. It is not one the site's visitors get, so shifts within half
  // a second of the window changing size are left out.
  var lsResizedAt = -10000;
  try { window.addEventListener("resize", function () { lsResizedAt = performance.now(); }, { passive: true }); } catch (e) {}
  try {
    if (window.PerformanceObserver && PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.indexOf("layout-shift") !== -1) {
      lsSupported = true;
      var lsRect = function (r) { return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : { x: 0, y: 0, width: 0, height: 0 }; };
      new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (entry) {
          if (lsEntries.length >= 300) return;
          if (Math.abs(entry.startTime - lsResizedAt) < 500) return;
          var sources = [];
          (entry.sources || []).forEach(function (source) {
            var node = source.node;
            // Text that moved is reported as the text itself.
            if (node && node.nodeType === 3) node = node.parentElement;
            if (!node || node.nodeType !== 1) return;
            sources.push({ node: node, from: lsRect(source.previousRect), to: lsRect(source.currentRect) });
          });
          lsEntries.push({ value: entry.value, time: entry.startTime, input: !!entry.hadRecentInput, sources: sources });
        });
      }).observe({ type: "layout-shift", buffered: true });
    }
  } catch (e) {}
  function toolLayoutShift(done) {
    var els = [];
    var entries = lsEntries.map(function (entry) {
      var sources = [];
      entry.sources.forEach(function (source) {
        if (!source.node.isConnected || toolOwn(source.node)) return;
        var index = els.indexOf(source.node);
        if (index === -1) { index = els.length; els.push(source.node); }
        sources.push({ index: index, from: source.from, to: source.to });
      });
      return { value: entry.value, time: entry.time, input: entry.input, sources: sources };
    });
    toolEls["layout-shift"] = els;
    done({
      supported: lsSupported,
      path: location.pathname,
      entries: entries,
      elements: els.map(function (el) {
        var brief = toolBrief(el);
        var image = el.tagName === "IMG" || el.tagName === "VIDEO" || el.tagName === "IFRAME";
        var sized = true;
        if (image) {
          var ratio = "";
          try { ratio = getComputedStyle(el).aspectRatio || ""; } catch (e) {}
          sized = !!(el.getAttribute("width") && el.getAttribute("height")) || (ratio !== "" && ratio !== "auto");
        }
        return { tag: brief.tag, label: brief.label, html: brief.html, image: image, sized: sized };
      })
    });
  }


  function toolRun(value) {
    var id = value && value.id;
    var tool = value && value.tool;
    var done = function (result) { post("HARNESS_TOOL_RESULT", { id: id, tool: tool, result: result }); };
    try {
      if (tool === "open-graph") toolOpenGraph(done);
      else if (tool === "accessibility") toolAccessibility(done);
      else if (tool === "layout-shift") toolLayoutShift(done);
      else done(null);
    } catch (e) { done(null); }
  }


  // A click that picks a link must not also follow it. Picking "Book a
  // visit" in the header scrolled the page to the booking section (found
  // 2026-11-27); a link to another page would have left the page that was
  // being edited. The picker turns itself off as it picks, so the click is
  // also held back for a moment after that. Only the link's own action is
  // stopped (preventDefault, which next/link respects too): the event still
  // reaches the picker.
  var pickerOn = false;
  var pickerOffAt = 0;
  var PICK_CLICK_GRACE_MS = 400;
  window.addEventListener("click", function (event) {
    if (!pickerOn && Date.now() - pickerOffAt > PICK_CLICK_GRACE_MS) return;
    var target = event.target;
    var link = target && target.closest ? target.closest("a[href]") : null;
    if (link) event.preventDefault();
  }, { capture: true });

  function wire() {
    api.registerPlugin({
      name: PLUGIN_NAME,
      hooks: {
        // Picking again starts over: the pill or card for the last pick goes.
        onActivate: function () { pickerOn = true; selClose(); post("REACTGRAB_STATE", true); },
        // The picker turning off ends SEO mode too (a click, Escape, the
        // Select button): the card only makes sense beside the highlight.
        onDeactivate: function () { pickerOn = false; pickerOffAt = Date.now(); setSeoMode(false); post("REACTGRAB_STATE", false); },
        // Not in every react-grab version; harmless when it never fires.
        onElementHover: function (element) { seoHookEl = element || null; seoHookAt = Date.now(); },
        transformCopyContent: function (content, elements) {
          var el = elements && elements[0];
          // Read before anything is drawn on it, and after what was being
          // tried on the last pick has been put back.
          colorPreviewClear();
          var pickedColors = colorDetails(el);
          resolveSourceLocation(el).then(function (sourceLocation) {
            post("PLAIN_TEXT_CONTENT", content, Object.assign({ sourceLocation: sourceLocation }, pickedColors));
          });
          if (el) {
            lastGrabbed = el;
            hlEdge = null;
            var tagName = el.tagName ? el.tagName.toLowerCase() : "element";
            var textPreview = (el.textContent || "").slice(0, 50).trim();
            post("REACTGRAB_GRABBED", { tagName: tagName, textPreview: textPreview });
            // After react-grab has put up its own "Copied" label.
            setTimeout(function () { selShowPill(el); }, 60);
          }
          setTimeout(clearClipboard, 200);
          return content;
        }
      }
    });
    // No report of the initial state here. The picker starts off, which is
    // also the parent's default, and the parent sends its own toggle when it
    // hears HARNESS_BRIDGE_READY. Reporting "off" on load used to race that
    // toggle: the parent switched its Select button back off, sent "off",
    // got "on" from the earlier command, and the two chased each other. A
    // Select clicked while the preview was loading ended up off. From here
    // on only real changes are reported (onActivate / onDeactivate).
    if (pendingActive !== null) {
      var wanted = pendingActive;
      pendingActive = null;
      applyActive(wanted);
    }
  }

  // The global bundle sets window.__REACT_GRAB__; poll briefly in case it
  // initialises after this script runs.
  var tries = 0;
  (function waitForApi() {
    api = window.__REACT_GRAB__ || null;
    if (api && api.registerPlugin) return wire();
    if (++tries < 100) setTimeout(waitForApi, 50);
  })();
})();
`;
