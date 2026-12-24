"use server";

import { may } from "@/lib/permissions";
import { eq } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";
import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth";
import { auditAs } from "@/lib/audit-server";
import { cfDelete, checkDomain, newToken, normalizeDomain } from "@/lib/custom-domain";

export type DomainResult = { ok: true } | { ok: false; error: string };

async function admin() {
  const s = await requireSession();
  return may(s.user, "settings.manage") ? s : null;
}

export async function saveCustomDomain(input: string): Promise<DomainResult> {
  const s = await admin();
  if (!s) return { ok: false, error: "Your role can't change the domain." };
  const domain = normalizeDomain(input);
  if (!domain) return { ok: false, error: "Enter a domain you own, like feedback.example.com." };
  const [taken] = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.customDomain, domain)).limit(1);
  if (taken && taken.id !== s.workspace.id) return { ok: false, error: "Another workspace uses this domain." };
  const old = s.workspace.customDomainCfId;
  try {
    await db.update(workspaces).set({
      customDomain: domain, customDomainStatus: "pending", customDomainToken: newToken(),
      customDomainCfId: null, customDomainError: null, customDomainCheckedAt: null,
    }).where(eq(workspaces.id, s.workspace.id));
  } catch {
    return { ok: false, error: "Another workspace uses this domain." }; // lost the unique race
  }
  if (old) await cfDelete(old);
  await auditAs(s.workspace.id, s.user, { action: "domain.added", target: { type: "workspace", label: domain } });
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, s.workspace.id));
  if (ws) await checkDomain(ws);
  revalidatePath("/settings/branding");
  return { ok: true };
}

export async function checkCustomDomain(): Promise<DomainResult> {
  const s = await admin();
  if (!s) return { ok: false, error: "Your role can't change the domain." };
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, s.workspace.id));
  if (ws) await checkDomain(ws);
  revalidatePath("/settings/branding");
  return { ok: true };
}

export async function removeCustomDomain(): Promise<DomainResult> {
  const s = await admin();
  if (!s) return { ok: false, error: "Your role can't change the domain." };
  const { customDomain, customDomainCfId } = s.workspace;
  await db.update(workspaces).set({
    customDomain: null, customDomainStatus: null, customDomainToken: null,
    customDomainCfId: null, customDomainError: null, customDomainCheckedAt: null,
  }).where(eq(workspaces.id, s.workspace.id));
  if (customDomainCfId) await cfDelete(customDomainCfId);
  if (customDomain) await auditAs(s.workspace.id, s.user, { action: "domain.removed", target: { type: "workspace", label: customDomain } });
  revalidatePath("/settings/branding");
  return { ok: true };
}
