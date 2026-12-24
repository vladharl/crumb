import { rolePerms } from "@/lib/permissions";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, noticeRecipients, notices, workspaces, workspaceUsers } from "@crumb/db";
import { normalizeLang, pickCustomerLang } from "@/lib/email/customer-i18n";
import { renderReplyNotificationText, renderStatusChangeHtml, renderStatusChangeText, statusHeadline } from "@/lib/email/template";
import {
  brazeBody, budget, channelsReady, cleanBrazeUrl, cleanSfmcSubdomain, perMinute, sfmcBody, skipReason,
} from "@/lib/notices/core";
import { createNotice, previewNotice, runNotices } from "@/lib/notices/db";
import { updateItemStatus } from "@/lib/items/mutations";

describe("customer language", () => {
  it("reads locales, names and codes", () => {
    expect(normalizeLang("fr-CA")).toBe("fr");
    expect(normalizeLang("es_MX")).toBe("es");
    expect(normalizeLang("PT-br")).toBe("pt");
    expect(normalizeLang("Spanish")).toBe("es");
    expect(normalizeLang("Français")).toBe("fr");
    expect(normalizeLang("ja-JP")).toBe("ja");
    expect(normalizeLang("zh-Hant-TW")).toBe("zh");
    expect(normalizeLang("ko")).toBeNull();
    expect(normalizeLang("")).toBeNull();
    expect(normalizeLang(42)).toBeNull();
  });

  it("prefers the saved language, then the browser, then detection", () => {
    expect(pickCustomerLang("de", "fr-CA", "es")).toBe("de");
    expect(pickCustomerLang(null, "fr-CA", "es")).toBe("fr");
    expect(pickCustomerLang(null, "ko-KR", "es")).toBe("es");
    expect(pickCustomerLang(null, null, null, "pt")).toBe("pt"); // the workspace default
    expect(pickCustomerLang(null, null, null)).toBe("en");
  });

  it("writes the status email in the picked language, and English unchanged", () => {
    const base = { workspaceName: "Plateful", vendorName: "Lina", itemTitle: "Split tips", fromStatus: "planned", toStatus: "shipped" };
    expect(statusHeadline("shipped", "Split tips")).toBe("Shipped: Split tips");
    expect(renderStatusChangeText(base)).toContain("Lina moved this from Planned to Shipped. It's live now.");
    const fr = renderStatusChangeText({ ...base, lang: "fr" });
    expect(fr).toContain("Disponible : Split tips"); // French puts a space before the colon
    expect(fr).toContain("Lina a changé le statut de Prévue à Disponible. C'est disponible maintenant.");
    expect(fr).toContain("courriel");
    const es = renderStatusChangeHtml({ ...base, lang: "es", unsubscribeUrl: "https://x.test/u" });
    expect(es).toContain('<html lang="es">');
    expect(es).toContain("Darse de baja");
    expect(es).toContain("Lina cambió el estado de Planificada a Disponible.");
    // The team's own words are never translated.
    expect(renderStatusChangeText({ ...base, lang: "de", reason: "Thanks for waiting" })).toContain("Thanks for waiting");
  });

  it("keeps the English reply email wording", () => {
    const t = renderReplyNotificationText({ workspaceName: "W", vendorName: "Lina", itemTitle: "T", replyBody: "Hi", statusLabel: "Planned" });
    expect(t.startsWith('Lina replied to your feedback on "T" (Planned):')).toBe(true);
    expect(renderReplyNotificationText({ workspaceName: "W", vendorName: "Lina", itemTitle: "T", replyBody: "Hola", lang: "es" }))
      .toContain('Lina respondió a tus comentarios sobre "T"');
  });
});

