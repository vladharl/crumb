---
name: Crumb
description: The feedback loop for product teams — warm, attentive, quietly confident. Follow the trail.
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

> **Bento pastel, December 2026.** The tokens above replace the cream, toasted brown and ember palette. The token names stay, so `ember` is the logo's tomato (the trail, open work, highlights), `ember-deep` and `--accent` are the logo's green (buttons, links, selected rows, bars), `cream` the near-white ground and `brown` the ink. The display face is Plus Jakarta Sans, radii are 8 to 22px, and feature surfaces use the five pastel tints as tiles. The prose below still describes the earlier warm look in places and will be updated screen by screen as each one is restyled. Reference mockups: https://claude.ai/artifact/Q28dy7UXTn1XE2wGDLczVF

> **Dark mode, December 2026.** The signed-in app has a dark theme: `:root[data-theme="dark"]` in `globals.css` redefines the same tokens (soft green charcoal ground `#111613`, cards `#191F1B`, ink `#EAEDE6`, tiles as low-chroma tints of the same hues, each `-deep` step becomes the light text step). Roles never change, so new CSS must use tokens (`--text`, `--surface`, `--hair`, `--brown-30`, `color-mix(... var(--text) N%, transparent)`) and never raw `rgba(24, 35, 29, …)` or `#fff` grounds. White labels on a red count use `--alert-fill`. The choice (Light by default, Dark, Match device) is per browser in the avatar menu (`components/theme.tsx`); public pages (portal, changelog, sign-in) stay light.

# Design System: Crumb

## 1. Overview

**Creative North Star: "The Paper Trail."**

Crumb is a warm-paper workspace for closing feedback loops, and its whole identity comes from a single metaphor made literal: feedback is a crumb, and the work is following the trail from *heard* to *the customer heard back*. The surface is cream paper with a faint vignette and printed-fiber grain; the ink is a toasted brown; and a single ember orange is the trail itself — used only on the active path. Nothing here is cold, glassy, or chrome-heavy. It reads like a well-set field notebook that happens to be a fast B2B tool.

The system is **dense where the work needs it and calm everywhere else.** Inbox rows, status tables, and threads pack information at a 13px body size with hairline dividers; headers, empty states, and brand moments breathe. Personality arrives in microdoses — the trail-of-dots mark, the animated crumb loader, a wink of copy — and then gets out of the way so triage can happen. Familiarity is a feature: standard top-bar + side-nav, command palette, predictable form controls. The tool disappears into the task.

It explicitly rejects the generic-SaaS default (cold blue/gray, gradient hero-metric cards, identical icon-card grids), enterprise heaviness (Jira/Salesforce chrome and joyless density), trendy "AI tool" dark mode (neon, glass, purple gradients), and anything childish (emoji-soup, bubbly toy shapes). Warmth is carried by palette, paper texture, and type — never by gimmick.

**Key Characteristics:**
- Cream paper surface with a locked vignette + fiber texture; flat by default.
- Toasted-brown ink, ember as the one accent — the trail, used sparingly.
- Hairline borders (brown at 10–15% opacity) carry nearly all the structure.
- Soft, not pillowy radii (4–10px); two warm-tinted shadows reserved for floating layers only.
- General Sans for display/headings, Inter for all working text, JetBrains Mono for code and tabular hints.
- The loop made visible: the **TrailDots** progress mark is the signature component.

## 2. Colors

A deliberately two-tone palette — cream and toasted brown — with ember as the single trail color and a small, warm semantic set for status. Everything tilts warm; nothing is allowed to go cold.

### Primary
- **Ember** (`#E27D3A`): The trail. The one true accent. Reserved for the active path: primary/positive actions, the current selection, in-progress status, focus rings, the brand mark and loaders. Its scarcity is the point. A fill, dot and bar color only: on cream it's 2.7:1, too light for text.
- **Ember Soft** (`#FCE9D6`): Tinted wash behind a selected nav item, selected list row, and the focus-ring glow. The quiet half of the accent.
- **Ember Deep** (`#9C4C17`): Ember's text color, 5.7:1 on cream: links, "create" affordances, mentions, accent pills. Also the fill behind small white text (the notification badge, where white on ember is 2.9:1) and the keyboard focus ring (`--focus-ring`). The old `#B45F23` (4.3:1) passes AA for large text only, so don't bring it back.

