import { may } from "@/lib/permissions";
import { Card, CardHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { listFields } from "@/lib/custom-fields-db";
import { ENTITIES } from "@/lib/custom-fields";
import { decisionLogOn } from "@/lib/workflow";
import { FieldsPanel } from "./FieldsPanel";
import { ReasonSwitch } from "./ReasonSwitch";

export const dynamic = "force-dynamic";
export const metadata = { title: "Fields · Settings" };

export default async function FieldsPage() {
  const { workspace, user } = await getActiveSession();
  const canEdit = may(user, "settings.manage") && !isDemo(workspace);
  const lists = await Promise.all(ENTITIES.map((e) => listFields(workspace.id, e.value)));
  return (
    <>
      {ENTITIES.map((e, i) => (
        <Card key={e.value}>
          <CardHead title={e.value === "item" ? "Request fields" : "Customer fields"} after={<Pill ring>{lists[i]!.length}</Pill>} />
          <div className="card-body">
            <FieldsPanel entity={e.value} fields={lists[i]!} canEdit={canEdit} />
          </div>
        </Card>
      ))}
      <Card id="reasons">
        <CardHead title="Reasons" />
        <div className="card-body"><ReasonSwitch on={decisionLogOn(workspace.workflow)} canEdit={canEdit} /></div>
      </Card>
    </>
  );
}
