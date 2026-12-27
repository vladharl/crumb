import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PageFirstActions } from "./build-plugins/page-first-actions.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Build-time edition. `community` (default, self-host) excludes cloud-only
// code; `cloud` keeps it. CRUMB_EDITION is a BUILD concern (what compiles in);
// CRUMB_TIER stays a RUNTIME concern (behaviour within the cloud edition).
const EDITION = (process.env.CRUMB_EDITION ?? "community").toLowerCase();
const IS_CLOUD = EDITION === "cloud";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: "standalone",
  // The build checks the app's types only. The tests read folders that the
  // Docker image leaves out, and `tsc --noEmit` checks them on GitHub.
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // The app has no next/image, so its resizing address (/_next/image) stays shut.
  images: { unoptimized: true },
  // Trace workspace packages from the monorepo root so the standalone bundle
  // includes @crumb/ui, @crumb/db, drizzle-orm, postgres, etc.
  experimental: {
    // Compile the server, edge and browser bundles in processes of their own.
    // Next turns this off when there is a `webpack` function below, and then
    // one process holds all three: a 3.8 GB peak, against 2.3 GB with it.
    webpackBuildWorker: true,
    // Going back to a page seen in the last 30 seconds shows it at once, then
    // actions refresh it. Next 15 turned this off by default.
    staleTimes: { dynamic: 30 },
  },
  outputFileTracingRoot: resolve(__dirname, "..", ".."),
  // OCR for health information (lib/privacy/ocr): tesseract.js starts a
  // worker thread from its own files, so it must load from node_modules,
  // not from the webpack bundle. Its wasm core and the English model are
  // read from disk, so the standalone trace must carry them.
  serverExternalPackages: ["tesseract.js", "tesseract.js-core", "@tesseract.js-data/eng"],
  outputFileTracingIncludes: {
    "/api/v1/uploads": [
      "../../node_modules/.pnpm/tesseract.js@*/node_modules/tesseract.js/src/**/*",
      "../../node_modules/.pnpm/tesseract.js-core@*/node_modules/tesseract.js-core/*.{js,wasm}",
      "../../node_modules/.pnpm/@tesseract.js-data+eng@*/node_modules/@tesseract.js-data/eng/4.0.0/*",
    ],
  },
  transpilePackages: ["@crumb/ui", "@crumb/db"],

  // Inlined into client bundles so client components can gate cloud-only UI
  // (e.g. the Billing nav item) at build time.
  env: { NEXT_PUBLIC_CRUMB_EDITION: EDITION },

  // Community build: replace the cloud-only lib wrappers with SDK-free stubs so
  // neither the heavy Stripe SDK NOR the cloud logic itself (Stripe client
  // config, AI prompts + the aistack client) enter the bundle. The stubs mirror
  // the disabled self-host runtime, so every caller compiles + behaves.
  //
  // We use NormalModuleReplacementPlugin, not resolve.alias: Next resolves the
  // `@/*` tsconfig paths via its own JsConfigPathsPlugin, which beats a
  // resolve.alias entry for the same specifier (the alias silently no-ops).
  // NormalModuleReplacementPlugin rewrites the request in `beforeResolve`,
  // before the paths plugin runs, so the swap actually takes effect.
  webpack: (config, { webpack, isServer }) => {
    if (isServer) config.plugins.push(new PageFirstActions());
    if (!IS_CLOUD) {
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/stripe$/,
          resolve(__dirname, "lib/stripe.community.ts"),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/cluster$/,
          resolve(__dirname, "lib/ai/cluster.community.ts"),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/ticket$/,
          resolve(__dirname, "lib/ai/ticket.community.ts"),
        ),
        // New AI features (cloud-only). Each real module imports the aistack /
        // embeddings client; the community stub returns null/false so neither
        // the client nor the prompts enter the self-host bundle.
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/embeddings$/,
          resolve(__dirname, "lib/ai/embeddings.community.ts"),
        ),
        // Signals AI (phase 6): sentiment, aspects, topic names. Cloud only.
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/signals$/,
          resolve(__dirname, "lib/ai/signals.community.ts"),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/triage$/,
          resolve(__dirname, "lib/ai/triage.community.ts"),
        ),
        // Autopilot extraction/relevance gate — cloud-only. The community stub
        // returns "not configured" so the feedback sync lands raw captures.
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/extract-feedback$/,
          resolve(__dirname, "lib/ai/extract-feedback.community.ts"),
        ),
        // Note: lib/ai/dedup.ts is intentionally NOT replaced — it's pure
        // pgvector SQL with no aistack import, and degrades to "no candidates"
        // on self-host (item_embeddings is empty there), so it's bundle-safe.
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/product-map$/,
          resolve(__dirname, "lib/ai/product-map.community.ts"),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/ask$/,
          resolve(__dirname, "lib/ai/ask.community.ts"),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/ask-usage$/,
          resolve(__dirname, "lib/ai/ask-usage.community.ts"),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/reply$/,
          resolve(__dirname, "lib/ai/reply.community.ts"),
        ),
        // Voice note transcription (mobile SDKs). Cloud only.
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/transcribe$/,
          resolve(__dirname, "lib/ai/transcribe.community.ts"),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/voice-ticket$/,
          resolve(__dirname, "lib/ai/voice-ticket.community.ts"),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/summarize$/,
          resolve(__dirname, "lib/ai/summarize.community.ts"),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/replay-summary$/,
          resolve(__dirname, "lib/ai/replay-summary.community.ts"),
        ),
        // Crumb Line's agent (the AI end customers talk to). Cloud only.
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/line$/,
          resolve(__dirname, "lib/ai/line.community.ts"),
        ),
        // The background reviewer (lib/agent). Cloud only.
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/agent$/,
          resolve(__dirname, "lib/ai/agent.community.ts"),
        ),
        // "Fix with AI" (lib/fix). Cloud only.
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/fix$/,
          resolve(__dirname, "lib/ai/fix.community.ts"),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/match-account$/,
          resolve(__dirname, "lib/ai/match-account.community.ts"),
        ),
        // Slack Phase-0 request sizing — cloud-only. The community stub returns
        // null so the Slack events route compiles but posts the "needs Cloud
        // AI" note instead of sizing.
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/ai\/size-request$/,
          resolve(__dirname, "lib/ai/size-request.community.ts"),
        ),
      );
      // Belt-and-suspenders: make the heavy Stripe SDK resolve to an empty
      // module so any stray/direct import (e.g. the webhook route's
      // `import type Stripe from "stripe"`) can never pull it into the
      // community bundle. Cloud builds skip this and resolve it normally.
      // (The AI path needs no alias — it's plain fetch, no SDK to exclude.)
      config.resolve.alias = {
        ...config.resolve.alias,
        stripe: false,
      };
    }
    return config;
  },

  // Security headers applied to every response. These are safe defaults that
  // don't restrict the app's own resource loading:
  //   - HSTS pins https (ignored by browsers over http, so dev is unaffected).
  //   - frame-ancestors 'self' + X-Frame-Options block clickjacking of the
  //     dashboard. The embed widget loads as a <script> on customer sites
  //     (not an iframe of our origin), so this doesn't affect it.
  //   - nosniff, Referrer-Policy, Permissions-Policy are standard hardening.
  //     The microphone is for voice notes in Crumb's own feedback widget.
  // A full script/style CSP is intentionally NOT set here — the UI relies on
  // inline styles + Next's inline hydration, so a strict policy needs nonce
  // wiring + testing (tracked as a follow-up). object-src/base-uri are safe
  // to lock down now.
  async headers() {
    const securityHeaders = [
      { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'" },
    ];
    // The roadmap and changelog embeds (/<slug>/{roadmap,changelog}/embed) are made to be framed on the
    // vendor's own site, so it drops the anti-framing pair and allows any
    // ancestor. It is read-only (no forms), so framing it can't be abused.
    const embedHeaders = [
      ...securityHeaders.filter(h => h.key !== "X-Frame-Options" && h.key !== "Content-Security-Policy"),
      { key: "Content-Security-Policy", value: "frame-ancestors *; base-uri 'self'; object-src 'none'" },
    ];
    // Crumb for Outlook's task pane is framed by Outlook on the web and the
    // new Outlook. Only Microsoft's Office hosts may frame it.
    const outlookHeaders = [
      ...securityHeaders.filter(h => h.key !== "X-Frame-Options" && h.key !== "Content-Security-Policy"),
      {
        key: "Content-Security-Policy",
        value: "frame-ancestors 'self' https://*.office.com https://*.office365.com https://*.outlook.com https://*.live.com https://*.cloud.microsoft https://*.microsoft.com https://*.officeapps.live.com; base-uri 'self'; object-src 'none'",
      },
    ];
    return [
      { source: "/:path((?!.+/(?:roadmap|changelog|talk)/embed$)(?!addins/outlook/).*)", headers: securityHeaders },
      { source: "/addins/outlook/:file*", headers: outlookHeaders },
      { source: "/:slug/roadmap/embed", headers: embedHeaders },
      { source: "/:slug/changelog/embed", headers: embedHeaders },
      // The Crumb Line chat in the talk.js panel. No sign-in inside it.
      { source: "/:slug/talk/embed", headers: embedHeaders },
    ];
  },

  // Retired routes folded into other surfaces:
  //   /notifications → Needs you, "All activity" (feed) + Settings → Notifications (prefs)
  //   /captures      → merged into the Inbox (triage rows)
  async redirects() {
    return [
      { source: "/notifications", destination: "/needs-you?show=activity", permanent: false },
      { source: "/settings/workflow", destination: "/automation", permanent: false },
      { source: "/settings/sources", destination: "/settings/integrations", permanent: false },
      { source: "/signals/alerts", destination: "/automation/alerts", permanent: false },
      { source: "/captures", destination: "/inbox", permanent: false },
    ];
  },
};

export default nextConfig;
