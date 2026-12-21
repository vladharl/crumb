"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Btn, Ic } from "@crumb/ui";
import { Dialog } from "@/components/Dialog";
import { useToast } from "@/components/toast";
import { savePin, saveTeamCards } from "./actions";
import s from "./home.module.css";

type CardOpt = { id: string; question: string };

// "Edit cards": an admin picks the team's cards and their order; anyone picks
// one extra card for their own Home.
export function EditCards({ isAdmin, all, team, pin }: { isAdmin: boolean; all: CardOpt[]; team: string[]; pin: string | null }) {
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState<string[]>(team);
  const [mine, setMine] = useState<string>(pin ?? "");
  const [busy, start] = useTransition();
  const router = useRouter();
  const toast = useToast();
  const q = (id: string) => all.find(c => c.id === id)?.question ?? id;
  const off = all.filter(c => !order.includes(c.id));

  const move = (i: number, by: number) => setOrder(o => {
    const j = i + by;
    if (j < 0 || j >= o.length) return o;
    const n = [...o];
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });

  const save = () => start(async () => {
    const results = await Promise.all([
      isAdmin ? saveTeamCards(order) : Promise.resolve({ ok: true as const }),
      savePin(mine && !order.includes(mine) ? mine : null),
    ]);
    if (results.every(r => r.ok)) {
      setOpen(false);
      router.refresh();
    } else {
      toast.show({ message: "Couldn't save your cards. Try again.", tone: "error" });
    }
  });

  return (
    <>
      <button
        type="button"
        className={`topbar-icon-btn ${s.editBtn}`}
        aria-label="Edit cards"
        title="Edit cards"
        aria-expanded={open}
        onClick={() => { setOrder(team); setMine(pin ?? ""); setOpen(true); }}
      >
        <Ic.pencil width={17} height={17} />
      </button>
      {open && (
        <Dialog labelledBy="edit-cards-title" onClose={() => setOpen(false)} className="sheet" style={{ padding: 20, width: "min(520px, 100%)" }}>
          <h3 id="edit-cards-title" className={s.dlgTitle}>Edit Home</h3>
          {isAdmin ? (
            <section className={s.dlgSection}>
              <p className={s.dlgLabel}>Cards for everyone</p>
              <ol className={s.order}>
                {order.map((id, i) => (
                  <li key={id}>
                    <span className="truncate">{q(id)}</span>
                    <span className={s.orderBtns}>
                      <button type="button" className="topbar-icon-btn" aria-label={`Move ${q(id)} up`} disabled={i === 0} onClick={() => move(i, -1)}><Ic.chevR className="ic" style={{ transform: "rotate(-90deg)" }} /></button>
                      <button type="button" className="topbar-icon-btn" aria-label={`Move ${q(id)} down`} disabled={i === order.length - 1} onClick={() => move(i, 1)}><Ic.chevR className="ic" style={{ transform: "rotate(90deg)" }} /></button>
                      <button type="button" className="topbar-icon-btn" aria-label={`Remove ${q(id)}`} disabled={order.length === 1} onClick={() => setOrder(o => o.filter(x => x !== id))}><Ic.x className="ic" /></button>
                    </span>
                  </li>
                ))}
              </ol>
              {off.length > 0 && (
                <label className={s.addRow}>
                  <select className="input" aria-label="Add a card" value="" onChange={e => { const v = e.target.value; if (v) setOrder(o => [...o, v]); }}>
                    <option value="">Add a card…</option>
                    {off.map(c => <option key={c.id} value={c.id}>{c.question}</option>)}
                  </select>
                </label>
              )}
            </section>
          ) : (
            <p className={s.dlgNote}>An admin picks the cards everyone sees.</p>
          )}
          <section className={s.dlgSection}>
            <label className={s.dlgLabel} htmlFor="home-pin">Your extra card</label>
            <select id="home-pin" className="input" value={mine} onChange={e => setMine(e.target.value)}>
              <option value="">None</option>
              {all.filter(c => !order.includes(c.id)).map(c => <option key={c.id} value={c.id}>{c.question}</option>)}
            </select>
          </section>
          <p className={s.dlgNote}>To move a card on your own Home, press and hold it, then drag.</p>
          <div className={s.dlgFoot}>
            <Btn sm onClick={() => setOpen(false)}>Cancel</Btn>
            <Btn sm variant="primary" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</Btn>
          </div>
        </Dialog>
      )}
    </>
  );
}
