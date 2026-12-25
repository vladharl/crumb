import "server-only";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { accounts, accountUsers, db, items, type CustomValues } from "@crumb/db";
import { VENDOR_STATUSES } from "@crumb/ui";
import { setAccountHierarchy } from "@/app/(app)/accounts/[id]/actions";
import { loadHero, loadHierarchy, loadRecap, loadRequesters } from "@/app/(app)/accounts/[id]/load";
import { getPerson, setPersonLang, unblockPerson } from "@/app/(app)/accounts/[id]/people-actions";
import { setAccountArr } from "@/app/(app)/accounts/actions";
import { runAttributeImport } from "@/app/(app)/accounts/import/actions";
import { setCustomValue } from "@/app/(app)/field-values-actions";
import { createAccount, deleteAccount, importAccountsCsv, reassignUser, renameAccount } from "@/app/(app)/settings/account-mapping/actions";
import { importIdeas, previewIdeas } from "@/app/(app)/settings/account-mapping/ideas-actions";
import { clearSampleData } from "@/app/(app)/settings/sample-actions";
import type { Session } from "@/lib/auth";
import type { AttrResult } from "@/lib/account-attributes-db";
import { LEVELS } from "@/lib/account-attributes";
import { arrSourceLabel } from "@/lib/arr-sources";
import { auditAs } from "@/lib/audit-server";
import { coerceValue, displayValue, pruneValues } from "@/lib/custom-fields";
import { listFields } from "@/lib/custom-fields-db";
import { CUSTOMER_LANGS } from "@/lib/email/customer-i18n";
import { hasFeature, integrationsAllowed, slackAllowed, usageAnalyticsAllowed } from "@/lib/entitlements";
import { planAssistant, type AssistantRow } from "@/lib/import/assistant";
import { previewPlan, writeImportPlan } from "@/lib/import/write-plan";
import { accountRiskSignals } from "@/lib/insights/churn";
import { riskReasons, riskWord } from "@/lib/insights/risk-words";
import { listConnections } from "@/lib/integrations/feedback/connections";
import { readDiscord } from "@/lib/integrations/discord-config";
import { can, may } from "@/lib/permissions";
import { accountTopEvents, accountUsageSignals } from "@/lib/usage/signals";
import { revalidatePath } from "next/cache";
import { appTool, bad, CODE, codeOf, inTurn, needCode, ok, text, usd } from "./app-session";

// Customers, their people and their revenue, and bringing them in from
// somewhere else. The assistant may have read them in a tool Crumb isn't
// connected to, so an import can run twice and still make each thing once.

const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const CUSTOMER = { type: "string", description: "The customer's name or id." };
const EMAIL = { type: "string", description: "The person's email." };
const APPLY = { type: "boolean", description: "true writes it. Leave it out for a preview that changes nothing." };
const seesArr = ({ user }: Session) => can(user.perms!, "arr.view");

export async function findCustomer({ workspace }: Session, who: unknown): Promise<{ id: string; name: string }> {
  const q = text(who) ?? bad("customer is required");
  const rows = await db.select({ id: accounts.id, name: accounts.name }).from(accounts)
    .where(and(eq(accounts.workspaceId, workspace.id), UUID.test(q) ? eq(accounts.id, q) : sql`lower(${accounts.name}) = lower(${q})`))
    .orderBy(asc(accounts.createdAt)).limit(5);
  if (rows.length > 1) bad(`${rows.length} customers are named "${q}". Pass one of these ids: ${rows.map(r => r.id).join(", ")}.`);
  return rows[0] ?? bad(`No customer "${q}". list_accounts has their names.`);
}

async function findPerson({ workspace }: Session, email: unknown): Promise<{ id: string; name: string; accountId: string }> {
  const [p] = await db.select({ id: accountUsers.id, name: accountUsers.name, accountId: accountUsers.accountId }).from(accountUsers)
    .where(and(eq(accountUsers.workspaceId, workspace.id), sql`lower(${accountUsers.email}) = lower(${String(email).trim()})`)).limit(1);
  return p ?? bad(`Nobody here has the email ${String(email)}.`);
}

const importer = ({ user }: Session) => {
  if (!may(user, "customers.edit") || !can(user.perms!, "accounts.import")) bad("Your role can't import customer data.");
};

const csv = (v: string) => `"${v.replace(/"/g, '""')}"`;

