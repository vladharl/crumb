// The stock dot color, stored for every workspace that never picked one. It
// shows as the logo's tomato, so no migration has to touch the picked colors.
// The widget has the same rule (STOCK_DOT in apps/widget/src/widget.ts).
const STOCK_DOT = "#2F5BFF";

export const brandDot = (accent: string): string =>
  accent.trim().toUpperCase() === STOCK_DOT ? "#CF470D" : accent;
