import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";

// Team, privacy, the security log and company sign-in over MCP, end to end
// against Postgres. What matters most: the role is the limit, a link or a
// secret never comes back, and what can't be undone says first what goes.

process.env.CRUMB_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const h = vi.hoisted(() => ({ emailed: true, links: [] as string[], txt: [] as string[][], stored: [] as string[], told: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "crumb.test" }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<object>()), emailConfigured: () => true, sendInvite: async (m: { link: string }) => { h.links.push(m.link); return h.emailed; }, sendStatusChangeNotification: async (m: { to: string }) => { h.told.push(m.to); return true; } }));
vi.mock("@/lib/sso-gate", async (orig) => ({ ...(await orig<object>()), ssoEntitled: () => true, scimEntitled: () => true }));
vi.mock("@/lib/privacy/phi-gate", async (orig) => ({ ...(await orig<object>()), phiEntitled: () => true, phiOn: (w: { redactKinds: string[] }) => w.redactKinds.includes("phi") }));
vi.mock("node:dns/promises", async (orig) => ({ ...(await orig<object>()), resolveTxt: async () => h.txt }));
vi.mock("@/lib/storage", async (orig) => ({ ...(await orig<object>()), putBytes: async (f: { bytes: Buffer }) => { h.stored.push(f.bytes.toString()); }, deleteBytes: async () => {} }));

