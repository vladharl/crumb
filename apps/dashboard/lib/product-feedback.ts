import "server-only";
import { eq } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";
import type { Session } from "./auth";
import { isDemo } from "./demo";
import { sign } from "./jwt";
import { customerAccountName } from "./product-customers";

// Crumb's own feedback widget, inside Crumb: a signed-in teammate of any
// workspace writes to the workspace named in CRUMB_FEEDBACK_WORKSPACE (a slug
// on this same deployment). Unset, as on every self-hosted install unless its
// operator sets it, the app loads no widget and sends nothing anywhere.

const TOKEN_TTL_SEC = 60 * 60;

export function feedbackSlug(): string | null {
  return process.env.CRUMB_FEEDBACK_WORKSPACE?.trim() || null;
}

// The public demo's one viewer is shared by every visitor, so it gets none.
// Nor does the feedback workspace itself: opening the widget makes its company
// an account, and Crumb would show up as its own customer.
export function feedbackOn(ws: { slug: string }): boolean {
  const slug = feedbackSlug();
  return slug !== null && ws.slug !== slug && !isDemo(ws);
}

// A name no two workspaces share: an account's admin sees its people, so two
// companies must never land in one account. lib/product-customers uses the
// plain name where it is free.
export function feedbackAccountName(ws: { name: string; slug: string }): string {
  return `${ws.name} (${ws.slug})`;
}

// A widget identity for the signed-in teammate, or null when there is no such
// workspace. No `role`: anyone is admin of a workspace they make themselves,
// so passing it on could make them admin of a company they only belong to.
export async function feedbackToken({ workspace, user }: Session): Promise<string | null> {
  const slug = feedbackSlug();
  if (!slug || !feedbackOn(workspace)) return null;
  const [target] = await db
    .select({ id: workspaces.id, secret: workspaces.signingSecret })
    .from(workspaces)
    .where(eq(workspaces.slug, slug))
    .limit(1);
  if (!target) return null;
  const now = Math.floor(Date.now() / 1000);
  return sign({
    iss: slug,
    sub: user.email,
    name: user.name,
    account_name: await customerAccountName(target.id, workspace),
    iat: now,
    exp: now + TOKEN_TTL_SEC,
  }, target.secret);
}
