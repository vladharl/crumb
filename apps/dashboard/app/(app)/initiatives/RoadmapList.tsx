"use client";

import Link from "next/link";
import { Card } from "@crumb/ui";
import { formatArr } from "@/lib/priority";
import { LANES, laneOf, type GroupBy } from "@/lib/views/roadmap";
import { InitiativeStatusPill } from "./InitiativeChip";
import { Target, type BoardItem } from "./InitiativesBoard";
import css from "./roadmap-list.module.css";

const people = (n: number) => `${n} ${n === 1 ? "customer" : "customers"}`;

/** The roadmap as rows, one table with a heading per group. */
export function RoadmapList({ lanes, group, arrHidden }: { lanes: ReadonlyArray<{ key: string; label: string; items: BoardItem[] }>; group: GroupBy; arrHidden: boolean }) {
  return (
    <Card style={{ padding: 0 }}>
      <div role="table" aria-label="Roadmap items" className={arrHidden ? css.noArr : undefined}>
        <div role="row" className={`list-row head ${css.row}`}>
          <span role="columnheader">Roadmap item</span>
          <span role="columnheader" className={css.stage}>{group === "stage" ? "Status" : "Stage"}</span>
          <span role="columnheader" className={css.owner}>Owner</span>
          <span role="columnheader" className={css.date}>Target</span>
          {!arrHidden && <span role="columnheader" className={css.num}>ARR asking</span>}
          <span role="columnheader" className={css.count}>Customers</span>
        </div>
        {lanes.filter(l => l.items.length > 0).map(l => (
          <div role="rowgroup" key={l.key}>
            {group !== "none" && <div role="row" className="inbox-part"><span role="cell">{l.label} · {l.items.length}</span></div>}
            {l.items.map(it => (
              <div role="row" key={it.id} className={`list-row ${css.row}`}>
                <span role="cell" className={css.name}>
                  <span aria-hidden className={css.dot} style={{ background: it.color ?? "var(--text)" }} />
                  <Link href={`/initiatives/${it.id}`} className={css.link}>{it.name}</Link>
                </span>
                <span role="cell" className={css.stage}>
                  {group === "stage" ? <InitiativeStatusPill status={it.status} /> : LANES.find(x => x.value === laneOf(it))!.label}
                </span>
                <span role="cell" className={`${css.owner} ${it.ownerName ? "" : "muted"}`}>{it.ownerName ?? "Nobody"}</span>
                <span role="cell" className={css.date}><Target it={it} /></span>
                {!arrHidden && (
                  <span role="cell" className={`${css.num} ${it.arrAtStakeCents > 0 ? "mono" : "muted"}`}>
                    {it.arrAtStakeCents > 0 ? formatArr(it.arrAtStakeCents) : it.accountCount > 0 ? "Not set" : ""}
                  </span>
                )}
                <span role="cell" className={css.count} aria-label={people(it.accountCount)}><span>{it.accountCount}</span><span className={css.unit}> {it.accountCount === 1 ? "customer" : "customers"}</span></span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Card>
  );
}
