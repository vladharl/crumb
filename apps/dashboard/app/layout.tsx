import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./globals.css";
import { SegGlide } from "@/components/SegGlide";
import { ToastProvider } from "@/components/toast";

// Inter carries all working text. Italic is a real face here (loaded below), not
// a synthesized shear — the display face is never set in italic, so every italic in the
// app (the workspace tag, quoted replies, the .italic util) resolves to Inter's
// true italic. 700 was dropped: nothing rendered it but a single arrow glyph;
// 600 is the heaviest weight the design uses.
// Self-hosted from app/fonts (OFL, latin subset from Fontsource), like Plus
// Jakarta below: a Google Fonts fetch at build time failed CI now and then.
const inter = localFont({
  src: [
    { path: "./fonts/inter-400.woff2", weight: "400", style: "normal" },
    { path: "./fonts/inter-400-italic.woff2", weight: "400", style: "italic" },
    { path: "./fonts/inter-500.woff2", weight: "500", style: "normal" },
    { path: "./fonts/inter-500-italic.woff2", weight: "500", style: "italic" },
    { path: "./fonts/inter-600.woff2", weight: "600", style: "normal" },
    { path: "./fonts/inter-600-italic.woff2", weight: "600", style: "italic" },
  ],
  variable: "--font-body-loaded",
  display: "swap",
});

const jbMono = localFont({
  src: [
    { path: "./fonts/jetbrains-mono-400.woff2", weight: "400", style: "normal" },
    { path: "./fonts/jetbrains-mono-500.woff2", weight: "500", style: "normal" },
  ],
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
  themeColor: "#FAF9F4",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${inter.variable} ${jbMono.variable} ${jakarta.variable}`}>
      <body><ToastProvider whenNeeded>{children}</ToastProvider><SegGlide /></body>
    </html>
  );
}
