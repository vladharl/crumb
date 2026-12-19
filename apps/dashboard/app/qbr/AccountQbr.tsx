import Link from "next/link";
import type { CSSProperties } from "react";
import { sql } from "drizzle-orm";
import { db, type Workspace } from "@crumb/db";
import { STATUS_LABELS, type Status } from "@crumb/ui";
import { formatDate } from "@/lib/timefmt";
import { insightsHref, rangeLabel, type Scope } from "@/lib/insights/scope";
import { filtersSql, inRange, GROUP_ARR } from "@/lib/insights/scope-sql";
import { loadAccountHead, loadShipped } from "@/lib/insights/data";
import { PrintButton } from "./PrintButton";

function dur(seconds: number): string {
  if (!seconds || seconds < 0) return "—";
  const h = Math.round(seconds / 3600);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/** The QBR for one customer: what they asked, what shipped for them, what's open and how fast we closed loops. */
export async function AccountQbr({ workspace, me, scope }: { workspace: Workspace; me: string; scope: Scope }) {
  const ctx = { ws: workspace.id, s: scope, me, now: new Date() };
  const [head, shipped, open, asked] = await Promise.all([
    loadAccountHead(ctx),
    loadShipped(ctx),
    db.execute(sql`
      select i.short_id, i.title, i.status, ${GROUP_ARR} as arr from items i
      where ${filtersSql(workspace.id, { ...scope, tier: null }, me)} and i.status not in ('shipped','declined','duplicate','resolved')
      order by case i.status when 'progress' then 0 when 'planned' then 1 else 2 end, i.created_at limit 40`),
    db.execute(sql`
      select count(*)::int as n from items i
      where ${filtersSql(workspace.id, scope, me)} and ${inRange(sql`i.created_at`, scope.range.since, scope.range.until)}`),
  ]);
  if (!head) return <main style={{ padding: 40 }}>Customer not found. <Link href="/insights">Back to Insights</Link></main>;
  const openRows = open as unknown as Array<{ short_id: string; title: string; status: string; arr: number | string }>;
  const n = (asked as unknown as Array<{ n: number }>)[0]?.n ?? 0;
  const generated = formatDate(new Date(), { year: true });
  const th: CSSProperties = { textAlign: "left", padding: "6px 8px", borderBottom: "2px solid var(--text)", fontSize: 12, textTransform: "uppercase", letterSpacing: "0.04em" };
  const td: CSSProperties = { padding: "6px 8px", borderBottom: "1px solid var(--hair-strong)", fontSize: 13 };

  return (
    <main style={{ maxWidth: 860, margin: "0 auto", padding: "40px 28px", color: "var(--text)", fontFamily: "var(--font-body, system-ui)" }}>
      <style>{`@media print { .no-print { display: none !important; } main { padding: 0 !important; } @page { margin: 16mm; } }`}</style>
      <div className="no-print" style={{ display: "flex", gap: 12, justifyContent: "space-between", alignItems: "center", marginBottom: 24 }}>
        <Link href={insightsHref(scope)} style={{ color: "var(--accent-deep)", textDecoration: "none", fontSize: 13 }}>← Back to Insights</Link>
        <PrintButton />
      </div>
      <header style={{ borderBottom: "3px solid var(--text)", paddingBottom: 16, marginBottom: 24 }}>
        <div style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--mute)" }}>Business review · {workspace.name}</div>
        <h1 style={{ fontSize: 30, margin: "4px 0 2px", fontWeight: 600 }}>{head.name}</h1>
        <div style={{ fontSize: 13, color: "var(--mute)" }}>{rangeLabel(scope.range)} · generated {generated}</div>
      </header>
      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 16, marginBottom: 28 }}>
        {[
          { label: "Requests", value: String(n) },
          { label: "Shipped for you", value: String(shipped.list.length) },
          { label: "Open now", value: String(head.open) },
          { label: "Median time to outcome", value: dur(head.loop) },
          { label: "People who wrote in", value: String(head.people) },
        ].map(k => (
          <div key={k.label}>
            <div style={{ fontSize: 26, fontWeight: 600 }}>{k.value}</div>
            <div style={{ fontSize: 12, color: "var(--mute)" }}>{k.label}</div>
          </div>
        ))}
      </section>
      <section style={{ marginBottom: 28 }}>
        <h2 style={{ fontSize: 18, margin: "0 0 8px" }}>Shipped for {head.name}</h2>
        {shipped.list.length === 0 ? <p style={{ fontSize: 13, color: "var(--mute)" }}>Nothing shipped in this period.</p> : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th style={th}>Request</th><th style={th}>Accounts that asked</th></tr></thead>
            <tbody>{shipped.list.map(r => <tr key={r.shortId}><td style={td}>{r.title}</td><td style={td}>{r.accounts}</td></tr>)}</tbody>
          </table>
        )}
      </section>
      <section style={{ marginBottom: 28 }}>
        <h2 style={{ fontSize: 18, margin: "0 0 8px" }}>Still open</h2>
        {openRows.length === 0 ? <p style={{ fontSize: 13, color: "var(--mute)" }}>Nothing open. Every request has an outcome.</p> : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th style={th}>Request</th><th style={th}>Status</th></tr></thead>
            <tbody>{openRows.map(r => <tr key={r.short_id}><td style={td}>{r.title}</td><td style={td}>{STATUS_LABELS[r.status as Status] ?? r.status}</td></tr>)}</tbody>
          </table>
        )}
      </section>
      <footer style={{ marginTop: 40, paddingTop: 12, borderTop: "1px solid var(--hair-strong)", fontSize: 11, color: "var(--mute)" }}>
        Generated by Crumb · {workspace.name} for {head.name} · {generated}
      </footer>
    </main>
  );
}
