// CSS for the widget's shadow root: Crumb's look, without leaking onto the
// host page or catching its styles. Design is DESIGN.md's warm paper (cream,
// toasted brown, ember as the one accent), adapted for embedding.
//
// This ships inside widget.js, so the notes live in these TS comments, which
// the build drops, and build.mjs runs minifyCss on the string itself (esbuild
// can't look inside one), so widget.js carries no spare whitespace either.

// Comments out; whitespace down to one space, and none beside { } ; , or
// after a declaration's colon. Strings and url() pass through untouched.
export function minifyCss(css: string): string {
  return css.replace(
    /("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|url\(\s*(?:\\[\s\S]|[^\s"'()\\])*\s*\))|(?:\s|\/\*[\s\S]*?\*\/)*([{};,]|:(?=\s))(?:\s|\/\*[\s\S]*?\*\/)*|(?:\s|\/\*[\s\S]*?\*\/)+/g,
    (_: string, keep?: string, mark?: string) => keep || mark || " ",
  ).trim();
}

export const css =
// Tokens sit on :host so the whole widget tunes from one place. Status colors
// mirror the dashboard, so a loop reads the same color to both sides. Text
// tokens clear 4.5:1 on every panel surface (unit-tested): ink-3 is for dots
// and switch tracks only (3:1 is their bar); accent-ink is ember-deep
// is the accent's text shade (Bento pastel, Dec 2026); errors
// take rust-deep, since plain rust misses on its own wash. Radii keep
// DESIGN.md's names and the Bento 10 to 20px scale: md for controls, lg for cards, rows
// and messages, xl for the floating panel.
// The launcher's two colors are the workspace's (set by JS from /me); the
// near-black is only for unbranded installs. Inside the panel the accent
// fills the primary button and draws the focus ring (--c-brand, set by JS
// only when white text on it reads at 4.5:1; else the fallbacks below).
`
:host {
  all: initial;
  --c-bg: #FAF9F4;
  --c-surface-2: #F1F0E8;
  --c-ink: #18231D;
  --c-ink-2: #37443D;
  --c-ink-3: #7F8882;
  --c-line: rgba(24, 35, 29, 0.10);
  --c-line-2: rgba(24, 35, 29, 0.16);
  --c-accent: #1D5540;
  --c-accent-ink: #1D5540;
  --c-accent-soft: rgba(29, 85, 64, 0.10);
  --c-green: #3F9A68;
  --c-amber: #D9A520;
  --c-rust: #C93345;
  --c-rust-deep: #9C1F31;
  --c-lilac: #F2EBDC;
  --r-md: 10px;
  --r-lg: 14px;
  --r-xl: 20px;
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
  --crumb-launcher-bg: #FFFFFF;
  --crumb-launcher-ink: #1C1B22;
  --crumb-accent: #CF470D;
  --mark-body: #CF470D;
  --mark-crumb: #17352A;
}
* { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif; }
:focus-visible { outline: 2px solid var(--c-brand, var(--c-accent-ink)); outline-offset: 2px; }
.sr-only {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; border: 0;
  overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap;
}
` +
// The launcher: a pill in a bottom corner ("Feedback" plus a count), on the
// workspace's launcher color, with its label in whichever of ink or white
// reads on it (--crumb-launcher-ink, set by JS). The Crumb dots wear the brand
// "dot color". The count is a fixed round badge, its digit centered by grid
// (not by line-height), so "1" and "12" both sit dead center. A new reply pops
// a note above the pill once (.peek); the note is its own pair of buttons, not
// part of the launcher.
`
.launcher {
  position: fixed;
  right: 20px;
  bottom: calc(20px + var(--crumb-lift, 0px));
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 14px 0 13px;
  background: var(--crumb-launcher-bg);
  color: var(--crumb-launcher-ink);
  border: 1px solid rgba(24, 35, 29, 0.12);
  border-radius: 999px;
  box-shadow: 0 1px 2px rgba(24, 35, 29, 0.06), 0 6px 18px rgba(24, 35, 29, 0.14);
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.005em;
  cursor: pointer;
  transition: transform 160ms var(--ease), box-shadow 160ms var(--ease);
  z-index: 2147483646;
}
:host([data-edge="left"]) .launcher { left: 20px; right: auto; }
@media (hover: hover) { .launcher:hover { transform: translateY(-1px); box-shadow: 0 1px 2px rgba(24, 35, 29, 0.06), 0 10px 24px rgba(24, 35, 29, 0.18); } }
.launcher:active { transform: scale(0.97); }
.launcher:focus-visible { outline: 2px solid var(--crumb-accent); outline-offset: 2px; }
.launcher .l-mark { display: inline-flex; }
.launcher .l-mark svg { width: 16px; height: 16px; overflow: visible; }
.l-mark path, .brand-mark path { fill: var(--mark-body); transition: fill 240ms var(--ease); }
.l-mark circle, .brand-mark circle { fill: var(--mark-crumb); transition: fill 240ms var(--ease); }
.launcher .l-label { user-select: none; white-space: nowrap; }
.launcher .l-count {
  display: inline-grid;
  place-items: center;
  box-sizing: border-box;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--crumb-count-bg, var(--c-accent));
  color: var(--crumb-count-ink, #FFFFFF);
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
/* Center the digit's ink, not its line box: the number is trimmed to cap
   height and baseline, so the grid centers what you see. */
.launcher .l-num { display: block; text-box: trim-both cap alphabetic; }
/* Browsers without text-box: nudge by the gap measured in Chromium. */
@supports not (text-box: trim-both cap alphabetic) {
  .launcher .l-num { transform: translateY(0.1em); }
}
.launcher .l-count[hidden] { display: none; }
.launcher[aria-expanded="true"] .l-count { display: none; }

.peek {
  position: fixed;
  right: 20px;
  bottom: calc(72px + var(--crumb-lift, 0px));
  width: 272px;
  max-width: calc(100vw - 40px);
  display: flex;
  align-items: flex-start;
  background: var(--c-bg);
  color: var(--c-ink);
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-lg);
  box-shadow: 0 10px 28px rgba(24, 35, 29, 0.16);
  opacity: 0;
  transform: translateY(6px);
  pointer-events: none;
  transition: opacity 200ms var(--ease), transform 240ms cubic-bezier(0.34, 1.4, 0.64, 1);
  z-index: 2147483646;
}
:host([data-edge="left"]) .peek { left: 20px; right: auto; }
.peek.show { opacity: 1; transform: none; pointer-events: auto; }
.peek-open {
  appearance: none; background: none; border: 0; cursor: pointer; text-align: left;
  flex: 1; min-width: 0; padding: 11px 4px 12px 14px; font: inherit; color: inherit;
}
.peek-who { display: block; font-size: 13px; font-weight: 600; }
.peek-what {
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  margin-top: 2px; font-size: 12.5px; line-height: 1.45; color: var(--c-ink-2); text-wrap: pretty;
}
.peek-x {
  appearance: none; background: none; border: 0; cursor: pointer; flex: none;
  width: 32px; height: 32px; margin: 4px 4px 0 0; border-radius: var(--r-md);
  display: grid; place-items: center; color: var(--c-ink-2);
}
.peek-x:hover { background: var(--c-surface-2); color: var(--c-ink); }
.peek-x svg { width: 14px; height: 14px; }
` +
// The panel opens above the pill, in the same corner. It floats over any host
// page, light, dark or busy, so it takes a real (warm) shadow. On a wide
// screen a detail (a request, the form, one setting) slides out beside the
// menu, away from the screen's edge, and the menu stays put (.two). Expanded
// (narrow layouts only) it centers over a scrim.
`
.panel {
  position: fixed;
  right: 20px;
  bottom: calc(72px + var(--crumb-lift, 0px));
  width: 392px;
  max-width: calc(100vw - 40px);
  height: 620px;
  max-height: calc(100vh - 92px - var(--crumb-lift, 0px));
  max-height: calc(100dvh - 92px - var(--crumb-lift, 0px));
  background: var(--c-bg);
  border: 1px solid var(--c-line);
  border-radius: var(--r-xl);
  box-shadow:
    0 1px 2px rgba(24, 35, 29, 0.04),
    0 4px 12px rgba(24, 35, 29, 0.06),
    0 16px 40px rgba(24, 35, 29, 0.14);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  opacity: 0;
  transform: translateY(10px) scale(0.985);
  transform-origin: bottom right;
  pointer-events: none;
  transition: opacity 180ms var(--ease), transform 260ms cubic-bezier(0.34, 1.3, 0.64, 1), width 220ms var(--ease), height 220ms var(--ease);
  z-index: 2147483647;
}
.panel.open {
  opacity: 1;
  transform: none;
  pointer-events: auto;
}
:host([data-edge="left"]) .panel { left: 20px; right: auto; transform-origin: bottom left; }
.panel.fit { height: auto; }
/* Files held over the panel: let go and they attach. */
.panel.dropping { outline: 2px dashed var(--c-accent); outline-offset: -8px; }
.panel.wide { flex-direction: row-reverse; }
:host([data-edge="left"]) .panel.wide { flex-direction: row; }
.panel.two { width: min(840px, calc(100vw - 40px)); }
.pane-side, .pane-main, .pane-gone { display: flex; flex-direction: column; min-width: 0; min-height: 0; flex: none; }
.pane-side { width: 390px; }
.pane-main, .pane-gone { width: calc(min(840px, 100vw - 40px) - 392px); border-right: 1px solid var(--c-line); }
:host([data-edge="left"]) :is(.pane-main, .pane-gone) { border-right: 0; border-left: 1px solid var(--c-line); }
.pane-main .head .title { white-space: normal; text-wrap: pretty; }
:host(:not([data-edge="left"])) :is(.pane-main, .pane-gone) .head .back svg { transform: scaleX(-1); }
:host([data-edge="left"]) :is(.pane-main, .pane-gone) .head .back { order: -1; }
.scrim {
  position: fixed;
  inset: 0;
  background: rgba(24, 35, 29, 0.40);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  opacity: 0;
  pointer-events: none;
  transition: opacity 200ms var(--ease);
  z-index: 2147483646;
}
.scrim.show { opacity: 1; pointer-events: auto; }
.panel.expanded {
  right: 50%;
  bottom: 50%;
  transform: translate(50%, 50%);
  width: min(780px, calc(100vw - 48px));
  height: min(720px, calc(100vh - 48px));
  height: min(720px, calc(100dvh - 48px));
  max-height: calc(100vh - 48px);
  max-height: calc(100dvh - 48px);
}
.panel.expanded.open { transform: translate(50%, 50%); }
:host([data-edge="left"]) .panel.expanded,
:host([data-edge="left"]) .panel.expanded.open {
  left: 50%; right: auto;
  transform: translate(-50%, 50%);
}

.head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 16px 12px;
  border-bottom: 1px solid var(--c-line);
}
.head .back, .head .close {
  appearance: none; background: transparent; border: 0;
  width: 30px; height: 30px; border-radius: var(--r-lg);
  display: grid; place-items: center; cursor: pointer; color: var(--c-ink-2);
  flex: none;
  transition: background 120ms var(--ease), color 120ms var(--ease);
}
.head .back:hover, .head .close:hover { background: var(--c-surface-2); color: var(--c-ink); }
.head .title { font-weight: 600; color: var(--c-ink); font-size: 15px; letter-spacing: -0.01em; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.head svg { width: 16px; height: 16px; }
.brand-mark { display: inline-flex; }

.body {
  padding: 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 14px;
  color: var(--c-ink);
  flex: 1;
}
.tabpanel { display: flex; flex-direction: column; gap: 14px; flex: 1 0 auto; }
.powered { display: block; text-align: center; font-size: 11px; color: var(--c-ink-2); text-decoration: none; padding: 6px 0 8px; }
.powered:hover, .powered:focus-visible { text-decoration: underline; }
.lede { font-size: 13.5px; line-height: 1.55; color: var(--c-ink-2); margin: 0 0 2px; }

.foot {
  padding: 12px 16px 14px;
  border-top: 1px solid var(--c-line);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.foot .meta { font-size: 11px; color: var(--c-ink-2); flex: 1; }
.foot button.ghost { flex: none; width: 36px; height: 36px; padding: 0; }
.foot button.ghost svg { width: 16px; height: 16px; }
.foot .wide { width: 100%; justify-content: center; }
.row { display: flex; gap: 8px; align-items: center; }

` +
// Tabs: a segmented switch, the selected one a raised white chip.
`
.tabs {
  display: flex;
  gap: 2px;
  padding: 3px;
  background: var(--c-surface-2);
  border-radius: var(--r-lg);
  align-self: stretch;
}
.tab {
  appearance: none;
  flex: 1;
  background: transparent;
  border: 0;
  border-radius: var(--r-md);
  padding: 6px 8px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--c-ink-2);
  cursor: pointer;
  transition: color 120ms var(--ease), background 160ms var(--ease), box-shadow 160ms var(--ease);
}
.tab:hover { color: var(--c-ink); }
.tab[aria-selected="true"] {
  color: var(--c-ink);
  background: var(--c-bg);
  box-shadow: 0 1px 2px rgba(24, 35, 29, 0.12);
}
` +
// Buttons. Flat on paper, so no hover lift or shadow: primary goes from ink
// to brown-2, and a vendor accent (.branded) darkens a step instead, which
// keeps white text on it above 4.5:1. Busy ones are aria-disabled, which keeps
// focus on them; their handlers ignore the click.
`
button.primary {
  appearance: none;
  background: var(--c-brand, var(--c-ink));
  color: #FFFFFF;
  border: 0;
  padding: 10px 16px;
  border-radius: var(--r-md);
  font: inherit;
  font-size: 13.5px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex; align-items: center; gap: 6px;
  transition: background-color 120ms var(--ease), opacity 120ms var(--ease);
}
button.primary:hover:not(:disabled):not([aria-disabled="true"]) { background-color: var(--c-ink-2); }
.branded button.primary:hover:not(:disabled):not([aria-disabled="true"]) { background: linear-gradient(rgba(24, 35, 29, 0.18), rgba(24, 35, 29, 0.18)) var(--c-brand); }
button.primary:disabled, button.primary[aria-disabled="true"] { opacity: 0.4; cursor: not-allowed; }
button.primary svg { width: 13px; height: 13px; }

button.outline {
  appearance: none; background: var(--c-bg);
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-md); padding: 9px 13px;
  font: inherit; font-size: 12.5px; color: var(--c-ink); cursor: pointer;
  display: inline-flex; align-items: center; gap: 6px;
  transition: background 120ms var(--ease);
}
button.outline:hover { background: var(--c-surface-2); }
button.outline:disabled, button.outline[aria-disabled="true"] { opacity: 0.5; cursor: default; }
button.outline svg { width: 13px; height: 13px; }

button.ghost {
  appearance: none; background: none;
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-lg);
  padding: 8px;
  cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  font: inherit; color: var(--c-ink);
  transition: background 120ms var(--ease);
}
button.ghost:hover { background: var(--c-surface-2); }
button.ghost:disabled, button.ghost[aria-disabled="true"] { opacity: 0.5; cursor: default; }
button.ghost svg { width: 14px; height: 14px; }
` +
// Fields: the focus signature is a brand (else ember-ink) border and soft glow;
// the border alone clears 3:1, since it stands in for the focus ring.
// Placeholders are brown at 74%, 5.3:1 on cream (unit-tested at 4.5).
`
input.field, textarea.field {
  appearance: none;
  width: 100%;
  background: var(--c-bg);
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-md);
  padding: 10px 12px;
  font: inherit;
  font-size: 13.5px;
  line-height: 1.45;
  color: var(--c-ink);
  resize: vertical;
  transition: border-color 120ms var(--ease), box-shadow 120ms var(--ease);
}
input.field::placeholder, textarea.field::placeholder { color: rgba(24, 35, 29, 0.74); }
input.field:focus, textarea.field:focus {
  outline: none;
  border-color: var(--c-brand, var(--c-accent-ink));
  box-shadow: 0 0 0 3px var(--c-brand-soft, var(--c-accent-soft));
}
textarea.field { min-height: 84px; }
textarea.field.details { flex: 0 1 200px; min-height: 120px; }
.err {
  background: rgba(179, 87, 58, 0.08);
  border: 1px solid rgba(179, 87, 58, 0.22);
  color: var(--c-rust-deep);
  padding: 9px 11px;
  border-radius: var(--r-md);
  font-size: 12.5px;
}
.err-retry {
  appearance: none; background: none; border: 0; padding: 0; margin-left: 2px;
  font: inherit; font-weight: 600; color: inherit; cursor: pointer;
  text-decoration: underline; text-underline-offset: 2px;
}
` +
// Loading is a warm shimmer, cream-2 to cream-soft, never a spinner.
`
.skeleton { display: flex; flex-direction: column; gap: 8px; }
.skel {
  border-radius: var(--r-lg);
  background: linear-gradient(100deg, var(--c-surface-2) 30%, #FFFFFF 50%, var(--c-surface-2) 70%);
  background-size: 220% 100%;
  animation: crumb-shimmer 1.3s var(--ease) infinite;
}
.skel.row { height: 58px; }
@keyframes crumb-shimmer { from { background-position: 180% 0; } to { background-position: -40% 0; } }

.empty {
  text-align: center;
  padding: 24px 12px 6px;
  display: flex; flex-direction: column; align-items: center; gap: 10px;
  margin: auto 0;
}
.empty .icon {
  width: 44px; height: 44px;
  border-radius: 999px;
  background: var(--c-accent-soft);
  color: var(--c-accent);
  display: grid; place-items: center;
}
.empty .icon svg { width: 20px; height: 20px; }
.empty .icon.warn { background: rgba(179, 87, 58, 0.10); color: var(--c-rust-deep); }
.empty h2 { margin: 2px 0 0; font-size: 18px; font-weight: 600; color: var(--c-ink); letter-spacing: -0.015em; }
.empty p { margin: 0; font-size: 13.5px; line-height: 1.55; color: var(--c-ink-2); max-width: 32ch; }
` +
// The feedback list, its search, and status pills. A status dot carries the
// status family's color (ember planned and in progress, green shipped, rust
// won't ship, amber set aside); open is a hollow ring and duplicate a dashed
// one. Customer-closed is a softer green than shipped, so a loop they closed
// themselves never reads as a shipped outcome.
`
.search-input { flex: none; }
.results { display: flex; flex-direction: column; gap: 14px; }
.results-section { display: flex; flex-direction: column; gap: 8px; }
.results-head {
  font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase;
  color: var(--c-ink-2);
}
.items-list { display: flex; flex-direction: column; gap: 8px; }
.item-row {
  appearance: none;
  text-align: left;
  background: var(--c-bg);
  border: 1px solid var(--c-line);
  border-radius: var(--r-lg);
  padding: 13px 14px;
  cursor: pointer;
  display: flex; flex-direction: column; gap: 7px;
  transition: background 120ms var(--ease), border-color 120ms var(--ease), transform 120ms var(--ease);
}
.item-row:hover { background: var(--c-surface-2); border-color: var(--c-line-2); }
.item-row:active { transform: scale(0.995); }
.item-row .top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.item-row[aria-current="true"] { background: var(--c-bg); border-color: var(--c-brand, var(--c-accent)); box-shadow: 0 0 0 3px var(--c-brand-soft, var(--c-accent-soft)); }
.news-dot { display: inline-block; flex: none; width: 7px; height: 7px; border-radius: 999px; background: var(--c-brand, var(--c-accent-ink)); }
.item-row .title .news-dot { margin-right: 7px; vertical-align: 2px; }
.tab .news-dot { width: 6px; height: 6px; margin-left: 6px; vertical-align: 2px; }
.item-row .age { font-size: 11px; color: var(--c-ink-2); white-space: nowrap; }
.item-row .title { font-size: 13.5px; color: var(--c-ink); font-weight: 500; line-height: 1.4; overflow-wrap: anywhere; text-wrap: pretty; }
.item-row .bottom { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--c-ink-2); }

.status-pill {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 3px 8px; border-radius: 999px;
  border: 1px solid var(--c-line-2);
  font-size: 11px; color: var(--c-ink-2);
}
.status-dot { width: 7px; height: 7px; border-radius: 999px; background: var(--c-ink-3); display: inline-block; }
.status-dot.open { background: transparent; border: 1.5px solid var(--c-ink-2); box-sizing: content-box; width: 5px; height: 5px; }
.status-dot.review { box-shadow: inset 0 0 0 1.5px var(--c-ink); }
.status-dot.planned { background: var(--mark-body); opacity: 0.55; }
.status-dot.progress { background: var(--mark-body); }
.status-dot.shipped { background: var(--c-green); }
.status-dot.declined { background: var(--c-rust); }
.status-dot.deferred { background: var(--c-amber); }
.status-dot.duplicate { background: transparent; border: 1.5px dashed var(--c-ink-3); box-sizing: content-box; width: 4px; height: 4px; }
.status-dot.resolved { background: var(--c-green); opacity: 0.55; }
` +
// Compose, and files waiting to go out with a send.
`
.types { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.type-btn {
  appearance: none;
  background: var(--c-bg);
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-md);
  padding: 9px 6px;
  font: inherit;
  font-size: 12.5px;
  color: var(--c-ink-2);
  cursor: pointer;
  display: flex; align-items: center; justify-content: center; gap: 6px;
  transition: background 120ms var(--ease), border-color 120ms var(--ease), color 120ms var(--ease);
}
.type-btn:hover { background: var(--c-surface-2); }
.type-btn[aria-pressed="true"] {
  border-color: var(--c-accent);
  background: var(--c-accent-soft);
  color: var(--c-ink);
}
.type-btn svg { width: 15px; height: 15px; }
[data-planned]:empty { display: none; }
.voice-start { width: 100%; justify-content: center; min-height: 48px; }
.voice-start svg { width: 15px; height: 15px; }
.voice {
  display: flex; align-items: center; gap: 8px;
  box-sizing: border-box; min-height: 48px; padding: 5px 6px 5px 12px;
  border: 1px solid var(--c-line-2); border-radius: var(--r-lg);
  background: var(--c-bg); font-size: 13px;
}
.voice > svg { width: 15px; height: 15px; flex: none; }
.voice.live { border-color: var(--c-accent); }
.voice-dot { width: 9px; height: 9px; border-radius: 999px; background: var(--c-accent); animation: crumb-pulse 1.4s ease-in-out infinite; }
.voice-time { flex: 1; font-variant-numeric: tabular-nums; }
.voice-name, .voice-wait { flex: 1; min-width: 0; }
.voice.busy { flex-wrap: wrap; flex-shrink: 0; }
.voice > .voice-scene { width: 100%; height: 76px; margin: 8px 0 2px; }
/* Not on the bubble's path: its own placement would then scale from the wrong corner. */
.vs-bubble, .vs-crumb, .vs-dot, .vs-ticket { transform-box: fill-box; }
.vs-bubble { fill: var(--mark-body); transform-origin: 50% 100%; animation: vs-bubble 4s ease-in-out var(--at) infinite; }
.vs-crumb { fill: var(--mark-crumb); transform-origin: 50% 100%; animation: vs-crumb 4s linear var(--at) infinite; }
.vs-x { transform: translate(125.5px, 1px); animation: vs-x 4s linear var(--at) infinite; }
.vs-y { animation: vs-y 4s linear var(--at) infinite; }
.vs-dot { fill: var(--mark-body); transform-origin: center; animation: vs-dot1 4s var(--ease) var(--at) infinite; }
.vs-dot2 { animation-name: vs-dot2; }
.vs-dot3 { animation-name: vs-dot3; }
.vs-ticket { transform-origin: 50% 100%; animation: vs-ticket 4s ease-out var(--at) infinite; }
.vs-card { fill: var(--c-surface-2); stroke: var(--c-line-2); }
.vs-line { stroke: var(--c-ink-3); stroke-width: 4; stroke-linecap: round; stroke-dasharray: 60; animation: vs-line1 4s ease-in-out var(--at) infinite; }
.vs-line1 { stroke: var(--c-ink); }
.vs-line2 { animation-name: vs-line2; }
.vs-line3 { animation-name: vs-line3; }
@keyframes vs-x {
  0%, 8% { transform: translate(0, 0); }
  18% { transform: translate(33.5px, 0); }
  28% { transform: translate(61.5px, 0); }
  38% { transform: translate(89.5px, 0); }
  50%, 75% { transform: translate(125.5px, 1px); }
  90%, 100% { transform: translate(0, 0); }
}
@keyframes vs-y {
  0% { transform: translateY(0); animation-timing-function: ease-in-out; }
  5% { transform: translateY(3px); animation-timing-function: ease-in-out; }
  8% { transform: translateY(-1px); animation-timing-function: ease-out; }
  12% { transform: translateY(-14px); animation-timing-function: ease-in; }
  18% { transform: translateY(27px); animation-timing-function: ease-out; }
  23% { transform: translateY(5px); animation-timing-function: ease-in; }
  28% { transform: translateY(27px); animation-timing-function: ease-out; }
  33% { transform: translateY(5px); animation-timing-function: ease-in; }
  38% { transform: translateY(27px); animation-timing-function: ease-out; }
  45% { transform: translateY(-15px); animation-timing-function: ease-in; }
  50%, 75% { transform: translateY(0); animation-timing-function: ease-out; }
  82% { transform: translateY(-16px); animation-timing-function: ease-in; }
  90% { transform: translateY(1.5px); animation-timing-function: ease-out; }
  91.5% { transform: translateY(3px); animation-timing-function: ease-in-out; }
  95.5% { transform: translateY(-1.2px); animation-timing-function: ease-in-out; }
  100% { transform: translateY(0); }
}
@keyframes vs-crumb {
  0%, 4%, 8%, 16.5%, 26.5%, 36.5%, 48.5%, 56%, 71%, 77%, 88.5%, 95%, 100% { transform: scale(1); }
  6%, 73.5% { transform: scale(1.14, 0.82); }
  18%, 28%, 38% { transform: scale(1.3, 0.7); }
  20.5%, 30.5%, 40.5% { transform: scale(0.92, 1.1); }
  50%, 90% { transform: scale(1.2, 0.8); }
}
@keyframes vs-bubble {
  0%, 14%, 88.5%, 100% { transform: scale(1); }
  5% { transform: scale(1.07, 0.9); }
  9% { transform: scale(0.95, 1.07); }
  91.5% { transform: scale(1.08, 0.9); }
  95.5% { transform: scale(0.97, 1.04); }
}
@keyframes vs-ticket {
  0%, 48.5%, 62%, 100% { transform: none; }
  51% { transform: translateY(2px) rotate(-2.5deg) scale(1.02, 0.95); }
  55% { transform: translateY(-2px) rotate(1.5deg); }
  58.5% { transform: rotate(-0.6deg); }
}
@keyframes vs-dot1 { 0%, 17.5% { transform: scale(0); } 21%, 76% { transform: scale(1); } 81%, 100% { transform: scale(0); } }
@keyframes vs-dot2 { 0%, 27.5% { transform: scale(0); } 31%, 78% { transform: scale(1); } 83%, 100% { transform: scale(0); } }
@keyframes vs-dot3 { 0%, 37.5% { transform: scale(0); } 41%, 80% { transform: scale(1); } 85%, 100% { transform: scale(0); } }
@keyframes vs-line1 { 0%, 51% { stroke-dashoffset: 60; opacity: 0; } 52% { opacity: 1; } 58%, 77% { stroke-dashoffset: 0; opacity: 1; } 84%, 100% { stroke-dashoffset: 60; opacity: 0; } }
@keyframes vs-line2 { 0%, 56% { stroke-dashoffset: 60; opacity: 0; } 57% { opacity: 1; } 64%, 78.5% { stroke-dashoffset: 0; opacity: 1; } 85.5%, 100% { stroke-dashoffset: 60; opacity: 0; } }
@keyframes vs-line3 { 0%, 62% { stroke-dashoffset: 60; opacity: 0; } 63% { opacity: 1; } 69%, 80% { stroke-dashoffset: 0; opacity: 1; } 87%, 100% { stroke-dashoffset: 60; opacity: 0; } }
.voice-hint { margin: 0; color: var(--c-ink-2); font-size: 11.5px; line-height: 1.5; }
.record { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; }
.record label { display: flex; align-items: center; justify-content: space-between; gap: 12px; cursor: pointer; }
.record details { color: var(--c-ink-2); font-size: 11.5px; line-height: 1.5; }
.record summary { display: inline-flex; align-items: center; gap: 7px; cursor: pointer; list-style: none; }
.record summary::-webkit-details-marker { display: none; }
.record summary::after {
  content: ""; width: 5px; height: 5px; margin-top: -3px;
  border: solid currentColor; border-width: 0 1.5px 1.5px 0;
  transform: rotate(45deg); transition: transform 160ms var(--ease);
}
.record details[open] summary::after { margin-top: 3px; transform: rotate(225deg); }
.record p { margin: 4px 0 0; }
.logs-sent { margin: 0; color: var(--c-ink-2); font-size: 11.5px; line-height: 1.5; }

.attachments { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.attachment {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-lg);
  background: var(--c-bg);
  text-decoration: none;
  color: var(--c-ink);
  font-size: 11px;
  max-width: 100%;
}
.attachment svg { width: 11px; height: 11px; opacity: 0.55; }
.attachment .filename { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px; }
.attachment .size { font-size: 10px; color: var(--c-ink-2); }
.attachment:hover { background: var(--c-surface-2); }

.pending-attachments { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 8px 6px; }
.body .pending-attachments { padding: 0; }
.pending-attachment {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 5px 4px 5px 9px;
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-lg);
  background: var(--c-bg);
  font-size: 11px;
}
.pending-attachment svg { width: 11px; height: 11px; opacity: 0.55; }
.pending-attachment .filename { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 160px; }
.pending-attachment .size { font-size: 10px; color: var(--c-ink-2); }
.pending-attachment button { background: none; border: 0; padding: 7px; margin: -5px; cursor: pointer; color: var(--c-ink-2); }
` +
// A thread: one column at the default size; expanded, the status history
// opens as a side rail. The reply box is one line at rest and autoGrow()
// sets its height.
`
.thread-grid { display: flex; flex-direction: column; gap: 16px; }
.thread-messages { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.status-rail { display: none; }
.panel.expanded .thread-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 210px;
  gap: 28px;
  align-items: start;
}
.panel.expanded .status-rail {
  display: block;
  padding-left: 18px;
  border-left: 1px solid var(--c-line);
}
.thread-meta {
  font-size: 11px; color: var(--c-ink-2);
  display: flex; align-items: center; gap: 8px;
}
.fix-steps { list-style: none; margin: 0; padding: 12px 4px; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); }
.fix-steps li { position: relative; display: flex; flex-direction: column; align-items: center; gap: 6px; font-size: 11px; line-height: 1.3; text-align: center; color: var(--c-ink-2); }
.fix-steps li + li::before { content: ""; position: absolute; top: 9px; right: calc(50% + 13px); width: calc(100% - 26px); height: 2px; background: var(--c-line-2); }
.fix-steps li.done + li::before { background: var(--c-green); }
.fix-dot { width: 20px; height: 20px; box-sizing: border-box; border-radius: 999px; border: 2px solid var(--c-line-2); display: grid; place-items: center; color: var(--c-bg); }
.fix-dot svg { width: 11px; height: 11px; }
.fix-steps .done .fix-dot { background: var(--c-green); border-color: var(--c-green); }
.fix-steps .now { color: var(--c-ink); font-weight: 600; }
.fix-steps .now .fix-dot { border-color: var(--c-green); }
.fix-steps .now .fix-dot::after { content: ""; width: 8px; height: 8px; border-radius: 999px; background: var(--c-green); animation: crumb-pulse 1.4s ease-in-out infinite; }
@keyframes crumb-pulse { 50% { transform: scale(0.55); opacity: 0.55; } }
.status-note {
  margin: 0; padding: 10px 12px;
  border: 1px solid var(--c-line-2); border-radius: var(--r-lg);
  font-size: 13px; line-height: 1.5; color: var(--c-ink);
  white-space: pre-wrap; overflow-wrap: anywhere;
}
.status-note strong { font-weight: 600; }
.msg {
  border-radius: var(--r-lg);
  padding: 10px 13px 11px;
  background: var(--c-surface-2);
  max-width: 88%;
  align-self: flex-end;
}
.msg.vendor { background: var(--c-brand-soft, var(--c-accent-soft)); color: var(--c-ink); align-self: flex-start; }
.panel.expanded .msg { max-width: none; align-self: stretch; }
.event-inline { align-self: center; text-align: center; font-size: 11.5px; color: var(--c-ink-2); text-wrap: pretty; max-width: 90%; }
.event-inline .event-reason { display: block; border: 0; padding: 2px 0 0; margin: 0; font-style: normal; }
.event-inline.sent { margin: 0; }
.panel.expanded .event-inline:not(.sent) { display: none; }
.msg .meta { display: flex; align-items: center; gap: 8px; margin-bottom: 7px; font-size: 11px; color: var(--c-ink-2); }
.msg .meta .avatar { display: none; }
.msg.vendor .meta { color: var(--c-ink-2); }
.msg .meta .when { margin-left: auto; white-space: nowrap; }
.msg .avatar {
  width: 24px; height: 24px; border-radius: 999px;
  background: var(--c-line-2); color: var(--c-ink);
  display: grid; place-items: center; font-size: 10px; font-weight: 600;
}
.msg.vendor .avatar { background: var(--c-accent-ink); color: #FFFFFF; }
.msg p { margin: 0; font-size: 13.5px; line-height: 1.55; white-space: pre-wrap; }
.rail-close { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--c-line); }
.rail-close-btn { width: 100%; justify-content: center; }
textarea.field.reply-box { flex: 1; min-height: 0; max-height: 160px; resize: none; overflow-y: auto; }
.foot .row.reply-row { align-items: flex-end; }
/* As tall as the one-line reply box, so all three share a center line. */
.foot .reply-row button { height: 42px; }
.foot .reply-row button.ghost { width: 42px; }

.rail-heading {
  font-size: 11px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--c-ink-2);
  font-weight: 600;
  margin-bottom: 12px;
}
.event {
  display: grid;
  grid-template-columns: 14px 1fr auto;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
}
.event-dot { width: 8px; height: 8px; border-radius: 999px; }
.event-label { font-size: 12px; color: var(--c-ink); }
.event-age { font-size: 11px; color: var(--c-ink-2); white-space: nowrap; }
.event-reason {
  grid-column: 2 / -1;
  font-size: 11px;
  line-height: 1.5;
  color: var(--c-ink-2);
  font-style: italic;
  padding: 4px 0 2px 8px;
  border-left: 1px solid var(--c-line-2);
  margin-left: -2px;
  margin-top: 2px;
}
` +
// The public roadmap (Now / Next / Later, then Recently shipped), each card
// with its status; What's new as a plain list of entries; email settings as
// switches.
`
.rm-board { display: flex; flex-direction: column; gap: 18px; }
.rm-col { display: flex; flex-direction: column; gap: 8px; }
.rm-col-head {
  font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase;
  color: var(--c-ink-2);
}
.rm-results { display: flex; flex-direction: column; gap: 8px; }
.rm-card {
  border: 1px solid var(--c-line); border-radius: var(--r-lg);
  padding: 11px 13px; background: var(--c-bg);
  display: flex; flex-direction: column; gap: 6px;
}
.rm-card-top { display: flex; align-items: center; gap: 8px; }
.rm-name { font-size: 13.5px; font-weight: 500; color: var(--c-ink); flex: 1; line-height: 1.4; }
.rm-desc { margin: 0; font-size: 12.5px; line-height: 1.5; color: var(--c-ink-2); }
.rm-follow {
  appearance: none; flex-shrink: 0;
  background: transparent; border: 1px solid var(--c-line-2);
  border-radius: 999px; padding: 4px 11px;
  font: inherit; font-size: 12px; font-weight: 500; color: var(--c-ink-2);
  cursor: pointer;
  transition: background 120ms var(--ease), color 120ms var(--ease), border-color 120ms var(--ease);
}
.rm-follow:hover { background: var(--c-surface-2); color: var(--c-ink); }
.rm-follow.on { background: var(--c-accent-soft); border-color: var(--c-accent); color: var(--c-accent-ink); }
.rm-meta { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--c-ink-2); }

.news-list { display: flex; flex-direction: column; }
.news-entry { display: flex; flex-direction: column; gap: 4px; padding: 14px 2px; }
.news-entry:first-child { padding-top: 2px; }
.news-entry + .news-entry { border-top: 1px solid var(--c-line); }
.news-top { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--c-ink-2); }
.news-title { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.4; letter-spacing: -0.01em; color: var(--c-ink); overflow-wrap: anywhere; }
.news-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin-top: 2px; font-size: 12px; }
.news-meta a { color: var(--c-ink); text-decoration: underline; text-underline-offset: 2px; }
.news-version { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--c-line); color: var(--c-ink-2); }
.news-body { margin: 0; font-size: 13px; line-height: 1.55; color: var(--c-ink-2); white-space: pre-wrap; overflow-wrap: anywhere; }

.set-row { display: flex; align-items: center; gap: 12px; padding: 11px 0; }
.set-row + .set-row { border-top: 1px solid var(--c-line); }
.set-label { flex: 1; min-width: 0; font-size: 13.5px; font-weight: 500; color: var(--c-ink); }
.set-sub { font-size: 11.5px; color: var(--c-ink-2); line-height: 1.4; }
.set-row.disabled { opacity: 0.5; }
.sw {
  flex-shrink: 0;
  width: 38px; height: 22px; border-radius: 999px;
  background: var(--c-ink-3); border: 0; cursor: pointer; padding: 0;
  position: relative; transition: background 160ms var(--ease);
}
.sw::after {
  content: ""; position: absolute; top: 2px; left: 2px;
  width: 18px; height: 18px; border-radius: 999px; background: #fff;
  box-shadow: 0 1px 2px rgba(24, 35, 29, 0.3); transition: transform 160ms var(--ease);
}
/* A clear layer stretches the 22px-high track to a 24px target, per WCAG 2.5.8. */
.sw::before { content: ""; position: absolute; inset: -1px 0; }
.sw.on { background: var(--c-brand, var(--c-accent-ink)); }
.sw.on::after { transform: translateX(16px); }
.sw:disabled { cursor: default; }
` +
// Settings: the menu, then for account admins the account's teammates, and its Slack or Teams channel.
`
.menu { display: flex; flex-direction: column; gap: 8px; }
.menu-row {
  appearance: none; background: var(--c-bg); cursor: pointer; text-align: left;
  border: 1px solid var(--c-line); border-radius: var(--r-lg);
  display: flex; align-items: center; gap: 8px; min-height: 46px; padding: 0 14px;
  font: inherit; font-size: 13.5px; font-weight: 500; color: var(--c-ink);
  transition: background 120ms var(--ease), border-color 120ms var(--ease);
}
.menu-row:hover { background: var(--c-surface-2); border-color: var(--c-line-2); }
.menu-row span { flex: 1; }
.menu-row svg { width: 14px; height: 14px; color: var(--c-ink-2); transform: scaleX(-1); }
.panel.wide .menu-row svg { display: none; }
.menu-row[aria-current="true"] { border-color: var(--c-brand, var(--c-accent)); box-shadow: 0 0 0 3px var(--c-brand-soft, var(--c-accent-soft)); }
.channels { display: flex; flex-direction: column; gap: 10px; }
.channels .primary { align-self: flex-start; }
.channels:not(:has(.field:not(:placeholder-shown))) .primary { display: none; }
.members { display: flex; flex-direction: column; gap: 8px; }
.member-row { display: flex; align-items: center; gap: 10px; }
.member-avatar {
  width: 28px; height: 28px;
  border-radius: 999px;
  background: var(--c-line-2);
  color: var(--c-ink);
  display: grid; place-items: center;
  font-size: 10px; font-weight: 600;
  flex-shrink: 0;
}
.member-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.25; }
.member-name { font-size: 13px; color: var(--c-ink); font-weight: 500; display: flex; align-items: center; gap: 6px; }
.member-you {
  font-size: 10px; color: var(--c-ink-2); font-weight: 400;
  background: var(--c-surface-2);
  padding: 1px 6px; border-radius: 999px;
}
.member-email { font-size: 11px; color: var(--c-ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.role-pill {
  font-size: 10px;
  color: var(--c-accent-ink);
  background: var(--c-accent-soft);
  padding: 2px 8px; border-radius: 999px;
}
.member-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.member-role {
  font-size: 11px; font-weight: 500; color: var(--c-ink-2);
  background: var(--c-surface-2); border: 1px solid var(--c-line);
  padding: 3px 9px; border-radius: 999px; cursor: pointer;
  transition: background 120ms, color 120ms, border-color 120ms;
}
.member-role:hover { background: var(--c-bg); color: var(--c-ink); border-color: var(--c-line-2); }
.member-role.danger, .member-role.danger:hover { background: var(--c-rust-deep); color: var(--c-bg); border-color: transparent; }
.member-remove {
  width: 26px; height: 26px; border-radius: var(--r-lg);
  background: none; border: 0; cursor: pointer; color: var(--c-ink-2);
  display: grid; place-items: center;
}
.member-remove svg { width: 14px; height: 14px; }
.member-remove:hover { background: var(--c-surface-2); color: var(--c-rust); }
.channel-row { display: flex; align-items: center; gap: 8px; font-size: 12.5px; }
.channel-name { font-weight: 500; color: var(--c-ink); }
.channel-url { flex: 1; min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--c-ink-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
` +
// Phones get a full-screen sheet with 44px targets. The selectors match every
// docked, expanded and open rule above (which set left: 50% at up to 0,5,0).
// iOS zooms in on a focused field under 16px, so touch screens get 16px.
`
@media (max-width: 479px) {
  .panel, .panel.fit, .panel.expanded, :host([data-edge="left"]) .panel,
  :host([data-edge="left"]) .panel.expanded, :host([data-edge="left"]) .panel.expanded.open {
    inset: 0; width: 100%; max-width: none; height: 100vh; height: 100dvh; max-height: none;
    border: 0; border-radius: 0; transform: translateY(12px);
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  }
  .panel.open, .panel.expanded.open,
  :host([data-edge="left"]) .panel.open, :host([data-edge="left"]) .panel.expanded.open { transform: none; }

  .panel.expanded .thread-grid { display: flex; flex-direction: column; align-items: stretch; gap: 16px; }
  .panel.expanded .status-rail { order: -1; padding: 0 0 12px; border-left: 0; border-bottom: 1px solid var(--c-line); }

  .head { padding: 8px; }
  .head [data-act="toggle-expand"] { display: none; }
  .head .brand-mark { margin-left: 8px; }
  .head .back, .head .close, button.ghost, .member-remove, .pending-attachment button { min-width: 44px; min-height: 44px; }
  .tab, .type-btn, button.primary, button.outline, .rm-follow, .member-role, .attachment { min-height: 44px; }
  .err-retry { position: relative; }
  .err-retry::after { content: ""; position: absolute; inset: -15px -4px; }
  .sw::before { content: ""; position: absolute; inset: -11px -3px; }
  .launcher { height: 44px; }
}
@media (pointer: coarse) {
  input.field, textarea.field { font-size: 16px; }
  .foot .reply-row button { height: 45px; }
  .foot .reply-row button.ghost { width: 45px; }
}
` +
// Reduced motion: the shadow root can't see the dashboard's global backstop,
// so the widget carries its own. Nothing slides, scales or shimmers (the
// skeleton goes flat); state changes land at once.
`
@media (prefers-reduced-motion: reduce) {
  *, ::before, ::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
  .skel { background: var(--c-surface-2); }
  .voice-scene * { animation: none !important; }
}

.annot {
  position: fixed; inset: 0; z-index: 2147483647; pointer-events: auto;
  display: flex; flex-direction: column; gap: 12px; padding: 16px;
  background: rgba(24, 35, 29, 0.72);
}
.annot-bar {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  background: var(--c-bg); border-radius: var(--r-lg); padding: 8px 8px 8px 14px;
}
.annot-hint { flex: 1; font-size: 13px; color: var(--c-ink); }
.annot canvas {
  max-width: 100%; max-height: calc(100vh - 100px); align-self: center;
  border-radius: var(--r-md); cursor: crosshair; touch-action: none;
}
`;
