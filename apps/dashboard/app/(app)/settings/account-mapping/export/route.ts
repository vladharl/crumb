import { asc, eq } from "drizzle-orm";
import { db, accounts, accountUsers } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { auditAs } from "@/lib/audit-server";
import { isDemo } from "@/lib/demo";
import { can } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// CSV-escape a field: quote when it contains a comma, quote, or newline.
function csv(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

// Authenticated download of accounts × users as CSV. The import flow accepts
// this exact shape back.
export async function GET() {
  const { workspace, user } = await requireSession();
  if (!can(await permsFor(user), "data.export")) return new Response("Your role cannot export data.", { status: 403 });
  if (!isDemo(workspace)) await auditAs(workspace.id, user, { action: "data.exported", target: { type: "export", label: "Customers and people (CSV)" } });

  const rows = await db
    .select({
      account: accounts.name,
      email: accountUsers.email,
      name: accountUsers.name,
    })
    .from(accounts)
    .leftJoin(accountUsers, eq(accountUsers.accountId, accounts.id))
    .where(eq(accounts.workspaceId, workspace.id))
    .orderBy(asc(accounts.name), asc(accountUsers.email));

  const lines = ["account_name,email,name"];
  for (const r of rows) {
    lines.push([csv(r.account), csv(r.email ?? ""), csv(r.name ?? "")].join(","));
  }
  const body = lines.join("\n") + "\n";

  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${workspace.slug}-accounts.csv"`,
    },
  });
}
