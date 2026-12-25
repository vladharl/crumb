"use server";

import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { may } from "@/lib/permissions";
import { isDemo } from "@/lib/demo";
import { findClient, issueCode } from "@/lib/oauth";
import { parseScopeParam, redirectAllowed, redirectWith, sharedScopes, offersSettings } from "@/lib/oauth-core";

export type Consent = { clientId: string; redirectUri: string; scope: string; state: string | null; codeChallenge: string | null };

/** Allow or deny, then send the browser back to the app. `settings`: an admin switched "Change settings" on. */
export async function answerConsent(c: Consent, allow: boolean, settings = false): Promise<void> {
  const { workspace, user } = await requireSession();
  const client = await findClient(c.clientId);
  if (!client || (client.workspaceId && client.workspaceId !== workspace.id) || (!client.workspaceId && !c.codeChallenge) || isDemo(workspace) || !redirectAllowed(client.redirectUris, c.redirectUri)) throw new Error("invalid_client");
  if (!allow) redirect(redirectWith(c.redirectUri, { error: "access_denied", state: c.state }));
  const scopes = client.workspaceId ? parseScopeParam(c.scope) : sharedScopes(c.scope, settings === true && offersSettings(c.redirectUri, may(user, "settings.manage")));
  const code = await issueCode(client, user, scopes, c.redirectUri, c.codeChallenge);
  redirect(redirectWith(c.redirectUri, { code, state: c.state }));
}