// The tools a person connects on a Crumb page, and what each then keeps fresh.
const HUB = "/settings/integrations#", ONCE = "/settings/account-mapping";
const CONNECT: Record<string, { at: string; brings: string }> = {
  hubspot: { at: `${HUB}hubspot`, brings: "Customers, and revenue from the field you pick." },
  salesforce: { at: `${HUB}salesforce`, brings: "Customers, revenue, contacts and deals." },
  stripe: { at: `${HUB}stripe`, brings: "Revenue from active subscriptions." },
  intercom: { at: `${HUB}intercom`, brings: "Conversations as requests, and monthly spend as revenue." },
  freshdesk: { at: `${HUB}freshdesk`, brings: "Tickets as requests." },
  gong: { at: `${HUB}gong`, brings: "What customers ask for in calls." },
  slack: { at: `${HUB}slack`, brings: "Messages your team sends to Crumb, and alerts in a channel." },
  github: { at: `${HUB}github`, brings: "Issues as requests, and tickets from requests." },
  discord: { at: `${HUB}discord`, brings: "Posts from your server as requests." },
  canny: { at: ONCE, brings: "One import of ideas and votes, with an API key." },
  aha: { at: ONCE, brings: "One import of ideas and votes, with an API key." },
  productboard: { at: ONCE, brings: "One import of notes and features, with an API token." },
};

async function customerDeletePlan(session: Session, customer: unknown) {
  if (!may(session.user, "customers.edit")) bad("Your role can't manage customers.");
  const c = await findCustomer(session, customer);
  const n = await db.$count(items, and(eq(items.workspaceId, session.workspace.id), eq(items.accountId, c.id)));
  if (n > 0) bad(`${c.name} still has ${n} request${n === 1 ? "" : "s"}. Move its people to another customer (update_person) or delete those first.`);
  const people = await db.$count(accountUsers, and(eq(accountUsers.workspaceId, session.workspace.id), eq(accountUsers.accountId, c.id)));
  return { c, people, code: codeOf("delete_customer", c.id, c.name, people) };
}

