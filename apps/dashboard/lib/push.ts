import "server-only";
import { sign } from "node:crypto";
import { and, eq, inArray, desc } from "drizzle-orm";
import { db, pushDevices, pushKeys, type Workspace } from "@crumb/db";
import { open } from "@/lib/crypto-at-rest";
import { pickCustomerLang, type CustomerLang } from "@/lib/email/customer-i18n";
import { FeedbackSyncError, apiUrl } from "@/lib/signals/http";
import { vendorFetch } from "@/lib/integrations/feedback/types";
import { phiOn } from "@/lib/privacy/phi-gate";
import { log } from "@/lib/log";

// "Your team answered" on the customer's phone, through the workspace's own
// Firebase project (FCM HTTP v1). Firebase passes it on to Apple for iPhones.
//   POST https://fcm.googleapis.com/v1/projects/{project}/messages:send
// The lock screen shows the team's name and the request's title, never the
// message. With health data protection on, not the title either.
// Tested on a local stand-in only.

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
export const MAX_DEVICES = 10;

export type FirebaseKey = { projectId: string; clientEmail: string; privateKey: string };

// The service account JSON as Firebase hands it out, or null.
export function readFirebaseKey(json: string): FirebaseKey | null {
  try {
    const j = JSON.parse(json) as { type?: string; project_id?: string; client_email?: string; private_key?: string };
    if (j.type !== "service_account" || !/^[a-z0-9-]{4,40}$/.test(j.project_id ?? "") || !j.client_email || !j.private_key?.includes("PRIVATE KEY")) return null;
    return { projectId: j.project_id!, clientEmail: j.client_email, privateKey: j.private_key };
  } catch { return null; }
}

export async function firebaseToken(k: FirebaseKey): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${b({ alg: "RS256", typ: "JWT" })}.${b({ iss: k.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
  let sig: string;
  try { sig = sign("sha256", Buffer.from(unsigned), k.privateKey).toString("base64url"); }
  catch { throw new FeedbackSyncError("config", "The private key could not be read."); }
  const r = await vendorFetch(apiUrl(TOKEN_URL), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
  });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string };
  if (!j.access_token) throw new FeedbackSyncError("auth", "Google returned no access token.");
  return j.access_token;
}

const NEW_REPLY: Record<CustomerLang, string> = {
  en: "New reply", es: "Nueva respuesta", fr: "Nouvelle réponse", de: "Neue Antwort", pt: "Nova resposta", ja: "新しい返信", zh: "新回复",
};

export async function connectedFirebase(workspaceId: string): Promise<{ projectId: string; brokenAt: Date | null } | null> {
  const [k] = await db.select({ projectId: pushKeys.projectId, brokenAt: pushKeys.brokenAt }).from(pushKeys).where(eq(pushKeys.workspaceId, workspaceId)).limit(1);
  return k ?? null;
}

// Keeps the phone for this person. Newest ten each: old phones fall off.
export async function registerDevice(p: { workspaceId: string; accountUserId: string; token: string; platform: "ios" | "android"; locale: string | null }): Promise<void> {
  const now = new Date();
  await db.insert(pushDevices).values({ ...p, seenAt: now }).onConflictDoUpdate({
    target: [pushDevices.workspaceId, pushDevices.token],
    set: { accountUserId: p.accountUserId, platform: p.platform, locale: p.locale, seenAt: now },
  });
  const old = await db.select({ id: pushDevices.id }).from(pushDevices)
    .where(eq(pushDevices.accountUserId, p.accountUserId)).orderBy(desc(pushDevices.seenAt)).offset(MAX_DEVICES);
  if (old.length) await db.delete(pushDevices).where(inArray(pushDevices.id, old.map(o => o.id)));
}

export async function forgetDevice(workspaceId: string, accountUserId: string, token: string): Promise<void> {
  await db.delete(pushDevices).where(and(eq(pushDevices.workspaceId, workspaceId), eq(pushDevices.accountUserId, accountUserId), eq(pushDevices.token, token)));
}

// Never throws: the reply is already saved. Returns how many phones took it.
export async function pushReply(
  workspace: Pick<Workspace, "id" | "name" | "locale" | "enterprise" | "redactKinds">,
  to: { accountUserId: string; locale: string | null },
  item: { shortId: string; title: string },
): Promise<number> {
  try {
    const devices = await db.select().from(pushDevices).where(and(eq(pushDevices.workspaceId, workspace.id), eq(pushDevices.accountUserId, to.accountUserId)));
    if (!devices.length) return 0;
    const [row] = await db.select().from(pushKeys).where(eq(pushKeys.workspaceId, workspace.id)).limit(1);
    const key = row && !row.brokenAt ? readFirebaseKey(open(row.key)) : null;
    if (!key) return 0;
    let bearer: string;
    try { bearer = await firebaseToken(key); } catch (err) {
      if (err instanceof FeedbackSyncError && err.reason !== "transient") await markBroken(workspace.id);
      throw err;
    }
    const url = apiUrl(`https://fcm.googleapis.com/v1/projects/${key.projectId}/messages:send`);
    const sent = await Promise.all(devices.map(async d => {
      const text = NEW_REPLY[pickCustomerLang(to.locale, d.locale, null, workspace.locale)];
      const r = await fetch(url, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000),
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({ message: {
          token: d.token,
          notification: { title: workspace.name, body: phiOn(workspace) ? text : `${text}: ${item.title.slice(0, 120)}` },
          data: { crumb_request: item.shortId },
          // One notice per request: a second reply replaces the first.
          android: { priority: "HIGH", notification: { tag: `crumb-${item.shortId}` } },
          apns: { headers: { "apns-collapse-id": `crumb-${item.shortId}` }, payload: { aps: { sound: "default", "thread-id": item.shortId } } },
        } }),
      }).catch(() => null);
      if (r?.ok) return 1;
      // The app was removed from that phone.
      if (r?.status === 404) await db.delete(pushDevices).where(eq(pushDevices.id, d.id));
      else if (r?.status === 401) await markBroken(workspace.id);
      log.warn("push not sent", { scope: "crumb/push", workspaceId: workspace.id, status: r?.status ?? 0 });
      return 0;
    }));
    return sent.reduce((a, b) => a + b, 0 as number);
  } catch (err) {
    log.warn("push failed", { scope: "crumb/push", workspaceId: workspace.id, err: String(err) });
    return 0;
  }
}

async function markBroken(workspaceId: string): Promise<void> {
  await db.update(pushKeys).set({ brokenAt: new Date() }).where(eq(pushKeys.workspaceId, workspaceId));
}