import { accounts, accountUsers, apiKeys, attachments, auditEvents, customRoles, db, items, replies, retentionRules, scimGroups, scimTokens, ssoConnections, statusEvents, workspaces, workspaceUsers } from "@crumb/db";
import { newApiKey } from "@/lib/api-keys";
import { POST } from "@/app/api/mcp/route";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tag = randomUUID().slice(0, 8);
type Who = "owner" | "admin" | "writer" | "pm" | "viewer" | "other";
const keys = {} as Record<Who, string>;
const mail = (who: string) => `${who}-${tag}@crumb.test`;
let ws = "";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(who: Who, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await (await POST(new Request("http://localhost/api/mcp", {
    method: "POST", headers: { authorization: `Bearer ${keys[who]}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }))).json();
  if (res.error) return { error: res.error.message };
  return res.result.isError ? { error: res.result.content[0].text as string } : JSON.parse(res.result.content[0].text);
}
const now = async () => (await db.select().from(workspaces).where(eq(workspaces.id, ws)))[0]!;
const user = async (who: string) => (await db.select().from(workspaceUsers).where(and(eq(workspaceUsers.workspaceId, ws), eq(workspaceUsers.email, mail(who)))))[0];

describe.skipIf(!reachable && !process.env.CI)("team and privacy over MCP (db)", () => {
  const users: Record<string, string> = {};
  let person = "", account = "";
  const request = async (shortId: string, days = 0, source: string | null = null) => {
    const at = new Date(Date.now() - days * 86_400_000);
    return (await db.insert(items).values({ workspaceId: ws, accountId: account, submitterId: person, shortId, seq: Number(shortId.slice(3)), type: "idea", title: `Title ${shortId}`, body: "Body", source, createdAt: at, updatedAt: at } as typeof items.$inferInsert).returning({ id: items.id }))[0]!.id;
  };
  beforeAll(async () => {
    ws = (await db.insert(workspaces).values({ slug: `mcpt-${tag}`, name: "Team" }).returning({ id: workspaces.id }))[0]!.id;
    const far = (await db.insert(workspaces).values({ slug: `mcpu-${tag}`, name: "Other" }).returning({ id: workspaces.id }))[0]!.id;
    const all = ["read", "write", "settings"];
    for (const [who, role, workspaceId, scopes] of [["owner", "admin", ws, all], ["admin", "admin", ws, all], ["pm", "pm", ws, all], ["viewer", "viewer", ws, all], ["other", "admin", far, all], ["writer", "admin", ws, ["read", "write"]]] as const) {
      const as = who === "writer" ? "admin" : who;
      users[as] ??= (await db.insert(workspaceUsers).values({ workspaceId, email: mail(as), name: as, initials: "U", role, isOwner: as === "owner" || as === "other" }).returning({ id: workspaceUsers.id }))[0]!.id;
      const k = newApiKey(); keys[who] = k.raw;
      await db.insert(apiKeys).values({ workspaceId, createdByWorkspaceUserId: users[as]!, name: who, tokenHash: k.hash, prefix: k.prefix, scopes: [...scopes] });
    }
    account = (await db.insert(accounts).values({ workspaceId: ws, name: "Acme" }).returning({ id: accounts.id }))[0]!.id;
    person = (await db.insert(accountUsers).values({ workspaceId: ws, accountId: account, name: "Ana", initials: "A", email: `ana-${tag}@acme.test` } as typeof accountUsers.$inferInsert).returning({ id: accountUsers.id }))[0]!.id;
  });
  afterAll(async () => { await db.execute(sql`delete from workspaces where slug in (${`mcpt-${tag}`}, ${`mcpu-${tag}`})`); });

  it("lets only the right role, with the settings scope, change anything", async () => {
    const team = [["invite_teammate", { email: "x@y.test", name: "X", role: "Viewer" }], ["change_teammate", { teammate: "viewer", role: "Admin" }], ["remove_teammate", { teammate: "viewer" }], ["set_extra_access", { teammate: "viewer", permission: "See ARR", give: true, for: "1_day" }], ["answer_access_request", { request_id: randomUUID(), approve: true }], ["save_role", { name: "R", allow: [] }], ["delete_role", { role: "R" }], ["review_access", { keep: ["viewer"] }], ["finish_access_review", {}]] as const;
    const privacy = [["update_privacy", { ai: false }], ["save_retention_rule", { delete: "requests", after_days: 30 }], ["remove_retention_rule", { delete: "requests" }], ["erase_person", { email: "a@b.test", erase: true }], ["set_health_protection", { on: true }], ["update_sign_in", { required: true }], ["set_sign_in_domain", { domain: "acme.com", action: "add" }], ["set_group_role", { group: "g", role: "none" }], ["revoke_scim_token", { token: "x" }], ["read_security_log", {}], ["find_person_data", { email: "a@b.test" }]] as const;
    for (const [name, args] of [...team, ...privacy]) {
      expect((await call("pm", name, args)).error, name).toMatch(/Your role can't|Only workspace admins/);
      expect((await call("writer", name, args)).error, name).toMatch(/Connect Crumb again/);
    }
    expect((await call("pm", "get_sign_in")).error).toMatch(/Only workspace admins/);
    expect((await call("other", "change_teammate", { teammate: mail("viewer"), role: "Admin" })).error).toMatch(/No teammate/);
  });

  it("invites without ever giving out the link", async () => {
    const r = await call("admin", "invite_teammate", { email: mail("new"), name: "New Person", role: "support" });
    expect(r).toMatchObject({ ok: true, emailed: true, teammate: { role: "Support", state: "invited" } });
    h.emailed = false;
    const again = await call("admin", "invite_teammate", { email: mail("new"), resend: true });
    expect(again).toMatchObject({ emailed: false, open: expect.stringContaining("/settings/team") });
    expect(h.links).toHaveLength(2);
    for (const l of h.links) expect(JSON.stringify([r, again])).not.toContain(l.split("token=")[1]);
    expect((await call("admin", "invite_teammate", { email: mail("boss"), name: "B", role: "Owner" })).error).toMatch(/Only an owner/);
    expect((await call("admin", "invite_teammate", { email: mail("x"), name: "X", role: "King" })).error).toMatch(/There are: Owner, Admin/);
  });

  it("changes access by the team's own rules", async () => {
    expect((await call("admin", "change_teammate", { teammate: "admin", role: "Viewer" })).error).toMatch(/your own access/);
    expect((await call("admin", "change_teammate", { teammate: "owner", role: "Viewer" })).error).toMatch(/Only an owner/);
    expect(await call("admin", "change_teammate", { teammate: "new person", role: "PM", access_ends: "2099-01-31" })).toMatchObject({ teammate: { role: "PM", access_ends: "2099-01-31T23:59:59.000Z" } });
    expect(await call("admin", "change_teammate", { teammate: "New Person", access_ends: "never" })).toMatchObject({ teammate: { role: "PM", access_ends: null } });
    // Admins can't open health information, so they can't give it.
    expect((await call("admin", "set_extra_access", { teammate: "viewer", permission: "phi.open", give: true, for: "1_day" })).error).toMatch(/only give access/);
    expect(await call("admin", "set_extra_access", { teammate: "viewer", permission: "Download data", give: true, for: "1_week" })).toMatchObject({ teammate: { extra_access: [{ permission: "Download data" }] } });
    expect(await call("admin", "set_extra_access", { teammate: "viewer", permission: "Download data", give: false })).toMatchObject({ teammate: { extra_access: [] } });
  });

  it("takes a request for access from asking to yes", async () => {
    expect(await call("viewer", "list_team")).toMatchObject({ can_change: false, your_role: "Viewer", you_cannot: expect.arrayContaining([expect.objectContaining({ permission: "See ARR", asked: false, who_can_give_it: expect.arrayContaining(["owner", "admin"]) })]) });
    expect(await call("viewer", "ask_for_access", { permission: "See ARR", for: "1_month", why: "Board report" })).toMatchObject({ ok: true });
    const [r] = (await call("admin", "list_team")).access_requests;
    expect(r).toMatchObject({ name: "viewer", permission: "See ARR", for: "1 month", why: "Board report" });
    expect(await call("admin", "answer_access_request", { request_id: r.request_id, approve: true })).toMatchObject({ approved: true });
    expect((await call("viewer", "list_team")).you_can).toEqual([expect.objectContaining({ permission: "See ARR", until: expect.any(String) })]);
    expect((await call("admin", "answer_access_request", { request_id: r.request_id, approve: false })).error).toMatch(/No open request/);
  });

  it("makes, changes and deletes a role", async () => {
    expect(await call("admin", "save_role", { name: "Analyst", allow: ["See ARR", "Edit roadmap"] })).toMatchObject({ role: "Analyst", allows: ["Edit roadmap", "See ARR"], people: [] });
    expect(await call("admin", "save_role", { role: "analyst", add: ["Download data"], remove: ["Edit roadmap"] })).toMatchObject({ allows: ["See ARR", "Download data"] });
    expect((await call("admin", "save_role", { role: "Analyst", add: ["Fly"] })).error).toMatch(/No permission "Fly"/);
    expect((await call("admin", "save_role", { role: "Admin", add: ["Manage billing"] })).error).toMatch(/your own access/);
    await call("admin", "change_teammate", { teammate: "viewer", role: "Analyst" });
    expect((await call("admin", "delete_role", { role: "Analyst" })).error).toMatch(/another one first/);
    await call("admin", "change_teammate", { teammate: "viewer", role: "Viewer", end_extra_access: true });
    expect(await call("admin", "delete_role", { role: "Analyst" })).toMatchObject({ deleted: "Analyst" });
    expect((await call("admin", "delete_role", { role: "Viewer" })).error).toMatch(/built-in/);
    expect(await db.select().from(customRoles).where(eq(customRoles.workspaceId, ws))).toEqual([]);
  });

  it("removes a teammate only when told twice, and hands over their requests", async () => {
    const id = await request("FB-1");
    await db.update(items).set({ assigneeId: users.viewer }).where(eq(items.id, id));
    expect(await call("admin", "remove_teammate", { teammate: "viewer", requests_to: "pm" })).toMatchObject({ removed: false, open_requests: 1, open_requests_go_to: "pm", keys_that_stop: ["viewer"] });
    expect(await user("viewer")).toBeTruthy();
    expect(await call("admin", "remove_teammate", { teammate: "viewer", requests_to: "pm", remove: true })).toMatchObject({ removed: "viewer", open_requests_went_to: "pm" });
    expect(await user("viewer")).toBeUndefined();
    expect((await db.select().from(items).where(eq(items.id, id)))[0]!.assigneeId).toBe(users.pm);
    expect((await call("admin", "remove_teammate", { teammate: "owner", remove: true })).error).toMatch(/Only an owner/);
  });

  it("finishes the access review, removing people only when told twice", async () => {
    expect((await call("admin", "finish_access_review")).error).toMatch(/first/);
    expect(await call("owner", "review_access", { keep: ["admin", "pm"] })).toMatchObject({ still_open: expect.arrayContaining(["New Person", "owner"]) });
    expect((await call("owner", "review_access", { keep: ["owner"] })).error).toMatch(/Someone else decides/);
    await call("admin", "review_access", { teammate: "owner", answer: "keep" });
    expect(await call("admin", "review_access", { teammate: "New Person", answer: "remove", note: "Left" })).toMatchObject({ still_open: [], to_remove: ["New Person"] });
    expect(await call("admin", "finish_access_review")).toMatchObject({ finished: false, will_be_removed: ["New Person"] });
    expect(await user("new")).toBeTruthy();
    const done = await call("admin", "finish_access_review", { remove: true });
    expect(done).toMatchObject({ ok: true, removed: ["New Person"] });
    expect(await user("new")).toBeUndefined();
    expect((await call("admin", "list_team", { past_review: done.period, history: true }))).toMatchObject({ past_review: { rows: expect.arrayContaining([expect.objectContaining({ name: "New Person", decision: "remove", note: "Left" })]) }, history: expect.arrayContaining([expect.objectContaining({ what: "admin removed New Person" })]) });
  });

  it("changes privacy settings and keeps what is left out", async () => {
    expect(await call("admin", "update_privacy", { ai_off_for: ["Gong", "slack"], remove_from_text: ["card"] })).toMatchObject({ ai: true, ai_off_for: ["Gong", "Slack"], remove_from_text: ["card"] });
    expect(await call("admin", "update_privacy", { backup_ai: false })).toMatchObject({ ai: true, ai_off_for: ["Gong", "Slack"], backup_ai: false, remove_from_text: ["card"] });
    expect((await call("admin", "update_privacy", { remove_from_text: ["phi"] })).error).toMatch(/takes: card/);
    const p = await call("pm", "get_privacy");
    expect(p).toMatchObject({ can_change: false, ai_off_for: ["Gong", "Slack"] });
    // Not offered until Zendesk approves it.
    expect(p.sources).not.toContain("Zendesk");
  });

  it("says how much a retention rule deletes before it is saved or takes over", async () => {
    await request("FB-20", 100); await request("FB-21", 100, "gong");
    expect(await call("admin", "save_retention_rule", { delete: "requests", after_days: 90 })).toMatchObject({ saved: false, would_delete_now: 2 });
    expect(await db.select().from(retentionRules).where(eq(retentionRules.workspaceId, ws))).toEqual([]);
    expect(await call("admin", "save_retention_rule", { delete: "requests", from: "Gong", after_days: 365 })).toMatchObject({ ok: true, deletes_within_hours: 0 });
    // Gong has its own rule now, so the rule for all leaves it alone.
    expect(await call("admin", "save_retention_rule", { delete: "requests", after_days: 90 })).toMatchObject({ saved: false, would_delete_now: 1 });
    expect(await call("admin", "save_retention_rule", { delete: "requests", after_days: 90, delete_now: true })).toMatchObject({ ok: true });
    expect(await call("admin", "remove_retention_rule", { delete: "requests", from: "gong" })).toMatchObject({ removed: false, would_delete_now: 1, because_of: { from: "all", after_days: 90 } });
    expect(await call("admin", "remove_retention_rule", { delete: "requests" })).toMatchObject({ ok: true, retention: [{ from: "Gong", after_days: 365 }] });
    expect((await call("admin", "save_retention_rule", { delete: "page_logs", from: "Gong", after_days: 90 })).error).toMatch(/covers all sources/);
  });

  it("hides and gives back a reported request, and sends the real ones to the page", async () => {
    await request("FB-30");
    expect((await call("pm", "report_health_information", { short_id: "FB-30" })).error).toMatch(/off for this workspace/);
    expect(await call("admin", "set_health_protection", { on: true })).toMatchObject({ health_information: { on: true } });
    expect((await now()).redactKinds).toEqual(["card", "phi"]);
    expect(await call("pm", "report_health_information", { short_id: "FB-30", note: "Title" })).toMatchObject({ hidden: true });
    expect(JSON.stringify(await call("pm", "get_item", { short_id: "FB-30" }))).toContain("Quarantined");
    expect((await call("admin", "resolve_health_report", { short_id: "FB-30", outcome: "false_alarm" })).error).toMatch(/Only PHI reviewers/);
    expect(await call("owner", "resolve_health_report", { short_id: "FB-30", outcome: "real" })).toMatchObject({ resolved: false, open: expect.stringContaining("/thread/FB-30") });
    expect(await call("owner", "resolve_health_report", { short_id: "FB-30", outcome: "false_alarm" })).toMatchObject({ ok: true, hidden: false });
    expect(JSON.stringify(await call("pm", "get_item", { short_id: "FB-30" }))).toContain("Title FB-30");
  });

  it("runs a spot check to its end", async () => {
    expect((await call("admin", "run_spot_check", { action: "start", size: 100 })).error).toMatch(/reviewers/);
    let c = await call("owner", "run_spot_check", { action: "start", size: 100 });
    expect(c).toMatchObject({ checked: 0, finished: false, next: { title: expect.stringContaining("Title") } });
    const id = c.spot_check_id, size = c.size;
    for (let i = 0; i < size; i++) c = await call("owner", "run_spot_check", { action: "mark", spot_check_id: id, short_id: c.next.short_id, result: "clean" });
    expect(c).toMatchObject({ checked: size, missed: 0, finished: true, next: null });
    expect((await call("owner", "get_privacy")).spot_checks).toEqual([expect.objectContaining({ spot_check_id: id, finished: true })]);
    await call("admin", "set_health_protection", { on: false });
  });

  it("handles a person's data request, erasing only when told twice", async () => {
    const email = `ANA-${tag}@acme.test`;
    const found = await call("admin", "find_person_data", { email });
    expect(found).toMatchObject({ found: true, people: 1 });
    expect((await call("admin", "find_person_data", { email, everything: true })).requests).toHaveLength(found.requests);
    expect(await call("admin", "erase_person", { email })).toMatchObject({ erased: false, would_erase: { requests: found.requests } });
    expect(await db.select().from(accountUsers).where(eq(accountUsers.id, person))).toHaveLength(1);
    expect(await call("admin", "erase_person", { email, erase: true })).toMatchObject({ ok: true, counts: { people: 1, requests: found.requests } });
    expect(await db.select().from(accountUsers).where(eq(accountUsers.id, person))).toEqual([]);
    expect(await call("admin", "erase_person", { email, erase: true })).toMatchObject({ erased: false });
  });

  it("shows company sign-in without a secret, and changes what needs none", async () => {
    await db.insert(ssoConnections).values({ workspaceId: ws, protocol: "oidc", oidcIssuer: "https://idp.test", oidcClientId: "c", oidcClientSecret: "SECRET", jitRole: "viewer" });
    await db.insert(scimTokens).values({ workspaceId: ws, tokenHash: `SECRET-${tag}`, prefix: "scim_abc" });
    await db.insert(scimGroups).values({ workspaceId: ws, displayName: "Product", memberIds: [users.pm!] });
    // Sign-in settings decide who gets which role, so they take everything an admin has.
    const s = await call("admin", "get_sign_in");
    expect(s).toMatchObject({ connection: { kind: "oidc", required: false, new_people_get: "Viewer" }, scim_tokens: [{ starts_with: "scim_abc" }], groups: [{ group: "Product", people: 1, gives_role: null }] });
    expect(JSON.stringify(s)).not.toContain("SECRET");
    expect((await call("admin", "update_sign_in", { required: true })).error).toMatch(/Verify a domain/);
    const d = await call("admin", "set_sign_in_domain", { domain: "Acme.com", action: "add" });
    expect(d).toMatchObject({ domain: "acme.com", verified: false, add_txt_record: { value: expect.stringMatching(/^crumb-verify=/) } });
    expect((await call("admin", "set_sign_in_domain", { domain: "acme.com", action: "check" })).error).toMatch(/isn't there yet/);
    h.txt = [[d.add_txt_record.value]];
    expect(await call("admin", "set_sign_in_domain", { domain: "acme.com", action: "check" })).toMatchObject({ verified: true });
    expect(await call("admin", "update_sign_in", { required: true })).toMatchObject({ required: true });
    expect(await call("admin", "set_group_role", { group: "product", role: "Support" })).toMatchObject({ gives_role: "Support", people_changed: 1 });
    expect((await user("pm"))!.role).toBe("support");
    expect((await call("admin", "set_group_role", { group: "Product", role: "Owner" })).error).toMatch(/There are: Admin/);
    expect(await call("admin", "revoke_scim_token", { token: "scim_abc" })).toMatchObject({ ok: true });
    await call("admin", "set_sign_in_domain", { domain: "acme.com", action: "remove" });
    expect((await call("admin", "get_sign_in")).connection.required).toBe(false);
    expect(await call("admin", "update_sign_in", { remove: true })).toMatchObject({ removed: true });
    expect((await call("admin", "update_sign_in", { required: false })).error).toMatch(/no connection/);
  });

  it("reads and exports the security log, and notes the export", async () => {
    const log = await call("admin", "read_security_log", { action: "member.removed", check: true });
    expect(log.entries.map((e: { target: string }) => e.target)).toEqual([expect.stringContaining("New Person"), expect.stringContaining("viewer")]);
    expect(log.check).toMatchObject({ ok: true });
    expect((await call("admin", "read_security_log", { action: "nope" })).error).toMatch(/member\.removed/);
    const all = await call("admin", "read_security_log", { export: true });
    expect(all.entries[0]).toMatchObject({ seq: 1, hash: expect.any(String) });
    expect(all.entries.at(-1).action).toBe("audit.exported");
    expect((await call("other", "read_security_log")).entries).toEqual([]);
    expect(await db.select().from(auditEvents).where(and(eq(auditEvents.workspaceId, ws), eq(auditEvents.action, "audit.exported")))).toHaveLength(1);
  });

  it("sends files with a reply, and keeps none when one is wrong", async () => {
    person = (await db.insert(accountUsers).values({ workspaceId: ws, accountId: account, name: "Bo", initials: "B", email: `bo-${tag}@acme.test` } as typeof accountUsers.$inferInsert).returning({ id: accountUsers.id }))[0]!.id;
    const id = await request("FB-40"), file = (name: string, content_type = "text/csv") => ({ name, content_type, base64: Buffer.from("a,b").toString("base64") });
    expect((await call("admin", "reply_with_files", { short_id: "FB-40", files: [file("a.csv"), file("b.exe", "application/x-msdownload")] })).error).toMatch(/doesn't take/);
    expect((await call("admin", "reply_with_files", { short_id: "FB-40", files: [{ ...file("a.csv"), base64: "%%%" }] })).error).toMatch(/base64/);
    expect(h.stored).toEqual([]);
    const r = await call("admin", "reply_with_files", { short_id: "FB-40", body: "Here it is", files: [file("a.csv")] });
    expect(r).toMatchObject({ ok: true, files: 1, internal: false });
    expect(h.stored).toEqual(["a,b"]);
    expect(await db.select({ name: attachments.filename }).from(attachments).where(eq(attachments.replyId, r.reply_id))).toEqual([{ name: "a.csv" }]);
    expect(await call("admin", "reply_and_close", { short_id: "FB-40", body: "Done", outcome: "shipped", files: [file("c.csv")] })).toMatchObject({ status: "shipped" });
    expect(await db.select().from(replies).where(eq(replies.itemId, id))).toHaveLength(2);
  });

  it("emails nobody waiting until the number is agreed", async () => {
    expect((await call("other", "tell_everyone_waiting"))).toMatchObject({ emailed: 0 });
    const id = await request("FB-50");
    await db.update(items).set({ status: "shipped" }).where(eq(items.id, id));
    await db.insert(statusEvents).values({ itemId: id, fromStatus: "open", toStatus: "shipped" });
    h.told = [];
    const first = await call("admin", "tell_everyone_waiting", { range: "all_time" });
    expect(first).toMatchObject({ sent: false, would_email: 1, requests: [{ short_id: "FB-50" }] });
    expect(await call("admin", "tell_everyone_waiting", { range: "all_time", emails: first.would_email + 1 })).toMatchObject({ sent: false });
    expect(await call("admin", "tell_everyone_waiting", { range: "all_time", emails: first.would_email })).toMatchObject({ ok: true, emailed: 1 });
    expect(h.told).toEqual([`bo-${tag}@acme.test`]);
  });
});