### Secondary
- **Toasted Brown** (`#4A2E1F`): Primary ink. All headings and body text, the ink button fill, and — via opacity steps — every border and muted tone in the app. This is the workhorse color.
- **Brown 2** (`#6A4528`): Slightly lifted brown for secondary text (nav items, amber-status text) and the ink button's hover.
- **Brown opacities** (`rgba(74,46,31,·)` at .06/.10/.15/.30/.50/.65): the structural backbone. `.10` and `.15` are the hairline borders, `.06` is the hover wash, `.30` to `.65` fill the brown bars and chart marks (ARR, usage, Insights). The palette stays two-tone because the "grays" are just transparent brown.
- **Muted brown** (`--mute`, `rgba(74,46,31,.74)`): secondary copy and placeholders. At 74% it still clears 4.5:1 on cream, so ledes, previews and "Showing X of Y" stay readable.

### Tertiary (status semantics)
- **Green** (`#6B8E5A`) / **Green Soft** (`#E8EFE0`) / **Green Deep** (`#506A43`): Shipped. The loop closed well. Green Deep is green text, 5.6:1 on cream.
- **Amber** (`#D4A24C`) / **Amber Soft** (`#F8EFD5`) / **Amber Deep** (`#7F5C1F`): Set aside / deferred. Amber Deep is amber text (risk labels, a wait of 3 days or more), 5.7:1 on cream.
- **Rust** (`#B3573A`) / **Rust Soft** (`#F3DBCE`): Won't ship. Also the parent of all error states.
- **Rust Deep** (`#8A3A3A`): Rust and error text (7.2:1 on cream) and the danger button. Error derives from rust so the palette never reaches for a cold, generic red.

### Neutral
- **Cream** (`#FBF7F0`): The body and top-bar background — the paper itself.
- **Cream Soft** (`#FDFAF4`): The slightly brighter surface for cards, inputs, popovers, the ⌘K palette — what sits *on* the paper.
- **Cream 2** (`#F4EEE2`): The recessed tone — avatars, skeleton base, deeper layering.
- **Oat Deep** (`#1A1815`): Near-black brown for the inverted surfaces, the code block and toasts. At 45% it's the scrim.
- **Scrim** (`--scrim`, `rgba(26,24,21,.45)`): oat-deep at 45%, the one backdrop behind every modal, sheet, the ⌘K palette, the help panel and the mobile nav. Never black.
- **Warm Gray** (`#8A8278`, `--mute-2`): The single true gray, decorative and tertiary only: nav section labels, key hints, chevrons, close icons, neutral dots. Never placeholders, and never text someone must read to act.

### Named Rules
**The One-Trail Rule.** Ember is the trail, not a theme color. It marks the active path and nothing else — primary action, current selection, in-progress, focus. Keep it under ~10% of any screen; if two embers compete, one is decoration and must go.

**The Deep-Text Rule.** Each hue's base (ember, green, amber, rust) is for fills, dots and bars only. Text in a hue uses its -deep step (`--ember-deep`, `--green-deep`, `--amber-deep`, `--rust-deep`), each at least 4.5:1 on cream, cream-2, the hover and selected washes and its own -soft wash. On cream the bases fall short: ember 2.7:1, green 3.5:1, amber 2.2:1.

**The Two-Tone Rule.** The palette is cream + toasted brown. "Grays" are transparent brown, not neutral grays. Status colors (green/amber/rust) are warm and muted. Errors derive from rust, never a stock red. Never introduce a cold blue, a true gray, or a second saturated hue.

## 3. Typography

**Display Font:** General Sans (with GT Walsheim / Söhne / system-ui fallbacks) — loaded from Fontshare.
**Body Font:** Inter (with system-ui fallback).
**Label / Mono Font:** JetBrains Mono (with ui-monospace fallback).

**Character:** General Sans is a friendly geometric-humanist sans that gives headings, the wordmark, and big KPI numbers a confident, slightly editorial set without going corporate. Inter does all the working text — dense, legible, neutral on purpose. The two are paired on a role axis (display vs. text), never mixed within the same line. Mono appears only for code, keyboard hints, and where digits should align.

