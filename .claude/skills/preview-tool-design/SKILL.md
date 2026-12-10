---
name: preview-tool-design
description: The look of everything the editor draws inside the site preview (outlines, labels, buttons, cards, bars injected by services/harness/sandbox-scripts/bridge-script.ts). Use before adding or changing any visual tool that is drawn in the preview iframe, such as a new selection mode, a page tool's outline, a card or pill on the page, or anything else in the bridge script that creates an element.
---

# Preview tool design

Read [design.md](design.md) before you draw anything in the preview. It holds the values, the helpers and the checklist. This file says when it applies and why it exists.

## When this applies

Anything that ends up as an element inside the user's site in the preview iframe. All of it is created by `services/harness/sandbox-scripts/bridge-script.ts`.

It does not apply to the editor's own interface (the chat, the toolbar, the panels in `components/`). That is React with Tailwind and shadcn, and takes its look from the app's theme.

## What these tools are

The picker itself is react-grab, a third-party library. Its interface is written in SolidJS and it draws its highlight on a canvas. We do not style it and cannot.

Everything else in the preview is ours, and it is **not SolidJS**: it is plain DOM built by hand in the bridge script, with inline styles. There are no components, no stylesheet and no theme to inherit, and the code is a `String.raw` template the type-checker never reads. That is why it is easy to get wrong: nothing stops a new tool from inventing its own colour, border and shadow, and for a while each one did (near-black for sections, mint green for the selected element, amber for the page tools).

So the rule is simple: **a tool in the preview looks like the picker.** The picker's values are copied into a handful of `look*` helpers in the bridge script. Use them. Do not write a colour, border, shadow or radius by hand.

## The three rules

1. **Use the helpers.** `lookBox`, `lookGlow`, `lookRadius`, `lookAccent`, `lookPanel`, `lookColor`, `lookFadeIn`. If none fits, add a helper beside them and document it in design.md, so the next tool gets it too.
2. **Mark it as ours.** Every element the bridge adds carries `data-react-grab-ignore-events` and a `data-harness-*` attribute, and that attribute is listed in `TOOL_OWN`, so the picker cannot select it and the page tools do not report on it.
3. **Look at it.** Open the editor on `new-test-repo` and see the tool on a light part and a dark part of a page, on something small and something large. Unit tests cannot tell you it is ugly.
