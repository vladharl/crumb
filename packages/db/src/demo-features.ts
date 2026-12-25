// The newer half of the demo workspace (demo.ts seeds the core): everything
// Crumb gained after the first 28 requests. Customers in a hierarchy with
// renewals and deals, requests from Slack, Freshdesk, Gong, the ideas portal,
// Crumb Line and the mobile SDK, queues, tickets with releases, proposals from
// the background reviewer, dashboards, notices and usage events.
//
// Nothing here is connected for real: no token is stored, every address ends
// in .example, and no job may call out for the demo (isDemo in the dashboard).
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "./client";
import { rng } from "./demo-signals";
import {
  workspaces, accounts, accountUsers, items, replies, replyMentions, initiatives, statusEvents, changelogEntries,
  productAreas, productLines, customFields, customRoles, workspaceUsers, crmOpportunities, itemOpportunities, itemRecords,
  queues, routingRules, tags, itemTags, itemTickets, customerNotifications, notices, noticeRecipients, dashboards,
  insightViews, savedViewPeople, savedViews, aiSummaries, roadmapViews, roadmapFollows, portalVotes, conversations, conversationMessages,
  agentProposals, agentRuns, dedupeSuggestions, initiativeSuggestions, inboundCaptures, integrationConnections, analyticsConnections, cohorts, cohortMembers, usageEvents,
  type CustomValues, type ItemContext, type AccountSuccess,
} from "./schema";

const DAY = 86_400_000;
const HOUR = 1 / 24;

export type DemoCtx = {
  wsId: string;
  now: number;
  /** Teammates, customers, accounts, roadmap items and requests seeded so far. */
  tm: Record<string, { id: string }>;
  person: Record<string, typeof accountUsers.$inferSelect>;
  acct: Record<string, typeof accounts.$inferSelect>;
  ini: Record<string, { id: string }>;
  items: Array<typeof items.$inferSelect>;
  areaId: Record<string, string>;
  themeId: Record<string, string>;
};

// [title, type, status, who, days ago, days to close, owner, area, body, reason]
const HISTORY: Array<[string, Req["type"], "shipped" | "declined", string, number, number, string, string, string, string]> = [
  ["Print a calendar week on one page", "idea", "shipped", "Grace Holt", 181, 41, "KM", "Communication / Calendar", "Teachers pin the week on the staff room wall. It prints on three pages.", "Schools ask for it every term"],
  ["Meet screen share shows a black window", "bug", "shipped", "Ben Fischer", 172, 12, "KM", "Communication / Meet", "Sharing the records app shows black to everyone else.", "Blocks daily use at a health customer"],
  ["Move many files between shared drives", "idea", "shipped", "Diego Ruiz", 164, 47, "TO", "Files / Drive", "We reorganize depots each year and move files one by one.", "Saves admins hours, and support hears it weekly"],
  ["Comment on a chart in Sheets", "idea", "shipped", "Sofia Marino", 156, 33, "HS", "Documents / Sheets", "We talk about the chart in email because it can't hold a comment.", "Asked by four retail and media teams"],
  ["Play music while on hold in Meet", "idea", "declined", "Jonah Park", 152, 9, "KM", "Communication / Meet", "Our guests wait in silence.", "Meetings have no hold state, and the lobby already shows a message"],
  ["Mail rules stop after 200 rules", "bug", "shipped", "Erin Walsh", 144, 18, "PR", "Communication / Mail", "New rules save but never run once we pass 200.", "Silent failure for our largest accounts"],
  ["Find a file by who sent it", "idea", "shipped", "Martin Cole", 137, 38, "TO", "Files / Drive", "I know who shared it, not what it was called.", "Top search complaint in the spring survey"],
  ["Meeting notes in Spanish and Portuguese", "idea", "shipped", "Lea Novak", 131, 52, "KM", "Communication / Meet", "Notes come out in English even when we speak Spanish.", "Opens the feature to our Latin America customers"],
  ["Docs loses the cursor when two people type", "bug", "shipped", "Ivy Chen", 128, 7, "HS", "Documents / Docs", "The page jumps to where the other person types.", "Hits every shared document"],
  ["Export contacts as a printed phone book", "idea", "declined", "Noah Reyes", 124, 6, "PR", "Communication / Mail", "A booklet for the front desk would be nice.", "Exporting to Sheets and printing covers it"],
  ["Share a map route with a customer", "idea", "shipped", "Erin Walsh", 119, 35, "TO", "Maps / Routes", "Customers call to ask where the van is.", "Cuts support calls for delivery teams"],
  ["Photos upload stops on hotel wifi", "bug", "shipped", "Lea Novak", 115, 15, "TO", "Files / Photos", "The upload never picks up again after the connection drops.", "Photographers lose a night of uploads"],
  ["Bulk invite from a class list", "idea", "shipped", "Grace Holt", 111, 24, "KM", "Communication / Calendar", "I paste 30 addresses one at a time each September.", "Needed before the school year"],
  ["Lock a tab in Sheets for one person", "idea", "shipped", "Sofia Marino", 107, 29, "HS", "Documents / Sheets", "Two people overwrite each other in the budget.", "Finance teams at three customers asked"],
  ["Sign-in fails after a password change", "bug", "shipped", "Dr. Amara Obi", 102, 4, "PR", "Admin / User lifecycle", "Ward staff are locked out for an hour after they change a password.", "Locks people out of work"],
  ["Search inside scanned PDFs in Drive", "idea", "shipped", "Ben Fischer", 98, 44, "TO", "Files / Drive", "Half of our forms are scans.", "Asked by health and legal customers"],
  ["Choose a ringtone per Chat space", "idea", "declined", "Diego Ruiz", 94, 5, "KM", "Communication / Chat", "Drivers want a different sound for dispatch.", "Phones already set sounds per channel in system settings"],
];

type Req = {
  title: string; body: string; type: "bug" | "idea" | "question" | "integration"; status: string;
  who: string; days: number; area?: string; ini?: string; to?: string; queue?: string;
  source: string; severity?: "low" | "medium" | "high" | "critical"; mood?: number; summary?: string;
  conf?: number; effort?: number; tags?: string[];
  lang?: string; titleEn?: string; bodyEn?: string; context?: ItemContext;
  thread?: Array<[from: string, text: string, daysAfter: number]>;
  portal?: { state: "public" | "pending"; votes?: number; flags?: string[]; private?: boolean };
  mergedInto?: string; reason?: string; owner?: string;
  /** Older, finished requests: days from asked to closed, and their own number. */
  closed?: number; seq?: number;
};

