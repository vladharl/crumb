// The public demo workspace: "Googol", a made-up search-and-productivity
// company, with business customers who use its Mail, Docs, Drive, Meet,
// Calendar, Maps, Sheets and Photos products. All names are invented. Every
// email address ends in .example (RFC 2606), which the dashboard never mails.
//
// `seedDemo` drops and rebuilds only the workspace with this slug, and refuses
// to touch one that isn't the demo (checked by name).
import { DEMO_AGE_DAYS, DEMO_NAME } from "./demo-dates";
import { eq } from "drizzle-orm";
import { db } from "./client";
import {
  workspaces, workspaceUsers, accounts, accountUsers, items, replies, initiatives,
  statusEvents, changelogEntries, roadmapFollows, notificationPreferences, productAreas,
} from "./schema";
import { seedFeatures } from "./demo-features";
import { seedSignals } from "./demo-signals";

const DAY = 86_400_000;

export async function seedDemo(slug: string): Promise<string> {
  const [existing] = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(eq(workspaces.slug, slug)).limit(1);
  if (existing && existing.name !== DEMO_NAME) {
    throw new Error(`workspace "${slug}" is named "${existing.name}", not "${DEMO_NAME}": refusing to replace it`);
  }
  if (existing) await db.delete(workspaces).where(eq(workspaces.id, existing.id)); // everything else cascades

  const now = Date.now();
  const ago = (days: number) => new Date(now - days * DAY);

  const [ws] = await db.insert(workspaces).values({
    slug,
    name: DEMO_NAME,
    accent: "#2F5BFF",
    launcherBg: "#1C1B22",
    productUrl: "https://googol.example",
    publicPagesEnabled: true,
    planId: "growth",
    subscriptionStatus: "active",
    widgetFirstPingAt: ago(120),
    checkinSentAt: ago(120),
    // Shown as connected so the demo can "create" tickets (demo-tickets.ts in
    // the dashboard fakes them). No tokens, so no sync job ever calls out.
    jiraInstalledAt: ago(150), jiraSiteUrl: "https://googol.example", jiraDefaultProjectKey: "GMAIL",
    jiraCloudId: "demo",
    slackInstalledAt: ago(150), slackTeamName: "Googol",
    salesforceInstalledAt: ago(140), salesforceInstanceUrl: "https://googol.example", salesforceArrField: "ARR__c",
    discord: { guildId: "100000000000000001", guildName: "Googol community", installedAt: ago(130).toISOString() },
    success: { gainsight: { baseUrl: "https://googol.example", key: "", healthField: "Health", renewalField: "Renewal_Date", riskField: "Risk_Reason", activityType: "", author: "", syncedAt: ago(0.02).toISOString(), matched: 9 } },
    githubInstalledAt: ago(150), githubAppInstallAccount: "googol", githubDefaultRepo: "googol/mail-web",
    fix: { repo: "googol/mail-web", dial: "draft" },
    createdAt: ago(DEMO_AGE_DAYS), // demo-dates.ts reads the demo's day from this
  }).returning();
  if (!ws) throw new Error("workspace insert failed");

  const team = await db.insert(workspaceUsers).values([
    { workspaceId: ws.id, email: "demo@googol.example",  name: "Demo visitor",  role: "viewer", initials: "DV", guideCompletedAt: new Date() },
    { workspaceId: ws.id, email: "priya@googol.example", name: "Priya Raman",   role: "admin", isOwner: true,  initials: "PR" },
    { workspaceId: ws.id, email: "tomas@googol.example", name: "Tomás Ortega",  role: "pm",     initials: "TO" },
    { workspaceId: ws.id, email: "hana@googol.example",  name: "Hana Sato",     role: "pm",     initials: "HS" },
    { workspaceId: ws.id, email: "kwame@googol.example", name: "Kwame Mensah",  role: "pm",     initials: "KM" },
    { workspaceId: ws.id, email: "lena@googol.example",  name: "Lena Fischer",  role: "support",     initials: "LF" },
  ]).returning();
  const tm = Object.fromEntries(team.map((u) => [u.initials, u]));
  // Nobody here gets digests or nudges.
  await db.insert(notificationPreferences).values(team.map((u) => ({
    workspaceUserId: u.id, digestFrequency: "off", delivery: "none",
    newSubmissionRealtime: false, replyRealtime: false, mentionRealtime: false, assignedRealtime: false,
  })));

  const acctSeeds: Array<[name: string, arrUsd: number, domain: string, people: Array<[string, "admin" | "member"]>]> = [
    ["Northwind Logistics", 420_000, "northwind.example", [["Erin Walsh", "admin"], ["Diego Ruiz", "member"]]],
    ["Halcyon Health",      310_000, "halcyon.example",   [["Dr. Amara Obi", "admin"], ["Ben Fischer", "member"]]],
    ["Tidewater Retail",    260_000, "tidewater.example", [["Sofia Marino", "admin"]]],
    ["Bluefin Media",       185_000, "bluefin.example",   [["Jonah Park", "admin"], ["Lea Novak", "member"]]],
    ["Meridian Schools",    140_000, "meridian.example",  [["Grace Holt", "admin"]]],
    ["Cedar & Pine Law",     96_000, "cedarpine.example", [["Martin Cole", "admin"]]],
    ["Orbitly",              24_000, "orbitly.example",   [["Ivy Chen", "admin"]]],
    ["Quill Studio",         12_000, "quill.example",     [["Noah Reyes", "admin"]]],
  ];
  const acctRows = await db.insert(accounts).values(acctSeeds.map(([name, arr], i) => ({
    workspaceId: ws.id, name, arrCents: arr * 100, since: ago(700 - i * 60),
  }))).returning();
  const acct = Object.fromEntries(acctRows.map((a) => [a.name, a]));
  const people = await db.insert(accountUsers).values(acctSeeds.flatMap(([name, , domain, ps]) => ps.map(([who, role]) => ({
    workspaceId: ws.id, accountId: acct[name]!.id, name: who, role,
    email: `${who.toLowerCase().replace(/^dr\. /, "").split(" ")[0]}@${domain}`,
    initials: who.replace(/^Dr\. /, "").split(" ").map((s) => s[0]).join("").slice(0, 2).toUpperCase(),
  })))).returning();
  const person = Object.fromEntries(people.map((p) => [p.name, p]));

  type Ini = { key: string; name: string; description: string; status: string; col: string | null; color: string; owner: string; isPublic: boolean };
  const iniSeeds: Ini[] = [
    { key: "undo",     name: "Mail: undo send for up to 2 minutes", status: "in_progress", col: "now",   color: "#CF470D", owner: "PR", isPublic: true,
      description: "Let senders pick an undo window of 5 seconds to 2 minutes in Googol Mail, on web and mobile. Asked for by legal, health and media teams who send to outside clients." },
    { key: "pageless", name: "Docs: print layout export for pageless docs", status: "in_progress", col: "now", color: "#3F9A68", owner: "HS", isPublic: true,
      description: "Keep writing pageless in Googol Docs, then export a paged PDF with headers, footers and page numbers. Blocks contract and report workflows today." },
    { key: "captions", name: "Meet: live captions in 12 more languages", status: "open", col: "next", color: "#D9A520", owner: "KM", isPublic: true,
      description: "Add live captions in Googol Meet for Polish, Turkish, Vietnamese, Thai and eight more languages, with a per-meeting language switch." },
    { key: "storage",  name: "Drive: shared drive storage alerts", status: "open", col: "next", color: "#E0603B", owner: "TO", isPublic: true,
      description: "Warn Googol Drive admins before a shared drive fills up, with a weekly report of the largest folders." },
    { key: "ev",       name: "Maps: live EV charger availability on routes", status: "open", col: "later", color: "#7A5AF8", owner: "TO", isPublic: true,
      description: "Show which chargers are free right now along a Googol Maps route, for fleet and delivery teams with electric vans." },
    { key: "focus",    name: "Calendar: focus time that declines Meet invites", status: "open", col: "later", color: "#1D5540", owner: "KM", isPublic: true,
      description: "Mark blocks in Googol Calendar as focus time and decline meeting invites in them automatically, with an override for named people." },
    { key: "audit",    name: "Admin console: 3-year audit log retention", status: "open", col: "next", color: "#D9A520", owner: "PR", isPublic: false,
      description: "Internal: keep audit logs for 3 years for regulated customers. Needed for two health and legal renewals." },
    { key: "xlookup",  name: "Sheets: XLOOKUP across files", status: "shipped", col: null, color: "#3F9A68", owner: "HS", isPublic: true,
      description: "Look up values in another Googol Sheets file with XLOOKUP, with access checked the same way as IMPORTRANGE." },
    { key: "photos",   name: "Photos: bulk export to Drive", status: "shipped", col: null, color: "#D9A520", owner: "TO", isPublic: true,
      description: "Export a whole Googol Photos album to a Drive folder in one step, with original quality and dates kept." },
  ];
  const iniRows = await db.insert(initiatives).values(iniSeeds.map((s, i) => ({
    workspaceId: ws.id, seq: i + 1, shortId: `IN-${i + 1}`, name: s.name, description: s.description, status: s.status,
    color: s.color, roadmapColumn: s.col, roadmapOrder: i, isPublic: s.isPublic, ownerWorkspaceUserId: tm[s.owner]!.id,
    createdAt: ago(90 - i * 5), updatedAt: s.key === "xlookup" ? ago(15) : s.key === "photos" ? ago(20) : ago(2 + i),
  }))).returning();
  const ini = Object.fromEntries(iniSeeds.map((s, i) => [s.key, iniRows[i]!]));
  await db.update(workspaces).set({ nextInitiativeSeq: iniSeeds.length + 1 }).where(eq(workspaces.id, ws.id));

  // [title, type, status, who, days ago, initiative, assignee, body, thread]
  // A thread is [from, text, days after the request], "v:XX" for a team member.
  type Seed = [string, string, string, string, number, string | null, string | null, string, Array<[string, string, number]>?];
  const seeds: Seed[] = [
    ["Undo send window is too short for legal review", "idea", "progress", "Martin Cole", 34, "undo", "PR",
      "Our associates sometimes catch a wrong attachment a few seconds too late. 30 seconds isn't enough. Could we get up to 2 minutes in Googol Mail?",
      [["v:PR", "Thanks Martin. We're building a 5 second to 2 minute window now. Is web enough at first, or do you need mobile on day one?", 2], ["Martin Cole", "Web first is fine. Most of our client email goes out from laptops.", 3]]],
    ["Recall an email sent to the wrong patient contact", "idea", "planned", "Dr. Amara Obi", 21, "undo", "PR",
      "A longer undo send in Googol Mail would cover most of our near misses. This is a compliance issue for us."],
    ["Undo send on the mobile app", "idea", "open", "Jonah Park", 6, "undo", null,
      "Our reporters file from their phones. Undo send on mobile matters more to us than on desktop."],
    ["Pageless docs print with no page numbers", "bug", "progress", "Sofia Marino", 28, "pageless", "HS",
      "We draft vendor contracts in pageless mode, then the PDF has no page numbers or footers. Our suppliers reject them.",
      [["v:HS", "Confirmed. We're adding a print layout export that keeps pageless editing. Could you share a sample contract layout we should match?", 1], ["Sofia Marino", "Sent to your team by email. Footer with the contract ID on every page is the must-have.", 2], ["v:HS", "Got it, footer fields are in scope. We'll post here when the beta opens.", 4]]],
    ["Export a pageless doc as a paged PDF", "idea", "planned", "Martin Cole", 15, "pageless", "HS",
      "Court filings need page numbers. We copy pageless docs into a new paged doc every time."],
    ["Headers and footers in pageless mode", "idea", "open", "Ivy Chen", 4, "pageless", null,
      "Small ask: a footer with our logo when we export investor updates from Googol Docs."],
    ["Live captions in Polish for Meet", "idea", "open", "Erin Walsh", 18, "captions", "KM",
      "Half of our dispatch team in Gdańsk joins in Polish. Captions in English only don't help them.",
      [["v:KM", "Polish is in the next batch of caption languages. Which other languages do your drivers use?", 1], ["Erin Walsh", "Turkish and Ukrainian. Turkish is the bigger group.", 1]]],
    ["Vietnamese captions for parent meetings", "idea", "open", "Grace Holt", 9, "captions", null,
      "Parent-teacher meetings on Googol Meet would be far easier with Vietnamese captions."],
    ["Captions language resets every meeting", "bug", "review", "Lea Novak", 3, "captions", "KM",
      "I set captions to Spanish, then the next Meet call starts in English again."],
    ["Shared drive hit its limit with no warning", "bug", "planned", "Diego Ruiz", 12, "storage", "TO",
      "Uploads to our Operations shared drive failed for a full day before anyone knew it was full.",
      [["Diego Ruiz", "This cost us a day of proof-of-delivery scans. Can admins get a warning at 90%?", 0.2]]],
    ["Report of the largest folders in a shared drive", "idea", "open", "Ben Fischer", 8, "storage", null,
      "We need to see which folders eat the space before we ask for more storage."],
    ["Show free EV chargers on delivery routes", "idea", "open", "Erin Walsh", 40, "ev", null,
      "We're moving 60 vans to electric. Routes that ignore whether chargers are free waste hours each week."],
    ["Charger status is out of date in Maps", "bug", "open", "Sofia Marino", 2, "ev", null,
      "Our store managers drive to chargers that Googol Maps shows as free, and they are taken."],
    ["Focus time should decline meetings for me", "idea", "open", "Ivy Chen", 11, "focus", null,
      "I block mornings for deep work, and people book over them anyway."],
    ["Let some people book over focus time", "idea", "open", "Jonah Park", 5, "focus", null,
      "Decline by default, but let my editor and my manager through."],
    ["Audit logs only go back 6 months", "question", "review", "Dr. Amara Obi", 16, "audit", "PR",
      "Our regulator asks for 3 years of access logs. Is longer retention possible in the Googol admin console?",
      [["v:PR", "Not today. We're scoping 3-year retention for regulated customers. Can I put your team down for the early access?", 1], ["Dr. Amara Obi", "Yes please. Our renewal is three months out, so timing matters.", 2]]],
    ["Keep audit logs for e-discovery", "question", "open", "Martin Cole", 7, "audit", null,
      "How long do you keep Drive and Mail audit events? We need them for litigation holds."],
    ["XLOOKUP into another spreadsheet", "idea", "shipped", "Sofia Marino", 75, "xlookup", "HS",
      "We keep prices in one Googol Sheets file and orders in another. IMPORTRANGE plus VLOOKUP is fragile.",
      [["v:HS", "Shipped today: XLOOKUP now reads from another file you can open. Thanks for pushing on this.", 60], ["Sofia Marino", "Works on our price book. Thank you!", 61]]],
    ["VLOOKUP across files breaks when columns move", "bug", "shipped", "Diego Ruiz", 70, "xlookup", "HS",
      "Every time finance adds a column, our cross-file lookups return the wrong values."],
    ["Export a Photos album to Drive", "idea", "shipped", "Lea Novak", 64, "photos", "TO",
      "Photographers share albums with us and we copy every image to Drive by hand."],
    ["Calendar invites show the wrong time zone on mobile", "bug", "open", "Noah Reyes", 1, null, null,
      "A client in Lisbon got my 3pm invite at 3pm their time on the Googol Calendar app."],
    ["Bulk change owner of files when someone leaves", "question", "open", "Grace Holt", 1.5, null, null,
      "When a teacher leaves, how do we move all their Drive files to the department in one step?"],
    ["Dark mode for Googol Docs", "idea", "open", "Ivy Chen", 30, null, null,
      "Our whole team writes at night. Docs is the last app without dark mode."],
    ["Meet recording missing from Drive", "bug", "declined", "Jonah Park", 50, null, "KM",
      "Recorded a Meet call and the file never showed up in Drive.",
      [["v:KM", "This was a recording made by a guest account, which saves to the guest's own Drive. We won't change that because of data ownership rules. Sorry it wasn't clearer.", 2]]],
    // Asks with no initiative yet, so the product area map has real gaps.
    ["Threaded replies in Chat spaces", "idea", "open", "Erin Walsh", 10, null, null,
      "Dispatch runs in one busy Chat space. Without threads, a driver's question is gone in minutes."],
    ["Chat messages arrive late on Android", "bug", "review", "Diego Ruiz", 4, null, "KM",
      "Drivers see messages 5 to 10 minutes late when the app is in the background."],
    ["Read receipts in Chat for urgent messages", "idea", "open", "Dr. Amara Obi", 7, null, null,
      "Ward leads need to know a handover message was read, not only delivered."],
    ["Mail search misses words inside attachments", "bug", "open", "Ben Fischer", 3, null, null,
      "Searching for a policy number finds nothing when it is only in the attached PDF."],
  ];
  // Each request's product area, by title prefix. Areas are tags.
  // The product map: "Theme / Area", and each request's place in it.
  const AREA_BY_INI: Record<string, string> = {
    undo: "Communication / Mail", pageless: "Documents / Docs", captions: "Communication / Meet",
    storage: "Files / Drive", ev: "Maps / Routes", focus: "Communication / Calendar",
    audit: "Admin / Audit and compliance", xlookup: "Documents / Sheets", photos: "Files / Photos",
  };
  const AREA_BY_TITLE: Array<[RegExp, string]> = [
    [/^Calendar /, "Communication / Calendar"], [/^Bulk change owner/, "Admin / User lifecycle"],
    [/^Dark mode/, "Documents / Docs"], [/^Meet recording/, "Communication / Meet"],
    [/Chat/, "Communication / Chat"], [/^Mail search/, "Communication / Mail"],
    [/^Charger status/, "Maps / Charging data"],
  ];

  const itemRows: Array<typeof items.$inferSelect> = [];
  for (const [i, [title, type, status, who, days, iniKey, assignee, body]] of seeds.entries()) {
    const p = person[who];
    if (!p) throw new Error(`no person ${who}`);
    const at = ago(days);
    const [row] = await db.insert(items).values({
      workspaceId: ws.id, accountId: p.accountId, submitterId: p.id,
      assigneeId: assignee ? tm[assignee]!.id : null, initiativeId: iniKey ? ini[iniKey]!.id : null,
      seq: i + 101, shortId: `FB-${i + 101}`, title, body, type, status, source: "widget",
      createdAt: at, updatedAt: at,
    }).returning();
    itemRows.push(row!);
  }
  // Tickets already pushed to Jira and GitHub from Crumb, with synced status.
  const linked: Array<[number, string, string, string]> = [
    [0, "jira", "GMAIL-1288", "In Progress"], [3, "github", "googol/docs-editor#912", "open"],
    [17, "github", "googol/sheets-engine#455", "closed"], [19, "jira", "GPHOTOS-301", "Done"],
    [9, "jira", "GDRIVE-774", "To Do"],
  ];
  for (const [i, provider, id, st] of linked) {
    await db.update(items).set({
      externalProvider: provider, externalTicketId: id, externalTicketUrl: null,
      externalStatus: st, externalSyncedAt: ago(1 + i / 10),
    }).where(eq(items.id, itemRows[i]!.id));
  }  // A bug report as the widget sends it: the page and its last errors.
  const calBug = itemRows.find(r => r.title.startsWith("Calendar invites show the wrong time zone"));
  if (calBug) {
    await db.update(items).set({ context: {
      page_url: "https://calendar.googol.example/event/edit",
      page_title: "Edit event · Googol Calendar",
      user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
      viewport: { w: 390, h: 844 },
      locale: "pt-PT",
      errors: [
        { t: ago(1).toISOString(), kind: "console", msg: "RangeError: Invalid time zone specified: Europe/Lisbon (fallback to UTC)" },
        { t: ago(1).toISOString(), kind: "network", msg: "GET https://calendar.googol.example/api/tz/resolve → 404" },
      ],
    } }).where(eq(items.id, calBug.id));
  }

  const paths = [...new Set([...Object.values(AREA_BY_INI), ...AREA_BY_TITLE.map(([, a]) => a)])];
  const themeNames = [...new Set(paths.map((p) => p.split(" / ")[0]!))];
  const themeRows = await db.insert(productAreas).values(themeNames.map((name, i) => ({ workspaceId: ws.id, name, position: i, source: "scan" }))).returning();
  const themeId = Object.fromEntries(themeRows.map((t) => [t.name, t.id]));
  const areaRows = await db.insert(productAreas).values(paths.map((p, i) => {
    const [theme, name] = p.split(" / ") as [string, string];
    return { workspaceId: ws.id, parentId: themeId[theme]!, name, position: i, source: "scan" };
  })).returning();
  const areaId = Object.fromEntries(areaRows.map((a, i) => [paths[i]!, a.id]));
  for (const [i, [title, , , , , iniKey]] of seeds.entries()) {
    const path = AREA_BY_TITLE.find(([re]) => re.test(title))?.[1] ?? (iniKey ? AREA_BY_INI[iniKey] : undefined);
    if (path) await db.update(items).set({ productAreaId: areaId[path]!, productAreaSource: "human" }).where(eq(items.id, itemRows[i]!.id));
  }

  await db.update(workspaces).set({ nextItemSeq: seeds.length + 101 }).where(eq(workspaces.id, ws.id));

  // The request body as its first message, then the thread; status history
  // walks each request from open to where it is now.
  const replyRows: Array<typeof replies.$inferInsert> = [];
  const events: Array<typeof statusEvents.$inferInsert> = [];
  const path: Record<string, string[]> = {
    open: [], review: ["review"], planned: ["review", "planned"], progress: ["review", "planned", "progress"],
    shipped: ["review", "planned", "progress", "shipped"], declined: ["review", "declined"],
  };
  seeds.forEach(([, , status, who, days, , assignee, body, thread], i) => {
    const it = itemRows[i]!;
    const t0 = it.createdAt.getTime();
    replyRows.push({ itemId: it.id, accountUserId: person[who]!.id, body, internal: false, createdAt: it.createdAt });
    for (const [from, text, after] of thread ?? []) {
      const at = new Date(Math.min(t0 + after * DAY, now - 60_000));
      replyRows.push(from.startsWith("v:")
        ? { itemId: it.id, workspaceUserId: tm[from.slice(2)]!.id, body: text, internal: false, createdAt: at }
        : { itemId: it.id, accountUserId: person[from]!.id, body: text, internal: false, createdAt: at });
    }
    const by = tm[assignee ?? "PR"]!.id;
    events.push({ itemId: it.id, fromStatus: null, toStatus: "open", byWorkspaceUserId: by, at: it.createdAt });
    const steps = path[status] ?? [];
    let prev = "open";
    steps.forEach((s, k) => {
      // Shipped work lands a little after the request; the rest spreads over its age.
      const at = new Date(Math.min(t0 + ((k + 1) / (steps.length + 1)) * days * DAY * (s === "shipped" ? 0.85 : 0.6), now - 60_000));
      events.push({ itemId: it.id, fromStatus: prev, toStatus: s, byWorkspaceUserId: by, at });
      prev = s;
    });
  });
  // An internal note, so the thread view shows both sides of the loop.
  replyRows.push({ itemId: itemRows[0]!.id, workspaceUserId: tm.PR!.id, internal: true, createdAt: ago(30),
    body: "@HS three accounts asked for this, $826k ARR between them. Web first, mobile right after." });
  await db.insert(replies).values(replyRows);
  await db.insert(statusEvents).values(events);

  // Votes from the widget.
  const votes: Array<[string, string]> = [
    ["undo", "Martin Cole"], ["undo", "Dr. Amara Obi"], ["undo", "Jonah Park"], ["undo", "Ben Fischer"],
    ["pageless", "Sofia Marino"], ["pageless", "Martin Cole"], ["pageless", "Ivy Chen"],
    ["captions", "Erin Walsh"], ["captions", "Diego Ruiz"], ["captions", "Grace Holt"], ["captions", "Lea Novak"],
    ["storage", "Diego Ruiz"], ["storage", "Ben Fischer"], ["ev", "Erin Walsh"], ["ev", "Sofia Marino"],
    ["focus", "Ivy Chen"], ["focus", "Jonah Park"], ["focus", "Noah Reyes"],
  ];
  await db.insert(roadmapFollows).values(votes.map(([k, who], i) => ({
    workspaceId: ws.id, initiativeId: ini[k]!.id, accountUserId: person[who]!.id, createdAt: ago(20 - i),
  })));

  await db.insert(changelogEntries).values([
    { workspaceId: ws.id, initiativeId: ini.xlookup!.id, title: "XLOOKUP across Sheets files", isPublic: true, publishedAt: ago(15), createdAt: ago(15), createdByWorkspaceUserId: tm.HS!.id,
      body: "XLOOKUP in Googol Sheets can now read from another file you have access to. Lookups keep working when someone adds or moves a column." },
    { workspaceId: ws.id, initiativeId: ini.photos!.id, title: "Export a Photos album to Drive", isPublic: true, publishedAt: ago(20), createdAt: ago(20), createdByWorkspaceUserId: tm.TO!.id,
      body: "Send a whole Googol Photos album to a Drive folder in one step. Original quality and capture dates are kept." },
  ]);

  // Everything newer than the first requests, then the reviews and posts.
  await seedFeatures({
    wsId: ws.id, now, tm, person, acct, ini, items: itemRows, areaId, themeId,
  });
  const title = (t: string) => {
    const it = itemRows.find((r) => r.title.startsWith(t));
    if (!it) throw new Error(`no demo request "${t}"`);
    return it.id;
  };
  const signalCount = await seedSignals({
    wsId: ws.id, now, item: title,
    tm: Object.fromEntries(team.map((u) => [u.initials, u.id])), acct: Object.fromEntries(Object.entries(acct).map(([k, a]) => [k, a.id])),
  });

  // Settings that turn the newer features on.
  await db.update(workspaces).set({
    homeCards: ["needs", "build", "release", "risk", "untold", "changed", "trend", "loop"],
    setupSkippedAt: ago(100),
    enterprise: true,
    scoring: { preset: "rice" },
    workflow: { requireDecision: true },
    agent: { mode: "suggest" },
    portal: { enabled: true, approval: "all", boards: Object.values(themeId), privateAccounts: [acct["Northwind Logistics"]!.id] },
    line: { enabled: true, accountName: "Walk-in customers", salesContact: "sales@googol.example", supportContact: "https://help.googol.example" },
  }).where(eq(workspaces.id, ws.id));

  return `Demo workspace "${slug}": ${itemRows.length} requests, ${Object.keys(acct).length} accounts, ${iniRows.length} initiatives, ${signalCount} signals.`;
}
