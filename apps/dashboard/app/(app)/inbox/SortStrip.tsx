"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Btn, Card } from "@crumb/ui";
import { Info } from "../insights/charts";

/**
 * One line for everything Crumb couldn't place by itself: messages with no
 * known customer, and app reviews and posts. "Sort them" opens the lists.
 */
export function SortStrip({ count, children }: { count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (location.hash === "#sort") setOpen(true); }, []);
  if (count === 0) return null;
  return (
    <>
      <Card id="sort" className="sort-strip">
        <span className="text-sm fw-med">
          {count} new {count === 1 ? "message" : "messages"} to sort{" "}
          <Info label="What needs sorting">Messages and reviews Crumb could not place by itself. Sorting one makes it a request or adds it to one.</Info>
        </span>
        <Btn sm aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Close" : count === 1 ? "Sort it" : "Sort them"}</Btn>
      </Card>
      {open && children}
    </>
  );
}
