# Design of the tools drawn in the preview

The source of these values is react-grab 0.2.0, read out of its built file. They are copied into the bridge script ("The picker's look" in `services/harness/sandbox-scripts/bridge-script.ts`), not imported. react-grab is installed without a pinned version, so if its look changes, change the helpers and this file together.

## The values

| What | Value | Helper |
|---|---|---|
| The one colour | `rgb(210, 57, 192)`; `color(display-p3 0.84 0.19 0.78)` on screens that have it | `lookColor(alpha)` |
| Outline border | 1px solid, the colour at 0.5 | `lookBox(style)` |
| Outline fill | the colour at 0.08 | `lookBox(style)` |
| Glow inside an outline | `inset 0 0 Npx`, the colour at 0.15. N is 50, kept to a third of the box's shorter side (never under 6) | `lookGlow(rect)` |
| Corners of an outline | the element's own `border-radius` | `lookRadius(style, el)` |
| Appearing | opacity, 125ms ease-out | `lookBox` sets the transition; `lookFadeIn(el)` runs it |
| Filled line or button | the colour at 1, white text, shadow `0 2px 10px` the colour at 0.35 | `lookAccent(style)` |
| Glow round a thin line | `0 0 10px` the colour at 0.45 | written where the line is made |
| Label or quiet button | light mode: `#fff`, text `#18181b`, border `rgba(0,0,0,0.08)`. Dark mode: `#161616`, text `#fafafa`, border `rgba(255,255,255,0.1)`. Shadow `0 2px 12px rgba(0,0,0,0.12)` | `lookPanel(style)` |
| Panel colours as data | the above, plus muted text (`#71717a` / `#a1a1aa`), a field's fill (`rgba(0,0,0,0.04)` / `rgba(255,255,255,0.06)`), hover (`rgba(0,0,0,0.05)` / `rgba(255,255,255,0.1)`) and a warning (`#dc2626` / `#f87171`) | `lookPalette()` |
| The same for a stylesheet | `--look-bg`, `--look-text`, `--look-muted`, `--look-border`, `--look-surface`, `--look-hover`, `--look-warn`, `--look-shadow`, `--look-accent`, `--look-accent-glow` | `lookCss()` |
| Card corners | 10px (fields and buttons inside it: 6px; a pill: fully round) | |
| Text | `ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif`, 12px. Labels 500, buttons 600 | `SEC_FONT` for buttons |
| Label and button corners | 6px. A round "+" is 26px across with a 13px radius | |
| Button height | 26px, padding `0 10px` (`0 12px` when it carries words on hover) | |
| Label inset | 6px from the outline's top and left, never flush with its edge | |

## Which helper for what

- **An outline round something on the page** (a selection, a "show me", a hover): `lookBox`, then `lookRadius` with the element, then set `boxShadow = lookGlow(rect)` every time you position it, because the glow depends on the size.
- **A line or bar** (a place between two things, a progress bar): fill with `lookColor(1)`, 2 to 4px thick, 1 to 2px radius, and the thin-line glow.
- **A button the user has to find on any page** (the "+" between sections): `lookAccent`.
- **A label, or a button that sits on an outline** ("Section 3 of 12", "Edit section"): `lookPanel`.
- **Something that appears**: `lookFadeIn` after adding it to the page.
- **A card with rows of text, or anything with fields and buttons** (the SEO card, its pill, the alt text and text editors): its styles are a stylesheet inside a shadow root, so the inline helpers cannot reach it. Put `lookCss()` first in the stylesheet and write every colour, border and shadow as `var(--look-...)`. `SEO_CARD_CSS` and the stylesheet in `selEnsureHost` are the pattern: the card is the panel, labels are muted, a field is `--look-surface` with a `--look-border` edge that turns `--look-accent` on focus, the one main button (Save) is filled with `--look-accent` and its glow, a secondary button is an outline, a warning is `--look-warn`, and focus rings are 2px of `--look-accent`. A new card reuses those class rules; it does not get a stylesheet of its own values.

## Do not

- Write a hex colour, an `rgb()`, a border width or a shadow for a new tool. If you need one the helpers do not give, add a helper.
- Use a second accent colour to tell tools apart. One colour; tell them apart with the label.
- Draw a border thicker than 1px, or at full opacity. The look is tinted and soft, not outlined.
- Give an outline square corners on a rounded element, or a fixed radius.
- Put a 50px glow on a small element. Use `lookGlow(rect)`.
- Put a geometry transition (top, left, width, height) on anything that follows the page as it scrolls. It lags behind. Fade opacity only. The page tools' "Replay" is the one place geometry is animated, on purpose.
- Add a stylesheet or a class to the site's page. Styles are inline, or inside a shadow root for a card.
- Write a colour in a card's stylesheet. `var(--look-...)` only; the card must be light in light mode and dark in dark mode, as the picker's own panels are.

## What every injected element needs

```js
var box = document.createElement("div");
box.setAttribute("data-harness-tool", "true");            // whose it is; listed in TOOL_OWN
box.setAttribute("data-react-grab-ignore-events", "true"); // the picker must not select it
var s = box.style;
s.position = "fixed";
s.pointerEvents = "none";   // "auto" only on a button inside it
s.zIndex = "2147483641";
lookBox(s);
(document.body || document.documentElement).appendChild(box);
lookFadeIn(box);
```

Stacking levels in use:

| Level | What |
|---|---|
| 2147483640 | the selected element's box |
| 2147483641 | outlines, flashes and bars |
| 2147483642 | buttons that take the mouse above an outline (the "+" layer) |
| 2147483647 | cards and pills the user reads or types in |

react-grab's own layers sit at 2147483645 to 2147483647 (read from 0.2.0; not checked layer by layer). An outline of ours belongs under them; a card the user types in belongs at the top.

## The code it lives in

- The bridge is a `String.raw` template: no backticks and no `${` anywhere in it, ES5 style (`var`, `function`), and `node --check` after every edit (`tests/unit/sandbox-scripts.test.ts` does this for the whole file).
- Position with `getBoundingClientRect()` and `position: fixed`. Keep a box inside the window (`Math.max(rect.top, 0)`) so its label stays visible when the element's top has scrolled away.
- Follow the element with a scroll and resize listener, or a short interval for something that lives a few seconds. Remove the listener and the element when the tool ends.
- Wording that appears on the page is user-facing. Propose it and wait for a yes, as for any other label in the editor.

## Checklist before calling it done

1. No colour, border, shadow or radius written by hand; only helpers.
2. Both attributes set, and the `data-harness-*` one is in `TOOL_OWN`.
3. Looked at in the editor on `new-test-repo`: on a dark section and a light one, on a small element (the header button) and a whole section, in the browser's light and dark mode.
4. It sits beside the picker's own highlight without looking like a different product.
5. Scrolling the page with it showing does not leave it trailing behind.
6. `node --check` passes on the bridge, and any new message name is in the list in `tests/unit/sandbox-scripts.test.ts`.
7. Close the editor tab when done: an open one keeps a billed sandbox running.
