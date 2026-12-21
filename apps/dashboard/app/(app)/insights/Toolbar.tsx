"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Dropdown, Ic } from "@crumb/ui";
import { SortFilter, type SortFilterGroup } from "../inbox/SortFilter";
import { useToast } from "@/components/toast";
import { NOT_SET } from "@/lib/account-filters";
import {
  parseScope, scopeQuery, insightsHref, rangeLabel, RANGE_OPTIONS, TIERS, TYPES, sourceLabel, SECTIONS, type Scope, type ScopePatch,
} from "@/lib/insights/scope";
import { resolveRange } from "@/lib/areas-range";
import { saveInsightView, deleteInsightView } from "./actions";
import s from "./insights.module.css";

export type FilterOptions = {
  accounts: Array<{ id: string; name: string; arr: number }>;
  tags: Array<{ id: string; name: string }>;
  members: Array<{ id: string; name: string }>;
  initiatives: Array<{ id: string; name: string }>;
  areas: Array<{ id: string; name: string }>;
  lines: Array<{ id: string; name: string }>;
  sources: string[];
  /** Pick-one and pick-several custom fields, on accounts or requests. */
  fields: Array<{ id: string; label: string; options: string[] }>;
  /** Product analytics cohorts picked in Settings > Integrations. */
  cohorts?: Array<{ id: string; name: string }>;
};
export type SavedView = { id: string; name: string; query: string; shared: boolean; mine: boolean };

const ANY = "";

/**
 * Everything that picks what the page shows: one "Sort & filter" button
 * (a bottom sheet on a phone), the date range, saved views and a "More" menu.
 * Every choice is a dropdown, and all of it lives in the URL.
 */