export const CUSTOMER_READ_TOOLS = [
  appTool({
    name: "get_customer",
    description: "Everything a customer's page shows: revenue and where it comes from, renewal, risk, requests by status, people, parent and child accounts, custom fields, health and product usage, and an update to send them. Amounts are null when your role hides ARR.",
    input: { properties: { customer: CUSTOMER }, required: ["customer"] },
    async run({ session, args, link }) {
      const { workspace: ws } = session;
      const { id } = await findCustomer(session, args.customer);
      const show = seesArr(session);
      const usageOn = usageAnalyticsAllowed(ws);
      const [hero, tree, people, recap, fields, risk, usage, events] = await Promise.all([
        loadHero(ws.id, id), loadHierarchy(ws.id, id, !show), loadRequesters(ws.id, id), loadRecap(ws.id, id), listFields(ws.id, "account"),
        hasFeature(ws, "ai") ? accountRiskSignals(ws.id, id).then(r => r[0] ?? null) : null,
        usageOn ? accountUsageSignals(ws.id).then(m => m.get(id) ?? null) : null,
        usageOn ? accountTopEvents(id, 6) : [],
      ]);
      const a = hero!.account, gs = a.success?.gainsight, pendo = a.success?.pendo;
      const values = pruneValues(fields, a.customValues as CustomValues);
      return {
        id, name: a.name, page: link(`/accounts/${id}`),
        arr_usd: usd(a.arrCents, show),
        arr_from: show && a.arrCents > 0 ? arrSourceLabel(a.arrSource, a.externalCrmProvider) ?? "typed in by hand" : null,
        since: a.since, renews_on: a.renewalDate,
        risk: risk && risk.riskLevel !== "low" ? { level: riskWord(risk.riskLevel), why: riskReasons(risk) } : null,
        requests: hero!.stats, people_who_wrote: hero!.requesterCount,
        level: tree!.level, parent: tree!.parentId ? (await findCustomer(session, tree!.parentId)).name : null,
        arr_with_children_usd: usd(tree!.rollupArrCents, show),
        children: tree!.children.map(c => ({ id: c.id, name: c.name, level: c.level, arr_usd: usd(c.rollupArrCents, show) })),
        people: people.slice(0, 50).map(p => ({ name: p.name, email: /\.invalid$/i.test(p.email) ? null : p.email, requests: p.count, blocked: p.blocked })),
        more_people: Math.max(0, people.length - 50),
        fields: Object.fromEntries(fields.map(f => [f.label, displayValue(f, values[f.id]) || null])),
        health: gs ? { score: gs.health, label: gs.healthLabel, risk: gs.risk, renewal: gs.renewal } : null,
        pendo: pendo ? { visitors_30d: pendo.visitors30d, active_days_30d: pendo.activeDays30d, nps: pendo.nps, last_visit: pendo.lastVisit } : null,
        usage: usage && usage.eventCount30d > 0 ? { last_active: usage.lastActiveAt, active_people_7d: usage.wau, events_30d: usage.eventCount30d, top: events } : null,
        update_to_send: recap,
      };
    },
  }),
  appTool({
    name: "get_person",
    description: "One person at a customer: email, phone, language, when they were last seen and last wrote, their requests and their recordings.",
    input: { properties: { email: EMAIL }, required: ["email"] },
    async run({ session, args }) {
      const p = await findPerson(session, args.email);
      const { person } = ok(await getPerson(p.id));
      const { id: _id, crumb, requests, replays, ...rest } = person;
      return {
        ...rest, customer: (await findCustomer(session, p.accountId)).name, ...(crumb ? { in_crumb: crumb } : {}),
        requests: requests.map(r => ({ short_id: r.shortId, title: r.title, status: r.status })),
        recordings: replays.map(r => ({ on: r.shortId, started_at: r.startedAt })),
      };
    },
  }),
  appTool({
    name: "list_people",
    description: "Every person with their customer, by email, up to 500 at a time. It is the same list as the Export button, so it needs the right to export and goes in the security log.",
    input: { properties: { customer: { type: "string", description: "Only this customer's people." }, after: { type: "string", description: "next_after from the previous call." } } },
    async run({ session, args }) {
      const { workspace, user } = session;
      if (!can(user.perms!, "data.export")) bad("Your role cannot export data.");
      const only = text(args.customer) ? (await findCustomer(session, args.customer)).id : null;
      const after = text(args.after);
      if (!after) await auditAs(workspace.id, user, { action: "data.exported", target: { type: "export", label: "Customers and people (MCP)" } });
      const rows = await db.select({ customer: accounts.name, email: accountUsers.email, name: accountUsers.name })
        .from(accountUsers).innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
        .where(and(eq(accountUsers.workspaceId, workspace.id), only ? eq(accountUsers.accountId, only) : undefined, after ? gt(accountUsers.email, after) : undefined))
        .orderBy(asc(accountUsers.email)).limit(501);
      return { people: rows.slice(0, 500), next_after: rows.length > 500 ? rows[499]!.email : null };
    },
  }),
  appTool({
    name: "prepare_customer_delete",
    description: "See what deleting a customer would take with it. This deletes nothing. It gives the code that delete_customer needs, and a page where the person can do it instead. A deleted customer can't be brought back, and one that still has requests can't be deleted.",
    input: { properties: { customer: CUSTOMER }, required: ["customer"] },
    async run({ session, args, link }) {
      const { c, people, code } = await customerDeletePlan(session, args.customer);
      return { nothing_deleted_yet: true, customer: c.name, people, code, next: "delete_customer with this code", open_to_confirm: link(`/settings/account-mapping?delete=${c.id}`) };
    },
  }),
  appTool({
    name: "connect_tool",
    description: "Get the link where a person connects a tool to Crumb by signing in there, and see if it is connected already. A connected tool stays up to date by itself, which an import doesn't. Customers you imported with crm_id stay the same customers once that CRM is connected.",
    input: { properties: { tool: { type: "string", enum: Object.keys(CONNECT) } }, required: ["tool"] },
    async run({ session: { workspace: ws, user }, args, link }) {
      const tool = String(args.tool), c = CONNECT[tool]!;
      const once = c.at === ONCE;
      const on: Record<string, unknown> = {
        hubspot: ws.hubspotAccessToken, salesforce: ws.salesforceAccessToken, stripe: ws.billingStripeKey,
        slack: ws.slackBotToken, github: ws.githubAppInstallId, discord: readDiscord(ws.discord).guildId,
      };
      const connected = !once && (tool in on ? !!on[tool] : (await listConnections(ws.id)).some(x => x.provider === tool));
      const allowed = once ? may(user, "customers.edit") : may(user, "connections.manage");
      const plan = once || (tool === "slack" ? slackAllowed(ws) : integrationsAllowed(ws));
      return {
        tool, connected, brings: c.brings, open: link(c.at),
        ...(allowed ? {} : { note: "This person's role can't connect tools. An admin can open the link." }),
        ...(plan ? {} : { plan_note: "This workspace's plan doesn't include this connection." }),
      };
    },
  }),
];

