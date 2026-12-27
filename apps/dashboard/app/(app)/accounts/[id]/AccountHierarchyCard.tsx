"use client";

import Link from "next/link";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Card, CardHead, Dropdown } from "@crumb/ui";
import { formatArr } from "@/lib/priority";
import { runAction } from "@/components/ReplyComposer";
import { useToast } from "@/components/toast";
import { setAccountHierarchy } from "./actions";

const LEVELS = [
  { value: "parent", label: "Parent group" },
  { value: "account", label: "Billing account" },
  { value: "location", label: "Location" },
];

export type HierarchyData = {
  level: string;
  parentId: string | null;
  rollupArrCents: number;
  children: Array<{ id: string; name: string; level: string; rollupArrCents: number }>;
  // Accounts it may sit under: not itself, not anything under it.
  parentOptions: Array<{ value: string; label: string }>;
};

export function AccountHierarchyCard({ accountId, data, canEdit }: { accountId: string; data: HierarchyData; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const save = (input: { level?: string; parentId?: string | null }) => start(async () => {
    if (await runAction(toast, () => setAccountHierarchy(accountId, input))) router.refresh();
  });
  return (
    <Card>
      <CardHead title="Hierarchy" />
      <div className="card-body col gap-2">
        <span className="eyebrow">Level</span>
        <Dropdown size="sm" ariaLabel="Level" value={data.level} options={LEVELS} disabled={!canEdit || pending}
          onChange={v => save({ level: v })} />
        <span className="eyebrow">Parent</span>
        <Dropdown size="sm" ariaLabel="Parent" value={data.parentId ?? "__none"} disabled={!canEdit || pending}
          searchable={data.parentOptions.length > 8}
          options={[{ value: "__none", label: "No parent" }, ...data.parentOptions]}
          onChange={v => save({ parentId: v === "__none" ? null : v })} />
        {data.children.length > 0 && (
          <>
            <span className="eyebrow" style={{ marginTop: 6 }}>
              Under it · {formatArr(data.rollupArrCents, " ARR rolled up")}
            </span>
            {data.children.map(c => (
              <Link key={c.id} href={`/accounts/${c.id}`} className="row gap-2 center" style={{ textDecoration: "none", color: "inherit" }}>
                <span className="text-sm grow truncate">{c.name}</span>
                <span className="text-2xs muted">{LEVELS.find(l => l.value === c.level)?.label}</span>
                <span className="text-xs mono">{formatArr(c.rollupArrCents)}</span>
              </Link>
            ))}
          </>
        )}
      </div>
    </Card>
  );
}
