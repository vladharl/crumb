"use client";

import { useSyncExternalStore } from "react";
import { formatDate, formatDateTime } from "@/lib/timefmt";

const never = () => () => {};

/**
 * A date in the reader's own time zone. The server doesn't know that zone, so
 * the first paint reads the calendar in UTC on both sides and the reader's day
 * follows right after. Plain formatDate in a client component would differ
 * between the two near midnight, and React then draws the whole page again.
 */
export function LocalDate({ at, time = false, className }: { at: string | Date; time?: boolean; className?: string }) {
  const here = useSyncExternalStore(never, () => true, () => false);
  const say = time ? formatDateTime : formatDate;
  return <time className={className} dateTime={new Date(at).toISOString()}>{say(at, { utc: !here })}</time>;
}