export async function seedFeatures(c: DemoCtx): Promise<void> {
  const { wsId, tm, person, acct, ini } = c;
  const ago = (days: number) => new Date(c.now - days * DAY);
  const ahead = (days: number) => new Date(c.now + days * DAY);
  const r = rng(77);

  // ── fields, for scoring and segments ──
  const fieldRows = await db.insert(customFields).values([
    { workspaceId: wsId, entity: "account", label: "Region", type: "select", options: ["North America", "Europe", "Latin America", "Asia Pacific"], position: 0 },
    { workspaceId: wsId, entity: "account", label: "Industry", type: "select", options: ["Logistics", "Health", "Retail", "Media", "Education", "Legal", "Travel", "Energy", "Food", "Software"], position: 1 },
    { workspaceId: wsId, entity: "account", label: "Seats", type: "number", position: 2 },
    { workspaceId: wsId, entity: "item", label: "Confidence", type: "number", position: 0 },
    { workspaceId: wsId, entity: "item", label: "Effort", type: "number", position: 1 },
    { workspaceId: wsId, entity: "item", label: "Deal blocker", type: "select", options: ["Yes", "No"], position: 2 },
  ]).returning({ id: customFields.id, label: customFields.label });
  const field = Object.fromEntries(fieldRows.map((f) => [f.label, f.id])) as Record<string, string>;

  // ── customers ──
  type Acct = { name: string; arr: number; people: Array<[name: string, email: string, locale?: string]>; level?: string; parent?: string; source?: string; since: number };
  const more: Acct[] = [
    { name: "Northwind Group", arr: 0, level: "parent", since: 900, people: [["Helena Brandt", "helena@northwind.example"]] },
    { name: "Northwind Gdańsk depot", arr: 0, level: "location", parent: "Northwind Logistics", since: 500, people: [["Piotr Zieliński", "piotr@northwind.example"]] },
    { name: "Northwind Rotterdam depot", arr: 0, level: "location", parent: "Northwind Logistics", since: 420, people: [["Femke de Vries", "femke@northwind.example"]] },
    { name: "Lumen Energy", arr: 540_000, source: "crm", since: 610, people: [["Oluwaseun Ade", "seun@lumen.example"], ["Karin Lund", "karin@lumen.example"]] },
    { name: "Kestrel Airlines", arr: 380_000, source: "crm", since: 480, people: [["Rafael Souza", "rafael@kestrel.example", "pt-BR"], ["Mei Tanaka", "mei@kestrel.example", "ja"]] },
    { name: "Harborview Hotels", arr: 230_000, source: "stripe", since: 340, people: [["Claire Dubois", "claire@harborview.example", "fr"], ["Tom Becker", "tom@harborview.example", "de"]] },
    { name: "Casa Verde Foods", arr: 64_000, source: "stripe", since: 220, people: [["Marisol Vega", "marisol@casaverde.example", "es"]] },
    { name: "Pixel & Oak", arr: 9_600, source: "stripe", since: 90, people: [["Ada Lindqvist", "ada@pixeloak.example"]] },
  ];
  for (const a of more) {
    const [row] = await db.insert(accounts).values({
      workspaceId: wsId, name: a.name, arrCents: a.arr * 100, arrSource: a.source ?? "manual", since: ago(a.since),
      level: a.level ?? "account", parentAccountId: a.parent ? acct[a.parent]!.id : null,
    }).returning();
    acct[a.name] = row!;
    const ps = await db.insert(accountUsers).values(a.people.map(([name, email, locale], i) => ({
      workspaceId: wsId, accountId: row!.id, name, email, locale: locale ?? null, role: i === 0 ? "admin" : "member",
      initials: name.split(" ").map((s) => s[0]).join("").slice(0, 2).toUpperCase(),
    }))).returning();
    for (const p of ps) person[p.name] = p;
  }

  // Renewals, segments, and what the customer success tools say.
  const synced = ago(0.02).toISOString();
  const success = (health: number, label: string, risk: string | null, renewal: Date | null, visitors: number, nps: number): AccountSuccess => ({
    gainsight: { companyId: "demo", health, healthLabel: label, renewal: renewal ? renewal.toISOString().slice(0, 10) : null, risk, syncedAt: synced },
    pendo: { visitors30d: visitors, activeDays30d: Math.min(22, 8 + Math.round(health / 7)), events30d: visitors * 41, lastVisit: ago(0.3).toISOString(), nps, syncedAt: synced },
  });
  const profile: Array<[name: string, region: string, industry: string, seats: number, renews: number | null, crm: boolean, success: AccountSuccess | null, parent?: string]> = [
    ["Northwind Logistics", "Europe", "Logistics", 1400, 134, true, success(74, "Green", null, ahead(134), 812, 9), "Northwind Group"],
    ["Halcyon Health", "North America", "Health", 960, 88, true, success(58, "Yellow", "Audit retention is a renewal condition", ahead(88), 540, 7)],
    ["Tidewater Retail", "North America", "Retail", 700, 41, true, success(49, "Yellow", "Two open bugs on vendor contracts", ahead(41), 301, 6)],
    ["Bluefin Media", "Europe", "Media", 420, 201, true, success(81, "Green", null, ahead(201), 266, 9)],
    ["Meridian Schools", "North America", "Education", 2200, 160, false, null],
    ["Cedar & Pine Law", "North America", "Legal", 150, 55, true, success(63, "Yellow", null, ahead(55), 97, 8)],
    ["Orbitly", "North America", "Software", 40, null, false, null],
    ["Quill Studio", "Europe", "Media", 18, null, false, null],
    ["Lumen Energy", "Europe", "Energy", 1900, 246, true, success(86, "Green", null, ahead(246), 1104, 10)],
    ["Kestrel Airlines", "Latin America", "Travel", 1250, 21, true, success(34, "Red", "Asked for a quote from another vendor", ahead(21), 388, 3)],
    ["Harborview Hotels", "Europe", "Travel", 610, 118, true, success(70, "Green", null, ahead(118), 233, 8)],
    ["Casa Verde Foods", "Latin America", "Food", 85, 71, false, null],
    ["Pixel & Oak", "Europe", "Media", 9, null, false, null],
  ];
  for (const [name, region, industry, seats, renews, crm, s, parent] of profile) {
    const a = acct[name]!;
    const values: CustomValues = { [field.Region!]: region, [field.Industry!]: industry, [field.Seats!]: seats };
    await db.update(accounts).set({
      customValues: values, renewalDate: renews === null ? null : ahead(renews), success: s,
      ...(parent ? { parentAccountId: acct[parent]!.id } : {}),
      ...(crm ? { externalCrmProvider: "salesforce", externalCrmId: `001DEMO${a.id.slice(0, 8)}`, crmSyncedAt: ago(0.03), arrSource: "crm" } : {}),
    }).where(eq(accounts.id, a.id));
  }

  // People matched to Salesforce contacts by email.
  const inCrm = new Set(profile.filter(([, , , , , crm]) => crm).map(([name]) => acct[name]!.id));
  for (const [i, p] of Object.values(person).entries()) {
    if (inCrm.has(p.accountId)) await db.update(accountUsers).set({ externalCrmId: `003DEMO${i + 1}` }).where(eq(accountUsers.id, p.id));
  }

  const deals: Array<[account: string, name: string, stage: string, kind: "open" | "won" | "lost", amount: number, close: number, renewal: boolean]> = [
    ["Halcyon Health", "Halcyon renewal", "Negotiation", "open", 325_000, 88, true],
    ["Kestrel Airlines", "Kestrel renewal", "At risk", "open", 380_000, 21, true],
    ["Tidewater Retail", "Tidewater renewal", "Proposal", "open", 275_000, 41, true],
    ["Cedar & Pine Law", "Cedar & Pine: 60 more seats", "Proposal", "open", 42_000, 34, false],
    ["Northwind Logistics", "Northwind fleet expansion", "Discovery", "open", 180_000, 76, false],
    ["Lumen Energy", "Lumen: field teams", "Negotiation", "open", 210_000, 49, false],
    ["Harborview Hotels", "Harborview: front desk rollout", "Closed Won", "won", 96_000, -18, false],
    ["Bluefin Media", "Bluefin: newsroom seats", "Closed Won", "won", 58_000, -33, false],
    ["Meridian Schools", "Meridian: district pilot", "Closed Lost", "lost", 74_000, -26, false],
  ];
  const dealRows = await db.insert(crmOpportunities).values(deals.map(([a, name, stage, stageKind, amount, close, isRenewal], i) => ({
    workspaceId: wsId, accountId: acct[a]!.id, provider: "salesforce", externalId: `006DEMO${i + 1}`, name, stage, stageKind,
    amountCents: amount * 100, closeDate: ahead(close), isRenewal, syncedAt: ago(0.03),
  }))).returning({ id: crmOpportunities.id, name: crmOpportunities.name });
  const deal = Object.fromEntries(dealRows.map((d) => [d.name, d.id]));

  // ── products (what Googol sells, each made of areas), owners of areas ──
  const lines = await db.insert(productLines).values([
    { workspaceId: wsId, name: "Googol Workspace", ownerWorkspaceUserId: tm.PR!.id, position: 0 },
    { workspaceId: wsId, name: "Googol Maps", ownerWorkspaceUserId: tm.TO!.id, position: 1 },
  ]).returning({ id: productLines.id });
  const lineOf: Record<string, number> = { Communication: 0, Documents: 0, Files: 0, Admin: 0, Maps: 1 };
  for (const [theme, i] of Object.entries(lineOf)) {
    if (c.themeId[theme]) await db.update(productAreas).set({ productLineId: lines[i]!.id }).where(eq(productAreas.id, c.themeId[theme]!));
  }
  const areaOwner: Record<string, string> = {
    "Communication / Mail": "PR", "Communication / Meet": "KM", "Communication / Calendar": "KM", "Communication / Chat": "KM",
    "Documents / Docs": "HS", "Documents / Sheets": "HS", "Files / Drive": "TO", "Files / Photos": "TO", "Maps / Routes": "TO", "Admin / Audit and compliance": "PR",
  };
  for (const [path, who] of Object.entries(areaOwner)) await db.update(productAreas).set({ ownerWorkspaceUserId: tm[who]!.id }).where(eq(productAreas.id, c.areaId[path]!));

  // ── queues and routing ──
  const queueRows = await db.insert(queues).values([
    { workspaceId: wsId, name: "Bugs", replyTargetHours: 8, ownerWorkspaceUserId: tm.KM!.id },
    { workspaceId: wsId, name: "Enterprise", replyTargetHours: 4, ownerWorkspaceUserId: tm.PR!.id },
    { workspaceId: wsId, name: "Ideas", replyTargetHours: 48, ownerWorkspaceUserId: tm.HS!.id },
    { workspaceId: wsId, name: "Support", replyTargetHours: 8, ownerWorkspaceUserId: tm.LF!.id },
  ]).returning({ id: queues.id, name: queues.name });
  const queue = Object.fromEntries(queueRows.map((q) => [q.name, q.id]));
  // One rule for each kind of place a request can go, so "Who gets what" shows
  // them all. Only ideas from the chat assistant are left without a rule.
  await db.insert(routingRules).values([
    { workspaceId: wsId, position: 0, name: "Audit and compliance", match: { keywords: ["audit", "compliance", "regulator"] }, outcome: "person", queueId: queue.Enterprise, assigneeId: tm.PR!.id },
    { workspaceId: wsId, position: 1, name: "Questions", match: { types: ["question"] }, outcome: "person", queueId: queue.Support, assigneeId: tm.LF!.id },
    { workspaceId: wsId, position: 2, name: "Bugs from support tools", match: { types: ["bug"], sources: ["freshdesk", "intercom", "line"] }, outcome: "person", queueId: queue.Bugs, assigneeId: tm.KM!.id },
    { workspaceId: wsId, position: 3, name: "Bugs from the widget", match: { types: ["bug"], sources: ["widget"] }, outcome: "fix", queueId: queue.Bugs, assigneeId: tm.KM!.id },
    { workspaceId: wsId, position: 4, name: "Ideas from sales", match: { types: ["idea"], sources: ["gong", "salesforce", "slack"] }, outcome: "product", assigneeId: tm.TO!.id },
    { workspaceId: wsId, position: 5, name: "Ideas from customers", match: { types: ["idea"], sources: ["widget", "email", "portal", "github", "discord"] }, outcome: "product", queueId: queue.Ideas, assigneeId: tm.HS!.id },
  ]);

  // ── more requests ── Appended after the first 28, whose ids demo-tickets.ts
  // in the dashboard counts on.
  const iphone: ItemContext = { platform: "ios", os: "iOS 18.2", device: "iPhone 15 Pro", app_version: "6.2.0", channel: "production" };
  const pixel: ItemContext = { platform: "android", os: "Android 15", device: "Pixel 9", app_version: "6.2.0", channel: "production" };
  const reqs: Req[] = [
    { title: "Drafts disappear after switching apps", type: "bug", status: "progress", who: "Rafael Souza", days: 9, source: "freshdesk", area: "Communication / Mail", to: "PR", queue: "Bugs", severity: "critical", mood: -0.8, conf: 0.9, effort: 2, tags: ["Mail 6.2", "Data loss"], context: iphone, reason: "Customers lose work, and a renewal depends on it", owner: "PR",
      body: "Since Mail 6.2 our crew managers lose half-written reports when they switch to the roster app and back. Four people today.",
      summary: "Mail 6.2 on iPhone drops unsaved drafts when the app goes to the background. Blocks crew reports at Kestrel.",
      thread: [["v:PR", "This is our top bug right now, Rafael. We can reproduce it on iPhone. A fix is in testing.", 0.2], ["Rafael Souza", "Thank you. Our renewal review is next month, so a date would help me a lot.", 1.1], ["v:PR", "6.2.1 goes to beta this week. I'll write here the moment it's live.", 1.3]] },
    { title: "Mail loses my draft when the phone locks", type: "bug", status: "duplicate", who: "Tom Becker", days: 7, source: "intercom", area: "Communication / Mail", severity: "high", mood: -0.7, mergedInto: "Drafts disappear after switching apps", context: iphone,
      body: "Phone locks while I'm writing, I unlock it, the draft is empty." },
    { title: "Se borran los borradores del teléfono", titleEn: "Drafts get deleted on the phone", lang: "es", type: "bug", status: "duplicate", who: "Marisol Vega", days: 6, source: "line", area: "Communication / Mail", severity: "high", mood: -0.6, mergedInto: "Drafts disappear after switching apps",
      body: "Escribí el pedido de la semana y al volver al correo ya no estaba. Uso el teléfono para todo.", bodyEn: "I wrote this week's order and when I came back to the mail app it was gone. I use my phone for everything." },
    { title: "Mail 6.2 drains the battery on iPhone", type: "bug", status: "review", who: "Claire Dubois", days: 8, source: "freshdesk", area: "Communication / Mail", to: "KM", queue: "Bugs", severity: "high", mood: -0.6, conf: 0.8, effort: 3, tags: ["Mail 6.2"], context: iphone,
      body: "Front desk phones used to last a full shift. Since the update they need a charge by lunch.",
      summary: "Background refresh in Mail 6.2 uses far more battery. Front desk phones die mid-shift.",
      thread: [["v:KM", "Thanks Claire. Can you tell me if background refresh is on for Mail on those phones?", 0.3], ["Claire Dubois", "Yes, it is on for all of them. We need it for guest messages.", 0.9]] },
    { title: "Spreadsheet import keeps cell colors", type: "idea", status: "planned", who: "Karin Lund", days: 26, source: "slack", area: "Documents / Sheets", to: "HS", conf: 0.7, effort: 3, mood: 0.1, reason: "Three energy and retail teams move from other tools this quarter", owner: "HS",
      body: "Our budget files use color to mark approval. The import drops it and we redo it by hand." },
    { title: "Shared drive quota per team", type: "idea", status: "planned", who: "Oluwaseun Ade", days: 23, source: "gong", area: "Files / Drive", ini: "storage", to: "TO", queue: "Enterprise", conf: 0.8, effort: 5, severity: "medium", mood: 0.2, tags: ["Deal blocker"], reason: "Needed for the Lumen field teams deal", owner: "TO",
      body: "From the call: “One field team fills the drive and the other nine are stuck. We need a limit per team before we roll out to the field.”",
      summary: "Lumen wants a storage limit per team before it adds 600 field seats." },
    { title: "Offline maps for areas without signal", type: "idea", status: "review", who: "Femke de Vries", days: 19, source: "gong", area: "Maps / Routes", ini: "ev", to: "TO", conf: 0.6, effort: 8, mood: 0.1,
      body: "Drivers lose the route near the docks. They want to download the day's area before they leave." },
    { title: "Webhook when a shared drive file changes", type: "idea", status: "open", who: "Ada Lindqvist", days: 14, source: "github", area: "Files / Drive", queue: "Ideas", conf: 0.5, effort: 3, mood: 0.2, tags: ["API"],
      body: "We build a small asset pipeline on top of Drive. Today we poll every minute. A webhook on create and update would remove that." },
    { title: "Slash commands in Chat for our own bots", type: "idea", status: "open", who: "Ivy Chen", days: 13, source: "discord", area: "Communication / Chat", queue: "Ideas", conf: 0.5, effort: 5, mood: 0.3, tags: ["API"],
      body: "Posted in the community server: we want /deploy and /oncall in Chat spaces, with a reply only the person sees.",
      thread: [["v:HS", "Noted, Ivy. Would one command per bot cover it, or do you need several?", 1]] },
    { title: "Captions in Turkish for depot briefings", type: "idea", status: "open", who: "Piotr Zieliński", days: 12, source: "salesforce", area: "Communication / Meet", ini: "captions", to: "KM", conf: 0.8, effort: 2, mood: 0.1,
      body: "Logged from the Northwind account: half of the night shift in Gdańsk speaks Turkish and follows the briefing on Meet." },
    { title: "予定の招待を開くとアプリが落ちる", titleEn: "The app crashes when I open a calendar invite", lang: "ja", type: "bug", status: "review", who: "Mei Tanaka", days: 5, source: "widget", area: "Communication / Calendar", to: "KM", queue: "Bugs", severity: "high", mood: -0.7, conf: 0.9, effort: 1, context: iphone, tags: ["Mail 6.2"],
      body: "メールから予定の招待を開くと、アプリがすぐに終了します。毎回起きます。", bodyEn: "When I open a calendar invite from an email, the app closes at once. It happens every time.",
      summary: "Opening a calendar invite from Mail crashes the iPhone app every time." },
    { title: "Shift handover template for Docs", type: "idea", status: "deferred", who: "Karin Lund", days: 38, source: "email", area: "Documents / Docs", mood: 0, reason: "Templates can be shared by hand today. We'll look again after pageless export ships.", owner: "HS",
      body: "A ready-made handover page would save each site from making its own." },
    { title: "Fax a Doc from the print menu", type: "idea", status: "declined", who: "Martin Cole", days: 44, source: "email", area: "Documents / Docs", to: "HS", mood: 0, reason: "Only one customer asked in two years, and partner add-ons cover it.", owner: "HS",
      body: "Two courts still ask for fax. Could the print menu send one?",
      thread: [["v:HS", "We won't build this one, Martin. A fax add-on in the marketplace does the job, and I've sent you two that other law firms use.", 3]] },
    { title: "Undo send from the notification", type: "idea", status: "open", who: "Lea Novak", days: 2.5, source: "widget", area: "Communication / Mail", ini: "undo", mood: 0.2, conf: 0.6, effort: 2, context: pixel,
      body: "When a mail goes out I get a banner. Let me take it back from there.",
      thread: [["v:PR", "Good idea, and it fits the longer undo we are building now. I added it there.", 1]] },
    { title: "Voice note: route changes while I drive", type: "idea", status: "open", who: "Diego Ruiz", days: 1.8, source: "widget", area: "Maps / Routes", ini: "ev", mood: 0.1, conf: 0.6, effort: 3, context: { ...pixel, voice: "transcribed" },
      body: "The route changed while I was on the bridge and I only noticed two exits later. Say it out loud before you change it, please." },
    // Posted on the public ideas portal.
    { title: "Schedule a Meet call from a Chat thread", type: "idea", status: "planned", who: "Jonah Park", days: 31, source: "portal", area: "Communication / Chat", to: "KM", queue: "Ideas", portal: { state: "public", votes: 9 }, mood: 0.3, conf: 0.8, effort: 2, reason: "Most voted idea on the portal", owner: "KM",
      body: "We decide to talk in Chat, then someone has to open Calendar. A button in the thread would do it.",
      thread: [["Lea Novak", "Yes please. Our desk does this ten times a day.", 2], ["v:KM", "Planned for next quarter. It will invite everyone in the thread, and you can remove people first.", 6]] },
    { title: "Folder colors in shared drives", type: "idea", status: "open", who: "Grace Holt", days: 22, source: "portal", area: "Files / Drive", queue: "Ideas", portal: { state: "public", votes: 6 }, mood: 0.4, conf: 0.7, effort: 1,
      body: "Teachers find the right folder by color. It works in My Drive but not in shared drives.", thread: [["Ada Lindqvist", "Same for our client folders.", 4], ["v:TO", "We like this one. Six votes so far, so it goes into the next planning round.", 6]] },
    { title: "Slide numbers that skip hidden slides", type: "idea", status: "shipped", who: "Noah Reyes", days: 58, source: "portal", area: "Documents / Docs", to: "HS", portal: { state: "public", votes: 4 }, mood: 0, closed: 26, reason: "Quick fix that came up on the portal twice", owner: "HS",
      body: "The count is wrong when I hide backup slides.", thread: [["v:HS", "Done. Hidden slides no longer count.", 24]] },
    { title: "Keep two calendars side by side on a phone", type: "idea", status: "open", who: "Tom Becker", days: 11, source: "portal", area: "Communication / Calendar", queue: "Ideas", portal: { state: "public", votes: 3 }, mood: 0.1,
      body: "I manage bookings for two hotels and switch back and forth all day.",
      thread: [["v:HS", "Thanks Tom. Is it the day view you compare, or the week?", 1]] },
    { title: "Export the depot rota to Sheets", type: "idea", status: "open", who: "Erin Walsh", days: 6, source: "portal", area: "Documents / Sheets", portal: { state: "public", private: true, votes: 1 }, mood: 0,
      body: "On our private board: the rota lives in Calendar and payroll needs it in Sheets each Friday.",
      thread: [["v:HS", "Got it. We are checking if the planned Calendar export can run on a schedule.", 1]] },
    { title: "Read a long email out loud", type: "idea", status: "open", who: "Rafael Souza", days: 0.6, source: "portal", area: "Communication / Mail", portal: { state: "pending", votes: 1 }, mood: 0.2,
      body: "For crew in the car between terminals. Play, pause, next email." },
    { title: "Best prices for seats see my page", type: "idea", status: "open", who: "Ada Lindqvist", days: 0.4, source: "portal", portal: { state: "pending", votes: 1, flags: ["link from a new poster", "spam words: best prices"] }, mood: 0,
      body: "Compare seat prices for your team at https://deals.example before you renew." },
    // From Crumb Line, the assistant that takes feedback in a chat.
    { title: "Wants a longer undo send on the phone", type: "idea", status: "open", who: "Marisol Vega", days: 1.2, source: "line", area: "Communication / Mail", mood: 0.1, conf: 0.7, effort: 2,
      body: "Sends orders from the phone and often forgets the attachment. Wants at least one minute to take an email back." },
    { title: "Charged twice for the same seats", type: "question", status: "open", who: "Claire Dubois", days: 0.9, source: "line", severity: "medium", mood: -0.6, queue: "Support", area: "Admin / User lifecycle",
      body: "Sees two charges for the same 40 seats and asked to talk to a person." },
    { title: "Guest messages open in the wrong language", type: "bug", status: "open", who: "Tom Becker", days: 0.25, source: "line", mood: -0.4, severity: "medium",
      body: "Mail shows German guest messages with English buttons after each restart. Asked twice for someone to call back." },
    { title: "Storage warning email goes to the wrong admin", type: "bug", status: "open", who: "Oluwaseun Ade", days: 0.7, source: "freshdesk", ini: "storage", area: "Files / Drive", queue: "Bugs", severity: "low", mood: 0, conf: 0.8, effort: 1,
      body: "The person who left us still gets our storage emails. I never saw one." },
    { title: "Vans need free chargers shown on the route", type: "idea", status: "open", who: "Femke de Vries", days: 0.5, source: "slack", area: "Maps / Routes", mood: 0.1,
      body: "Shared from Slack: Rotterdam drivers lose time at busy chargers. Can the route show which ones are free?" },
    { title: "Phone app forgets which account I use to send", type: "bug", status: "progress", who: "Jonah Park", days: 16, source: "intercom", area: "Communication / Mail", severity: "medium", mood: -0.4, conf: 0.9, effort: 1, queue: "Bugs", reason: "Small fix, and it hits everyone with two addresses", owner: "PR",
      body: "I have a personal and a newsroom address. New mails start from the personal one every time.",
      thread: [["v:PR", "Found it. The fix is on its way to the next release. I'll let you know in two weeks.", 2]] },
    // The quarter before, finished: gives every report something to compare
    // this quarter with. Numbered below the first 28.
    ...HISTORY.map(([title, type, status, who, days, closed, to, area, body, reason], i): Req => ({
      title, type, status, who, days, closed, to, area, body, reason, owner: to, source: i % 3 === 0 ? "freshdesk" : i % 3 === 1 ? "widget" : "email", seq: 81 + i,
      mood: type === "bug" ? -0.2 : 0.2, thread: [[`v:${to}`, status === "declined" ? "Thanks for the detail. We won't build this one, and here is why: " + reason.charAt(0).toLowerCase() + reason.slice(1) + "." : "Thanks, this helps. I'll write here when it moves.", 0.4 + (i % 5) * 0.4], ...(status === "shipped" ? [[`v:${to}`, "This is live now. Tell me if anything looks off.", closed + 0.05] as [string, string, number]] : [])],
    })),
  ];

  const ws0 = c.items.length + 101;
  const tagRows = await db.insert(tags).values(["Mail 6.2", "Data loss", "Deal blocker", "API", "Accessibility", "Mobile"].map((name) => ({ workspaceId: wsId, name }))).returning({ id: tags.id, name: tags.name });
  const tag = Object.fromEntries(tagRows.map((t) => [t.name, t.id]));
  const steps: Record<string, string[]> = {
    open: [], review: ["review"], planned: ["review", "planned"], progress: ["review", "planned", "progress"], shipped: ["review", "planned", "progress", "shipped"],
    declined: ["review", "declined"], deferred: ["review", "deferred"], duplicate: ["duplicate"],
  };
  const find = (title: string) => {
    const it = c.items.find((i) => i.title.startsWith(title) || i.titleTranslated?.startsWith(title));
    if (!it) throw new Error(`no demo request "${title}"`);
    return it;
  };
  const replyRows: Array<typeof replies.$inferInsert> = [];
  const events: Array<typeof statusEvents.$inferInsert> = [];
  const target: Record<string, number> = { Bugs: 8, Enterprise: 4, Ideas: 48, Support: 8 };
  for (const [i, q] of reqs.entries()) {
    const p = person[q.who]!;
    const at = ago(q.days);
    const merged = q.mergedInto ? find(q.mergedInto) : null;
    const mergedAt = merged ? new Date(at.getTime() + 0.3 * DAY) : null;
    const values: CustomValues = {
      ...(q.conf ? { [field.Confidence!]: q.conf } : {}), ...(q.effort ? { [field.Effort!]: q.effort } : {}),
      ...(q.tags?.includes("Deal blocker") ? { [field["Deal blocker"]!]: "Yes" } : {}),
    };
    const [row] = await db.insert(items).values({
      workspaceId: wsId, accountId: p.accountId, submitterId: p.id, seq: q.seq ?? ws0 + i, shortId: `FB-${q.seq ?? ws0 + i}`,
      title: q.title, body: q.body, type: q.type, status: q.status, source: q.source, context: q.context ?? null,
      assigneeId: q.to ? tm[q.to]!.id : null, initiativeId: q.ini ? ini[q.ini]!.id : null, queueId: q.queue ? queue[q.queue]! : null,
      productAreaId: q.area ? c.areaId[q.area]! : null, productAreaSource: q.area ? (i % 3 ? "human" : "ai") : null,
      detectedLang: q.lang ?? "en", titleTranslated: q.titleEn ?? null, bodyTranslated: q.bodyEn ?? null, translatedAt: q.lang ? at : null,
      aiType: q.type, aiSeverity: q.severity ?? (q.type === "bug" ? "medium" : "low"), aiSentiment: q.mood ?? 0, aiUrgency: q.severity === "critical" ? 0.95 : q.severity === "high" ? 0.75 : 0.35,
      aiSummary: q.summary ?? null, aiTriagedAt: at, customValues: values,
      // Reminders count as sent, so the timer sweep leaves the demo alone.
      replyDueAt: q.queue && !q.thread?.some(([f]) => f.startsWith("v:")) && q.status === "open" ? new Date(at.getTime() + target[q.queue]! * HOUR * DAY) : null, replyReminded: 2,
      portalState: q.portal?.state ?? null, portalPrivate: q.portal?.private ?? false, portalFlags: q.portal?.flags ?? null,
      mergedIntoId: merged?.id ?? null, mergedAt, mergedByWorkspaceUserId: merged ? tm.PR!.id : null,
      createdAt: at, updatedAt: at,
    }).returning();
    c.items.push(row!);
    replyRows.push({ itemId: row!.id, accountUserId: p.id, body: q.body, internal: false, createdAt: at });
    for (const [from, text, after] of q.thread ?? []) {
      const when = new Date(Math.min(at.getTime() + after * DAY, c.now - 60_000));
      replyRows.push({ itemId: row!.id, body: text, internal: false, createdAt: when,
        ...(from.startsWith("v:") ? { workspaceUserId: tm[from.slice(2)]!.id } : { accountUserId: person[from]!.id }) });
    }
    const by = tm[q.to ?? "PR"]!.id;
    events.push({ itemId: row!.id, fromStatus: null, toStatus: "open", byWorkspaceUserId: null, at });
    let prev = "open";
    const path = steps[q.status]!;
    path.forEach((s, k) => {
      const last = k === path.length - 1;
      events.push({ itemId: row!.id, fromStatus: prev, toStatus: s, byWorkspaceUserId: by, at: new Date(at.getTime() + (q.closed ? ((k + 1) / path.length) * q.closed : ((k + 1) / (path.length + 1)) * q.days * 0.6) * DAY),
        reason: last ? q.reason ?? null : null, ownerWorkspaceUserId: last && q.owner ? tm[q.owner]!.id : null });
      prev = s;
    });
    if (q.tags) await db.insert(itemTags).values(q.tags.map((t, k) => ({ itemId: row!.id, tagId: tag[t]!, source: k ? "human" : "ai" })));
  }
  await db.insert(replies).values(replyRows);
  await db.insert(statusEvents).values(events);
  await db.update(workspaces).set({ nextItemSeq: ws0 + reqs.filter((q) => !q.seq).length }).where(eq(workspaces.id, wsId));

  // ── the first requests, brought up to date ──
  const older: Array<[title: string, conf: number, effort: number, queue: string | null, to?: string]> = [
    ["Undo send window", 0.9, 3, "Ideas"], ["Recall an email", 0.8, 3, "Enterprise"], ["Pageless docs print", 0.9, 5, "Bugs"], ["Export a pageless", 0.8, 5, null],
    ["Live captions in Polish", 0.8, 2, "Ideas"], ["Shared drive hit", 0.9, 2, "Bugs"], ["Show free EV", 0.6, 8, "Ideas", "TO"], ["Audit logs only", 0.9, 5, "Enterprise"],
    ["Keep audit logs", 0.8, 5, "Enterprise", "PR"], ["Dark mode for", 0.7, 5, "Ideas", "HS"], ["Threaded replies", 0.6, 8, "Ideas", "KM"], ["Chat messages arrive", 0.8, 3, "Bugs"],
    ["Vietnamese captions", 0.8, 2, "Ideas", "KM"], ["Headers and footers", 0.7, 3, null, "HS"], ["Focus time should", 0.6, 3, "Ideas", "KM"], ["Let some people", 0.5, 2, "Ideas", "KM"],
    ["Report of the largest", 0.7, 2, "Ideas", "TO"], ["Read receipts", 0.6, 3, "Enterprise", "KM"], ["Charger status", 0.7, 5, "Bugs", "TO"], ["Undo send on the mobile", 0.8, 3, "Ideas", "PR"],
    ["Mail search misses", 0.7, 5, "Bugs"], ["Calendar invites show", 0.9, 1, "Bugs"], ["Bulk change owner", 0.7, 3, "Support"],
  ];
  for (const [title, conf, effort, q, to] of older) {
    await db.update(items).set({ customValues: { [field.Confidence!]: conf, [field.Effort!]: effort }, queueId: q ? queue[q]! : null, replyReminded: 2,
      ...(to ? { assigneeId: tm[to]!.id } : {}) }).where(eq(items.id, find(title).id));
  }
  // Teammates answered most of them.
  const answers: Array<[title: string, by: string, days: number, text: string]> = [
    ["Recall an email", "PR", 0.8, "Understood, Dr. Obi. A longer undo window is in the works, and I've added your case to it."],
    ["Export a pageless", "HS", 1.2, "This ships with the print layout export. I'll ask you to try the beta with a real filing."],
    ["Vietnamese captions", "KM", 0.9, "Vietnamese is on the list for the next batch, Grace."],
    ["Captions language resets", "KM", 0.3, "Thanks Lea, we can see it. It forgets the choice when the call ends."],
    ["Report of the largest", "TO", 1.6, "Would one list per shared drive do, or do you need it across all of them?"],
    ["Show free EV", "TO", 2.1, "We're talking to two charger networks about live status. No date yet."],
    ["Focus time should", "KM", 1.1, "Good point. Would you want it to decline, or to suggest another time?"],
    ["Keep audit logs", "PR", 0.5, "Six months today, Martin. Three years is being scoped, and I'll keep you posted."],
    ["Dark mode for", "HS", 3, "We hear this one a lot. It isn't planned yet, and your vote helps."],
    ["Threaded replies", "KM", 1.4, "How many people are in that space, Erin? It helps us pick the right design."],
    ["Chat messages arrive", "KM", 0.2, "Which Android version are the drivers on? We're looking at background delivery."],
    ["Read receipts", "KM", 1.8, "Would a receipt on messages marked urgent be enough?"],
    ["Undo send on the mobile", "PR", 0.7, "Mobile comes right after web, Jonah."],
    ["Headers and footers", "HS", 1, "A footer with your logo is in scope for the export, Ivy."],
    ["Spreadsheet import keeps", "HS", 1.5, "Can you send one budget file we can test with, Karin?"],
    ["Shared drive quota", "TO", 0.6, "Limits per team are planned. I'll bring a draft to our next call."],
    ["Offline maps", "TO", 2.2, "How large is a normal day's area for one driver?"],
    ["Webhook when", "TO", 1.3, "Create and update are clear. Do you need moves and deletes too?"],
    ["Captions in Turkish", "KM", 0.8, "Turkish ships in the same batch as Polish."],
    ["The app crashes when I open", "KM", 0.2, "Thank you. We can reproduce it, and the fix goes into 6.2.1."],
    ["Shift handover template", "HS", 1.9, "We'll set this aside for now, Karin. You can share a template by hand from the file menu today."],
    ["Folder colors", "TO", 2.4, "It's a small change, so this is a good candidate."],
  ];
  await db.insert(replies).values(answers.map(([title, by, days, body]) => {
    const it = find(title);
    return { itemId: it.id, workspaceUserId: tm[by]!.id, internal: false, body, createdAt: new Date(Math.min(it.createdAt.getTime() + days * DAY, c.now - 3_600_000)) };
  }));
  const calm: Array<[title: string, mood: number]> = [["Export a pageless", 0.1], ["Headers and footers", 0.4], ["Undo send on the mobile", 0.1], ["Live captions in Polish", 0], ["Vietnamese captions", 0.3], ["Captions language resets", -0.3], ["Report of the largest", 0.1],
    ["Show free EV", 0.1], ["Focus time should", 0], ["Let some people", 0.3], ["Keep audit logs", 0], ["XLOOKUP into", 0.5], ["VLOOKUP across", 0], ["Export a Photos", 0.4], ["Bulk change owner", 0], ["Dark mode for", 0.1], ["Meet recording", -0.3], ["Threaded replies", 0.1], ["Read receipts", 0.1], ["Recall an email", -0.1]];
  for (const [title, mood] of calm) await db.update(items).set({ aiSentiment: mood }).where(eq(items.id, find(title).id));
  const triage: Array<[title: string, severity: string, mood: number, summary: string]> = [
    ["Undo send window", "medium", 0.1, "Legal team needs up to 2 minutes to take back an email with a wrong attachment."],
    ["Pageless docs print", "high", -0.5, "PDFs from pageless docs have no page numbers, so suppliers reject the contracts."],
    ["Shared drive hit", "critical", -0.8, "A full shared drive blocked uploads for a day with no warning to admins."],
    ["Chat messages arrive", "medium", -0.4, "Drivers on Android get Chat messages 5 to 10 minutes late."],
    ["Calendar invites show", "high", -0.1, "Invites made on a phone ignore the guest's time zone."],
    ["Charger status", "medium", -0.4, "Maps shows chargers as free when they are taken."],
    ["Audit logs only", "high", -0.2, "Regulator asks for 3 years of access logs. Tied to their next renewal."],
    ["Mail search misses", "medium", -0.2, "Search doesn't read text inside attached PDFs."],
  ];
  for (const [title, aiSeverity, aiSentiment, aiSummary] of triage) {
    const it = find(title);
    await db.update(items).set({ aiSeverity, aiSentiment, aiSummary, aiType: it.type, aiUrgency: aiSeverity === "critical" ? 0.9 : 0.6, aiTriagedAt: it.createdAt }).where(eq(items.id, it.id));
  }
  await db.insert(itemTags).values([
    ["Undo send on the mobile", "Mobile"], ["Calendar invites show", "Mobile"], ["Chat messages arrive", "Mobile"], ["Live captions in Polish", "Accessibility"], ["Vietnamese captions", "Accessibility"], ["Dark mode for", "Accessibility"],
  ].map(([title, t]) => ({ itemId: find(title!).id, tagId: tag[t!]! })));
  // Every decision has a reason and an owner (decision log).
  const why: Array<[title: string, to: string, reason: string, owner: string]> = [
    ["Recall an email", "planned", "Same work as the longer undo window, and it closes a compliance gap", "PR"],
    ["Undo send window", "planned", "Four accounts asked, $1.0M ARR between them", "PR"],
    ["Pageless docs print", "planned", "Blocks contracts at two customers with renewals this quarter", "HS"],
    ["Export a pageless", "planned", "Ships together with the print layout export", "HS"],
    ["Shared drive hit", "planned", "A silent failure that cost a customer a day of work", "TO"],
    ["Meet recording", "declined", "Guest recordings belong to the guest's Drive under our data ownership rules", "KM"],
    ["XLOOKUP into", "planned", "Top request from finance teams for two quarters", "HS"],
    ["VLOOKUP across", "planned", "Fixed by the new XLOOKUP", "HS"],
    ["Export a Photos", "planned", "Small effort, and media customers do it by hand every day", "TO"],
  ];
  for (const [title, to, reason, owner] of why) {
    await db.update(statusEvents).set({ reason, ownerWorkspaceUserId: tm[owner]!.id }).where(and(eq(statusEvents.itemId, find(title).id), eq(statusEvents.toStatus, to)));
  }

  // ── deals and records behind requests ──
  const dealLinks: Array<[string, string]> = [
    ["Audit logs only", "Halcyon renewal"], ["Recall an email", "Halcyon renewal"], ["Drafts disappear", "Kestrel renewal"], ["The app crashes when I open", "Kestrel renewal"],
    ["Pageless docs print", "Tidewater renewal"], ["Export a pageless", "Cedar & Pine: 60 more seats"], ["Show free EV", "Northwind fleet expansion"], ["Offline maps", "Northwind fleet expansion"], ["Shared drive quota", "Lumen: field teams"],
  ];
  await db.insert(itemOpportunities).values(dealLinks.map(([t, d]) => ({ workspaceId: wsId, itemId: find(t).id, opportunityId: deal[d]!, linkedBy: tm.PR!.id })));
  await db.insert(itemRecords).values([
    { workspaceId: wsId, itemId: find("Captions in Turkish").id, provider: "salesforce", object: "Case", recordId: "500DEMO01", label: "Case 00041872" },
    { workspaceId: wsId, itemId: find("Drafts disappear").id, provider: "salesforce", object: "Case", recordId: "500DEMO02", label: "Case 00041901" },
  ]);

  // ── tickets and the releases they ship in ──
  type Ticket = [title: string, provider: string, key: string, status: string, cat: string, project: string | null, release: string | null, released: number | null];
  const ticketRows: Ticket[] = [
    ["Undo send window", "jira", "GMAIL-1288", "In Progress", "doing", "GMAIL", "Mail 6.3", null],
    ["Undo send window", "github", "googol/mail-web#2217", "open", "doing", null, null, null],
    ["Pageless docs print", "github", "googol/docs-editor#912", "open", "doing", null, "Docs 4.3", null],
    ["Drafts disappear", "jira", "GMAIL-1341", "In Review", "doing", "GMAIL", "Mail 6.2.1", null],
    ["Phone app forgets", "jira", "GMAIL-1302", "Done", "done", "GMAIL", "Mail 6.2", 12],
    ["Shared drive hit", "jira", "GDRIVE-774", "To Do", "todo", "GDRIVE", null, null],
    ["XLOOKUP into", "github", "googol/sheets-engine#455", "closed", "done", null, "Sheets 8.1", 15],
    ["Export a Photos", "jira", "GPHOTOS-301", "Done", "done", "GPHOTOS", "Photos 9.4", 9],
  ];
  await db.insert(itemTickets).values(ticketRows.map(([t, provider, ticketKey, status, statusCategory, project, release, released]) => ({
    workspaceId: wsId, itemId: find(t).id, provider, ticketKey, status, statusCategory, project, release, releasedAt: released === null ? null : ago(released), syncedAt: ago(0.1), createdAt: ago(20),
  })));
  await db.update(items).set({ externalProvider: "jira", externalTicketId: "GMAIL-1341", externalStatus: "In Review", externalSyncedAt: ago(0.2) }).where(eq(items.id, find("Drafts disappear").id));
  // Done in Jira, and the customer hasn't heard: this one waits in Needs you.
  await db.update(items).set({ externalProvider: "jira", externalTicketId: "GMAIL-1302", externalStatus: "Done", externalSyncedAt: ago(0.15) }).where(eq(items.id, find("Phone app forgets").id));

  // ── who has been told ── Every reply and outcome was mailed, except one
  // shipped request that still shows under "Who hasn't heard back?".
  const untold = find("VLOOKUP across").id;
  const told: Array<typeof customerNotifications.$inferInsert> = [];
  const byItem = new Map(c.items.map((i) => [i.id, i]));
  const allReplies = await db.select({ itemId: replies.itemId, at: replies.createdAt }).from(replies)
    .where(and(inArray(replies.itemId, c.items.map((i) => i.id)), sql`${replies.workspaceUserId} is not null`, eq(replies.internal, false)));
  for (const x of allReplies) if (x.itemId !== untold) told.push({ itemId: x.itemId, accountUserId: byItem.get(x.itemId)!.submitterId, kind: "reply", sentAt: x.at });
  const outcomes = await db.select({ itemId: statusEvents.itemId, to: statusEvents.toStatus, at: statusEvents.at }).from(statusEvents)
    .where(and(inArray(statusEvents.itemId, c.items.map((i) => i.id)), inArray(statusEvents.toStatus, ["planned", "shipped", "declined"])));
  const phone = find("Phone app forgets").id;
  for (const e of outcomes) if (!(e.itemId === untold && e.to === "shipped") && e.itemId !== phone) told.push({ itemId: e.itemId, accountUserId: byItem.get(e.itemId)!.submitterId, kind: "status", toStatus: e.to, sentAt: new Date(e.at.getTime() + 60_000) });
  await db.insert(customerNotifications).values(told);

  // A notice that went to everyone at the asking accounts, in their languages.
  const audience = [["Sofia Marino", "en"], ["Diego Ruiz", "en"], ["Erin Walsh", "en"], ["Piotr Zieliński", "en"], ["Rafael Souza", "pt"], ["Mei Tanaka", "ja"], ["Claire Dubois", "fr"], ["Tom Becker", "de"], ["Marisol Vega", "es"], ["Helena Brandt", "en"], ["Karin Lund", "en"], ["Noah Reyes", "en"]] as const;
  const [notice] = await db.insert(notices).values({
    workspaceId: wsId, itemId: find("XLOOKUP into").id, toStatus: "shipped", audience: "accounts", state: "done", total: audience.length, sent: audience.length - 1, skipped: 1,
    message: "XLOOKUP now reads from any Sheets file you can open. Your old formulas keep working.", createdBy: tm.HS!.id, createdAt: ago(14.9), finishedAt: ago(14.89),
  }).returning({ id: notices.id });
  await db.insert(noticeRecipients).values(audience.map(([name, lang], i) => ({
    noticeId: notice!.id, accountUserId: person[name]!.id, ownItemId: name === "Sofia Marino" ? find("XLOOKUP into").id : null, lang,
    state: i === 11 ? "skipped" : "sent", note: i === 11 ? "unsubscribed" : null, doneAt: ago(14.89),
  })));

  // ── roadmap ──
  const quarter = (plus: number) => { const d = new Date(c.now); const n = d.getUTCFullYear() * 4 + Math.floor(d.getUTCMonth() / 3) + plus; return `${Math.floor(n / 4)}-Q${(n % 4) + 1}`; };
  const plan: Array<[string, string, string]> = [["undo", quarter(0), "high"], ["pageless", quarter(0), "medium"], ["captions", quarter(1), "high"], ["storage", quarter(1), "medium"], ["audit", quarter(1), "medium"], ["ev", quarter(2), "low"], ["focus", quarter(2), "low"]];
  for (const [k, targetQuarter, confidence] of plan) await db.update(initiatives).set({ targetQuarter, confidence }).where(eq(initiatives.id, ini[k]!.id));
  // The days the team aims for: one close, one missed, two next quarter.
  for (const [k, days] of [["undo", -12], ["pageless", 3], ["captions", -48], ["storage", -75]] as const) {
    const day = new Date(`${ago(days).toISOString().slice(0, 10)}T12:00:00.000Z`);
    await db.update(initiatives).set({ targetDate: day, targetQuarter: `${day.getUTCFullYear()}-Q${Math.floor(day.getUTCMonth() / 3) + 1}` }).where(eq(initiatives.id, ini[k]!.id));
  }
  // What Priya told customers they'd do: write when it ships, and a day that has come.
  await db.update(items).set({ promiseOnShip: true, promiseById: tm.PR!.id }).where(eq(items.id, find("Drafts disappear after switching apps").id));
  await db.update(items).set({ promiseDueAt: ago(0.1), promiseById: tm.PR!.id }).where(eq(items.id, find("Phone app forgets which account").id));
  await db.update(initiatives).set({ trackedEventNames: ["xlookup_used"] }).where(eq(initiatives.id, ini.xlookup!.id));
  await db.update(initiatives).set({ trackedEventNames: ["photos_exported"] }).where(eq(initiatives.id, ini.photos!.id));
  await db.insert(roadmapFollows).values(([["undo", "Lea Novak"], ["captions", "Piotr Zieliński"], ["storage", "Oluwaseun Ade"], ["storage", "Karin Lund"], ["ev", "Femke de Vries"], ["pageless", "Claire Dubois"]] as const).map(([k, who], i) => ({
    workspaceId: wsId, initiativeId: ini[k]!.id, accountUserId: person[who]!.id, createdAt: ago(10 - i),
  })));
  await db.insert(roadmapViews).values([
    { workspaceId: wsId, name: "Northwind quarterly review", accountId: acct["Northwind Logistics"]!.id, includeUnpublished: false, createdByWorkspaceUserId: tm.PR!.id, lastViewedAt: ago(1.4), createdAt: ago(21) },
    { workspaceId: wsId, name: "Board, private roadmap", includeUnpublished: true, createdByWorkspaceUserId: tm.PR!.id, lastViewedAt: ago(5), createdAt: ago(40) },
  ].map((v) => ({ ...v, token: globalThis.crypto.randomUUID().replaceAll("-", "") + globalThis.crypto.randomUUID().replaceAll("-", "") })));

  // ── changelog, with versions and links ──
  await db.update(changelogEntries).set({ version: "2026.11", links: [{ label: "How cross-file XLOOKUP works", url: "https://help.googol.example/sheets/xlookup" }] }).where(eq(changelogEntries.initiativeId, ini.xlookup!.id));
  await db.update(changelogEntries).set({ version: "9.4", links: [{ label: "Export an album", url: "https://help.googol.example/photos/export" }] }).where(eq(changelogEntries.initiativeId, ini.photos!.id));
  await db.insert(changelogEntries).values([
    { workspaceId: wsId, title: "Mail 6.2 for iPhone and Android", version: "6.2.0", isPublic: true, publishedAt: ago(12), createdAt: ago(12), createdByWorkspaceUserId: tm.PR!.id,
      body: "A new compose screen you can use with one hand, and a faster inbox on Android.", links: [{ label: "What's new in 6.2", url: "https://help.googol.example/mail/6-2" }] },
    { workspaceId: wsId, title: "Mail 6.2.1 fixes lost drafts on iPhone", version: "6.2.1", isPublic: false, publishedAt: null, createdAt: ago(1), createdByWorkspaceUserId: tm.PR!.id,
      body: "Drafts are saved every few seconds and stay when you switch apps or lock your phone. Mail also uses less battery in the background." },
  ]);

  // ── the ideas portal ──
  const voters = ["Jonah Park", "Lea Novak", "Grace Holt", "Erin Walsh", "Ada Lindqvist", "Tom Becker", "Noah Reyes", "Ivy Chen", "Karin Lund", "Claire Dubois"];
  await db.insert(portalVotes).values(reqs.flatMap((q) => q.portal ? voters.filter((v) => v !== q.who).slice(0, (q.portal.votes ?? 1) - 1).concat(q.who).map((v, k) => ({
    workspaceId: wsId, itemId: find(q.title).id, accountUserId: person[v]!.id, createdAt: new Date(ago(q.days).getTime() + k * 0.03 * q.days * DAY),
  })) : []));

  // ── Crumb Line chats ──
  type Line = ["customer" | "agent" | "teammate", string];
  const chat = async (o: { who: string; item: string | null; status: "open" | "human" | "closed"; reason?: string; lang: string; days: number; channel?: string; lines: Line[]; actions?: Record<number, string> }) => {
    const start = ago(o.days);
    const at = (i: number) => new Date(start.getTime() + i * 45_000);
    const lastCustomer = o.lines.map(([role], i) => (role === "customer" ? i : -1)).reduce((a, b) => Math.max(a, b), 0);
    const [conv] = await db.insert(conversations).values({
      workspaceId: wsId, channel: o.channel ?? "web", accountUserId: person[o.who]!.id, itemId: o.item ? find(o.item).id : null, status: o.status, handoffReason: o.reason ?? null,
      lang: o.lang, visitor: { name: o.who }, agentTurns: o.lines.filter(([role]) => role === "agent").length,
      lastCustomerAt: at(lastCustomer), reviewedAt: at(o.lines.length + 1), createdAt: start, updatedAt: at(o.lines.length),
    }).returning({ id: conversations.id });
    await db.insert(conversationMessages).values(o.lines.map(([role, body], i) => ({
      conversationId: conv!.id, role, body, createdAt: at(i), meta: role === "agent" ? { action: o.actions?.[i] ?? "ask" } : null, workspaceUserId: role === "teammate" ? tm.PR!.id : null,
    })));
    return conv!.id;
  };
  const HELLO = "Hi! I'm Googol's feedback assistant, an AI. Tell me what's working or what's getting in your way, in your own words.";
  await chat({ who: "Marisol Vega", item: "Drafts get deleted", status: "closed", lang: "es", days: 6, actions: { 4: "file" }, lines: [
    ["agent", "¡Hola! Soy el asistente de comentarios de Googol, una IA. Cuénteme qué funciona o qué le estorba, con sus propias palabras."],
    ["customer", "Se me borró el pedido que estaba escribiendo en el correo"],
    ["agent", "Qué molesto. ¿Pasó al cambiar de aplicación o al bloquear el teléfono?"],
    ["customer", "Fui a ver los precios en otra app y al volver ya no estaba"],
    ["agent", "Gracias. Lo pasé al equipo con esos detalles. Le avisaremos cuando haya novedades."],
  ] });
  await chat({ who: "Marisol Vega", item: "Wants a longer undo", status: "closed", lang: "es", days: 1.2, actions: { 4: "file" }, lines: [
    ["agent", "¡Hola de nuevo! Cuénteme qué funciona o qué le estorba."],
    ["customer", "Mando pedidos sin el archivo y no me da tiempo de pararlos"],
    ["agent", "Entiendo. ¿Cuánto tiempo necesitaría para deshacer el envío?"],
    ["customer", "Un minuto por lo menos. En el teléfono"],
    ["agent", "Gracias. Se lo pasé al equipo: deshacer el envío durante al menos un minuto, en el teléfono."],
  ] });
  await chat({ who: "Claire Dubois", item: "Charged twice", status: "human", reason: "billing", lang: "en", days: 0.12, actions: { 2: "handoff" }, lines: [
    ["agent", HELLO],
    ["customer", "We were charged twice for the same 40 seats. Can I talk to a person?"],
    ["agent", "I'm sorry about that. I can't look into charges, so I've passed this to a person at Googol with what you told me. They'll answer you here."],
  ] });
  const kept = await chat({ who: "Tom Becker", item: "Guest messages open", status: "open", lang: "en", days: 0.2, actions: { 4: "file" }, lines: [
    ["agent", HELLO],
    ["customer", "German guest messages open with English buttons after every restart. Can someone call me back?"],
    ["agent", "Thanks. Does it happen on every phone at the desk, or only some?"],
    ["customer", "All of them. I'd really like a call."],
    ["agent", "Got it. I've filed this for the team with those details."],
  ] });

  // ── the background reviewer ── One proposal of each kind waits for a yes.
  const a = find("Vans need free"), b = find("Show free EV");
  const [lo, hi] = [a.id, b.id].sort();
  const base = { workspaceId: wsId, status: "pending", model: null };
  await db.update(items).set({ productAreaId: null, productAreaSource: null }).where(eq(items.id, find("Mail search misses").id));
  await db.insert(agentProposals).values([
    { ...base, kind: "handoff", key: `handoff:${kept}`, itemId: find("Guest messages open").id, conversationId: kept, detail: "asked", reason: "The customer asked for a person, and the assistant kept the chat", createdAt: ago(0.05) },
    { ...base, kind: "merge", key: `merge:${lo}:${hi}`, itemId: a.id, targetItemId: b.id, reason: "Asks for the same thing (93% match, checked by Crumb AI)", createdAt: ago(0.1) },
    { ...base, kind: "vote", key: `vote:${find("Wants a longer undo").id}`, itemId: find("Wants a longer undo").id, initiativeId: ini.undo!.id, reason: "Asked for “Mail: undo send for up to 2 minutes” in a chat, but was filed on its own", createdAt: ago(0.3) },
    { ...base, kind: "place", key: `place:${find("Mail search misses").id}`, itemId: find("Mail search misses").id, areaId: c.areaId["Communication / Mail"]!, reason: "Looks like it belongs in Communication / Mail", createdAt: ago(0.4) },
    { ...base, status: "accepted", decidedByWorkspaceUserId: tm.PR!.id, decidedAt: ago(5.5), kind: "merge", key: `merge:${[find("Drafts get deleted").id, find("Drafts disappear").id].sort().join(":")}`, itemId: find("Drafts get deleted").id, targetItemId: find("Drafts disappear").id, reason: "Asks for the same thing (95% match, checked by Crumb AI)", createdAt: ago(5.7) },
  ]);
  // Its cursor starts at now, so the next heartbeat re-reads nothing seeded.
  await db.insert(agentRuns).values({ workspaceId: wsId, startedAt: ago(0.004), finishedAt: ago(0.0038), looked: 15, proposed: 1, modelCalls: 3, mergeCursor: new Date(c.now) });

  // Suggestions on single requests: a likely duplicate, a roadmap item.
  await db.insert(dedupeSuggestions).values({ itemId: find("Storage warning email").id, candidateItemId: find("Shared drive hit").id, similarity: 0.81, createdAt: ago(0.7) });
  await db.insert(initiativeSuggestions).values([
    { itemId: find("Keep two calendars").id, initiativeId: ini.focus!.id, confidence: 0.62, reason: "Both are about managing time in Calendar.", createdAt: ago(10) },
    { itemId: find("Wants a longer undo").id, initiativeId: ini.undo!.id, confidence: 0.94, reason: "Asks for a longer time to take an email back.", createdAt: ago(1.2) },
  ]);

  // Support tools shown as connected. No tokens, and the sync jobs skip the demo.
  await db.insert(integrationConnections).values((["freshdesk", "intercom", "gong", "pendo"] as const).map((provider, i) => ({
    workspaceId: wsId, provider, config: provider === "freshdesk" ? { domain: "googol" } : {}, lastSyncedAt: ago(0.01 + i * 0.004), createdAt: ago(150),
  })));

  const [posthog] = await db.insert(analyticsConnections).values({ workspaceId: wsId, provider: "posthog", config: { region: "eu", projectId: "1" }, secret: "", lastSyncedAt: ago(0.02), createdAt: ago(60) }).returning({ id: analyticsConnections.id });
  const groups: Array<[name: string, size: number, members: string[], selected: boolean]> = [
    ["Uses Sheets every week", 4180, ["Sofia Marino", "Diego Ruiz", "Karin Lund", "Marisol Vega", "Martin Cole", "Grace Holt"], true],
    ["Mail on a phone only", 2960, ["Jonah Park", "Marisol Vega", "Rafael Souza", "Mei Tanaka", "Claire Dubois", "Tom Becker", "Diego Ruiz"], true],
    ["Joined in the last 30 days", 730, [], false],
  ];
  for (const [i, [name, size, members, selected]] of groups.entries()) {
    const [row] = await db.insert(cohorts).values({ workspaceId: wsId, connectionId: posthog!.id, externalId: String(i + 1), name, size, matched: members.length, selected, syncedAt: selected ? ago(0.02) : null }).returning({ id: cohorts.id });
    if (members.length) await db.insert(cohortMembers).values(members.map((m) => ({ cohortId: row!.id, accountUserId: person[m]!.id })));
  }

  // ── messages that still need a customer (Inbox, From other tools) ──
  await db.insert(inboundCaptures).values([
    { workspaceId: wsId, source: "slack", fromName: "Hana Sato", subject: "From #customer-calls", body: "Lumen asked again if Sheets can lock a tab per person. They have two people editing the same budget.", suggestedAccountId: acct["Lumen Energy"]!.id, suggestedAccountName: "Lumen Energy", suggestedConfidence: 0.92, relevanceScore: 0.9, createdAt: ago(0.2) },
    { workspaceId: wsId, source: "gong", externalId: "demo-call-1", fromName: "Karin Lund", fromEmail: "karin@lumen.example", subject: "Call: Lumen quarterly review", body: "“If Meet could write the action items into a Doc by itself, we would drop our other tool.”", suggestedAccountId: acct["Lumen Energy"]!.id, suggestedAccountName: "Lumen Energy", suggestedConfidence: 0.97, relevanceScore: 0.94, createdAt: ago(0.8) },
    { workspaceId: wsId, source: "email", fromName: "Sofia Marino", fromEmail: "sofia@tidewater.example", subject: "Charger map again", body: "Our Portland store drove to two full chargers yesterday. Is there any news on live status?", suggestedAccountId: acct["Tidewater Retail"]!.id, suggestedAccountName: "Tidewater Retail", suggestedConfidence: 0.99, duplicateOfItemId: find("Charger status").id, duplicateSimilarity: 0.9, relevanceScore: 0.88, createdAt: ago(1.3) },
  ]);

  // ── a teammate asks the visitor something ──
  const [note] = await db.insert(replies).values({ itemId: find("Drafts disappear").id, workspaceUserId: tm.PR!.id, internal: true, createdAt: ago(0.35),
    body: "@Demo Three accounts and most of the new one-star reviews are this bug. Can you read the App Store ones under Reports before we announce 6.2.1?" }).returning({ id: replies.id });
  await db.insert(replyMentions).values({ replyId: note!.id, workspaceUserId: tm.DV!.id, createdAt: ago(0.35) });

  // ── what Crumb AI wrote about an account, a roadmap item and an area ──
  const cite = (...titles: string[]) => titles.map((t) => find(t).shortId);
  await db.insert(aiSummaries).values([
    { workspaceId: wsId, targetType: "account", targetId: acct["Kestrel Airlines"]!.id, itemCount: 3, createdByWorkspaceUserId: tm.PR!.id, createdAt: ago(0.5), body: {
      summary: "Kestrel's crews work from iPhones, and Mail 6.2 broke two things they do every day. The renewal is three weeks away.",
      points: [{ text: "Crew managers lose half-written reports when they switch apps.", cites: cite("Drafts disappear") }, { text: "Opening a calendar invite from an email crashes the app.", cites: cite("The app crashes when I open") }, { text: "They would like long emails read out loud between terminals.", cites: cite("Read a long email") }] } },
    { workspaceId: wsId, targetType: "account", targetId: acct["Northwind Logistics"]!.id, itemCount: 7, createdByWorkspaceUserId: tm.PR!.id, createdAt: ago(1), body: {
      summary: "Northwind asks for tools that fit drivers and depots: routes that know which chargers are free, and meetings people can follow in their own language.",
      points: [{ text: "Routes should show free chargers for 60 electric vans.", cites: cite("Show free EV", "Vans need free") }, { text: "Depot briefings need captions in Polish and Turkish.", cites: cite("Live captions in Polish", "Captions in Turkish") }, { text: "A full shared drive cost them a day of delivery scans.", cites: cite("Shared drive hit") }] } },
    { workspaceId: wsId, targetType: "initiative", targetId: ini.undo!.id, itemCount: 4, createdByWorkspaceUserId: tm.PR!.id, createdAt: ago(2), body: {
      summary: "People notice a mistake after the 30 seconds are over. Legal and health teams treat it as a compliance matter.",
      points: [{ text: "Up to two minutes covers most of the cases customers describe.", cites: cite("Undo send window", "Recall an email") }, { text: "Phones matter as much as laptops for reporters.", cites: cite("Undo send on the mobile", "Undo send from the notification") }] } },
    { workspaceId: wsId, targetType: "area", targetId: c.areaId["Files / Drive"]!, itemCount: 6, createdByWorkspaceUserId: tm.TO!.id, createdAt: ago(2), body: {
      summary: "Admins want to see a full drive coming and to decide who may fill it.",
      points: [{ text: "Uploads stop without a warning when a drive is full.", cites: cite("Shared drive hit", "Storage warning email") }, { text: "Large customers want a limit per team.", cites: cite("Shared drive quota") }, { text: "A list of the largest folders would show where to start.", cites: cite("Report of the largest") }] } },
  ]);

  // ── saved views and dashboards ──
  await db.insert(dashboards).values([
    { workspaceId: wsId, workspaceUserId: tm.PR!.id, name: "Monday product review", query: "", cards: ["kpis", "top", "movers", "untold", "trend", "segment"], shared: true, schedule: { freq: "weekly", weekday: 1, hour: 9, tz: "America/New_York", recipients: [tm.PR!.id, tm.HS!.id, tm.TO!.id, tm.KM!.id] }, lastSentAt: new Date(c.now), createdAt: ago(35) },
    { workspaceId: wsId, workspaceUserId: tm.HS!.id, name: "Enterprise customers", query: "tier=enterprise", cards: ["kpis", "statusArr", "topAccounts", "aging", "shippedMonth", "heatmap"], shared: true, createdAt: ago(28) },
  ]);
  await db.insert(insightViews).values([
    { workspaceId: wsId, workspaceUserId: tm.PR!.id, name: "Bugs this month", query: "t=30d&type=bug", shared: true },
    { workspaceId: wsId, workspaceUserId: tm.TO!.id, name: "Revenue behind Drive", query: `v=revenue&area=${c.areaId["Files / Drive"]}`, shared: true },
  ]);
  // What the team lines up on: roadmap and inbox views, most of them shared.
  type C = [string, string, (string[] | number | string)?];
  const f = (...conds: Array<C | { j: "or"; c: C[] }>) => `f=${encodeURIComponent(JSON.stringify({ j: "and", c: conds }))}`;
  const quarterEnd = (n: number) => { const d = ago(0); return new Date(Date.UTC(d.getUTCFullYear(), (Math.floor(d.getUTCMonth() / 3) + 1 + n) * 3, 0)).toISOString().slice(0, 10); };
  const shared = await db.insert(savedViews).values([
    { workspaceId: wsId, workspaceUserId: tm.PR!.id, page: "roadmap", name: "Next quarter", audience: "everyone", query: f(["date", "before", quarterEnd(1)], ["stage", "not", ["shipped"]]) },
    { workspaceId: wsId, workspaceUserId: tm.HS!.id, page: "roadmap", name: "Big asks", audience: "everyone", query: `as=list&sort=arr&${f(["stage", "not", ["shipped"]], { j: "or", c: [["arr", "over", 650_000], ["customers", "over", 3]] })}` },
    { workspaceId: wsId, workspaceUserId: tm.PR!.id, page: "roadmap", name: "Planning with Tomás", audience: "some", query: `group=owner&${f(["stage", "is", ["next", "later"]])}` },
    { workspaceId: wsId, workspaceUserId: tm.HS!.id, page: "inbox", name: "Bugs nobody owns", audience: "everyone", query: `tab=all&${f(["type", "is", ["bug"]], ["status", "is", ["open"]], ["owner", "is", ["__none"]])}` },
    { workspaceId: wsId, workspaceUserId: tm.DV!.id, page: "inbox", name: "Open bugs", audience: "me", query: f(["type", "is", ["bug"]], ["status", "is", ["open"]]) },
  ]).returning({ id: savedViews.id, audience: savedViews.audience });
  await db.insert(savedViewPeople).values(shared.filter(v => v.audience === "some").map(v => ({ viewId: v.id, workspaceUserId: tm.TO!.id })));

  // A role the team made: works on requests and approves fixes, never sees
  // money or changes customers. Unlike every built-in role, so it reads as one.
  const [role] = await db.insert(customRoles).values({ workspaceId: wsId, name: "Engineer", baseRole: "pm", deny: ["customers.edit", "accounts.import", "arr.view", "data.export"] }).returning({ id: customRoles.id });
  await db.update(workspaceUsers).set({ customRoleId: role!.id }).where(eq(workspaceUsers.id, tm.KM!.id));

  // ── what customers do in the product (crumb.track) ── Lookups and exports
  // start when they shipped; one large account goes quiet.
  const use: Array<typeof usageEvents.$inferInsert> = [];
  const track = (who: string, name: string, count: number, from: number, to: number) => {
    const p = person[who]!;
    for (let i = 0; i < count; i++) use.push({ workspaceId: wsId, accountId: p.accountId, accountUserId: p.id, name, ts: ago(to + r.next() * (from - to)), pageUrl: `https://googol.example/${name.split("_")[0]}` });
  };
  const busy = ["Erin Walsh", "Diego Ruiz", "Dr. Amara Obi", "Ben Fischer", "Sofia Marino", "Lea Novak", "Grace Holt", "Martin Cole", "Oluwaseun Ade", "Karin Lund", "Claire Dubois", "Tom Becker", "Marisol Vega", "Rafael Souza", "Mei Tanaka", "Ivy Chen", "Noah Reyes", "Ada Lindqvist"];
  for (const who of busy) for (const name of ["mail_sent", "doc_opened", "meeting_joined"]) track(who, name, r.int(6, 14), 45, 0);
  track("Jonah Park", "mail_sent", 40, 80, 33); // Bluefin went quiet a month ago
  for (const [who, n] of [["Sofia Marino", 34], ["Diego Ruiz", 22], ["Karin Lund", 18], ["Marisol Vega", 12], ["Martin Cole", 7]] as const) track(who, "xlookup_used", n, 14.5, 0);
  track("Sofia Marino", "xlookup_used", 3, 40, 18); // the beta
  for (const [who, n] of [["Ada Lindqvist", 9], ["Noah Reyes", 6], ["Claire Dubois", 4]] as const) track(who, "photos_exported", n, 8.5, 0);
  for (let i = 0; i < use.length; i += 500) await db.insert(usageEvents).values(use.slice(i, i + 500));
}
