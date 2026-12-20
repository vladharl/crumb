import { withAccountFilters, type AccountFilters } from "./account-filters";
// The product map's URL state, shared by the server page and the client
// controls so both build the same links. Pure.

import { OPEN_STATUSES, type Status } from "@crumb/ui";
import type { RangeKey } from "./areas-range";

export type MapView = "nested" | "org" | "radial";
export type SizeBy = "arr" | "count";

// The statuses the filter offers, in pipeline order. Duplicates are merged
// away and "resolved" is the customer's own close, so neither is offered.
export const MAP_STATUSES: Status[] = ["open", "review", "planned", "progress", "deferred", "shipped", "declined"];

export type MapState = {
  v: MapView;
  by: SizeBy;
  /** null: the default, every open status. */
  s: string[] | null;
  t: RangeKey;
  from?: string;
  to?: string;
  area?: string | null;
  /** ARR band and custom-field filters (lib/account-filters). */
  acct?: AccountFilters;
};

export const isDefaultStatuses = (s: readonly string[]) =>
  s.length === OPEN_STATUSES.size && s.every((x) => OPEN_STATUSES.has(x));

export function mapHref(st: MapState): string {
  const p: string[] = [];
  if (st.v !== "nested") p.push(`v=${st.v}`);
  if (st.by !== "arr") p.push(`by=${st.by}`);
  if (st.s && !isDefaultStatuses(st.s)) p.push(`s=${MAP_STATUSES.filter((x) => st.s!.includes(x)).join(",")}`);
  if (st.t === "custom") {
    if (st.from) p.push(`from=${st.from}`);
    if (st.to) p.push(`to=${st.to}`);
  } else if (st.t !== "all") p.push(`t=${st.t}`);
  if (st.area) p.push(`area=${encodeURIComponent(st.area)}`);
  if (st.acct) { const q = withAccountFilters(new URLSearchParams(), st.acct).toString(); if (q) p.push(q); }
  return p.length ? `/areas?${p.join("&")}` : "/areas";
}
