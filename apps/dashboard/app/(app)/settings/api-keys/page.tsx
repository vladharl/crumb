import { may } from "@/lib/permissions";
import { Card, CardHead, Pill } from "@crumb/ui";
import { and, desc, eq, isNull } from "drizzle-orm";
import { headers } from "next/headers";
import { db, apiKeys, workspaceUsers, oauthClients } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { originFromHeaders } from "@/lib/origin";
import { listGrants } from "@/lib/oauth";
import { OAuthAppsPanel } from "./OAuthAppsPanel";
import { ApiKeysPanel, type KeyView } from "./ApiKeysPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "API keys · Settings" };

export default async function ApiKeysPage() {
  const { workspace, user } = await getActiveSession();
  const rows = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      prefix: apiKeys.prefix,
      scopes: apiKeys.scopes,
      creator: workspaceUsers.name,
      lastUsedAt: apiKeys.lastUsedAt,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys)
    // Inner join is safe: a key's creator FK cascades, so every key has one.
    .innerJoin(workspaceUsers, eq(workspaceUsers.id, apiKeys.createdByWorkspaceUserId))
    // OAuth access tokens are listed under the app, not here.
    .where(and(eq(apiKeys.workspaceId, workspace.id), isNull(apiKeys.revokedAt), isNull(apiKeys.oauthClientId)))
    .orderBy(desc(apiKeys.createdAt));

  const initial: KeyView[] = rows.map(r => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    creator: r.creator,
    scopes: r.scopes,
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
  }));

  const [apps, grants] = await Promise.all([
    db.select().from(oauthClients).where(and(eq(oauthClients.workspaceId, workspace.id), isNull(oauthClients.revokedAt))).orderBy(desc(oauthClients.createdAt)),
    listGrants(workspace.id),
  ]);
  // AI apps that registered themselves show once someone here connects one.
  const shared = [...new Map(grants.filter(g => g.shared).map(g => [g.clientId, g.app])).entries()];
  const origin = originFromHeaders(await headers());
  const mcpUrl = `${origin ?? "https://your-crumb-host"}/api/mcp`;
  const apiBase = `${origin ?? "https://your-crumb-host"}/api/v2`;

  return (
    <>
      <Card>
        <CardHead title="API keys" after={<Pill ring>{rows.length} active</Pill>} />
        <div className="card-body col gap-4">
          <p className="text-sm muted note">
            A key acts as the teammate who created it. Treat it like a password.
          </p>
          <ApiKeysPanel initial={initial} isAdmin={may(user, "keys.create")} />
        </div>
      </Card>

      <Card>
        <CardHead title="OAuth apps" />
        <div className="card-body col gap-4">
          <OAuthAppsPanel
            apps={[
              ...apps.map(a => ({ id: a.id, name: a.name, clientId: a.clientId, redirectUris: a.redirectUris, shared: false })),
              ...shared.map(([id, name]) => ({ id, name, clientId: "", redirectUris: [], shared: true })),
            ]}
            grants={grants.map(g => ({ clientId: g.clientId, app: g.app, userId: g.userId, user: g.user, scopes: g.scopes }))}
            isAdmin={may(user, "keys.create")}
            meId={user.id}
          />
          <p className="text-xs muted" style={{ margin: 0 }}>
            Authorize at <span className="mono">{origin ?? ""}/oauth/authorize</span> (code + PKCE), tokens at <span className="mono">{origin ?? ""}/oauth/token</span>.
          </p>
        </div>
      </Card>

      <Card>
        <CardHead title="REST API" />
        <div className="card-body col gap-3">
          <div className="code">{`curl -H "Authorization: Bearer crumb_sk_…" ${apiBase}/items?status=open`}</div>
          <p className="text-xs muted" style={{ margin: 0 }}>
            <a href={`${apiBase}/openapi.json`} target="_blank" rel="noreferrer">OpenAPI spec</a>
          </p>
        </div>
      </Card>

      <Card>
        <CardHead title="Connect over MCP" />
        <div className="card-body col gap-3">
          <div className="code">{mcpUrl}</div>
          <p className="text-xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
            In Claude or ChatGPT, add this address and sign in. Other clients use an API key.
          </p>
          <p className="text-xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
            HTTP clients
          </p>
          <div className="code">
{`{
  "mcpServers": {
    "crumb": {
      "type": "http",
      "url": "${mcpUrl}",
      "headers": { "Authorization": "Bearer crumb_sk_…" }
    }
  }
}`}
          </div>
          <p className="text-xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
            stdio clients
          </p>
          <div className="code">
{`npx mcp-remote ${mcpUrl} --header "Authorization: Bearer crumb_sk_…"`}
          </div>
        </div>
      </Card>
    </>
  );
}
