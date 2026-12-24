"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, signalSources, type SignalSourceConfig } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { seal } from "@/lib/crypto-at-rest";
import { integrationsAllowed } from "@/lib/entitlements";
import { syncSignalSource } from "@/lib/signals/sync";
import { importSignals } from "@/lib/signals/upload";
import { subredditList } from "@/lib/signals/social";
import { SOURCE_FORMS, type SourceKindForm } from "./forms";

export type Result = { ok: true; message?: string } | { ok: false; error: string };

const UUID = /^[0-9a-f-]{36}$/i;
const LIMIT = 50;

async function admin() {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage") || isDemo(workspace)) throw new Error("forbidden");
  return workspace;
}

const done = () => { revalidatePath("/settings/integrations"); revalidatePath("/signals"); };

const SYNC_ERROR: Record<string, string> = {
  auth: "The source refused the credentials. Check the key and its permissions.",
  config: "The settings can't work. Check the ids and the key.",
  transient: "The source didn't answer. Crumb will try again.",
  sync_running: "A sync is already running.",
  unknown_kind: "This source type isn't supported.",
};

export async function saveSource(input: { id?: string; kind: string; name: string; config: Record<string, string>; secret: string }): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change sources." }; }
  if (!integrationsAllowed(ws)) return { ok: false, error: "These sources need a plan with integrations." };
  const form = SOURCE_FORMS.find(f => f.kind === input.kind) as SourceKindForm | undefined;
  if (!form) return { ok: false, error: "Pick a source type." };
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || form.label;
  const config: SignalSourceConfig = {};
  for (const f of form.fields) {
    const v = String(input.config?.[f.key] ?? "").trim();
    if (f.required && !v) return { ok: false, error: `Enter the ${f.label.toLowerCase()}.` };
    if (v && f.pattern && !new RegExp(f.pattern).test(v)) return { ok: false, error: f.hint ?? `Check the ${f.label.toLowerCase()}.` };
    if (v && f.key === "subreddits") config.subreddits = subredditList(v);
    else if (v) (config as Record<string, string>)[f.key] = v.slice(0, 300);
  }
  const secret = String(input.secret ?? "").trim();
  if (input.id) {
    if (!UUID.test(input.id)) return { ok: false, error: "That source no longer exists." };
    const r = await db.update(signalSources)
      .set({ name, config, ...(secret ? { secret: seal(secret) } : {}), status: "active", error: null, failures: 0, updatedAt: new Date() })
      .where(and(eq(signalSources.id, input.id), eq(signalSources.workspaceId, ws.id))).returning({ id: signalSources.id });
    if (!r.length) return { ok: false, error: "That source no longer exists." };
  } else {
    if (form.secretLabel && !form.secretOptional && !secret) return { ok: false, error: `Paste the ${form.secretLabel.toLowerCase()}.` };
    const count = (await db.select({ id: signalSources.id }).from(signalSources).where(eq(signalSources.workspaceId, ws.id))).length;
    if (count >= LIMIT) return { ok: false, error: `A workspace can have ${LIMIT} sources.` };
    await db.insert(signalSources).values({ workspaceId: ws.id, kind: form.kind, name, config, secret: secret ? seal(secret) : null });
  }
  done();
  return { ok: true };
}

export async function removeSource(id: string): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change sources." }; }
  if (!UUID.test(id)) return { ok: false, error: "That source no longer exists." };
  // Its signals stay; they lose only the link to the source.
  await db.delete(signalSources).where(and(eq(signalSources.id, id), eq(signalSources.workspaceId, ws.id)));
  done();
  return { ok: true };
}

export async function syncSourceNow(id: string): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't sync sources." }; }
  if (!UUID.test(id)) return { ok: false, error: "That source no longer exists." };
  const [src] = await db.select({ id: signalSources.id }).from(signalSources)
    .where(and(eq(signalSources.id, id), eq(signalSources.workspaceId, ws.id))).limit(1);
  if (!src) return { ok: false, error: "That source no longer exists." };
  const r = await syncSignalSource(src.id);
  done();
  if (!r.ok) return { ok: false, error: SYNC_ERROR[r.error] ?? "The sync failed." };
  return { ok: true, message: r.written ? `${r.written.toLocaleString("en-US")} added${r.more ? ", more next run" : ""}.` : "Nothing new." };
}

export async function uploadSignals(text: string): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't upload feedback." }; }
  if (typeof text !== "string" || !text.trim()) return { ok: false, error: "Pick a file first." };
  if (text.length > 20 * 1024 * 1024) return { ok: false, error: "That file is over 20 MB. Split it, or send it to the API." };
  const r = await importSignals(ws.id, text);
  done();
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, message: `${r.written.toLocaleString("en-US")} added${r.skipped ? `, ${r.skipped.toLocaleString("en-US")} skipped (no text or repeated)` : ""}.` };
}
