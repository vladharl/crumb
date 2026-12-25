import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { accounts, customFields, db, items, notificationPreferences, productAreas, productLines, workspaces, workspaceUsers, type CustomFieldEntity } from "@crumb/db";
import { submitSupportRequest } from "@/app/(app)/help-actions";
import { markAllRead, savePreferences } from "@/app/(app)/notifications/actions";
import { saveBranding, setAccountDigest, setCustomerLanguage, setPublicPagesEnabled } from "@/app/(app)/settings/branding/actions";
import { checkCustomDomain, removeCustomDomain, saveCustomDomain } from "@/app/(app)/settings/branding/domain-actions";
import { createRoadmapLink, revokeRoadmapLink } from "@/app/(app)/settings/branding/roadmap-links-actions";
import { createField, deleteField, moveField, updateField } from "@/app/(app)/settings/fields/actions";
import { saveLine as saveAssistant } from "@/app/(app)/settings/line/actions";
import { savePortal } from "@/app/(app)/settings/portal/actions";
import { deleteLine as deleteProduct, saveLine as saveProduct } from "@/app/(app)/settings/product-lines/actions";
import { saveScoring } from "@/app/(app)/settings/scoring/actions";
import { setEmailOthers } from "@/app/start/actions";
import type { Session } from "@/lib/auth";
import { recordsFor } from "@/lib/custom-domain";
import { cleanOptions, FIELD_TYPES, hasOptions, type FieldDef } from "@/lib/custom-fields";
import { listFields } from "@/lib/custom-fields-db";
import { supportContactEnabled } from "@/lib/email";
import { hasFeature } from "@/lib/entitlements";
import { cleanLocale, LOCALES } from "@/lib/i18n/locales";
import { MAX_DAILY_CAP, readContact, readLine } from "@/lib/line/config";
import { may } from "@/lib/permissions";
import { readPortal } from "@/lib/portal/config";
import { listViews } from "@/lib/roadmap-views";
import { RICE_FORMULA, VARIABLES } from "@/lib/scoring";
import { scoreFields } from "@/lib/scoring-config";
import { appTool, bad, findTeammate, ok, text, type Args } from "./app-session";
import { findCustomer } from "./customer-tools";
import { named } from "./views";

// The workspace's own settings: how it looks to customers, its public pages,
// the chat assistant, fields, products and the score. And what one person
// wants to be notified about. Connections, team and privacy have their own files.

const PARTS = ["workspace", "public_pages", "ideas_portal", "chat_assistant", "fields", "products", "scoring", "notifications"] as const;
type Part = (typeof PARTS)[number];

const admin = ({ user }: Session) => { if (!may(user, "settings.manage")) bad("Only workspace admins can change settings."); };
const given = (args: Args, k: string) => args[k] !== undefined && args[k] !== null;
const needsSome = (args: Args) => { if (!Object.keys(args).some(k => given(args, k))) bad("Say what to change."); };
const none = (v: unknown) => /^none$/i.test(String(v).trim());
const workspaceNow = async (id: string) => (await db.select().from(workspaces).where(eq(workspaces.id, id)).limit(1))[0]!;

const ENTITY = { request: "item", customer: "account" } as const satisfies Record<string, CustomFieldEntity>;
const TYPE_WORDS = FIELD_TYPES.map(t => t.value);
const FIELD_ON = { type: "string", enum: Object.keys(ENTITY), description: "Whether the field is on requests or on customers." };
const DELETE_VALUES = { type: "boolean", description: "true also deletes the values that requests or customers hold. Only after the person agreed to the number." };
const PRODUCT = { type: "string", description: "The product's name or id." };

const allFields = async (ws: string) => (await Promise.all((Object.keys(ENTITY) as Array<keyof typeof ENTITY>).map(async on =>
  (await listFields(ws, ENTITY[on])).map((f, i) => ({ ...f, name: f.label, on, position: i + 1 }))))).flat();