const attrSummary = (r: AttrResult, applied: boolean) => ({
  ok: r.failed === 0, applied, created: r.created, updated: r.updated, unchanged: r.unchanged, failed: r.failed,
  errors: r.errors.map(e => ({ entry: e.line, error: e.error })),
  unknown_fields: r.ignored,
  revenue_kept: r.arrKept,
  changes: r.changes.map(c => ({ customer: c.account, new: c.isNew, changes: c.changes })),
});

export const CUSTOMER_WRITE_TOOLS = [
  appTool({
    name: "delete_customer",
    writes: true,
    description: "Delete a customer and its people for good. Call prepare_customer_delete first, show the person what goes, and pass its code after their yes.",
    input: { properties: { customer: CUSTOMER, code: CODE }, required: ["customer", "code"] },
    async run({ session, args }) {
      const { c, people, code } = await customerDeletePlan(session, args.customer);
      needCode(args.code, code, "prepare_customer_delete");
      ok(await deleteAccount(c.id));
      return { ok: true, deleted: c.name, people };
    },
  }),
  appTool({
    name: "import_customers",
    writes: true,
    description:
      "Add or update up to 200 customers with their yearly revenue, custom fields and place in a group. Matches on crm_id, then on name, so running it again makes no second customer. Without apply it only says what would change: show that to the person, then call again with apply true. Revenue imported here never replaces an amount somebody typed or a connected tool keeps fresh (revenue_kept lists those). No customer is emailed.",
    input: {
      properties: {
        customers: {
          type: "array", maxItems: 200,
          items: {
            type: "object", required: ["name"], additionalProperties: false,
            properties: {
              name: { type: "string" },
              crm_id: { type: "string", description: "The company's own id in the CRM named in crm." },
              arr_usd: { type: "number", description: "Revenue per year in US dollars. Multiply a monthly amount by 12." },
              level: { type: "string", enum: LEVELS },
              parent: { type: "string", description: "The parent customer's name. Empty text clears it." },
              fields: { type: "object", description: "Custom fields by name, e.g. {\"Region\": \"EU\"}. The field must exist (list_workspace_options)." },
            },
          },
        },
        crm: { type: "string", enum: ["hubspot", "salesforce"], description: "Where crm_id comes from. Connecting that CRM later then finds the same customers." },
        create: { type: "boolean", description: "false only updates customers that exist. Default true." },
        apply: APPLY,
      },
      required: ["customers"],
    },
    async run({ session, args }) {
      const rows = args.customers as Array<Record<string, unknown>>;
      if (!rows.length) bad("customers is empty.");
      if (!args.crm && rows.some(r => r.crm_id)) bad("Say which CRM the crm_id values come from: pass crm.");
      const records = rows.map(({ arr_usd, ...r }) => ({ ...r, ...(arr_usd === undefined || arr_usd === null ? {} : { arr: arr_usd }) }));
      const apply = args.apply === true;
      const r = await inTurn(session.workspace.id, () => runAttributeImport(JSON.stringify(records), {
        create: args.create !== false, apply, assistant: true, crm: args.crm as "hubspot" | "salesforce" | undefined,
      }));
      if (!("changes" in r) || r.error) return bad(r.error ?? "Nothing was imported.");
      return attrSummary(r, apply);
    },
  }),
  appTool({
    name: "import_people",
    writes: true,
    description: "Add up to 200 people to their customers, by email. A customer that isn't there yet is made. A person who is already here moves to the customer you name, and the requests they sent before stay with the old one (update_person moves both). Without apply it only counts, and lists who would move. Nobody is emailed.",
    input: {
      properties: {
        people: { type: "array", maxItems: 200, items: { type: "object", required: ["customer", "email"], additionalProperties: false, properties: { customer: { type: "string" }, email: { type: "string" }, name: { type: "string" } } } },
        apply: APPLY,
      },
      required: ["people"],
    },
    async run({ session, args }) {
      const rows = args.people as Array<{ customer: string; email: string; name?: string }>;
      if (!rows.length) bad("people is empty.");
      const apply = args.apply === true;
      const text_ = ["account_name,email,name", ...rows.map(p => [p.customer, p.email, p.name ?? ""].map(csv).join(","))].join("\n");
      const r = ok(await inTurn(session.workspace.id, () => importAccountsCsv(text_, { dryRun: !apply })));
      return { ok: true, applied: apply, customers_created: r.accountsCreated, people_created: r.usersCreated, already_here: r.usersUpdated, moved: r.moved, skipped_bad_rows: r.skipped };
    },
  }),
  appTool({
    name: "import_requests",
    writes: true,
    description:
      "Bring in up to 100 customer requests that you read somewhere else, each with its own date and status. Give each one its id or url there: a request that came in before is skipped, so you can run this again. Put one request per person who asked, so Crumb can count the demand, and give them the same roadmap_item when they ask for the same thing. Without apply it only says what is new: show that to the person, then call again with apply true. Nobody is emailed, and Crumb's AI doesn't read these. For one request a customer just told you about, use create_item.",
    input: {
      properties: {
        from: { type: "string", description: "The tool or place they come from, e.g. \"HubSpot\". Use the same word every time." },
        requests: {
          type: "array", maxItems: 100,
          items: {
            type: "object", required: ["title"], additionalProperties: false,
            properties: {
              title: { type: "string" },
              body: { type: "string", description: "What the customer wrote, in their words." },
              type: { type: "string", enum: ["bug", "idea", "question"], description: "Default idea." },
              status: { type: "string", enum: VENDOR_STATUSES, description: "Default open." },
              customer: { type: "string", description: "The company. Left out, it comes from a work email address." },
              person_email: { type: "string" },
              person_name: { type: "string" },
              id: { type: "string", description: "Its id in the other tool." },
              url: { type: "string", description: "Its link in the other tool." },
              created_at: { type: "string", description: "When the customer asked, e.g. 2026-11-03." },
              roadmap_item: { type: "string", description: "Links it to the roadmap item with this name. A new one is made, private, when there is none." },
              product_area: { type: "string", description: "The product area with this name. A new one is made when there is none." },
            },
          },
        },
        apply: APPLY,
      },
      required: ["from", "requests"],
    },
    async run({ session, args }) {
      importer(session);
      const { workspace } = session;
      const from = String(args.from).trim().slice(0, 60);
      const { plan, errors } = planAssistant(from, args.requests as AssistantRow[]);
      if (errors.length) bad(`Nothing was imported. ${errors.slice(0, 20).join(" ")}`);
      if (!plan.requests.length) bad("requests is empty.");
      if (args.apply !== true) {
        const p = await previewPlan(workspace, plan, "import");
        return { ok: true, applied: false, new_requests: p.counts.newRequests, already_here: p.counts.requests - p.counts.newRequests, customers: p.counts.accounts, sample: p.sample };
      }
      const w = await inTurn(workspace.id, () => writeImportPlan(workspace, plan, { source: "import", label: from }));
      for (const p of ["/inbox", "/initiatives", "/areas", "/settings/account-mapping"]) revalidatePath(p);
      return { ok: true, applied: true, created: w.created, skipped: w.skipped, customers_created: w.accountsCreated, roadmap_items_created: w.initiatives, areas_created: w.areas };
    },
  }),
  appTool({
    name: "import_salesforce_ideas",
    writes: true,
    description: "Import the ideas and votes of a Salesforce Experience Cloud site through the workspace's own Salesforce connection. Without apply it only counts. Ideas that came in before are skipped, and nobody is emailed. For Canny, Aha! or Productboard use connect_tool.",
    input: { properties: { apply: APPLY } },
    async run({ session, args }) {
      if (args.apply !== true) { const { ok: _, ...p } = ok(await previewIdeas("experience_cloud", {})); return { applied: false, ...p }; }
      const { ok: _, ...w } = ok(await inTurn(session.workspace.id, () => importIdeas("experience_cloud", {})));
      return { applied: true, ...w };
    },
  }),
  appTool({
    name: "update_customer",
    writes: true,
    description: "Change one customer: name, yearly revenue, custom fields, level and parent. With create true it is made when nobody has that name. Revenue set here counts as typed in by the person, so no connected tool replaces it: use import_customers for amounts you read in another tool.",
    input: {
      properties: {
        customer: CUSTOMER,
        create: { type: "boolean", description: "Make the customer if there is none by that name." },
        name: { type: "string", description: "The new name." },
        arr_usd: { type: "number", description: "Revenue per year in US dollars." },
        level: { type: "string", enum: LEVELS, description: "parent is a group, account pays the bill, location is one site." },
        parent: { type: "string", description: "The parent customer's name or id, or \"none\"." },
        fields: { type: "object", description: "Custom fields by name. null clears one." },
      },
      required: ["customer"],
    },
    async run({ session, args }) {
      const { workspace, user } = session;
      if (!may(user, "customers.edit")) bad("Your role can't manage customers.");
      if (typeof args.arr_usd === "number") {
        if (!seesArr(session)) bad("This person's role can't see ARR, so it can't change it.");
        if (args.arr_usd < 0) bad("arr_usd can't be below 0.");
      }
      // Every name resolved before the first change.
      const parentName = text(args.parent);
      const parentId = !parentName ? undefined : /^none$/i.test(parentName) ? null : (await findCustomer(session, parentName)).id;
      const values: Array<[string, unknown]> = [];
      if (args.fields) {
        const defs = await listFields(workspace.id, "account");
        for (const [name, v] of Object.entries(args.fields as object)) {
          const def = defs.find(f => f.label.toLowerCase() === name.trim().toLowerCase()) ?? bad(`No field "${name}". Fields: ${defs.map(f => f.label).join(", ") || "none yet"}.`);
          try { coerceValue(def, v); } catch { bad(`${def.label} can't hold that value.${def.options.length ? ` Choices: ${def.options.join(", ")}.` : ` It is a ${def.type}.`}`); }
          values.push([def.id, v]);
        }
      }
      const found = await findCustomer(session, args.customer).catch(e => {
        if (args.create !== true || UUID.test(String(args.customer).trim()) || !/^No customer/.test((e as Error).message)) throw e;
        return null;
      });
      let id = found?.id;
      if (!id) {
        const fd = new FormData(); fd.set("name", String(args.customer));
        id = ok(await createAccount(fd)).id;
      }
      // The parent first: it is the one that can still be refused.
      if (args.level || parentId !== undefined) ok(await setAccountHierarchy(id, { ...(args.level ? { level: String(args.level) } : {}), ...(parentId !== undefined ? { parentId } : {}) }));
      if (text(args.name)) ok(await renameAccount(id, String(args.name)));
      if (typeof args.arr_usd === "number") ok(await setAccountArr(id, Math.round(args.arr_usd * 100)));
      for (const [field, v] of values) ok(await setCustomValue("account", id, field, v));
      return { ok: true, id, created: !found, customer: (await findCustomer(session, id)).name };
    },
  }),
  appTool({
    name: "update_person",
    writes: true,
    description: "Change one person at a customer: move them and their requests to another customer, set the language of their emails, or take back the block a spam mark put on them (admins).",
    input: {
      properties: {
        email: EMAIL,
        customer: { type: "string", description: "Move them, with their requests, to this customer (name or id)." },
        language: { type: "string", enum: [...CUSTOMER_LANGS, "auto"], description: "\"auto\" goes back to the language Crumb detects." },
        unblock: { type: "boolean" },
      },
      required: ["email"],
    },
    async run({ session, args }) {
      const p = await findPerson(session, args.email);
      const to = text(args.customer) ? await findCustomer(session, args.customer) : null;
      if (!to && !args.language && args.unblock !== true) bad("Nothing to change. Pass at least one of: customer, language, unblock.");
      if (args.unblock === true) ok(await unblockPerson(p.id));
      if (to) ok(await reassignUser(p.id, to.id));
      if (args.language) ok(await setPersonLang(p.id, args.language === "auto" ? "" : String(args.language)));
      return { ok: true, person: p.name, ...(to ? { moved_to: to.name } : {}) };
    },
  }),
  appTool({
    name: "clear_sample_data",
    writes: true,
    description: "Remove the made-up sample customer and its requests that a new workspace starts with. Real data stays. Admins only, and it can't be undone.",
    async run() {
      return { ok: true, sample_requests_removed: ok(await clearSampleData()).removed };
    },
  }),
];
