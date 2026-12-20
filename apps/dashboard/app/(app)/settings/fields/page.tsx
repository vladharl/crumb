import { Card, CardHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { listFields } from "@/lib/custom-fields-db";
import { ENTITIES } from "@/lib/custom-fields";
import { FieldsPanel } from "./FieldsPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Custom fields · Settings" };

export default async function FieldsPage() {
  const { workspace, user } = await getActiveSession();
  const canEdit = user.role === "admin" && !isDemo(workspace);
  const lists = await Promise.all(ENTITIES.map((e) => listFields(workspace.id, e.value)));
  return (
    <>
      {ENTITIES.map((e, i) => (
        <Card key={e.value}>
          <CardHead title={e.value === "item" ? "Request fields" : "Account fields"} after={<Pill ring>{lists[i]!.length}</Pill>} />
          <div className="card-body">
            <FieldsPanel entity={e.value} fields={lists[i]!} canEdit={canEdit} />
          </div>
        </Card>
      ))}
    </>
  );
}
