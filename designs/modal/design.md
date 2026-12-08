# Dashboard design brief: after Modal's dashboard

The look of Harness-UI's signed-in screens (`/dashboard` and everything under it), taken from
Modal's dashboard as it was on 26 November 2026. Measured from three of its screens: the app
list, an app's detail page, and account settings.

Scope: the dashboard only. The public pages (landing, sign-in) are not part of this.

What is taken: the colours, type, density, shapes and layout patterns below. What is not: Modal's
logo, wordmark, illustrations and wording. Harness-UI keeps its own name and mark. The colours
are Modal's for now, by the owner's decision, and are expected to change later; they live in one
place (the theme variables) so that change is one edit.

## What was applied (26 November 2026)

**Only the look: sections 1, 1b, 2 and 3** (colours, type, shape and density), plus the table
rules in section 4. The owner asked for Modal's colours and spacing, not its layout.

**Not applied, by the owner's decision: the layout patterns in section 4 and the screen-by-screen
plan in section 5** (a top bar across the full width, a site's own side navigation, lists as
stacked rows, pages that are not width-capped). They were built and then undone. Harness-UI keeps
its own structure, navigation and wording. Those sections stay here as a record of how Modal lays
its dashboard out; they are not a plan.

## Status

- **Dark theme: measured** on all three screens.
- **Light theme: measured on the app list only.** The account's appearance is set to Dark and
  was left that way; the light values were read by switching the page's theme attribute in one
  browser tab. The destructive button was not on that screen, so its light colours are not
  measured (marked below).

## 1. Colours (dark)

| Role | Value | Where Modal uses it | Harness-UI variable |
|---|---|---|---|
| Page | `#181818` | behind everything | `--background` |
| Bar | `#1c1c1c` | top bar, side navigation, table header row | `--sidebar-background`, `--muted` |
| Surface | `#232323` | cards, panels, rows that are objects | `--card`, `--popover` |
| Line | `#2f2f2f` | borders, dividers, input outlines, neutral chips | `--border`, `--input`, `--secondary` |
| Strong line | `#464646` | the outline of an outline button | (button outline only) |
| Text | `#d1d1d1` | body and labels | `--foreground`, `--card-foreground`, `--primary` |
| Quiet text | `#bababa` | descriptions, table headers, group labels | `--muted-foreground` |
| Bright text | `#ffffff` | the selected item only | `--accent-foreground`, `--sidebar-accent-foreground` |
| Accent | `#7fee64` | icons of the selected item, status, focus | `--ring`, `--sidebar-primary`, `--signal` |
| Accent wash | `#222d20` | background of the selected navigation item or tab | `--accent`, `--sidebar-accent` |
| Accent chip | `#37582f` | a count beside a selected tab | (badge) |
| Danger text | `#f87171` | a destructive button's label | `--destructive` |
| Danger wash | `#3a2525`, line `#723c3c` | a destructive button's fill and outline | (destructive button) |
| Note chip | `#3b2a37` with `#d176bd` text | a plan or tier label | (badge) |

## 1b. Colours (light)

| Role | Value | Harness-UI variable |
|---|---|---|
| Page | `#f9fbf9` | `--background` |
| Bar | `#f4f6f4` | `--sidebar-background`, `--muted` |
| Surface | `#fcfdfc`, with a `#e8e8e8` border | `--card`, `--popover` |
| Line | `#dadada` | `--border`, `--input` |
| Soft line | `#e8e8e8` | card borders, `--secondary` |
| Strong line | `#d1d1d1` | (button outline only) |
| Text | `#2f2f2f` | `--foreground`, `--card-foreground`, `--primary` |
| Quiet text | `#5d5d5d` | `--muted-foreground` |
| Faint text | `#a3a3a3` | placeholders, disabled |
| Selected text | `#232323` | `--accent-foreground`, `--sidebar-accent-foreground` |
| Accent | `#09af58` | `--ring`, `--sidebar-primary`, `--signal` |
| Accent wash | `#e9ede8` | `--accent`, `--sidebar-accent` |
| Accent chip | `#c7d2c6` | (badge) |
| Note chip | `#fae2f5` with `#8b537f` text | (badge) |
| Danger | not measured | keep Harness-UI's current red until it is |

How light differs from dark, beyond inverting:

- **The greys carry a trace of green** (`#f9fbf9`, not `#fafafa`). Keep it: a neutral grey reads
  colder and loses the link to the accent.
- **The layering order flips.** In dark, cards are lighter than the page; in light, cards are
  very slightly lighter than the page too, but so close that the `#e8e8e8` border does the work.
  Cards in light have a visible border; in dark they do not.
- **The accent is a darker, flatter green** (`#09af58`), so it holds up on a pale ground. The
  bright `#7fee64` is for dark only.
- **Text is never pure black**, as it is never pure white in dark.

Rules that matter more than the values:

- **Three greys do all the layering**, each a few points lighter than the last: page, bar,
  surface. There are no shadows anywhere. Depth is fill, then a hairline.
- **Text is never pure white**, except the one selected item on screen.
- **The accent is rare.** It marks what is selected, what is live and what has focus. It is not
  a button fill: Modal has no solid coloured buttons on these screens. Primary actions are
  outline buttons; the destructive one is a tinted wash, not solid red.
