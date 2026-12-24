// Where a page's view lives in the URL. An open saved view is `view=<id>`
// alone, so a link to it always opens the view as it is now. Changing anything
// spells the whole state out beside the id, marked `edited=1`, until it is
// saved or undone. With no saved view open, the state is just there.
// Pure and client-safe.

export type Page = "roadmap" | "inbox";
export type Audience = "everyone" | "some" | "me";
export type SavedView = {
  id: string;
  name: string;
  /** The page's own query, in its one canonical form. */
  query: string;
  audience: Audience;
  /** workspace_users ids, for "some". Empty for someone who can't change the view. */
  people: string[];
  /** The person looking may change, share and delete it. */
  mine: boolean;
};
/** A page's query with defaults and junk left out, in one order. */
export type Canon = (search: string | URLSearchParams) => string;

export const PATH: Record<Page, string> = { roadmap: "/initiatives", inbox: "/inbox" };

/** What the URL asks for: the saved view it names (when this person can open it), and the page's params. */
export function readUrl(search: string | URLSearchParams, views: readonly SavedView[]): { view: SavedView | null; missing: boolean; params: URLSearchParams } {
  const p = new URLSearchParams(search);
  const id = p.get("view");
  const edited = p.get("edited") === "1";
  p.delete("view");
  p.delete("edited");
  const view = id ? views.find(v => v.id === id) ?? null : null;
  if (view && !edited) {
    // Params the view says nothing about (compose=1) stay.
    const out = new URLSearchParams(view.query);
    for (const [k, v] of p) if (!out.has(k)) out.append(k, v);
    return { view, missing: false, params: out };
  }
  return { view, missing: !!id && !view, params: p };
}

/** The URL for `params` with `view` open. `canon` says whether they still are that view. */
export function writeUrl(params: URLSearchParams, view: SavedView | null, canon: Canon): string {
  if (!view) return params.toString();
  if (canon(params) === canon(view.query)) return `view=${view.id}`;
  const out = new URLSearchParams({ view: view.id, edited: "1" });
  for (const [k, v] of params) out.append(k, v);
  return out.toString();
}