### Hierarchy
- **Display** (General Sans 600, 40px / `--fs-4xl`, line-height 1.08, -0.015em): Page H1 (`PageHead`) and large KPI numbers. The biggest voice on any screen — fixed, not fluid; drops to 28px under 640px.
- **Headline** (General Sans 600, 24–30px / `--fs-2xl`–`3xl`, line-height ~1.2): Secondary page and section headings.
- **Title** (General Sans 600, 16px / `--fs-lg`, line-height 1.3, -0.01em): Sub-section titles and design-system tile titles.
- **Body** (Inter 400, 13px / `--fs-body`, line-height 1.5): The default. All working copy, list rows, form values. Copy fills its card or column: no `ch` or pixel width caps on ledes and notes, so short text never breaks with empty room beside it. Headings use `text-wrap: pretty`, not `balance` (balance makes even, short lines that read as an early break). Exceptions: the centered empty-state line (`.inbox-empty-sub`, 42ch) and long-form changelog bodies (64ch).
- **Overline / Card title** (General Sans 600, 12px / `--fs-sm`, uppercase, +0.10em): Card headers — small, tracked, set in the display face for a quiet editorial stamp.
- **Label** (Inter 500, 10px / `--fs-2xs`, uppercase, +0.14em): Eyebrows, field labels, nav section headers, KPI captions, breadcrumbs. The most-used "small" treatment in the app.

### Named Rules
**The Display-For-Moments Rule.** General Sans is for headings, the wordmark, and numbers that deserve weight. Inter carries every label, input, table cell, and paragraph of working text. A display font inside a data row or a control label is always wrong.

**The Brown-Ink Rule.** Body text is full `--text` (toasted brown) at ≥4.5:1. Muted brown (`--mute`, brown at 74%, still ≥4.5:1) is for secondary copy and placeholders; warm-gray (`--mute-2`) is decorative only, never a placeholder or anything someone must read to act. Never demote load-bearing body copy to a muted tone for "elegance."

## 4. Elevation

Crumb is **flat on paper.** Depth is built three ways, in order of preference: hairline borders (brown at 10–15%), tonal layering (cream → cream-soft → cream-2), and — only for things that genuinely float above the page — a soft warm-tinted shadow. The whole app sits on a fixed paper texture: a radial vignette (`::before`) and two layers of fine repeating-linear-gradient "fibers" (`::after`), both in low-opacity brown, locked behind the content and below the nav. That grain is the elevation baseline; surfaces lift off it, they don't cast drama onto it.

### Shadow Vocabulary
- **Near** (`box-shadow: 0 1px 0 rgba(74,46,31,0.04)`): A 1px warm seam — barely-there separation for sticky/resting edges.
- **Soft** (`box-shadow: 0 2px 8px -3px rgba(74,46,31,0.08), 0 1px 2px rgba(74,46,31,0.04)`): The only "real" shadow. Used exclusively on floating layers — dropdown menus, the avatar/notification popovers, the ⌘K command palette, the @-mention menu, mention/dialog surfaces.

### Named Rules
**The Flat-On-Paper Rule.** Surfaces are flat at rest; structure comes from hairlines and tonal steps. A shadow is permitted only when an element leaves the page plane (a menu, popover, or modal over a scrim). Cards, rows, inputs, and pills never carry a shadow.

## 5. Components

Lead with the feel, then the spec. Every interactive component carries default / hover / focus states; the accent and warmth show up in states, not at rest.

### Buttons
- **Shape:** Soft 4px corners (`--r-sm`); compact by default (8px 14px), with `.sm` (5px 10px) and `.lg` (11px 20px) sizes and a 30px square `.icon-only`.
- **Outline (default `.btn`):** Transparent fill, 1px brown border, brown text; on hover it *inverts* to brown fill + cream text. The everyday button.
- **Primary (`.btn.primary`):** Toasted-brown ink fill, cream text; hover lifts to brown-2.
- **No ember button:** white on ember is 2.9:1, under AA, so there is no ember-filled button. The forward action (submit, send, the loop-closing move) is the green primary (`--accent-deep`).
- **Ghost (`.btn.ghost`):** No border, muted text, hover wash (`--hover`) — for low-emphasis and icon actions.
- **Danger (`.btn.danger`):** Rust-deep fill, cream text — destructive only.

