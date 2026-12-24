"use client";

import { useState } from "react";
import { Btn, Pill } from "@crumb/ui";
import { GROUPS, PERMISSIONS, permWord, type Permission } from "@/lib/permissions";
import type { MineView } from "@/lib/team/load";
import { AskDialog } from "./dialogs";
import { day, PermName } from "./parts";
import s from "./team.module.css";

/** Your own access, for someone who doesn't run the team. */
export function MyAccess({ mine }: { mine: MineView }) {
  const [ask, setAsk] = useState<Permission | null>(null);
  return (
    <div className={`card ${s.card}`}>
      <div className={s.head}>
        <span className={s.grow}><span className="muted">Your role</span> <b>{mine.role}</b>{mine.group && <span className="text-sm muted"> Set by the group {mine.group}</span>}</span>
        {mine.endsAt && <Pill variant="amber">Your access ends {day(mine.endsAt)}</Pill>}
      </div>
      {GROUPS.map((g, i) => (
        <section key={g}>
          <h3 className={s.group}>{g}</h3>
          {PERMISSIONS.filter((p) => p.group === i).map((p) => {
            const on = mine.allow.includes(p.key);
            const until = mine.until[p.key];
            return (
              <div key={p.key} className={s.own}>
                <PermName p={p.key} />
                {until && <Pill variant="amber">Until {day(until)}</Pill>}
                <span className={on ? s.up : "muted"}>{permWord(p.key, on)}</span>
                <span className={s.askSpot}>{!on && (mine.asked.includes(p.key) ? <Pill>Asked</Pill> : <Btn sm onClick={() => setAsk(p.key)} aria-label={`Ask for ${p.label}`}>{"level" in p ? "Ask to edit" : "Ask"}</Btn>)}</span>
              </div>
            );
          })}
        </section>
      ))}
      {ask && <AskDialog p={ask} to={mine.givers.filter((g) => g.allow.includes(ask)).map((g) => g.name)} onClose={() => setAsk(null)} />}
    </div>
  );
}
