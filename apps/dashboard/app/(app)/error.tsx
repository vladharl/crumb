"use client";

import { useEffect, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PageHead } from "@crumb/ui";
import { useIsDemo } from "@/components/demo-context";

// A page under the app shell threw. The topbar stays usable; this replaces only
// the page body. Logs only the digest, which matches the server's log line.
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const demo = useIsDemo();

  useEffect(() => {
    if (error.digest) console.error(`Crumb page error, digest ${error.digest}`);
  }, [error.digest]);

  // reset() alone re-renders the same failed server payload; refresh fetches a
  // fresh one first, and the transition swaps both in together.
  const retry = () => startTransition(() => { router.refresh(); reset(); });

  // The demo refuses every change (lib/auth), and production hides the
  // error's message, so in the demo any failure here is shown as that.
  if (demo) {
    return (
      <>
        <PageHead
          crumb="Read-only demo"
          title="Changes aren't saved in the demo"
          lede="Look around as much as you like. To change settings and try it with your own customers, start a free workspace."
        />
        <div className="row gap-2">
          <a href="/signup" className="btn primary" style={{ textDecoration: "none" }}>Start free</a>
          <button type="button" className="btn" onClick={retry} disabled={pending}>
            {pending ? "Going back…" : "Back to the page"}
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <PageHead
        crumb="Something went wrong"
        title="This page didn't load"
        lede="Try again in a moment, or head back to the inbox."
      />
      <div className="row gap-2">
        <button type="button" className="btn primary" onClick={retry} disabled={pending}>
          {pending ? "Trying again…" : "Try again"}
        </button>
        <Link href="/inbox" className="btn" style={{ textDecoration: "none" }}>Back to inbox</Link>
      </div>
    </>
  );
}
