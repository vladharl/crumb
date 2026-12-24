import type { ReactNode, SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

// One family: a thin, exact line with square ends and sharp corners. The
// sidebar's icons are drawn on a 24 grid and the small ones inside pages on 16,
// so the line looks equally thin at the size each is used.

/** A sidebar icon. `accent` is the part that turns tomato on the open page (--ic-accent in globals.css). */
const room = (line: string, accent: string, strokeWidth = 1.65) => (p: IconProps) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} {...p}>
    <path d={line} />
    <path d={accent} style={{ stroke: "var(--ic-accent, currentColor)" }} />
  </svg>
);

/** A small icon inside a page. */
const small = (shape: ReactNode, strokeWidth = 1.3) => (p: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={strokeWidth} {...p}>
    {shape}
  </svg>
);

export const Ic = {
  home: room("M2.5 11 12 3l9.5 8M5 9V20.5H9M19 9V20.5H15", "M9 21.2V14H15V21.2"),
  inbox: room("M3 13.5V20.5H21V13.5M3 13.5H8L9.7 16.5H14.3L16 13.5H21M3 13.5 6 4H18L21 13.5", "M7.7 8.8H16.3"),
  map: room("M8.8 3.5 2.5 5.5V20.5L8.8 18.5 15.2 20.5 21.5 18.5V3.5L15.2 5.5 8.8 3.5V18.5", "M15.2 5.5V20.5"),
  users: room(
    "M9 3.5a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6zM2.5 20.5A6.5 6 0 0 1 15.5 20.5z",
    "M14.3 3.6A3.8 3.8 0 0 1 14.3 11M16.3 14.7A6.5 6 0 0 1 21.5 20.5H17.5",
  ),
  chart: room("M2.5 20.5H21.5M6 17.5V12.5M12 17.5V8", "M18 17.5V3", 1.8),
  flow: room("M3 3H10V10H3zM6.5 10V17.5H14", "M14 14H21V21H14z"),
  settings: room("M2 7.5H13.5M17.5 7.5H22M2 16.5H6.5M10.5 16.5H22", "M15.5 2.5V12.5M8.5 11.5V21.5"),

  pulse: small(<path d="M1.5 8h3L6 4l2.5 8 2-6 1 2h3" />),
  chat: small(<path d="M2 2h12v10H7l-3 2.4V12H2z" />),
  send: small(<path d="M1.8 7.7 14 2l-3.7 12-2.7-5.2zM7.6 8.8 14 2" />),
  bell: small(<path d="M3 12h10l-1.5-2V7a3.5 3.5 0 1 0-7 0v3zM6 14.3h4" />),
  /** Drag from here. */
  grip: small(<path d="M6 3.5h.01M10 3.5h.01M6 8h.01M10 8h.01M6 12.5h.01M10 12.5h.01" strokeLinecap="round" />, 2),
  pencil: small(<path d="M10.7 2.2l3.1 3.1-8.3 8.2h-3v-3zM8.6 4.3l3.1 3.1" />),
  user: small(<path d="M8 2.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM2.5 14a5.5 4.5 0 0 1 11 0z" />),
  plug: small(<path d="M6 1v3.5M10 1v3.5M3.5 4.5h9V8L10 11H6L3.5 8zM8 11v4" />),
  sparkle: small(<path d="M8 1.5 9.7 6.3 14.5 8 9.7 9.7 8 14.5 6.3 9.7 1.5 8 6.3 6.3z" />),
  search: small(<><circle cx="7" cy="7" r="4.7" /><path d="M10.3 10.3 14.5 14.5" /></>),
  filter: small(<path d="M1.5 4h13M4 8h8M6.5 12h3" />),
  plus: small(<path d="M8 2.5v11M2.5 8h11" />),
  check: small(<path d="M2.5 8.4 6.3 12l7.3-7.6" />, 1.5),
  x: small(<path d="M3 3l10 10M13 3 3 13" />),
  copy: small(<path d="M5.5 5.5h9v9h-9zM3.5 10.5h-2v-9h9v2" />),
  link: small(<path d="M7 9a2 2 0 0 1 0-3l2-2a2 2 0 1 1 3 3l-1 1M9 7a2 2 0 0 1 0 3l-2 2a2 2 0 1 1-3-3l1-1" />),
  attach: small(<path d="M13.3 7.4 7.8 12.9a3 3 0 0 1-4.24-4.24L9.3 2.9a2 2 0 0 1 2.83 2.83L6.3 11.2" />),
  chevR: small(<path d="M5.8 3.5 10.3 8l-4.5 4.5" />),
  chevD: small(<path d="M3.5 5.8 8 10.3l4.5-4.5" />),
  more: small(
    <g fill="currentColor" stroke="none">
      <circle cx="3" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="13" cy="8" r="1.4" />
    </g>,
  ),
  bug: small(<path d="M5 6h6v4.5a3 3 0 0 1-6 0zM5.8 6V4.8a2.2 2.2 0 0 1 4.4 0V6M2 5.5 5 7M2 9.5h3M2 13.5l3.2-1.8M14 5.5 11 7M14 9.5h-3M14 13.5l-3.2-1.8" />),
  idea: small(<path d="M6 11v-1C5 9 3.7 7.9 3.7 5.8a4.3 4.3 0 0 1 8.6 0C12.3 7.9 11 9 10 10v1zM6 13.7h4" />),
  q: small(<><circle cx="8" cy="8" r="6.5" /><path d="M6 6.4a2 2 0 1 1 3 1.7L8 9v1M8 11.2v1.5" /></>),
  doc: small(<path d="M3 1.5h6.5L13 5v9.5H3zM9.5 1.5V5H13M5.5 8.3h5M5.5 11.3h5" />),
  // Slack's own mark, not ours to redraw.
  slack: (p: IconProps) => (
    <svg {...p} viewBox="0 0 16 16" fill="currentColor">
      <path d="M5 9.5a1.5 1.5 0 0 1-3 0 1.5 1.5 0 0 1 3 0v0zm0-4a1.5 1.5 0 0 1 0 3H1.5a1.5 1.5 0 0 1 0-3H5zM7 5.5a1.5 1.5 0 0 1-3 0V2a1.5 1.5 0 0 1 3 0v3.5zm0 1A1.5 1.5 0 1 1 7 9.5h3.5a1.5 1.5 0 0 1 0-3H7zM9 6.5a1.5 1.5 0 0 1 3 0v3.5a1.5 1.5 0 0 1-3 0V6.5zm0 4a1.5 1.5 0 1 1 0 3H8a1.5 1.5 0 0 1-1.5-1.5v0a1.5 1.5 0 0 1 1.5-1.5h1z" />
    </svg>
  ),
  lock: small(<path d="M3 7h10v7.5H3zM5 7V5a3 3 0 0 1 6 0v2" />),
  globe: small(<><circle cx="8" cy="8" r="6.5" /><path d="M1.5 8h13M8 1.5c2 2 3 4 3 6.5s-1 4.5-3 6.5c-2-2-3-4-3-6.5s1-4.5 3-6.5z" /></>),
  menu: small(<path d="M2 4h12M2 8h12M2 12h12" />),
};
