"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Btn, Card } from "@crumb/ui";
import { Info } from "../insights/charts";

/** One line on All feedback: reviews and posts no request carries yet. The button opens them. */
export function SortStrip({ count, children }: { count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (location.hash === "#sort") setOpen(true); }, []);
  if (count === 0) return null;
  return (
    <>
      <Card id="sort" className="sort-strip">
        <span className="text-sm fw-med">
          {count} {count === 1 ? "review or post isn't" : "reviews and posts aren't"} on a request yet{" "}
          <Info label="Why add them to a request">A review on a request counts as evidence for it. Nobody waits for an answer here.</Info>
        </span>
        <Btn sm aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Close" : "Go through them"}</Btn>
      </Card>
      {open && children}
    </>
  );
}
