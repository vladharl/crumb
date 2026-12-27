---
name: Crumb
description: The feedback loop for product teams.
colors:
  ember: "#CF470D"
  ember-soft: "#E6EEDB"
  ember-deep: "#1D5540"
  brown: "#18231D"
  brown-2: "#37443D"
  cream: "#FAF9F4"
  cream-soft: "#FFFFFF"
  cream-2: "#F1F0E8"
  oat-deep: "#12241C"
  warm-gray: "#7F8882"
  green: "#3F9A68"
  green-soft: "#E5F5EC"
  green-deep: "#245C3D"
  amber: "#D9A520"
  amber-soft: "#FFF6D6"
  amber-deep: "#6E5410"
  rust: "#C93345"
  rust-soft: "#FBE5E6"
  rust-deep: "#9C1F31"
  tint-blue: "#E3EBD6"
  tint-peach: "#FCE9DD"
  tint-mint: "#E1F0E7"
  tint-lilac: "#F2EBDC"
  tint-butter: "#FBF1CF"
typography:
  display:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "40px"
    fontWeight: 600
    lineHeight: 1.08
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "normal"
  label:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "10px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0.14em"
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.7
    letterSpacing: "0.02em"
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "10px"
  pill: "999px"
spacing:
  gap-1: "4px"
  gap-2: "8px"
  gap-3: "12px"
  gap-4: "16px"
  gap-5: "24px"
  gap-6: "32px"
  gap-8: "48px"
  pad-card: "20px"
components:
  button-primary:
    backgroundColor: "{colors.brown}"
    textColor: "{colors.cream}"
    rounded: "{rounded.sm}"
    padding: "8px 14px"
  button-primary-hover:
    backgroundColor: "{colors.brown-2}"
    textColor: "{colors.cream}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.brown}"
    rounded: "{rounded.sm}"
    padding: "8px 8px"
  input:
    backgroundColor: "{colors.cream-soft}"
    textColor: "{colors.brown}"
    rounded: "{rounded.sm}"
    padding: "9px 12px"
  card:
    backgroundColor: "{colors.cream-soft}"
    rounded: "{rounded.md}"
    padding: "20px"
  pill-status:
    backgroundColor: "transparent"
    textColor: "{colors.brown}"
    rounded: "{rounded.pill}"
    padding: "2px 9px"
---

> **Logo colors, December 2026.** The palette below comes from the logo and replaced the cream, brown and ember one. Section 2 lists what each token means now.

> **Dark mode, December 2026.** The signed-in app has a dark theme: `:root[data-theme="dark"]` in `globals.css` redefines the same tokens (soft green charcoal ground `#111613`, cards `#191F1B`, ink `#EAEDE6`, tiles as low-chroma tints of the same hues, each `-deep` step becomes the light text step). Roles never change, so new CSS must use tokens (`--text`, `--surface`, `--hair`, `--brown-30`, `color-mix(... var(--text) N%, transparent)`) and never raw `rgba(24, 35, 29, …)` or `#fff` grounds. White labels on a red count use `--alert-fill`. The choice (Light by default, Dark, Match device) is per browser in the avatar menu (`components/theme.tsx`); public pages (portal, changelog, sign-in) stay light.

# Design System: Crumb

## 1. Overview

**Creative North Star: "The Paper Trail."**

Crumb is a workspace for closing feedback loops. Feedback is a crumb, and the work follows the trail from *heard* to *the customer heard back*. The ground is a warm white, the cards are white or a pastel tint, and the logo's green and tomato carry the brand.

Inbox rows, tables and threads are dense, at 13px with hairline dividers. Headers and empty states have room. Text stays short: no tag lines, and no description under a heading unless it helps the reader act.

It explicitly rejects the generic-SaaS default (cold blue/gray, gradient hero-metric cards, identical icon-card grids), enterprise heaviness (Jira/Salesforce chrome and joyless density), trendy "AI tool" dark mode (neon, glass, purple gradients), and anything childish (emoji-soup, bubbly toy shapes). Warmth comes from the palette and the type.

**Key characteristics**
- Warm white ground, white cards, pastel tiles.
- Green for actions and selection, tomato for the trail and open work.
- Hairline borders carry the structure. Shadows are for floating layers.
- Radii are 8 to 22px.
- Plus Jakarta Sans for headings, Inter for working text, JetBrains Mono for code and IDs.
- The TrailDots progress mark shows how far a request has come.

