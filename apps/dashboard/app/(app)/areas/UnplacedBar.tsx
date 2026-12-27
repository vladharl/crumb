"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { placeRequestsWithAi } from "./actions";
import s from "./areas.module.css";

const ERRORS: Record<string, string> = {
  ai_cap_reached: "This month's AI limit is used up.",
  not_entitled: "Crumb AI isn't on this plan.",
  ai_failed: "Crumb AI didn't answer. Try again in a minute.",
  no_areas: "Add sub-areas under your areas first.",
};

/** What a run of "Place with AI" did, said in the bar so it can't be missed. */
function placeNote(r: Awaited<ReturnType<typeof placeRequestsWithAi>>): { text: string; error: boolean } {
  if (!r.ok) return { text: ERRORS[r.error] ?? "Couldn't place requests right now.", error: true };
  if (!r.tried) return { text: "Nothing left to place.", error: false };
  const left = r.tried - r.placed;
  if (!r.placed) return { text: `Crumb AI found no area that fits ${r.tried === 1 ? "it" : `these ${r.tried}`}. Pick one by hand.`, error: false };
  return { text: `Placed ${r.placed}. No area fits the other ${left}.`, error: false };
}

/**
 * "N open requests aren't on the map", with the two ways to place them:
 * Crumb AI, or by hand from a dropdown of the requests (each opens its
 * thread, where the Product area card sets it). The AI's result stays in the
 * bar, so a run that places nothing still says so.
 */
export function UnplacedBar({ count, requests, ai }: {
  count: number;
  requests: Array<{ shortId: string; title: string }>;
  /** Show "Place with AI" (Cloud AI on and the user can edit the map). */
  ai: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const place = () => start(async () => {
    setNote(null);
    const r = await placeRequestsWithAi();
    // Placing every request removes this bar, so the toast says it then.
    if (r.ok && r.placed && r.placed === r.tried) {
      toast.show({ message: `Placed ${r.placed} request${r.placed === 1 ? "" : "s"}.` });
    } else {
      setNote(placeNote(r));
    }
    if (r.ok && r.placed) router.refresh();
  });
  return (
    <div className={s.unplaced}>
      <span className="text-sm">{count} open request{count === 1 ? " isn't" : "s aren't"} on the map.</span>
      {ai && (
        <button type="button" className="btn sm" disabled={busy} aria-busy={busy} onClick={place}>
          {busy ? "Placing…" : "Place with AI"}
        </button>
      )}
      <Dropdown
        size="sm"
        value={null}
        placeholder="Place by hand"
        ariaLabel="Place by hand"
        searchable={requests.length > 8}
        options={requests.map((r) => ({ value: r.shortId, label: `${r.shortId} · ${r.title}` }))}
        onChange={(id) => router.push(`/thread/${id}`)}
        menuStyle={{ minWidth: 280, maxWidth: "min(420px, 90vw)" }}
      />
      {note && <span className={`text-sm ${s.placeNote}`} data-error={note.error || undefined} role="status">{note.text}</span>}
    </div>
  );
}