- A card's border is the same colour as its fill, so it reads as a block; a hairline in the
  line colour appears only between things inside a block (table rows, form rows).

## 2. Type

- **Family:** Inter (variable) for everything; a monospace (Fira Mono on Modal) for code, IDs and
  log lines. Harness-UI uses Geist and Geist Mono today, which are close in shape. Switch to
  Inter to match, keep Geist Mono.
- **Sizes**, as size / line height / weight:

| Use | Value |
|---|---|
| Page title | 24 / 32 / 500 |
| Section title | 18–20 / 28 / 500 |
| Card or object name | 16 / 24 / 400–500 |
| Controls, navigation, table cells | 14 / 20 / 400, 500 when it is a label or selected |
| Group labels, chips, timestamps | 12 / 16 / 400–500 |

- Medium (500) is the heaviest weight used. No bold, no uppercase, no letter-spacing tricks.
- A page opens with its title, then one line of quiet text saying what the page is for.

## 3. Shape and size

- **Radius:** 6px on everything that is a box (cards, buttons, inputs, navigation items); 4px on
  small things inside them; fully round only for chips and avatars. Set `--radius` to `0.375rem`,
  and set `--radius-md` through `--radius-2xl` to the same: the theme derives `md` as radius minus
  2px, which made buttons and inputs 4px, and this makes every box 6px whatever class it was
  written with. `--radius-sm` is `0.25rem`.
- **Controls are short:** buttons 34px high with 6px × 8px padding; inputs 32px; navigation items
  36px with 8px padding and an 8px gap between icon and label.
- **Icons:** 16px line icons, 2px stroke (Lucide, which Harness-UI already uses).
- **Chips:** 20px high, 2px × 8px padding, 12px text, fully round.

## 4. Layout

- **Top bar**, 53px, in the bar colour, full width, no border. Left: mark, then the workspace and
  environment as plain dropdowns. Right: search, a few text buttons, account avatar.
- **Side navigation**, 256px, directly under the top bar, in the bar colour. Items sit 12px in
  from each edge. One level of items with an icon each; the selected one gets the accent wash,
  bright text and an accent-coloured icon.
- **Inside an object** (an app on Modal; a site on Harness-UI) the side navigation swaps to that
  object's own sections, with a narrow icon rail at the far left to get back to the top level,
  and a breadcrumb above the page title.
- **Content** starts 32px from the side navigation and 32px from the right edge, and is not
  width-capped: tables and lists use the room.
- **Lists of objects are stacked full-width cards**, not a grid: name at the top left, a line of
  detail under it, who and when at the right. A filter row sits above: pill tabs with counts on
  the left, a search input, sort at the right.
- **Detail pages** open with a row of small stat cards (a quiet label over a large number), then
  underlined tabs, then panels in a two-column grid.
- **Settings pages** are a stack of bordered panels; inside a panel, each setting is a row with
  its name and a line of quiet text on the left and its control at the right, rows separated by
  a hairline. Grouped settings navigation has small quiet group labels.
- **Tables:** header row in the bar colour, 36px, quiet 14px medium text; cells 8px × 16px; a
  hairline under each row; no zebra, no outer shadow.
- **Empty and end states** are one line of quiet text, centred, in italics on Modal ("Nothing
  more to load"). No illustration.

## 5. How this maps onto Harness-UI

1. **Tokens** (`app/globals.css`): the tables in sections 1 and 1b, in two blocks that apply
   only while a dashboard screen is on the page (`:root:has([data-dashboard])`), so the public
   pages keep their own. `--primary` is the text colour, not the green: a default button is a
   quiet solid, and the green stays for what is selected, live or focused.
   This restyles every shadcn component at once.
2. **Font** (`app/layout.tsx`): Inter in place of Geist for `--font-sans`.
3. **Shell** (`app/dashboard/layout.tsx`, `components/sidebar/*`): top bar across the full
   width, side navigation under it, the selected-item treatment, the breadcrumb.
4. **Screens**, one at a time: the site list (`/dashboard`) as stacked cards with a filter row;
   a site's page (`/dashboard/pages`) with the site's own side navigation (Pages, SEO, Photos,
   Blog); the SEO table and Photos to the table and panel rules; admin as settings panels.
5. **The editor** (`/dashboard/chat`) last: its bar and dialogs follow the tokens, its layout
   stays.

Component rules: shadcn components, restyled through their variants and the tokens. No new
component library and no wrapper components. Buttons default to the outline look; a solid
button is the exception and needs a reason.

## 6. Checklist for a screen built to this brief

- Only the three greys, the line colour and the text colours appear, plus the accent on what is
  selected, live or focused.
- No shadows. No solid coloured buttons. Nothing bolder than medium.
- Every box has a 6px radius; controls are 32 to 36px high.
- The page has a title, a line saying what it is for, and its content starts 32px in.
- It works at 390px wide: the side navigation becomes a sheet, cards stack, tables scroll
  sideways inside their panel.
- Nothing of Modal's brand is on it: no logo, wordmark, illustration or copied wording.
- No behaviour changed: every control does what it did before.