/** How many requests or customers hold a value in the field, or one of these choices. */
async function inUse(ws: string, f: FieldDef & { on: keyof typeof ENTITY }, choices?: string[]): Promise<number> {
  const t = f.on === "request" ? items : accounts;
  const has = choices ? sql`(${t.customValues} -> ${f.id}::text) ?| ARRAY[${sql.join(choices.map(c => sql`${c}`), sql`, `)}]::text[]` : sql`${t.customValues} ? ${f.id}`;
  return db.$count(t, and(eq(t.workspaceId, ws), has));
}
const topAreas = (ws: string) => db.select({ id: productAreas.id, name: productAreas.name, line: productAreas.productLineId }).from(productAreas)
  .where(and(eq(productAreas.workspaceId, ws), isNull(productAreas.parentId))).orderBy(asc(productAreas.position), asc(productAreas.name));
const loadProducts = (ws: string) => db.select().from(productLines).where(eq(productLines.workspaceId, ws)).orderBy(asc(productLines.position), asc(productLines.name));

const SCORE = { revenue_priority: "revenue", rice: "rice", custom: "custom" } as const;
const SCORE_WORD = Object.fromEntries(Object.entries(SCORE).map(([k, v]) => [v, k]));

type Load = (s: Session, link: (p: string) => string) => Promise<Record<string, unknown>>;
const LOAD: Record<Part, Load> = {
  async workspace({ workspace: w }, link) {
    return {
      name: w.name, launcher_color: w.launcherBg, dot_color: w.accent, launcher_side: w.launcherEdge, launcher_shown: w.launcherVisibility !== "hidden", launcher_offset: w.launcherOffsetY ?? 0,
      product_url: w.productUrl, customer_language: cleanLocale(w.locale) ?? "en", customer_digest: w.accountDigest ?? "off", digest_only_with_news: w.accountDigestNewsOnly,
      email_customers_from_other_sources: w.emailOtherSources, link: link("/settings"),
    };
  },
  async public_pages({ workspace: w, user }, link) {
    const base = w.customDomain && w.customDomainStatus === "active" ? `https://${w.customDomain}` : link(`/${w.slug}`), manages = may(user, "settings.manage");
    return {
      on: w.publicPagesEnabled, roadmap: `${base}/roadmap`, changelog: `${base}/changelog`,
      custom_domain: w.customDomain && {
        domain: w.customDomain, status: w.customDomainStatus, problem: w.customDomainError,
        ...(manages && w.customDomainToken && w.customDomainStatus !== "active" ? { dns_records_to_add: recordsFor(w.customDomain, w.customDomainToken, null).map(r => ({ type: r.type, name: r.name, value: r.value })) } : {}),
      },
      // The link is the only key to such a roadmap, so only admins get it.
      private_roadmap_links: manages ? (await listViews(w.id)).map(l => ({ link_id: l.id, name: l.name, customer: l.accountName, shows_unpublished: l.includeUnpublished, last_viewed: l.lastViewedAt, url: link(`/r/${l.token}`) })) : null,
      link: link("/settings/branding"),
    };
  },
  async ideas_portal({ workspace: w }, link) {
    const p = readPortal(w.portal), areas = await topAreas(w.id);
    const mine = p.privateAccounts.length ? await db.select({ name: accounts.name }).from(accounts).where(and(eq(accounts.workspaceId, w.id), inArray(accounts.id, p.privateAccounts))) : [];
    return { on: p.enabled, page: link(`/${w.slug}/ideas`), hold_for_approval: p.approval, boards: areas.filter(a => p.boards.includes(a.id)).map(a => a.name), can_be_boards: areas.map(a => a.name), customers_with_a_private_board: mine.map(m => m.name), link: link("/settings/portal") };
  },
  async chat_assistant({ workspace: w }, link) {
    const l = readLine(w.line);
    return { on: l.enabled, on_your_plan: hasFeature(w, "ai_agents"), page: link(`/${w.slug}/talk`), greeting: l.greeting, safety_emails: l.safetyEmails, customer_for_unknown_people: l.accountName, conversations_a_day: l.dailyCap, sales_contact: l.salesContact, support_contact: l.supportContact, link: link("/settings/line") };
  },
  async fields({ workspace: w }, link) {
    return { fields: (await allFields(w.id)).map(f => ({ field_id: f.id, on: f.on, name: f.name, type: f.type, ...(hasOptions(f.type) ? { choices: f.options } : {}), position: f.position })), link: link("/settings/fields") };
  },
  async products({ workspace: w }, link) {
    const [rows, areas, people] = await Promise.all([loadProducts(w.id), topAreas(w.id), db.select({ id: workspaceUsers.id, email: workspaceUsers.email }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, w.id))]);
    return {
      products: rows.map(p => ({ product_id: p.id, name: p.name, owner: people.find(u => u.id === p.ownerWorkspaceUserId)?.email ?? null, areas: areas.filter(a => a.line === p.id).map(a => a.name) })),
      areas_in_no_product: areas.filter(a => !a.line).map(a => a.name), link: link("/settings/product-lines"),
    };
  },
  async scoring({ workspace: w }, link) {
    const s = w.scoring ?? { preset: "revenue" as const }, [item, account] = await Promise.all([listFields(w.id, "item"), listFields(w.id, "account")]);
    return {
      score: SCORE_WORD[s.preset], name: s.preset === "custom" ? s.name : null, formula: s.preset === "custom" ? s.formula : s.preset === "rice" ? RICE_FORMULA : null,
      formula_can_use: { names: Object.fromEntries(VARIABLES.map(v => [v.name, v.about])), fields: scoreFields(item, account).map(f => `[${f.label}]`), functions: ["min", "max", "log", "sqrt", "abs", "round", "fallback(value, instead)"] }, link: link("/settings/scoring"),
    };
  },
  async notifications({ user }, link) {
    const [p] = await db.select().from(notificationPreferences).where(eq(notificationPreferences.workspaceUserId, user.id)).limit(1);
    return {
      whose: user.email, send_by: p?.delivery ?? "email", digest: p?.digestFrequency ?? "daily", new_request: p?.newSubmissionRealtime ?? may(user, "settings.manage"), assigned_to_me: p?.assignedRealtime ?? true,
      customer_reply: p?.replyRealtime ?? true, mention: p?.mentionRealtime ?? true, unusual_trend: p?.insightAlertsRealtime ?? true, link: link("/settings/notifications"),
    };
  },
};

