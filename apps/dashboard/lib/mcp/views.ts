import "server-only";
import type { Session } from "@/lib/auth";
import { loadViews } from "@/lib/views/db";
import { opsFor, type Field } from "@/lib/views/query";
import type { Page, SavedView } from "@/lib/views/url";
import { bad, text } from "./app-session";

/** The one of `rows` with this id or name. Names may repeat across people, so two of them ask for the id. */
export function named<T extends { id: string; name: string }>(rows: T[], who: unknown, what: string): T {
  const q = (text(who) ?? bad(`${what} is required`)).toLowerCase();
  const hits = rows.filter(r => r.id === q || r.name.trim().toLowerCase() === q);
  if (hits.length > 1) bad(`${hits.length} are named "${String(who)}". Pass one of these ids: ${hits.map(r => r.id).join(", ")}.`);
  return hits[0] ?? bad(`No ${what} "${String(who)}" that you can open. ${rows.length ? `There are: ${rows.slice(0, 30).map(r => r.name).join(", ")}.` : "There are none yet."}`);
}

export const findView = async (s: Session, page: Page, who: unknown): Promise<SavedView> => named(await loadViews(s, page), who, "view");

/** What a page's filter can ask, in the words readCond takes. */
export const fieldsOut = (fields: readonly Field[], arrHidden: boolean) => fields.filter(f => !(f.arr && arrHidden)).map(f => ({
  field: f.label, ops: opsFor(f.kind).map(o => o.value),
  ...(f.options ? { values: f.options.slice(0, 40).map(o => o.label), ...(f.options.length > 40 ? { more_values: f.options.length - 40 } : {}) } : {}),
}));
