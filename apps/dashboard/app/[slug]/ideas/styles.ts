// The ideas pages' own styles, inlined like the public shell's.
export const PORTAL_CSS = `
.portal-post > summary, .portal-signin > summary { list-style: none; display: inline-flex; }
.portal-post > summary::-webkit-details-marker, .portal-signin > summary::-webkit-details-marker { display: none; }
.portal-post, .portal-signin { padding: 16px; }
/* The board menu opens below the form: let it out of the card. */
.portal-post, .portal-post::details-content { overflow: visible; }
.portal-post:not([open]), .portal-signin:not([open]) { padding: 0; border: 0; background: none; box-shadow: none; }
.portal-row { display: grid; grid-template-columns: 52px minmax(0, 1fr); gap: 14px; padding: 16px 0; border-top: var(--border); align-items: start; }
.portal-row:first-child { border-top: 0; }
.portal-row h2 { font-size: var(--fs-lg); line-height: 1.3; margin: 0; }
.portal-row h2 a { color: inherit; text-decoration: none; }
.portal-row h2 a:hover { text-decoration: underline; }
.portal-vote { display: flex; flex-direction: column; align-items: center; gap: 2px; width: 52px; padding: 8px 0; border: var(--border); border-radius: var(--r-lg, 8px); background: var(--cream-soft, #fff); color: var(--text); font-weight: 600; font-size: var(--fs-md); cursor: pointer; font-variant-numeric: tabular-nums; }
.portal-vote.on { background: var(--text); color: var(--cream); border-color: var(--text); }
.portal-vote:focus-visible { outline: 2px solid var(--ember, #CF470D); outline-offset: 2px; }
.portal-meta { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; font-size: var(--fs-xs); color: var(--mute); }
.portal-status { display: inline-flex; padding: 2px 8px; border-radius: 999px; background: var(--cream-2, #F1F0E8); color: var(--text); font-weight: 500; }
.portal-status.planned { background: #E6EEDB; color: #1D5540; }
.portal-status.progress { background: #FFF6D6; color: #6E5410; }
.portal-status.shipped { background: #E5F5EC; color: #245C3D; }
.portal-match { display: flex; gap: 10px; align-items: center; padding: 8px 10px; border: var(--border); border-radius: 8px; color: inherit; text-decoration: none; font-size: var(--fs-sm); }
.portal-match:hover { background: var(--cream-2, #F1F0E8); }
.portal-match-votes { min-width: 28px; text-align: center; font-weight: 600; font-variant-numeric: tabular-nums; }
.link-btn { background: none; border: 0; padding: 0; color: inherit; text-decoration: underline; cursor: pointer; font: inherit; }
.portal-comment { padding: 14px 0; border-top: var(--border); }
.portal-team { display: inline-flex; padding: 1px 6px; border-radius: 999px; background: var(--text); color: var(--cream); font-size: 10px; font-weight: 600; letter-spacing: .04em; }
@media (max-width: 560px) {
  .portal-row { grid-template-columns: 44px minmax(0, 1fr); gap: 10px; }
  .portal-vote { width: 44px; }
  .portal-controls > * { flex: 1 1 100%; }
  .portal-controls .dd, .portal-controls .dd > button { width: 100%; }
}
`;