export const SETTINGS_READ_TOOLS = [
  appTool({
    name: "get_settings",
    description:
      "The workspace's settings: name and look, public pages with their domain and private roadmap links, the ideas portal, the chat assistant, custom fields, products, the score that ranks requests, and your own notifications. can_change says whether this connection may change them.",
    input: { properties: { parts: { type: "array", items: { type: "string", enum: PARTS }, description: "Leave it out for everything." } } },
    async run({ session, args, link, settings }) {
      const parts = [...new Set((args.parts as Part[] | undefined) ?? PARTS)], wrong = parts.find(p => !PARTS.includes(p));
      if (wrong) bad(`No part "${wrong}". There are: ${PARTS.join(", ")}.`);
      const is = may(session.user, "settings.manage");
      return {
        can_change: is && settings,
        ...(is && settings ? {} : { why_not: is ? "This connection may only read settings. Connect Crumb again to allow it, or open the links." : "Only workspace admins change settings. Your own notifications you can change." }),
        ...Object.fromEntries(await Promise.all(parts.map(async p => [p, await LOAD[p](session, link)]))),
      };
    },
  }),
];

const LAUNCHER = { side: ["right", "left"] };

export const SETTINGS_WRITE_TOOLS = [
  appTool({
    name: "set_my_notifications",
    writes: true,
    description: "Change what you get notified about and how, or mark everything as read. Only your own.",
    input: {
      properties: {
        send_by: { type: "string", enum: ["email", "slack", "none"] }, digest: { type: "string", enum: ["off", "daily", "weekly"] },
        new_request: { type: "boolean" }, assigned_to_me: { type: "boolean" }, customer_reply: { type: "boolean" }, mention: { type: "boolean" }, unusual_trend: { type: "boolean" }, mark_all_read: { type: "boolean" },
      },
    },
    async run({ session, args, link }) {
      needsSome(args);
      const { mark_all_read, ...rest } = args, on = (k: string) => rest[k] as boolean | undefined;
      if (Object.keys(rest).some(k => given(rest, k))) {
        ok(await savePreferences({
          delivery: rest.send_by as "email" | undefined, digestFrequency: rest.digest as "off" | undefined, newSubmissionRealtime: on("new_request"), assignedRealtime: on("assigned_to_me"),
          replyRealtime: on("customer_reply"), mentionRealtime: on("mention"), insightAlertsRealtime: on("unusual_trend"),
        }));
      }
      if (mark_all_read === true) ok(await markAllRead());
      return { ok: true, ...(await LOAD.notifications(session, link)) };
    },
  }),
  appTool({
    name: "contact_crumb",
    writes: true,
    description: "Send a message to the people who make Crumb, in your name. They answer by email. Show the person the text first unless they wrote it.",
    input: { properties: { subject: { type: "string", description: "Up to 160 characters." }, message: { type: "string", description: "Up to 5,000 characters." } }, required: ["subject", "message"] },
    async run({ session, args }) {
      if (!supportContactEnabled()) bad("This Crumb has no support address set up.");
      ok(await submitSupportRequest({ subject: String(args.subject), message: String(args.message) }));
      return { ok: true, answer_goes_to: session.user.email };
    },
  }),
  appTool({
    name: "update_workspace",
    writes: true,
    settings: true,
    description:
      "Change the workspace's name, how the widget looks, the language customers see, the public roadmap and changelog, and which emails customers get by themselves. What you leave out stays. public_pages: true shows both pages to anyone. Admins only.",
    input: {
      properties: {
        name: { type: "string" }, launcher_color: { type: "string", description: "Like #3A3946." }, dot_color: { type: "string", description: "Like #2F5BFF." }, launcher_side: { type: "string", enum: LAUNCHER.side },
        launcher_shown: { type: "boolean" }, launcher_offset: { type: "integer", description: "-400 to 400 pixels up or down." }, product_url: { type: "string", description: "Your product's address, or \"none\"." },
        customer_language: { type: "string", enum: LOCALES }, public_pages: { type: "boolean" },
        customer_digest: { type: "string", enum: ["off", "weekly", "monthly"], description: "An email to customers about their own requests." }, digest_only_with_news: { type: "boolean" },
        email_customers_from_other_sources: { type: "boolean", description: "Also email customers whose request came from a connected tool, a file or an assistant." },
      },
    },
    async run({ session, args, link }) {
      admin(session);
      needsSome(args);
      const w = session.workspace, str = (k: string) => (given(args, k) ? String(args[k]) : undefined);
      // The only part that can say no comes first, so a wrong color changes nothing.
      ok(await saveBranding({
        name: str("name"), launcherBg: str("launcher_color"), accent: str("dot_color"), launcherEdge: str("launcher_side"), launcherVisibility: given(args, "launcher_shown") ? (args.launcher_shown ? "auto" : "hidden") : undefined,
        launcherOffsetY: given(args, "launcher_offset") ? Number(args.launcher_offset) : undefined, productUrl: given(args, "product_url") ? (none(args.product_url) ? "" : String(args.product_url)) : undefined,
      }));
      if (given(args, "customer_language")) ok(await setCustomerLanguage(String(args.customer_language)));
      if (given(args, "public_pages")) ok(await setPublicPagesEnabled(args.public_pages === true));
      if (given(args, "customer_digest") || given(args, "digest_only_with_news")) {
        const every = str("customer_digest") ?? w.accountDigest;
        ok(await setAccountDigest(every === "off" ? null : every ?? null, (args.digest_only_with_news as boolean | undefined) ?? w.accountDigestNewsOnly));
      }
      if (given(args, "email_customers_from_other_sources")) ok(await setEmailOthers(args.email_customers_from_other_sources === true));
      const now = { ...session, workspace: await workspaceNow(w.id) };
      return { ok: true, workspace: await LOAD.workspace(now, link), public_pages: now.workspace.publicPagesEnabled };
    },
  }),
  appTool({
    name: "set_custom_domain",
    writes: true,
    settings: true,
    description: "Put the public pages on your own domain, check it again, or take it off. After you set one, it returns the DNS records a person adds where the domain is managed. Admins only.",
    input: { properties: { domain: { type: "string", description: "Like feedback.example.com, or \"none\" to take it off. Leave it out to check the one that is set." } } },
    async run({ session, args, link }) {
      admin(session);
      const w = session.workspace;
      if (!given(args, "domain")) { if (!w.customDomain) bad("No domain is set."); ok(await checkCustomDomain()); }
      else if (none(args.domain)) ok(await removeCustomDomain());
      // Setting the same one again would ask for new DNS records.
      else if (String(args.domain).trim().toLowerCase() === w.customDomain) ok(await checkCustomDomain());
      else ok(await saveCustomDomain(String(args.domain)));
      const { custom_domain } = await LOAD.public_pages({ ...session, workspace: await workspaceNow(w.id) }, link);
      return { ok: true, custom_domain, link: link("/settings/branding") };
    },
  }),
  appTool({
    name: "create_roadmap_link",
    writes: true,
    settings: true,
    description: "Make a private link to the roadmap for one customer, a partner or the board. Anyone who has the link can open it. Admins only.",
    input: { properties: { name: { type: "string", description: "Who it is for." }, customer: { type: "string", description: "Shows what this customer asked for." }, show_unpublished: { type: "boolean", description: "true also shows work the public roadmap hides." } }, required: ["name"] },
    async run({ session, args, link }) {
      admin(session);
      const accountId = given(args, "customer") ? (await findCustomer(session, args.customer)).id : null;
      const r = ok(await createRoadmapLink({ name: String(args.name), accountId, includeUnpublished: args.show_unpublished === true }));
      return { ok: true, name: String(args.name).trim(), url: link(`/r/${r.token}`) };
    },
  }),
  appTool({
    name: "revoke_roadmap_link",
    writes: true,
    settings: true,
    description: "Close a private roadmap link for good. Whoever has it can't open it any more. Admins only.",
    input: { properties: { link: { type: "string", description: "The link's name or link_id from get_settings." } }, required: ["link"] },
    async run({ session, args }) {
      admin(session);
      const l = named(await listViews(session.workspace.id), args.link, "link");
      ok(await revokeRoadmapLink(l.id));
      return { ok: true, revoked: l.name };
    },
  }),
  appTool({
    name: "update_ideas_portal",
    writes: true,
    settings: true,
    description: "Change the public ideas page, where customers post and vote: on or off, whether every post waits for a teammate, its boards, and customers with a board of their own. on: true opens the page to anyone. Admins only.",
    input: {
      properties: {
        on: { type: "boolean" }, hold_for_approval: { type: "string", enum: ["all", "flagged"], description: "all holds every post. flagged holds only the ones that look wrong." },
        boards: { type: "array", items: { type: "string" }, maxItems: 50, description: "Top areas of the product map, by name. Replaces the list." },
        customers_with_a_private_board: { type: "array", items: { type: "string" }, maxItems: 500, description: "Customers by name. Replaces the list." },
      },
    },
    async run({ session, args, link }) {
      admin(session);
      needsSome(args);
      const w = session.workspace, was = readPortal(w.portal), areas = args.boards ? await topAreas(w.id) : [];
      const boards = args.boards ? (args.boards as string[]).map(b => named(areas, b, "board").id) : was.boards;
      let privateAccounts = was.privateAccounts;
      if (args.customers_with_a_private_board) {
        privateAccounts = [];
        for (const c of args.customers_with_a_private_board as string[]) privateAccounts.push((await findCustomer(session, c)).id);
      }
      ok(await savePortal({ enabled: (args.on as boolean | undefined) ?? was.enabled, approval: (args.hold_for_approval as "all" | undefined) ?? was.approval, boards, privateAccounts }));
      return { ok: true, ...(await LOAD.ideas_portal({ ...session, workspace: await workspaceNow(w.id) }, link)) };
    },
  }),
  appTool({
    name: "update_chat_assistant",
    writes: true,
    settings: true,
    description: "Change the chat assistant that talks to customers: on or off, its greeting, who gets safety reports, the sales and support contacts it gives out, and how many conversations a day it takes. Admins only.",
    input: {
      properties: {
        on: { type: "boolean" }, greeting: { type: "string", description: "Up to 300 characters. \"\" goes back to Crumb's own." }, safety_emails: { type: "array", items: { type: "string" }, maxItems: 10, description: "Who hears about a safety problem. Replaces the list." },
        customer_for_unknown_people: { type: "string", description: "The customer that people Crumb doesn't know are put under." }, conversations_a_day: { type: "integer", description: `1 to ${MAX_DAILY_CAP}.` },
        sales_contact: { type: "string", description: "An email address or https link, or \"none\"." }, support_contact: { type: "string", description: "An email address or https link, or \"none\"." },
      },
    },
    async run({ session, args, link }) {
      admin(session);
      needsSome(args);
      const w = session.workspace, was = readLine(w.line), cap = args.conversations_a_day as number | undefined;
      if (args.on === true && !hasFeature(w, "ai_agents")) bad("The chat assistant needs a plan with Crumb AI.");
      if (given(args, "conversations_a_day") && (cap! < 1 || cap! > MAX_DAILY_CAP)) bad(`conversations_a_day goes from 1 to ${MAX_DAILY_CAP}.`);
      const wrong = (args.safety_emails as string[] | undefined)?.find(e => !readContact(e)?.includes("@"));
      if (wrong !== undefined) bad(`"${wrong}" isn't an email address. Nothing was changed.`);
      const contact = (k: string, now: string | null) => (given(args, k) ? (none(args[k]) ? null : String(args[k])) : now);
      ok(await saveAssistant({
        enabled: (args.on as boolean | undefined) ?? was.enabled, greeting: given(args, "greeting") ? String(args.greeting) : was.greeting, safetyEmails: (args.safety_emails as string[] | undefined) ?? was.safetyEmails,
        accountName: text(args.customer_for_unknown_people) ?? was.accountName, dailyCap: cap ?? was.dailyCap, salesContact: contact("sales_contact", was.salesContact), supportContact: contact("support_contact", was.supportContact),
      }));
      return { ok: true, ...(await LOAD.chat_assistant({ ...session, workspace: await workspaceNow(w.id) }, link)) };
    },
  }),
  appTool({
    name: "save_field",
    writes: true,
    settings: true,
    description: "Add a custom field to requests or customers, or change one by naming it in field: its name, choices or place. A field's type can't change. Taking away a choice that is in use also deletes those values, so it needs delete_values. Admins only.",
    input: {
      properties: {
        field: { type: "string", description: "The name or id of the one to change." }, on: FIELD_ON, name: { type: "string", description: "Up to 60 characters." }, type: { type: "string", enum: TYPE_WORDS },
        choices: { type: "array", items: { type: "string" }, maxItems: 100, description: "For select and multi_select. Replaces the list." }, position: { type: "integer", description: "1 is the first." }, delete_values: DELETE_VALUES,
      },
    },
    async run({ session, args, link }) {
      admin(session);
      const ws = session.workspace.id, all = await allFields(ws), on = args.on as keyof typeof ENTITY | undefined, page = link("/settings/fields");
      const was = given(args, "field") ? named(on ? all.filter(f => f.on === on) : all, args.field, "field") : null;
      const name = text(args.name) ?? was?.name ?? bad("name is required for a new field.");
      if (was) {
        if (given(args, "type") && args.type !== was.type) bad("A field's type can't change. Make a new field.");
        const choices = args.choices ? cleanOptions(args.choices as string[]) : was.options;
        const gone = hasOptions(was.type) ? was.options.filter(o => !choices.includes(o)) : [];
        const held = gone.length ? await inUse(ws, was, gone) : 0;
        if (held && args.delete_values !== true) return { ok: false, saved: false, in_use: held, note: `${held} hold a choice that would go: ${gone.join(", ")}. Those values can't be brought back. Tell the person, and call again with delete_values true if they agree. Nothing was changed.` };
        if (name !== was.name || args.choices) ok(await updateField(was.id, { label: name, options: choices }));
      } else {
        if (!on || !args.type) bad("A new field needs on (request or customer) and type.");
        ok(await createField({ entity: ENTITY[on!], label: name, type: String(args.type), options: (args.choices as string[] | undefined) ?? [] }));
      }
      const find = async () => (await allFields(ws)).find(f => (was ? f.id === was.id : f.on === on && f.name.toLowerCase() === name.replace(/\s+/g, " ").slice(0, 60).trim().toLowerCase()))!;
      let f = await find();
      if (given(args, "position")) {
        const last = (await allFields(ws)).filter(x => x.on === f.on).length, to = Math.min(Math.max(1, Number(args.position)), last);
        for (let at = f.position; at !== to; at += Math.sign(to - at)) ok(await moveField(f.id, to > at ? 1 : -1));
        f = await find();
      }
      return { ok: true, field: { field_id: f.id, on: f.on, name: f.name, type: f.type, ...(hasOptions(f.type) ? { choices: f.options } : {}), position: f.position }, link: page };
    },
  }),
  appTool({
    name: "delete_field",
    writes: true,
    settings: true,
    description: "Delete a custom field. Its values on requests or customers go with it for good, so a field that holds some needs delete_values. Admins only.",
    input: { properties: { field: { type: "string", description: "The field's name or id." }, on: FIELD_ON, delete_values: DELETE_VALUES }, required: ["field"] },
    async run({ session, args }) {
      admin(session);
      const ws = session.workspace.id, f = named((await allFields(ws)).filter(x => !args.on || x.on === args.on), args.field, "field"), held = await inUse(ws, f);
      if (held && args.delete_values !== true) return { ok: false, deleted: null, in_use: held, note: `${held} have a value in ${f.name}, and those can't be brought back. Tell the person, and call again with delete_values true if they agree.` };
      ok(await deleteField(f.id));
      return { ok: true, deleted: f.name, values_deleted: held };
    },
  }),
  appTool({
    name: "save_product",
    writes: true,
    settings: true,
    description: "Add a product, which groups top areas of the product map, or change one by naming it in product. An area is in one product: naming it here takes it from another. Admins only.",
    input: { properties: { product: PRODUCT, name: { type: "string" }, owner: { type: "string", description: "A teammate's email, \"me\" or \"none\"." }, areas: { type: "array", items: { type: "string" }, maxItems: 200, description: "Top areas, by name. Replaces the list." } } },
    async run({ session, args, link }) {
      admin(session);
      const ws = session.workspace.id, was = given(args, "product") ? named(await loadProducts(ws), args.product, "product") : null, areas = await topAreas(ws);
      const name = text(args.name) ?? was?.name ?? bad("name is required for a new product.");
      ok(await saveProduct({
        id: was?.id, name, ownerId: !given(args, "owner") ? was?.ownerWorkspaceUserId ?? null : none(args.owner) ? null : (await findTeammate(session, String(args.owner))).id,
        themeIds: args.areas ? (args.areas as string[]).map(a => named(areas, a, "area").id) : areas.filter(a => was && a.line === was.id).map(a => a.id),
      }));
      return { ok: true, ...(await LOAD.products(session, link)) };
    },
  }),
  appTool({
    name: "delete_product",
    writes: true,
    settings: true,
    description: "Delete a product. Its areas and requests stay. Admins only.",
    input: { properties: { product: PRODUCT }, required: ["product"] },
    async run({ session, args }) {
      admin(session);
      const p = named(await loadProducts(session.workspace.id), args.product, "product");
      ok(await deleteProduct(p.id));
      return { ok: true, deleted: p.name };
    },
  }),
  appTool({
    name: "set_scoring",
    writes: true,
    settings: true,
    description: "Choose the score that ranks requests: revenue_priority (the default), rice, or custom with your own formula. get_settings with parts scoring says what a formula can use. Admins only.",
    input: { properties: { score: { type: "string", enum: Object.keys(SCORE) }, name: { type: "string", description: "For custom, up to 24 characters." }, formula: { type: "string", description: "For custom, like reach * impact / fallback([Effort], 1)." } }, required: ["score"] },
    async run({ session, args, link }) {
      admin(session);
      const preset = SCORE[args.score as keyof typeof SCORE], was = session.workspace.scoring;
      if (preset !== "custom" && (given(args, "name") || given(args, "formula"))) bad("name and formula go with score custom.");
      const old = was?.preset === "custom" ? was : undefined;
      ok(await saveScoring(preset === "custom" ? { preset, name: text(args.name) ?? old?.name, formula: text(args.formula) ?? old?.formula } : { preset }));
      return { ok: true, ...(await LOAD.scoring({ ...session, workspace: await workspaceNow(session.workspace.id) }, link)) };
    },
  }),
];