## 2. Colors

The colors come from the logo: a tomato bubble, a dark green crumb and a sage ground.

- Green `#1D5540` (`--accent-deep` on the site, `--accent` in the app, `--ember-deep` in both): buttons, links, selected rows and bars. White on it is 8:1.
- Tomato `#CF470D` (`--ember`): the trail, planned and in-progress work, and the second line of a headline. It is 4.4:1 on the ground, so use it for large text, dots and fills only.
- Sage `#E6EEDB` (`--ember-soft`): the wash behind a selected row.
- Ink `#18231D` (`--brown`) and `#37443D` (`--brown-2`): text. Borders are ink at 10 to 15% opacity.
- Ground `#FAF9F4` (`--cream`), cards `#FFFFFF`, recessed fills `#F1F0E8`.
- Tiles: sage `#E3EBD6`, peach `#FCE9DD`, mint `#E1F0E7`, sand `#F2EBDC`, butter `#FBF1CF`.
- Status: green `#3F9A68` (shipped), amber `#D9A520` (set aside), crimson `#C93345` (won't ship and errors, text in `#9C1F31`). Crimson stays clearly apart from tomato.
- Dark green `#17352A`: the closing band and the letters of the logo.

The token names are older than the palette. `ember`, `brown` and `cream` name the role, not the hue.

## 3. Typography

**Display Font:** Plus Jakarta Sans (with a system-ui fallback), self-hosted.
**Body Font:** Inter (with system-ui fallback).
**Label / Mono Font:** JetBrains Mono (with ui-monospace fallback).

**Character:** Plus Jakarta Sans is a friendly geometric-humanist sans that gives headings, the wordmark, and big KPI numbers a confident, slightly editorial set without going corporate. Inter does all the working text — dense, legible, neutral on purpose. The two are paired on a role axis (display vs. text), never mixed within the same line. Mono appears only for code, keyboard hints, and where digits should align.

### Hierarchy
- **Display** (Plus Jakarta Sans 600, 40px / `--fs-4xl`, line-height 1.08, -0.015em): Page H1 (`PageHead`) and large KPI numbers. The biggest voice on any screen — fixed, not fluid; drops to 28px under 640px.
- **Headline** (Plus Jakarta Sans 600, 24–30px / `--fs-2xl`–`3xl`, line-height ~1.2): Secondary page and section headings.
- **Title** (Plus Jakarta Sans 600, 16px / `--fs-lg`, line-height 1.3, -0.01em): Sub-section titles and design-system tile titles.
- **Body** (Inter 400, 13px / `--fs-body`, line-height 1.5): The default. All working copy, list rows, form values. Copy fills its card or column: no `ch` or pixel width caps on ledes and notes, so short text never breaks with empty room beside it. Headings use `text-wrap: pretty`, not `balance` (balance makes even, short lines that read as an early break). Exceptions: the centered empty-state line (`.inbox-empty-sub`, 42ch) and long-form changelog bodies (64ch).
- **Overline / Card title** (Plus Jakarta Sans 600, 12px / `--fs-sm`, uppercase, +0.10em): Card headers — small, tracked, set in the display face for a quiet editorial stamp.
- **Label** (Inter 500, 10px / `--fs-2xs`, uppercase, +0.14em): Eyebrows, field labels, nav section headers, KPI captions, breadcrumbs. The most-used "small" treatment in the app.

### Named Rules
**The Display-For-Moments Rule.** Plus Jakarta Sans is for headings, the wordmark, and numbers that deserve weight. Inter carries every label, input, table cell, and paragraph of working text. A display font inside a data row or a control label is always wrong.

**The full-ink rule.** Body text is full `--text` at ≥4.5:1. Muted ink (`--mute`, ink at 74%, still ≥4.5:1) is for secondary copy and placeholders; warm-gray (`--mute-2`) is decorative only, never a placeholder or anything someone must read to act. Never demote load-bearing body copy to a muted tone for "elegance."

## 4. Elevation

Crumb is **flat.** Depth is built three ways, in order of preference: hairline borders (ink at 10 to 15%), tonal layering (ground, card, recessed fill), and — only for things that genuinely float above the page — a soft warm-tinted shadow. The whole app sits on a fixed paper texture: a radial vignette (`::before`) and two layers of fine repeating-linear-gradient "fibers" (`::after`), both in low-opacity brown, locked behind the content and below the nav. That grain is the elevation baseline; surfaces lift off it, they don't cast drama onto it.

### Shadow Vocabulary
- **Near** (`box-shadow: 0 1px 0 rgba(24,35,29,0.04)`): A 1px warm seam — barely-there separation for sticky/resting edges.
- **Soft** (`box-shadow: 0 2px 8px -3px rgba(24,35,29,0.08), 0 1px 2px rgba(24,35,29,0.04)`): The only "real" shadow. Used exclusively on floating layers — dropdown menus, the avatar/notification popovers, the ⌘K command palette, the @-mention menu, mention/dialog surfaces.

### Named Rules
**The Flat-On-Paper Rule.** Surfaces are flat at rest; structure comes from hairlines and tonal steps. A shadow is permitted only when an element leaves the page plane (a menu, popover, or modal over a scrim). Cards, rows, inputs, and pills never carry a shadow.

## 5. Components

Lead with the feel, then the spec. Every interactive component carries default / hover / focus states; the accent and warmth show up in states, not at rest.

### Buttons
- **Shape:** Soft 4px corners (`--r-sm`); compact by default (8px 14px), with `.sm` (5px 10px) and `.lg` (11px 20px) sizes and a 30px square `.icon-only`.
- **Outline (default `.btn`):** Transparent fill, 1px ink border, ink text. On hover it inverts to an ink fill with white text. The everyday button.
- **Primary (`.btn.primary`):** Green fill, white text.
- **No ember button:** tomato is for the trail and open work. The forward action (submit, send, the loop-closing move) is the green primary (`--accent-deep`).
- **Ghost (`.btn.ghost`):** No border, muted text, hover wash (`--hover`) — for low-emphasis and icon actions.
- **Danger (`.btn.danger`):** Crimson-deep fill, white text — destructive only.

### Pills & Badges
- **Style:** Transparent by default. Tone is carried by a 6px `dot`, the border color, and the text color — the fill stays clear. Variants: `ink` (solid ink, the one filled pill), `accent`, `green`, `amber`, `rust`, `ghost`, `muted`. Fully rounded (999px), 11px text.
- **Status Pill:** Combines a `status-dot` with a label across eight states — Open, In review, Planned, In progress, Shipped, Won't ship, Set aside, Duplicate — colored by the status family (ember for planned/progress, green for shipped, rust for declined, amber for deferred, ghost for triage). In a list, a status that most rows share (Open) is plain muted text (`<StatusPill plain>`), so the pill marks the rows that differ. A request's type is an icon and muted text, never a pill.
- **Type Chip:** Ghost pill + 11px icon for Bug / Idea / Question.

### Cards / Containers
- **Corner Style:** 6px (`--r-md`).
- **Background:** White on the warm white ground, with no shadow.
- **Border:** A single hairline (`1px solid var(--hair)`); `--border-strong` (15%) where a touch more definition is needed.
- **Structure:** `card-head` (14px/20px padding, hairline base, uppercase 12px title) → `card-body` / `card-pad` (20px) → optional `card-foot`.
- **The lazy-card warning:** cards are used as containers, not as a grid reflex. Lists, tables, and KPI rows are bare on the page far more often than they're boxed.

### Inputs / Fields
- **Style:** Cream-soft fill, hairline border, 4px corners, 9px/12px padding, 13px Inter.
- **Focus:** One ring for every control, from the global `:focus-visible` rule: a 2px `--focus-ring` outline (the logo's green) inside a 3px ember-soft glow. No component turns it off. A box that wraps a bare input (the inbox and help search) wears it for the input, and segmented controls draw it inside.
- **Field:** Stacked `field-label` (uppercase 10px) + control + optional `field-help`. Errors derive from rust (`--err-text` / `--err-bg` / `--err-border`).
- **Controls share the focus vocabulary:** the `switch` (30×16 pill, ember-deep when on, so the track and its white knob clear 3:1; its focus ring sits 2px out so it doesn't merge with that track), the `seg` segmented control (green-filled selected tab), and the searchable `Dropdown` (cream-soft trigger, soft-shadow menu, ember tick on the selected option).

### Navigation
- **App shell:** Above 1024px, a 248px sticky sidebar card: `BrandMark` and workspace, the ⌘K search button, then Needs you (one count), the section tabs (each with its own Needs count), and Settings, which expands into its grouped sections (`SETTINGS_GROUPS`) while on /settings. The user menu opens upward from the sidebar foot. At 1024px and below, a slim top bar (brand, ⌘K, help, avatar) and a fixed bottom tab bar: Needs you, Inbox, Accounts, Insights, More (sheet with the rest, Settings, help, tour, sign out). Settings sections there sit in one searchable dropdown.
- **Needs you:** Replaces the notification bell. Only items someone must act on (customer replied, @mention, ticket done so confirm shipped, portal idea held, integration disconnected, unmatched Stripe customers), one card per request: its most pressing action and Later (one week, per browser, the whole card), with any other decision on that request as a slim row under it. `NeedsYouProvider` refreshes on navigation, every 60s and on focus. `NeedsCount section` puts a count beside a nav item, and `NeedsStrip section` opens a page with a peach strip of its items. The old activity feed is behind the Show dropdown on /needs-you.
- **Folded sidebar:** Icons only, no words under them. Pointing at an icon (or tabbing to it) opens a panel beside it with the room's pages, or just its name when it has none (`SideFly`). Reports lists the questions first and opens the rest in place. Touch has no hover, so a tap opens the room.
- **Icons:** One family, `Ic` in `packages/ui/src/icons.tsx`: thin lines, square ends, sharp corners, no fills except dots. The seven menu icons use a 24 grid with a 1.65 line, the rest a 16 grid with a 1.3 line. On the open page one stroke turns tomato (`--ic-accent`).
- **Side nav:** 232px. Uppercase 10px section labels; nav items at 14px. The **active item** is marked by a sage fill and a green icon — the only place the rail color appears.
- **Mobile (≤767px):** tabs collapse into a hamburger-triggered off-canvas sheet (280px) over a dark scrim.

### Signature: The Trail (loop made visible)
- **TrailDots:** Four dots along an item's trail — *heard → answered → decided → closed* — derived from the item's status and whether a vendor replied. Lit stages are filled ember circles that grow stage by stage; unlit stages are hairline rings. The `aria-label` reads the lit stages and whether the loop is **open** or **closed**. This is the product's thesis rendered as a 36×10 SVG.
- **BrandMark and BrandName:** The logo is a speech bubble and its crumb, in tomato `#CF470D` and dark green `#17352A` (on dark: `#F5753D` and `#DDE8D0`). `BrandName` is the word in the logo's own letters. The logo uses `--mark-body` and `--mark-crumb`; the UI uses the same pair through `--ember` (tomato) and `--accent-deep` (green `#1D5540`). Tomato is never a button. Errors and overdue counts are crimson (`--rust`), so they can't be read as tomato. Up to 32px the mark uses a drawing with a bigger crumb. Source files: `docs/assets/brand`. The widget wears the logo colors until a workspace picks its own dot color.
- **Trail Loader:** Four pulsing ember dots (staggered 0.15s) — the brand's loading state, from the trail.
- **Skeletons:** A warm shimmer (`crumb-shimmer`, cream-2 → cream-soft → cream-2) for tile-level loading — never a centered spinner. Both the loader and shimmer fully stop under `prefers-reduced-motion`. A page has one skeleton, in its own shape: add new pages to `components/skeletons/RouteSkeleton.tsx`, which every `loading.tsx` draws.
- **Rows that open a page:** The whole row is the target. Use `.row-open` on the row and `.row-go` on its link, or `LinkedRows` for a table. Other buttons in the row keep their own click.
- **Actions for ticked rows:** One bar held at the bottom of the screen (`.inbox-bulkbar`), so ticking a row moves nothing.
- **More actions:** `ActionMenu`, the "…" on a page or the arrow beside Send. One main button, the rest in the menu.
- **Names once:** A settings card has no title when it would repeat the page's name. A count of 0 is left out.
- **Search (⌘K):** Stays closed while a dialog is open, so it can't cover one.

## 6. Do's and Don'ts

### Do:
- **Do** use green for actions, selection and focus, and tomato for the trail and in-progress work.
- **Do** build structure from hairline borders (ink at 10 to 15%) and tonal steps (ground, card, recessed fill) before reaching for anything heavier.
- **Do** keep surfaces flat on the paper; use the `soft` shadow only on things that float (menus, popovers, ⌘K, modals) — The Flat-On-Paper Rule.
- **Do** keep status pills transparent and tone them with dot + border + text, so the fill stays clear.
- **Do** set body in full ink at ≥4.5:1; reserve muted ink (`--mute`) for secondary and placeholder text, and warm-gray for decoration.
- **Do** set text in a hue with its -deep step; the base hues are fills, dots and bars only (The Deep-Text Rule).
- **Do** pair status color with a label and give the trail an `aria-label` — color is never the only signal.
- **Do** give every animation a `prefers-reduced-motion` fallback (the shimmer and trail already degrade to static).
- **Do** use the shared transitions instead of one-offs: the tab pill glide on `.seg` and the top nav (`components/SegGlide`), `<Reveal>` around what a Suspense boundary streams in, and `aria-busy` on a `.btn` whose work runs long (it shows an indeterminate band, never a fake percent).
- **Do** keep every page current without a reload (`components/fresh.tsx`). After a delete, leave with `useLeave` / `useLeaveGone`: back to the page the person came from, the deleted row already hidden. A row that holds more than its link carries `data-gone={href}`. Follow work that finishes elsewhere with `useAutoRefresh`. Never tell people to refresh.
- **Do** use the shared touch pieces instead of one-offs: `lib/useCardDrag` for cards that move between lanes (mouse, a press and hold on touch, Space and arrows on the keyboard) or tiles that change order (Who gets what: `Ic.grip` at the left in a `data-grip` handle, which touch drags at once), `lib/flip` to glide items that reorder, `lib/useRowSwipe` for row swipes and long press on the phone, `lib/useSheetDrag` for a bottom sheet, `components/Roll` for a count that changes after an action, and `lib/useDone` for the check after long work. Use `<Switch>` (a native switch: iPhone gives its own haptic on a tap). Wrap a button in `<Haptic>` only for a commit tap (a status pick, Send, Undo), never for every tap. Put `:hover` styles inside `@media (hover: hover)` so a tapped item doesn't stay lit on a phone.
- **Do** build a page's filter from `components/views` (view menu, Filter, Display, Save and Share), as the roadmap and the inbox do. The page brings its fields and its URL form (`lib/views/roadmap`, `inbox/view-query`); the rules, the sentence and the saved views are shared. Mark a field that shows or ranks by ARR with `arr: true`, so it is off for a role that can't see ARR.
- **Do** write dates with `lib/timefmt`: "7 Oct" this year, "7 Oct 2025" otherwise, "May 2024" for a month. Never "May 24" or "6/12/24".
- **Do** keep one vocabulary: "request" and "feedback", "Set aside" for a parked initiative or a deferred request, "Unassigned", "ARR at stake", and "ARR not set" when an account has no ARR (`formatArr`'s zero state).
- **Do** turn error codes into sentences (`lib/action-error.ts`).

### Don't:
- **Don't** ship the generic-SaaS look: cold blue/gray neutrals, gradient hero-metric cards, or identical icon + heading + text card grids.
- **Don't** drift toward enterprise heaviness — Jira/Salesforce chrome, joyless density, a toolbar for every action.
- **Don't** go glassy or neon: no glassmorphism and no purple gradients. The dark theme stays quiet and uses the same tokens.
- **Don't** get childish: no emoji-soup, no bubbly over-rounded toy shapes. Playfulness stays in microdoses (the trail motif, a line of copy).
- **Don't** add an accent beyond the logo's green and tomato.
- **Don't** reach for a stock red on errors; derive them from rust (`--rust-deep`) so the palette stays warm.
- **Don't** put the Plus Jakarta Sans display face into data rows, control labels, or table cells (The Display-For-Moments Rule).
- **Don't** use a `border-left`/`border-right` color stripe on cards or rows; a selected row or card is marked by its fill only.
- **Don't** put an em-dash in anything people read: the UI, emails, Slack and Teams text, help, toasts or AI output. Rephrase with a period, comma, colon or parentheses, and never swap in an en-dash or a hyphen. Code comments and the lone "—" that marks an empty table value are fine.
- **Don't** show raw error codes or env var names to people who can't act on them. Env var names appear only to self-host admins, who can set them.
