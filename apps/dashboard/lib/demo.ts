// The public read-only demo (CRUMB_DEMO_WORKSPACE, built by `cli.mjs seed-demo`).
// Anyone can open it at /demo as its one viewer; lib/auth refuses every server
// action made from a demo session, so visitors can look but not change.
export function demoSlug(): string | null {
  return process.env.CRUMB_DEMO_WORKSPACE?.trim() || null;
}

export function isDemo(ws: { slug: string }): boolean {
  const slug = demoSlug();
  return !!slug && ws.slug === slug;
}
