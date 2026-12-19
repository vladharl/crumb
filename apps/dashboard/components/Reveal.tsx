import type { ReactNode } from "react";

/**
 * Skeleton handoff. Wrap what a Suspense boundary streams in, so the tile
 * that replaces a skeleton is swept in left to right, the way the shimmer
 * moves, instead of swapping in at once. The wrapper is display: contents,
 * so it adds no box to the page's grid or flex layout; globals.css animates
 * its children (.reveal > *).
 */
export function Reveal({ children }: { children: ReactNode }) {
  return <div className="reveal">{children}</div>;
}