export function Toolbar({ query, options, views, canManage, isAdmin, arrHidden = false, canExport = true, resultCount, hasLocations = false }: {
  /** Some account is a location: offer ranking by locations. */
  hasLocations?: boolean;
  query: string;
  options: FilterOptions;
  views: SavedView[];
  canManage: boolean;
  isAdmin: boolean;
  /** The viewer may not see ARR: no tiers (ARR bands), no ARR ranking, no Revenue tab. */
  arrHidden?: boolean;
  /** The viewer's role may export data. */
  canExport?: boolean;
  resultCount: number;
}) {
  const router = useRouter();
  const scope = useMemo(() => parseScope(Object.fromEntries(new URLSearchParams(query))), [query]);
  const [, start] = useTransition();
  const go = (patch: ScopePatch) => start(() => router.push(insightsHref(scope, patch), { scroll: false }));
  const set = (k: keyof Scope) => (v: string) => go({ [k]: v || null } as ScopePatch);

  const groups: SortFilterGroup[] = [
    {
      key: "account", label: "Customer", value: scope.account ?? ANY, any: ANY, searchable: true, onChange: set("account"),
      options: [{ value: ANY, label: "Any customer" }, ...options.accounts.map(a => ({ value: a.id, label: a.name }))],
    },
    ...(arrHidden ? [] : [{ key: "tier", label: "Tier", value: scope.tier ?? ANY, any: ANY, onChange: set("tier"), options: [{ value: ANY, label: "Any tier" }, ...TIERS.map(t => ({ value: t.key, label: t.label }))] }]),
    { key: "type", label: "Type", value: scope.type ?? ANY, any: ANY, onChange: set("type"), options: [{ value: ANY, label: "Any type" }, ...TYPES.map(t => ({ value: t.key, label: t.label }))] },
    { key: "source", label: "Source", value: scope.source ?? ANY, any: ANY, onChange: set("source"), options: [{ value: ANY, label: "Any source" }, ...options.sources.map(k => ({ value: k, label: sourceLabel(k) }))] },
    ...(options.tags.length ? [{ key: "tag", label: "Tag", value: scope.tag ?? ANY, any: ANY, searchable: options.tags.length > 8, onChange: set("tag"), options: [{ value: ANY, label: "Any tag" }, ...options.tags.map(t => ({ value: t.id, label: t.name }))] }] : []),
    {
      key: "assignee", label: "Assignee", value: scope.assignee ?? ANY, any: ANY, searchable: options.members.length > 8, onChange: set("assignee"),
      options: [{ value: ANY, label: "Anyone" }, { value: "me", label: "Me" }, { value: "none", label: "Unassigned" }, ...options.members.map(m => ({ value: m.id, label: m.name }))],
    },
    ...(options.initiatives.length ? [{
      key: "initiative", label: "Initiative", value: scope.initiative ?? ANY, any: ANY, searchable: options.initiatives.length > 8, onChange: set("initiative"),
      options: [{ value: ANY, label: "Any initiative" }, { value: "none", label: "No initiative" }, ...options.initiatives.map(i => ({ value: i.id, label: i.name }))],
    }] : []),
    ...(options.lines.length ? [{
      key: "line", label: "Product line", value: scope.line ?? ANY, any: ANY, onChange: set("line"),
      options: [{ value: ANY, label: "Any product line" }, ...options.lines.map(l => ({ value: l.id, label: l.name })), { value: "none", label: "No product line" }],
    }] : []),
    ...(options.areas.length ? [{
      key: "area", label: "Product area", value: scope.area ?? ANY, any: ANY, searchable: options.areas.length > 8, onChange: set("area"),
      options: [{ value: ANY, label: "Any area" }, ...options.areas.map(a => ({ value: a.id, label: a.name }))],
    }] : []),
    ...(options.cohorts?.length ? [{
      key: "cohort", label: "Cohort", value: scope.cohort ?? ANY, any: ANY, searchable: options.cohorts.length > 8, onChange: set("cohort"),
      options: [{ value: ANY, label: "Any cohort" }, ...options.cohorts.map(c => ({ value: c.id, label: c.name }))],
    }] : []),
    ...options.fields.map(f => ({
      key: `cf.${f.id}`, label: f.label, value: scope.fields[f.id] ?? ANY, any: ANY, searchable: f.options.length > 8,
      onChange: (v: string) => {
        const fields = { ...scope.fields };
        if (v) fields[f.id] = v; else delete fields[f.id];
        go({ fields });
      },
      options: [{ value: ANY, label: `Any ${f.label.toLowerCase()}` }, ...f.options.map(o => ({ value: o, label: o })), { value: NOT_SET, label: "Not set" }],
    })),
    {
      key: "cmp", label: "Compare with", value: scope.cmp ?? ANY, any: ANY, onChange: set("cmp"),
      options: [
        { value: ANY, label: "Nothing" },
        { value: "all", label: "Whole workspace" },
        ...(arrHidden ? [] : TIERS.map(t => ({ value: `tier:${t.key}`, label: t.label }))),
        ...TYPES.map(t => ({ value: `type:${t.key}`, label: t.label })),
      ],
    },
  ];

  const reset = () => start(() => router.push(insightsHref(scope, {
    account: null, tier: null, type: null, source: null, tag: null, assignee: null, initiative: null, area: null, line: null, cmp: null, rank: "arr", fields: {}, cohort: null,
  }), { scroll: false }));

  // The range: presets, or "Custom range" with two dates.
  const [custom, setCustom] = useState(scope.range.key === "custom");
  const [from, setFrom] = useState(scope.range.from ?? "");
  const [to, setTo] = useState(scope.range.to ?? "");
  useEffect(() => { setCustom(scope.range.key === "custom"); setFrom(scope.range.from ?? ""); setTo(scope.range.to ?? ""); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  const rangeOpts = [
    { value: "3m", label: "Last 3 months" },
    ...RANGE_OPTIONS.filter(r => r.key !== "3m").map(r => ({ value: r.key, label: rangeLabel(resolveRange({ t: r.key })) })),
    { value: "custom", label: custom && scope.range.key === "custom" ? rangeLabel(scope.range) : "Custom range…" },
  ];

  return (
    <div className={s.toolbar}>
      <div className={s.toolRow}>
        <SortFilter
          sort={{
            value: scope.rank,
            options: [
              ...(arrHidden ? [] : [{ value: "arr", label: "Rank by ARR" }]),
              { value: "accounts", label: "By accounts" },
              ...(hasLocations ? [{ value: "locations", label: "By locations" }] : []),
            ],
            onChange: v => go({ rank: v as Scope["rank"] }),
          }}
          groups={groups}
          resultCount={resultCount}
          onReset={reset}
        />
        <div className={s.toolRight}>
          <Dropdown
            size="sm"
            ariaLabel="Date range"
            value={custom ? "custom" : scope.range.key}
            options={rangeOpts}
            onChange={v => {
              if (v === "custom") { setCustom(true); return; }
              setCustom(false);
              go({ range: resolveRange({ t: v }) });
            }}
            buttonStyle={{ width: "auto" }}
          />
          {views.length > 0 && (
            <Dropdown
              size="sm"
              ariaLabel="Saved view"
              placeholder="Views"
              value={views.find(v => v.query === scopeQuery(scope))?.id ?? null}
              options={views.map(v => ({ value: v.id, label: v.shared ? `${v.name} · team` : v.name }))}
              onChange={id => { const v = views.find(x => x.id === id); if (v) start(() => router.push(v.query ? `/insights?${v.query}` : "/insights", { scroll: false })); }}
              buttonStyle={{ width: "auto" }}
            />
          )}
          <MoreMenu scope={scope} views={views} canManage={canManage} isAdmin={isAdmin} showQbr={!arrHidden} canExport={canExport} />
        </div>
      </div>
      {custom && (
        <form className={s.customRange} onSubmit={e => { e.preventDefault(); go({ range: resolveRange({ from, to }) }); }}>
          <label>From <input type="date" className="input" value={from} onChange={e => setFrom(e.target.value)} /></label>
          <label>To <input type="date" className="input" value={to} onChange={e => setTo(e.target.value)} /></label>
          <button type="submit" className="btn sm primary" disabled={!from && !to}>Apply</button>
        </form>
      )}
      <nav className={`seg ${s.sections}`} aria-label="Insights sections">
        {SECTIONS.filter(x => !(arrHidden && x.key === "revenue")).map(x => (
          <Link key={x.key} href={insightsHref(scope, { section: x.key })} scroll={false} prefetch={false}
            aria-current={scope.section === x.key ? "page" : undefined}>{x.label}</Link>
        ))}
      </nav>
    </div>
  );
}

/** The page's other actions, behind one button: reports, exports, the link and saved views. */
function MoreMenu({ scope, views, canManage, isAdmin, showQbr, canExport }: { scope: Scope; views: SavedView[]; canManage: boolean; isAdmin: boolean; showQbr: boolean; canExport: boolean }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [pending, start] = useTransition();
  const ref = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const router = useRouter();
  const q = scopeQuery({ ...scope, section: "overview", split: "none" });
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) { setOpen(false); setSaving(false); } };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [open]);
  const current = views.find(v => v.query === scopeQuery(scope));
  const qbr = `/qbr?${new URLSearchParams({ ...(scope.account ? { account: scope.account } : {}), ...(q ? Object.fromEntries(new URLSearchParams(q)) : {}) }).toString()}`;

  return (
    <div ref={ref} className={s.more} onKeyDown={e => { if (e.key === "Escape") { setOpen(false); setSaving(false); } }}>
      <button type="button" className="dd-trigger sm" style={{ width: "auto" }} aria-haspopup="menu" aria-expanded={open} aria-label="More actions" onClick={() => setOpen(o => !o)}>
        <Ic.more style={{ width: 14, height: 14 }} aria-hidden />
      </button>
      {open && (
        <div className={s.menu} role="menu">
          {saving ? (
            <form className={s.saveForm} onSubmit={e => {
              e.preventDefault();
              start(async () => {
                const r = await saveInsightView({ name, query: scopeQuery(scope), shared });
                if (r.ok) { toast.show({ message: `Saved "${name.trim()}"` }); setOpen(false); setSaving(false); setName(""); router.refresh(); }
                else toast.show({ message: "Couldn't save the view." });
              });
            }}>
              <label className={s.saveLabel}>Name this view
                <input className="input" autoFocus value={name} maxLength={80} onChange={e => setName(e.target.value)} placeholder="Enterprise bugs, last quarter" />
              </label>
              {canManage && (
                <label className={s.saveCheck}><input type="checkbox" checked={shared} onChange={e => setShared(e.target.checked)} /> Share with the team</label>
              )}
              <button type="submit" className="btn sm primary" disabled={!name.trim() || pending}>Save view</button>
            </form>
          ) : (
            <>
              {showQbr && <a role="menuitem" href={qbr} target="_blank" rel="noreferrer">{scope.account ? "QBR report for this customer" : "QBR report"}</a>}
              {canExport && <a role="menuitem" href={`/insights/export?what=items${q ? `&${q}` : ""}`}>Export this view (CSV)</a>}
              {canExport && <a role="menuitem" href="/insights/export">Export accounts (CSV)</a>}
              <button type="button" role="menuitem" onClick={async () => {
                try { await navigator.clipboard.writeText(window.location.href); toast.show({ message: "Link copied" }); } catch { toast.show({ message: "Couldn't copy the link." }); }
                setOpen(false);
              }}>Copy link to this view</button>
              {!current && <button type="button" role="menuitem" onClick={() => setSaving(true)}>Save this view…</button>}
              <a role="menuitem" href={`/insights/dashboards?from=${encodeURIComponent(scopeQuery(scope))}`}>New dashboard from this view…</a>
              <a role="menuitem" href="/insights/dashboards">Dashboards</a>
              <a role="menuitem" href="/insights/portfolio">Portfolio of product lines</a>
              {current && (current.mine || (current.shared && isAdmin)) && (
                <button type="button" role="menuitem" onClick={() => start(async () => { await deleteInsightView(current.id); setOpen(false); router.refresh(); })}>
                  Delete view "{current.name}"
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
