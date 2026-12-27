"use client";

import { SALESFORCE_PACKAGE_INSTALL_URL } from "@/lib/integrations/crm/salesforce-package";
import { useEffect, useState } from "react";
import { useTransition } from "@/lib/use-save";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dropdown, Switch } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import type { ResolvedCrmSync } from "@/lib/integrations/crm/config";
import { listSalesforceAccountFields, saveSalesforceSync, type SfField } from "./salesforce-actions";

// Settings, Connections, Salesforce: what the two-way sync brings in and
// sends back. Counts come from the page; the pickers load Salesforce's
// Account fields on first open.

export type SalesforceCounts = { contacts: number; opportunities: number; openPipelineCents: number; renewals: number; parents: number; written: number };

const DATE_TYPES = new Set(["date", "datetime"]);
const LANG_TYPES = new Set(["string", "picklist"]);

export function SalesforceTwoWay({ config, counts, accountFields, packageFound, isAdmin, money }: {
  config: ResolvedCrmSync;
  counts: SalesforceCounts;
  accountFields: Array<{ id: string; label: string }>;
  // null: no sync has run in this process yet, so it's unknown.
  packageFound: boolean | null;
  isAdmin: boolean;
  // The open pipeline, already formatted (or hidden) for this role.
  money: string;
}) {
  const router = useRouter();
  const [writeBack, setWriteBack] = useState(config.writeBack);
  const [sfFields, setSfFields] = useState<SfField[] | null>(null);
  const [contactFields, setContactFields] = useState<SfField[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function load() {
    if (sfFields) return;
    start(async () => {
      const [r, c] = await Promise.all([listSalesforceAccountFields(), listSalesforceAccountFields("Contact")]);
      if (r.ok) setSfFields(r.fields);
      else setError(r.error === "list_failed" ? "Couldn't load fields from Salesforce. Try again in a few minutes." : errorMessage(r.error));
      if (c.ok) setContactFields(c.fields);
    });
  }

  // Admins see field names, not API names, as soon as the card opens.
  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin]);

  function save(patch: Parameters<typeof saveSalesforceSync>[0]) {
    setError(null);
    start(async () => {
      const r = await saveSalesforceSync(patch);
      if (!r.ok) setError(errorMessage(r.error));
      else router.refresh();
    });
  }

  const renewalOptions = [
    { value: "", label: "Open renewal opportunities" },
    ...(sfFields ?? []).filter(f => DATE_TYPES.has(f.type)).map(f => ({ value: f.name, label: `${f.label} (${f.name})` })),
  ];
  // Until the list loads, show the saved choice by its API name.
  if (config.renewalField && !renewalOptions.some(o => o.value === config.renewalField)) {
    renewalOptions.push({ value: config.renewalField, label: config.renewalField });
  }
  // Text or picklist Contact fields can hold a language ("fr-CA", "Spanish").
  const langOptions = [
    { value: "", label: "Not synced" },
    ...(contactFields ?? []).filter(f => LANG_TYPES.has(f.type)).map(f => ({ value: f.name, label: `${f.label} (${f.name})` })),
  ];
  if (config.contactLanguageField && !langOptions.some(o => o.value === config.contactLanguageField)) {
    langOptions.push({ value: config.contactLanguageField, label: config.contactLanguageField });
  }
  const fieldOptions = (current: string | undefined) => {
    const opts = [{ value: "", label: "Not synced" }, ...(sfFields ?? []).map(f => ({ value: f.name, label: `${f.label} (${f.name})` }))];
    if (current && !opts.some(o => o.value === current)) opts.push({ value: current, label: current });
    return opts;
  };

  return (
    <section className="col gap-3" style={{ borderTop: "var(--border)", paddingTop: 14 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(118px, 1fr))", gap: 8 }}>
        <Stat label="Opportunities" value={counts.opportunities.toLocaleString("en-US")} />
        <Stat label="Open pipeline" value={money} />
        <Stat label="Renewal dates" value={counts.renewals.toLocaleString("en-US")} />
        <Stat label="Contacts linked" value={counts.contacts.toLocaleString("en-US")} />
        <Stat label="Parent accounts" value={counts.parents.toLocaleString("en-US")} />
      </div>

      {isAdmin && (
        <>
          <div className="row gap-3 center" style={{ justifyContent: "space-between" }}>
            <div className="col" style={{ gap: 2 }}>
              <span className="text-sm" style={{ fontWeight: 500 }}>Requests in Salesforce</span>
              <span className="text-xs muted">
                {!writeBack
                  ? "Off. Salesforce shows no request status."
                  : packageFound === false
                    ? <><a href={SALESFORCE_PACKAGE_INSTALL_URL} target="_blank" rel="noopener noreferrer">Install Crumb in Salesforce</a> to turn this on.</>
                    : `${counts.written.toLocaleString("en-US")} requests with status and link on their accounts.`}
              </span>
            </div>
            <Switch
              on={writeBack}
              label="Requests in Salesforce"
              disabled={pending}
              onClick={() => { setWriteBack(!writeBack); save({ writeBack: !writeBack }); }}
            />
          </div>

          <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
            <span className="eyebrow" style={{ minWidth: 104 }}>Renewal date</span>
            <div onPointerDown={load} onFocus={load}>
              <Dropdown
                ariaLabel="Renewal date from"
                value={config.renewalField ?? ""}
                disabled={pending}
                searchable={renewalOptions.length > 8}
                onChange={(v) => save({ renewalField: v || null })}
                options={renewalOptions}
              />
            </div>
          </div>

          <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
            <span className="eyebrow" style={{ minWidth: 104 }}>Email language</span>
            <div onPointerDown={load} onFocus={load}>
              <Dropdown
                ariaLabel="Email language from Contact field"
                value={config.contactLanguageField ?? ""}
                disabled={pending}
                searchable={langOptions.length > 8}
                onChange={(v) => save({ contactLanguageField: v || null })}
                options={langOptions}
              />
            </div>
          </div>

          {accountFields.length > 0 ? (
            <div className="col gap-2">
              <span className="eyebrow">Account fields from Salesforce</span>
              {accountFields.map(f => (
                <div key={f.id} className="row gap-2 center" style={{ flexWrap: "wrap" }}>
                  <span className="text-sm" style={{ minWidth: 104 }}>{f.label}</span>
                  <div onPointerDown={load} onFocus={load}>
                    <Dropdown
                      ariaLabel={`${f.label} from Salesforce field`}
                      value={config.fieldMap[f.id] ?? ""}
                      disabled={pending}
                      searchable
                      onChange={(v) => save({ map: { fieldId: f.id, sfField: v || null } })}
                      options={fieldOptions(config.fieldMap[f.id])}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="row gap-2 center">
              <span className="text-xs muted">Add account fields to sync more from Salesforce.</span>
              <Link href="/settings/fields" className="btn sm">Fields</Link>
            </div>
          )}
        </>
      )}
      {pending && !sfFields && <span className="text-xs muted" role="status">Loading…</span>}
      {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="col" style={{ gap: 2, padding: "8px 10px", borderRadius: 10, background: "var(--surface-2, var(--cream-2))" }}>
      <span className="text-2xs muted">{label}</span>
      <span className="mono text-md" style={{ fontWeight: 500 }}>{value}</span>
    </div>
  );
}
