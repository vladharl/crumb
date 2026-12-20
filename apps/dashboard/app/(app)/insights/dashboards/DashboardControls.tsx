"use client";

import { useState, useTransition, type ComponentProps } from "react";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import { DashboardEditor } from "./DashboardEditor";
import { deleteDashboard } from "./actions";

type EditorProps = Omit<ComponentProps<typeof DashboardEditor>, "onDone">;

/** "New dashboard" on the list page; opens on load when Insights sent a filter. */
export function NewDashboard({ open: open0, ...props }: EditorProps & { open: boolean }) {
  const [open, setOpen] = useState(open0);
  if (!open) return <Btn sm variant="primary" onClick={() => setOpen(true)}>New dashboard</Btn>;
  return (
    <Card style={{ width: "100%" }}>
      <CardHead title="New dashboard" />
      <div className="card-body"><DashboardEditor {...props} onDone={() => setOpen(false)} /></div>
    </Card>
  );
}

/** Edit and Delete on a dashboard the viewer may change. */
export function DashboardMenu({ canDelete, ...props }: EditorProps & { canDelete: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  return (
    <>
      <div className="row gap-2" style={{ marginLeft: "auto" }}>
        <Btn sm onClick={() => setOpen(o => !o)} disabled={busy}>{open ? "Close" : "Edit"}</Btn>
        {canDelete && (
          <Btn sm variant="ghost" disabled={busy} onClick={async () => {
            if (!(await confirm({ title: `Delete "${props.initial?.name}"?`, body: "Its schedule stops too.", confirmLabel: "Delete", destructive: true }))) return;
            start(async () => {
              const r = await deleteDashboard(props.initial!.id);
              if (!r.ok) { toast.show({ message: r.error ?? "Couldn't delete it.", tone: "error" }); return; }
              router.push("/insights/dashboards");
            });
          }}>Delete</Btn>
        )}
      </div>
      {open && (
        <Card style={{ width: "100%" }}>
          <CardHead title="Edit dashboard" />
          <div className="card-body"><DashboardEditor {...props} onDone={() => setOpen(false)} /></div>
        </Card>
      )}
    </>
  );
}
