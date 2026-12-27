"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Ic } from "@crumb/ui";
import { Dialog } from "@/components/Dialog";
import { useToast } from "@/components/toast";
import { saveLayout } from "./actions";
import { HomeGrid } from "./HomeGrid";
import s from "./home.module.css";

type CardOpt = { id: string; question: string };

// Two bars side by side, or one long bar: the tile's width at a glance.
const HalfIcon = () => <svg viewBox="0 0 14 10" aria-hidden><rect x="0.5" y="0.5" width="6" height="9" rx="1.5" fill="currentColor" /><rect x="7.5" y="0.5" width="6" height="9" rx="1.5" fill="none" stroke="currentColor" /></svg>;
const FullIcon = () => <svg viewBox="0 0 14 10" aria-hidden><rect x="0.5" y="0.5" width="13" height="9" rx="1.5" fill="currentColor" /></svg>;

/*
 * Edit Home: a small copy of the page. Drag tiles to move them, set each to
 * full or half width, add or take away cards. Admins lay out everyone's
 * Home; anyone else lays out their own and adds one extra card for themselves.
 */
export function EditCards({ isAdmin, all, cards, wide, pin }: {
  isAdmin: boolean;
  all: CardOpt[];
  cards: string[];   // this person's Home now, in order (the pin included)
  wide: string[];
  pin: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [tiles, setTiles] = useState<string[]>(cards);
  const [full, setFull] = useState<string[]>(wide);
  const [mine, setMine] = useState<string | null>(pin);
  const [busy, start] = useTransition();
  const router = useRouter();
  const toast = useToast();
  const q = (id: string) => all.find(c => c.id === id)?.question ?? id;
  const off = all.filter(c => !tiles.includes(c.id));

  const reset = () => { setTiles(cards); setFull(wide); setMine(pin); };
  const toggleWidth = (id: string) => setFull(f => (f.includes(id) ? f.filter(x => x !== id) : [...f, id]));
  const remove = (id: string) => {
    setTiles(t => t.filter(x => x !== id));
    if (id === mine) setMine(null);
  };
  const add = (id: string) => {
    if (isAdmin) { setTiles(t => [...t, id]); return; }
    // Anyone else has one extra card: a new pick takes the old one's place.
    setTiles(t => [...t.filter(x => x !== mine), id]);
    setMine(id);
  };
  const canRemove = (id: string) => id === mine || (isAdmin && tiles.filter(x => x !== mine).length > 1);

  const save = () => start(async () => {
    const r = await saveLayout(tiles, full.filter(id => tiles.includes(id)), mine).catch(() => ({ ok: false as const, error: "" }));
    if (r.ok) {
      setOpen(false);
      router.refresh();
    } else {
      toast.show({ message: "Couldn't save your Home. Try again.", tone: "error" });
    }
  });

  return (
    <>
      <button
        type="button"
        className={`topbar-icon-btn ${s.editBtn}`}
        aria-label="Edit Home"
        title="Edit Home"
        aria-expanded={open}
        onClick={() => { reset(); setOpen(true); }}
      >
        <Ic.pencil width={17} height={17} />
      </button>
      {open && (
        <Dialog labelledBy="edit-home-title" onClose={() => setOpen(false)} className="sheet" style={{ padding: 20, width: "min(680px, 100%)" }}>
          <h3 id="edit-home-title" className={s.dlgTitle}>Edit Home</h3>
          <p className={s.dlgNote}>
            {isAdmin ? "Everyone's Home. " : "Your Home. "}Drag a card to move it.
          </p>
          <HomeGrid
            className={s.mock}
            readOnly={false}
            handle={null}
            quick
            onSave={setTiles}
            cards={tiles.map(id => {
              const isFull = full.includes(id);
              return {
                id,
                wide: isFull,
                label: q(id),
                node: (
                  <div className={s.tile}>
                    <span className={s.tileTitle}>{q(id)}</span>
                    <span className={s.tileFoot}>
                      <button
                        type="button"
                        className={s.widthBtn}
                        aria-label={`${q(id)}: ${isFull ? "full width" : "half width"}. Change`}
                        aria-pressed={isFull}
                        onClick={() => toggleWidth(id)}
                      >
                        {isFull ? <FullIcon /> : <HalfIcon />}
                        {isFull ? "Full" : "Half"}
                      </button>
                      {id === mine && <span className={s.tileTag}>{isAdmin ? "Only you" : "Yours"}</span>}
                      {canRemove(id) && (
                        <button type="button" className={s.tileX} aria-label={`Remove ${q(id)}`} onClick={() => remove(id)}>
                          <Ic.x className="ic" style={{ width: 12, height: 12 }} />
                        </button>
                      )}
                    </span>
                  </div>
                ),
              };
            })}
          />
          {off.length > 0 && (
            <section className={s.dlgSection} style={{ marginTop: 16 }}>
              <p className={s.dlgLabel}>{isAdmin ? "Add a card" : mine ? "Swap your extra card" : "Add one card for you"}</p>
              <div className={s.addTray}>
                {off.map(c => (
                  <button key={c.id} type="button" className={s.addChip} onClick={() => add(c.id)}>
                    <Ic.plus style={{ width: 12, height: 12 }} />
                    {c.question}
                  </button>
                ))}
              </div>
            </section>
          )}
          <div className={s.dlgFoot} style={{ marginTop: 16 }}>
            <Btn sm onClick={() => setOpen(false)}>Cancel</Btn>
            <Btn sm variant="primary" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</Btn>
          </div>
        </Dialog>
      )}
    </>
  );
}
