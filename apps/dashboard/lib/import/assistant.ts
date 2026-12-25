// Requests an AI assistant brings in over MCP: it read them somewhere (HubSpot
// tickets, a sheet, meeting notes) and hands them over. Pure: checks the rows
// and turns them into the plan every import writes (lib/import/write-plan).
//
// Each row names its record in the other tool, by id or by link. That is what
// keeps a second run, or the same row twice, from making a second request.

import { createHash } from "node:crypto";
import { FREE_MAIL } from "@/lib/account-match";
import type { VendorStatus } from "@crumb/ui";
import type { ImportPlan, PlannedArea, PlannedInitiative } from "./productboard";

export type AssistantRow = {
  title: string; body?: string; type?: "bug" | "idea" | "question"; status?: VendorStatus;
  customer?: string; person_email?: string; person_name?: string;
  id?: string; url?: string; created_at?: string; roadmap_item?: string; product_area?: string;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "unknown";
const fromDomain = (d: string) => { const root = d.split(".")[0]!; return root.charAt(0).toUpperCase() + root.slice(1); };
/** item_records.record_id holds 32 characters, and other tools' ids are of any length. */
export const recordKey = (tool: string, id: string) => createHash("sha256").update(`${tool.toLowerCase()}\n${id}`).digest("hex").slice(0, 32);

export function planAssistant(tool: string, rows: AssistantRow[]): { plan: ImportPlan; errors: string[] } {
  const errors: string[] = [];
  const areas: PlannedArea[] = [], initiatives: PlannedInitiative[] = [];
  const plan: ImportPlan = { areas, initiatives, requests: [], accounts: [], skipped: { noTitle: 0, archived: 0 } };
  const accounts = new Set<string>();
  rows.forEach((r, i) => {
    const no = (why: string) => { errors.push(`Request ${i + 1}: ${why}`); };
    const t = (v: string | undefined, max: number) => (v ?? "").trim().slice(0, max);
    const title = t(r.title, 300), email = t(r.person_email, 320).toLowerCase(), url = t(r.url, 2000), id = t(r.id, 500) || url;
    if (!title) return no("title is empty.");
    if (!id) return no("give its id or url in the tool it came from, so it can't come in twice.");
    if (url && !/^https?:\/\/\S+$/i.test(url)) return no("url must start with https://.");
    if (email && !EMAIL_RE.test(email)) return no(`"${email}" isn't an email address.`);
    if (r.created_at && Number.isNaN(Date.parse(r.created_at))) return no("created_at isn't a date.");
    const domain = email.split("@")[1];
    const company = t(r.customer, 200) || (domain && !FREE_MAIL.has(domain) ? fromDomain(domain) : "");
    if (!company) return no(email ? "name the customer: that address is a personal one." : "name the customer, or give the person's work email.");
    accounts.add(company);

    const areaName = t(r.product_area, 80);
    const areaKey = areaName ? areaName.toLowerCase() : null;
    if (areaKey && !areas.some(a => a.key === areaKey)) areas.push({ key: areaKey, name: areaName, parentKey: null });
    const initName = t(r.roadmap_item, 200);
    const featureId = initName ? initName.toLowerCase() : null;
    if (featureId && !initiatives.some(x => x.featureId === featureId)) initiatives.push({ featureId, name: initName, description: "", status: "open", areaKey });

    plan.requests.push({
      noteId: id, title, body: (r.body ?? "").trim().slice(0, 20_000),
      // No address: one stand-in contact per company, never emailed.
      email: email || `import+${slug(company)}@import.invalid`,
      author: t(r.person_name, 200), company, featureId,
      areaKey, status: r.status ?? "open", url: url || null, createdAt: r.created_at ?? null, type: r.type ?? "idea",
      record: { tool, key: recordKey(tool, id) },
    });
  });
  plan.accounts = [...accounts];
  return { plan, errors };
}
