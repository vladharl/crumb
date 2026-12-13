import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Inter, JetBrains_Mono } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";

// Inter carries all working text. Italic is a real face here (loaded below), not
// a synthesized shear — the display face is never set in italic, so every italic in the
// app (the workspace tag, quoted replies, the .italic util) resolves to Inter's
// true italic. 700 was dropped: nothing rendered it but a single arrow glyph;
// 600 is the heaviest weight the design uses.
const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  style: ["normal", "italic"],
  variable: "--font-body-loaded",
  display: "swap",
});

const jbMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono-loaded",
  display: "swap",
});

// Plus Jakarta Sans: the display face (headings, wordmark, KPI numerals) in the
// Bento pastel look. Self-hosted from app/fonts (OFL, latin subset from
// Fontsource): fetching it from Google Fonts at build time failed now and then
// on the production host. 600 for headings, 800 for the big numerals.
const jakarta = localFont({
  src: [
    { path: "./fonts/plus-jakarta-sans-600.woff2", weight: "600", style: "normal" },
    { path: "./fonts/plus-jakarta-sans-700.woff2", weight: "700", style: "normal" },
    { path: "./fonts/plus-jakarta-sans-800.woff2", weight: "800", style: "normal" },
  ],
  variable: "--font-display-loaded",
  display: "swap",
});

// Each page names itself ("Inbox", "FB-12 · Export to CSV") and the template
// adds the product, so a row of open tabs reads as places, not one tagline.
export const metadata: Metadata = {
  title: { template: "%s · Crumb", default: "Crumb" },
  description: "Open-source B2B feedback platform. Embed, triage, ship, notify.",
};

// viewport-fit=cover lets the ground bleed under the notch / home
// indicator; the safe-area insets the app honors (topbar, nav sheet, toasts,
// bottom sheets) keep controls clear of them. initialScale without maximumScale
// so pinch-zoom stays available (accessibility).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#FAFAF7",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${jbMono.variable} ${jakarta.variable}`}>
      <body>{children}</body>
    </html>
  );
}
