// The widget's own icons, in the same style as the dashboard's: a thin line
// with square ends and sharp corners. Drawn here, not imported, so the widget
// stands on its own.

const icon = (d: string, strokeWidth = 1.3) =>
  `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" aria-hidden="true"><path d="${d}"/></svg>`;

export const CHAT_ICON = icon("M2 2h12v10H7l-3 2.4V12H2z");

export const ICONS = {
  bug:      icon("M5 6h6v4.5a3 3 0 0 1-6 0zM5.8 6V4.8a2.2 2.2 0 0 1 4.4 0V6M2 5.5 5 7M2 9.5h3M2 13.5l3.2-1.8M14 5.5 11 7M14 9.5h-3M14 13.5l-3.2-1.8"),
  idea:     icon("M6 11v-1C5 9 3.7 7.9 3.7 5.8a4.3 4.3 0 0 1 8.6 0C12.3 7.9 11 9 10 10v1zM6 13.7h4"),
  question: icon("M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM6 6.4a2 2 0 1 1 3 1.7L8 9v1M8 11.2v1.5"),
  send:     icon("M1.8 7.7 14 2l-3.7 12-2.7-5.2zM7.6 8.8 14 2", 1.5),
  x:        icon("M3 3l10 10M13 3 3 13"),
  check:    icon("M2.5 8.4 6.3 12l7.3-7.6", 1.8),
  plus:     icon("M8 2.5v11M2.5 8h11", 1.5),
  back:     icon("M10.3 3.5 5.8 8l4.5 4.5"),
  expand:   icon("M9 2.5h4.5V7M13.5 2.5 8.7 7.3M7 13.5H2.5V9M2.5 13.5l4.8-4.8"),
  collapse: icon("M13.5 7H9V2.5M9 7l4.8-4.8M2.5 9H7v4.5M7 9l-4.8 4.8"),
  attach:   icon("M13.3 7.4 7.8 12.9a3 3 0 0 1-4.24-4.24L9.3 2.9a2 2 0 0 1 2.83 2.83L6.3 11.2"),
  screen:   icon("M1.7 2.7h12.6v8.6H1.7zM8 11.3v2.6M5 13.9h6"),
  mic:      icon("M8 1.5a2.3 2.3 0 0 0-2.3 2.3v4a2.3 2.3 0 0 0 4.6 0v-4A2.3 2.3 0 0 0 8 1.5zM3.3 7.5a4.7 4.7 0 0 0 9.4 0M8 12.2v2.3M5.3 14.5h5.4"),
  settings: icon("M1.3 5H9M11.7 5h3M1.3 11h3M7 11h7.7M10.3 1.7v6.6M5.7 7.7v6.6"),
  trash:    icon("M2.5 4.3h11M6 4.3V2h4v2.3M4 4.3l.6 9.7h6.8l.6-9.7"),
  alert:    icon("M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM8 4.5v4.7M8 10.8v1.5"),
};
