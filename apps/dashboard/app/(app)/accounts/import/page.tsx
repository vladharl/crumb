import Link from "next/link";
import { Card, CardHead, PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { listFields } from "@/lib/custom-fields-db";
import { ImportPanel } from "./ImportPanel";
import { can } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";

export const dynamic = "force-dynamic";
export const metadata = { title: "Import customer data" };

export default async function ImportAttributesPage() {
  const { workspace, user } = await getActiveSession();
  const canEdit = (user.role === "admin" || user.role === "pm") && !isDemo(workspace) && can(await getPerms(), "accounts.import");
  const fields = await listFields(workspace.id, "account");
  const columns = ["name", "arr", "parent", "level", ...fields.map((f) => f.label)];
  return (
    <>
      <PageHead
        crumb="Customers"
        title="Import customer data"
        actions={<Link href="/accounts" className="btn sm" style={{ textDecoration: "none" }}>Done</Link>}
      />
      <Card>
        <CardHead title="From a file" />
        <div className="card-body">
          <ImportPanel columns={columns} canEdit={canEdit} />
        </div>
      </Card>
      <Card>
        <CardHead title="From a script" />
        <div className="card-body col" style={{ gap: 10 }}>
          <p className="text-sm muted" style={{ margin: 0 }}>
            Send the same rows nightly from your CRM or warehouse with an <Link href="/settings/api-keys">API key</Link>.
            Add <code>?dry_run=1</code> to check first.
          </p>
          <pre className="text-xs" style={{ margin: 0, padding: 12, borderRadius: 10, background: "var(--surface-2, #f4f4f1)", overflowX: "auto" }}>{`curl -X POST https://<your Crumb>/api/v1/accounts/attributes \\
  -H "Authorization: Bearer crumb_sk_…" \\
  -H "Content-Type: application/x-ndjson" \\
  --data-binary @accounts.ndjson

# accounts.ndjson, one customer per line:
{"crm_id": "001Hs00002", "arr": 120000, ${fields.slice(0, 2).map((f) => `"${f.label}": "${f.options[0] ?? "…"}"`).join(", ")}}`}</pre>
        </div>
      </Card>
    </>
  );
}
