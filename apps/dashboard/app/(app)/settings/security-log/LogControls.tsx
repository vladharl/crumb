"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";
import { AUDIT_ACTIONS } from "@/lib/audit-catalog";

const ALL = "";

/** The action filter and the export menu: two dropdowns. */
export function LogControls({ action, canExport = true }: { action: string | null; canExport?: boolean }) {
  const router = useRouter();
  return (
    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
      <Dropdown
        size="sm"
        ariaLabel="Action"
        value={action ?? ALL}
        options={[{ value: ALL, label: "All actions" }, ...Object.entries(AUDIT_ACTIONS).map(([value, label]) => ({ value, label }))]}
        onChange={(v) => router.push(v ? `/settings/security-log?action=${encodeURIComponent(v)}` : "/settings/security-log")}
        buttonStyle={{ width: "auto" }}
      />
      {canExport && <Dropdown
        size="sm"
        ariaLabel="Export"
        value=""
        options={[{ value: "", label: "Export" }, { value: "csv", label: "CSV" }, { value: "ndjson", label: "NDJSON (for a SIEM)" }]}
        onChange={(v) => { if (v) window.location.href = `/settings/security-log/export?format=${v}`; }}
        buttonStyle={{ width: "auto" }}
      />}
    </div>
  );
}