describe("notice rules", () => {
  const p = { channel: "email" as const, email: "a@b.co", ownSource: "widget", unsubscribedAll: false, notifyStatus: true, blocked: false };
  it("skips who must not hear", () => {
    expect(skipReason(p)).toBeNull();
    expect(skipReason({ ...p, ownSource: null })).toBeNull();
    expect(skipReason({ ...p, ownSource: "slack" })).toBe("source");
    expect(skipReason({ ...p, channel: "braze", ownSource: "slack" })).toBeNull();
    expect(skipReason({ ...p, ownSource: undefined })).toBeNull(); // a teammate at the account
    expect(skipReason({ ...p, email: "x@slack.invalid" })).toBe("no_email");
    expect(skipReason({ ...p, unsubscribedAll: true })).toBe("unsubscribed");
    expect(skipReason({ ...p, notifyStatus: false })).toBe("muted");
    expect(skipReason({ ...p, blocked: true })).toBe("blocked");
  });

  it("keeps to the rate", () => {
    expect(perMinute(null)).toBe(600);
    expect(perMinute({ perMinute: 99_999 })).toBe(6000);
    expect(budget(600, 590)).toBe(10);
    expect(budget(600, 700)).toBe(0);
  });

  it("only accepts the vendors' own hosts", () => {
    expect(cleanBrazeUrl("https://rest.iad-01.braze.com/users/track")).toBe("https://rest.iad-01.braze.com");
    expect(cleanBrazeUrl("https://rest.fra-02.braze.eu")).toBe("https://rest.fra-02.braze.eu");
    expect(cleanBrazeUrl("https://evil.test")).toBeNull();
    expect(cleanBrazeUrl("http://rest.iad-01.braze.com")).toBeNull();
    expect(cleanSfmcSubdomain("https://mc563885gzs27c5t9-63k636ttgm.auth.marketingcloudapis.com/")).toBe("mc563885gzs27c5t9-63k636ttgm");
    expect(cleanSfmcSubdomain("evil.test/x")).toBeNull();
    expect(channelsReady({ braze: { restUrl: "https://rest.iad-01.braze.com", apiKey: "k", eventName: "e" } })).toEqual(["email", "braze"]);
  });

  it("builds the handoff bodies", () => {
    const n = { shortId: "FB-1", title: "T", toStatus: "shipped", message: null, url: null, workspace: "W" };
    const people = [{ email: "a@b.co", name: "A", lang: "fr" as const, accountName: "Acme", asked: true }];
    const b = brazeBody("crumb_request_update", n, people, new Date("2026-12-20T00:00:00Z"));
    expect(b.events[0]).toMatchObject({ email: "a@b.co", name: "crumb_request_update", properties: { request_id: "FB-1", language: "fr", asked: true } });
    const m = sfmcBody("APIEvent-1", n, people);
    expect(m).toMatchObject({ eventDefinitionKey: "APIEvent-1", members: [{ contactKey: "a@b.co", data: { Language: "fr", Status: "shipped" } }] });
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("mass notices", () => {
  let workspaceId: string | null = null;
  afterAll(async () => { if (workspaceId) await db.delete(workspaces).where(eq(workspaces.id, workspaceId)); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("queues everyone once, in their language, and hands them to Braze under the rate", async () => {
    const [ws] = await db.insert(workspaces).values({
      slug: `notice-${randomUUID().slice(0, 8)}`, name: "Notice",
      notices: { perMinute: 3, braze: { restUrl: "https://rest.iad-01.braze.com", apiKey: "key", eventName: "crumb_update" } },
    }).returning();
    workspaceId = ws!.id;
    const [me] = await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email: `${randomUUID()}@x.test`, name: "Lina", initials: "LR", role: "admin" }).returning();
    const [parent] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Harbor" }).returning();
    const [store] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Harbor Store 1", parentAccountId: parent!.id, level: "location" }).returning();
    const [other] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Other" }).returning();
    const person = async (acct: string, extra: Partial<typeof accountUsers.$inferInsert> = {}) =>
      (await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acct, name: "P", initials: "P", email: `${randomUUID()}@x.test`, ...extra }).returning())[0]!;
    const asker = await person(parent!.id, { locale: "fr" });
    const twice = await person(other!.id);
    const muted = await person(other!.id, { notifyStatus: false });
    const slack = await person(other!.id);
    const mate = await person(parent!.id);
    const storeMate = await person(store!.id, { locale: "es" });
    let seq = 0;
    const ask = async (who: string, acct: string, extra: Partial<typeof items.$inferInsert> = {}) => {
      seq++;
      return (await db.insert(items).values({ workspaceId: ws!.id, accountId: acct, submitterId: who, seq, shortId: `FB-${seq}`, title: `t${seq}`, type: "idea", status: "duplicate", ...extra }).returning())[0]!;
    };
    const head = await ask(asker.id, parent!.id, { status: "shipped" });
    await ask(twice.id, other!.id, { mergedIntoId: head.id, context: { locale: "de-DE" } });
    await ask(twice.id, other!.id, { mergedIntoId: head.id });
    await ask(muted.id, other!.id, { mergedIntoId: head.id });
    await ask(slack.id, other!.id, { mergedIntoId: head.id, source: "slack" });
    // Merged but moved on its own: no longer follows.
    const [elsewhere] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Elsewhere" }).returning();
    await ask((await person(elsewhere!.id)).id, elsewhere!.id, { mergedIntoId: head.id, status: "planned" });

    const pv = await previewNotice(ws!.id, head.id, "accounts", "email");
    expect(pv).toMatchObject({ total: 6, asked: 4, willSend: 4, skipped: { muted: 1, source: 1 } });
    expect(pv.langs).toEqual({ fr: 1, de: 1, en: 1, es: 1 });
    // Braze keeps its own consent: the Slack requester counts there.
    expect((await previewNotice(ws!.id, head.id, "requesters", "braze")).willSend).toBe(3);

    const r = await createNotice({ workspace: ws!, itemId: head.id, toStatus: "shipped", message: "Out now", audience: "accounts", channel: "braze", createdBy: me!.id });
    expect(r.ok).toBe(true);
    const id = r.ok ? r.notice.id : "";

    const calls: Array<{ url: string; body: { events: Array<{ email: string; properties: { language: string; request_id: string } }> } }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 201 });
    }));
    // Other workspaces' open notices (a dev database) may run too: count ours.
    const sentNow = async () => (await db.select({ sent: notices.sent }).from(notices).where(eq(notices.id, id)))[0]!.sent;
    const t0 = new Date();
    await runNotices(t0);
    expect(await sentNow()).toBe(3); // perMinute 3
    expect(calls.some(c => c.url === "https://rest.iad-01.braze.com/users/track")).toBe(true);
    // Same minute: no room left.
    await runNotices(new Date(t0.getTime() + 1000));
    expect(await sentNow()).toBe(3);
    await runNotices(new Date(t0.getTime() + 61_000));
    expect(await sentNow()).toBe(5);
    const [n] = await db.select().from(notices).where(eq(notices.id, id));
    expect(n).toMatchObject({ state: "done", total: 6, sent: 5, skipped: 1, failed: 0 });
    const langs = calls.filter(c => c.body.events?.some(e => e.properties.request_id === head.shortId))
      .flatMap(c => c.body.events).map(e => e.properties.language).sort();
    expect(langs).toEqual(["de", "en", "en", "es", "fr"]);
    const states = await db.select({ u: noticeRecipients.accountUserId, s: noticeRecipients.state }).from(noticeRecipients).where(eq(noticeRecipients.noticeId, id));
    expect(states.find(s => s.u === muted.id)?.s).toBe("skipped");
    expect(states.find(s => s.u === storeMate.id)?.s).toBe("sent");
    expect(states.find(s => s.u === mate.id)?.s).toBe("sent");
  });

  it("queues a big merged group as a notice when the request ships", async () => {
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId!));
    const [me] = await db.select().from(workspaceUsers).where(eq(workspaceUsers.workspaceId, ws!.id));
    const [acct] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Big" }).returning();
    const base = 1000;
    const [u0] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acct!.id, name: "H", initials: "H", email: `${randomUUID()}@x.test` }).returning();
    const [head] = await db.insert(items).values({ workspaceId: ws!.id, accountId: acct!.id, submitterId: u0!.id, seq: base, shortId: `FB-${base}`, title: "big", type: "idea", status: "planned" }).returning();
    for (let i = 1; i <= 30; i++) {
      const [u] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acct!.id, name: "F", initials: "F", email: `${randomUUID()}@x.test` }).returning();
      await db.insert(items).values({ workspaceId: ws!.id, accountId: acct!.id, submitterId: u!.id, seq: base + i, shortId: `FB-${base + i}`, title: "dup", type: "idea", status: "duplicate", mergedIntoId: head!.id });
    }
    const r = await updateItemStatus({ workspaceId: ws!.id, actorWorkspaceUserId: me!.id, role: "admin", perms: rolePerms("admin") }, { itemShortId: head!.shortId, status: "shipped", origin: null });
    expect(r).toMatchObject({ ok: true, mergedEmailed: 0, mergedQueued: 30 });
    const [n] = await db.select().from(notices).where(eq(notices.itemId, head!.id));
    // The head's own submitter wasn't emailed here (no provider), so they're in it as skipped "already told".
    expect(n).toMatchObject({ audience: "requesters", channel: "email", total: 31, skipped: 1, state: "queued" });
  });

  it("refuses a tool that isn't set up", async () => {
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId!));
    const [it0] = await db.select().from(items).where(eq(items.workspaceId, ws!.id)).limit(1);
    const r = await createNotice({ workspace: ws!, itemId: it0!.id, toStatus: "shipped", message: null, audience: "requesters", channel: "sfmc", createdBy: null });
    expect(r).toEqual({ ok: false, error: "channel_not_set_up" });
  });
});
