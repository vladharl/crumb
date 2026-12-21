import { Card, CardHead } from "@crumb/ui";

// Records in other systems this request is tied to: the Salesforce Case it
// was logged from and that Case's return orders. Read only; the Salesforce
// app adds them.

export type LinkedRecordView = { object: string; label: string | null; url: string | null; recordId: string };

// Salesforce API names as people say them.
const OBJECT_NAME: Record<string, string> = { Case: "Case", ReturnOrder: "Return order", Opportunity: "Opportunity", Account: "Account" };
const objectName = (o: string) => OBJECT_NAME[o] ?? o.replace(/__c$/, "").replace(/_/g, " ");

export function RecordsPanel({ records }: { records: LinkedRecordView[] }) {
  return (
    <Card>
      <CardHead title="Salesforce records" />
      <div className="card-body col gap-2">
        {records.map((r) => {
          const text = r.label ?? `${objectName(r.object)} ${r.recordId}`;
          return (
            <div key={r.recordId} className="row gap-2 center between">
              <span className="text-xs muted">{objectName(r.object)}</span>
              {r.url
                ? <a className="text-sm" href={r.url} target="_blank" rel="noopener noreferrer">{text}</a>
                : <span className="text-sm">{text}</span>}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