### Pills & Badges
- **Style:** Transparent by default. Tone is carried by a 6px `dot`, the border color, and the text color — *the fill never fights the paper texture.* Variants: `ink` (solid brown — the one filled pill), `accent`, `green`, `amber`, `rust`, `ghost`, `muted`. Fully rounded (999px), 11px text.
- **Status Pill:** Combines a `status-dot` with a label across eight states — Open, In review, Planned, In progress, Shipped, Won't ship, Set aside, Duplicate — colored by the status family (ember for planned/progress, green for shipped, rust for declined, amber for deferred, ghost for triage).
- **Type Chip:** Ghost pill + 11px icon for Bug / Idea / Question.

### Cards / Containers
- **Corner Style:** 6px (`--r-md`).
- **Background:** Cream-soft on the cream body — one tonal step of lift, no shadow.
- **Border:** A single hairline (`1px solid var(--hair)`); `--border-strong` (15%) where a touch more definition is needed.
- **Structure:** `card-head` (14px/20px padding, hairline base, uppercase 12px title) → `card-body` / `card-pad` (20px) → optional `card-foot`.
- **The lazy-card warning:** cards are used as containers, not as a grid reflex. Lists, tables, and KPI rows are bare on the page far more often than they're boxed.

### Inputs / Fields
- **Style:** Cream-soft fill, hairline border, 4px corners, 9px/12px padding, 13px Inter.
- **Focus:** One ring for every control, from the global `:focus-visible` rule: a 2px `--focus-ring` outline (ember-deep, 4.6:1 or more on every light surface, where bright ember's 2.7:1 misses the 3:1 a focus indicator needs) inside a 3px ember-soft glow. No component turns it off. A box that wraps a bare input (the inbox and help search) wears it for the input, and segmented controls draw it inside.
- **Field:** Stacked `field-label` (uppercase 10px) + control + optional `field-help`. Errors derive from rust (`--err-text` / `--err-bg` / `--err-border`).
- **Controls share the focus vocabulary:** the `switch` (30×16 pill, ember-deep when on, so the track and its white knob clear 3:1; its focus ring sits 2px out so it doesn't merge with that track), the `seg` segmented control (green-filled selected tab), and the searchable `Dropdown` (cream-soft trigger, soft-shadow menu, ember tick on the selected option).

### Navigation
- **App shell:** Above 1024px, a 248px sticky sidebar card: `BrandMark` and workspace, the ⌘K search button, then Needs you (one count), the section tabs (each with its own Needs count), and Settings, which expands into its grouped sections (`SETTINGS_GROUPS`) while on /settings. The user menu opens upward from the sidebar foot. At 1024px and below, a slim top bar (brand, ⌘K, help, avatar) and a fixed bottom tab bar: Needs you, Inbox, Accounts, Insights, More (sheet with the rest, Settings, help, tour, sign out). Settings sections there sit in one searchable dropdown.
- **Needs you:** Replaces the notification bell. Only items someone must act on (customer replied, @mention, ticket done so confirm shipped, portal idea held, integration disconnected, unmatched Stripe customers), each with one action and Later (one week, per browser). `NeedsYouProvider` refreshes on navigation, every 60s and on focus. `NeedsCount section` puts a count beside a nav item, and `NeedsStrip section` opens a page with a peach strip of its items. The old activity feed is behind the Show dropdown on /needs-you.
- **Side nav:** 232px. Uppercase 10px section labels; nav items at 14px. The **active item** is marked by a 3px ember vertical bar to its left and a fully-lit ember icon — the only place the rail color appears.
- **Mobile (≤767px):** tabs collapse into a hamburger-triggered off-canvas sheet (280px) over a brown scrim.

### Signature: The Trail (loop made visible)
- **TrailDots:** Four dots along an item's trail — *heard → answered → decided → closed* — derived from the item's status and whether a vendor replied. Lit stages are filled ember circles that grow stage by stage; unlit stages are hairline rings. The `aria-label` reads the lit stages and whether the loop is **open** or **closed**. This is the product's thesis rendered as a 36×10 SVG.
- **BrandMark and BrandName:** The logo is a speech bubble and its crumb, in tomato `#CF470D` and dark green `#17352A` (on dark: `#F5753D` and `#DDE8D0`). `BrandName` is the word in the logo's own letters. The logo uses `--mark-body` and `--mark-crumb`; the UI uses the same pair through `--ember` (tomato) and `--accent-deep` (green `#1D5540`). Tomato is never a button. Errors and overdue counts are crimson (`--rust`), so they can't be read as tomato. Up to 32px the mark uses a drawing with a bigger crumb. Source files: `docs/assets/brand`. The widget wears the logo colors until a workspace picks its own dot color.
- **Trail Loader:** Four pulsing ember dots (staggered 0.15s) — the brand's loading state, from the trail.
- **Skeletons:** A warm shimmer (`crumb-shimmer`, cream-2 → cream-soft → cream-2) for tile-level loading — never a centered spinner. Both the loader and shimmer fully stop under `prefers-reduced-motion`.

## 6. Do's and Don'ts

### Do:
- **Do** keep ember as the trail: primary action, current selection, in-progress, and focus only — under ~10% of any screen (The One-Trail Rule).
- **Do** build structure from hairline borders (brown 10–15%) and tonal steps (cream → cream-soft → cream-2) before reaching for anything heavier.
- **Do** keep surfaces flat on the paper; use the `soft` shadow only on things that float (menus, popovers, ⌘K, modals) — The Flat-On-Paper Rule.
- **Do** keep status pills transparent and tone them with dot + border + text, so the fill never fights the paper texture.
- **Do** set body in full toasted-brown at ≥4.5:1; reserve muted brown (`--mute`) for secondary and placeholder text, and warm-gray for decoration.
- **Do** set text in a hue with its -deep step; the base hues are fills, dots and bars only (The Deep-Text Rule).
- **Do** pair status color with a label and give the trail an `aria-label` — color is never the only signal.
- **Do** give every animation a `prefers-reduced-motion` fallback (the shimmer and trail already degrade to static).
- **Do** use the shared transitions instead of one-offs: the tab pill glide on `.seg` and the top nav (`components/SegGlide`), `<Reveal>` around what a Suspense boundary streams in, and `aria-busy` on a `.btn` whose work runs long (it shows an indeterminate band, never a fake percent).
- **Do** use the shared touch pieces instead of one-offs: `lib/useCardDrag` for cards that move between lanes (mouse, a press and hold on touch, Space and arrows on the keyboard), `lib/flip` to glide items that reorder, `lib/useRowSwipe` for row swipes and long press on the phone, `lib/useSheetDrag` for a bottom sheet, `components/Roll` for a count that changes after an action, and `lib/useDone` for the check after long work. Use `<Switch>` (a native switch: iPhone gives its own haptic on a tap). Wrap a button in `<Haptic>` only for a commit tap (a status pick, Send, Undo), never for every tap. Put `:hover` styles inside `@media (hover: hover)` so a tapped item doesn't stay lit on a phone.
- **Do** write dates with `lib/timefmt`: "7 Oct" this year, "7 Oct 2025" otherwise, "May 2024" for a month. Never "May 24" or "6/12/24".
- **Do** keep one vocabulary: "request" and "feedback", "Set aside" for a parked initiative or a deferred request, "Unassigned", "ARR at stake", and "ARR not set" when an account has no ARR (`formatArr`'s zero state).
- **Do** turn error codes into sentences (`lib/action-error.ts`).

### Don't:
- **Don't** ship the generic-SaaS look: cold blue/gray neutrals, gradient hero-metric cards, or identical icon + heading + text card grids.
- **Don't** drift toward enterprise heaviness — Jira/Salesforce chrome, joyless density, a toolbar for every action.
- **Don't** go dark, glassy, or neon. No "AI tool" dark mode, no glassmorphism, no purple gradients — it breaks the paper material.
- **Don't** get childish: no emoji-soup, no bubbly over-rounded toy shapes. Playfulness stays in microdoses (the trail motif, a line of copy).
- **Don't** introduce a cold gray, a blue, or a second saturated accent — the palette is cream + toasted brown + the one ember (The Two-Tone Rule).
- **Don't** reach for a stock red on errors; derive them from rust (`--rust-deep`) so the palette stays warm.
- **Don't** put the General Sans display face into data rows, control labels, or table cells (The Display-For-Moments Rule).
- **Don't** use a `border-left`/`border-right` color stripe on cards or rows; the active marker is a short ember bar with a tinted wash, applied deliberately on nav and selected list rows only.
- **Don't** put an em-dash in anything people read: the UI, emails, Slack and Teams text, help, toasts or AI output. Rephrase with a period, comma, colon or parentheses, and never swap in an en-dash or a hyphen. Code comments and the lone "—" that marks an empty table value are fine.
- **Don't** show raw error codes or env var names to people who can't act on them. Env var names appear only to self-host admins, who can set them.
