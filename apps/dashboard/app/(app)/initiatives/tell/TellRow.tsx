"use client";

import Link from "next/link";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { sourceLabel } from "@/lib/insights/scope";
import type { TellPerson } from "@/lib/items/mutations";
import { tell } from "../../thread/[shortId]/tell-actions";

/** One shipped request: who asked, and the button that emails them. People who
 *  asked in another tool are answered from the request's own Tell card. */
export function TellRow({ shortId, title, people, canTell }: { shortId: string; title: string; people: TellPerson[]; canTell: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const email = people.filter((p) => p.how === "email");
  const send = () => start(async () => {
    const r = await tell({ shortId, email: email.map((p) => p.submitterId), byHand: [] });
    if (!r.ok) { toast.show({ message: "Couldn't tell them. Try again.", tone: "error" }); return; }
    toast.show(r.failed
      ? { message: `Emailed ${r.emailed}, ${r.failed} not delivered.`, tone: "error" }
      : { message: `Emailed ${r.emailed}.` });
    router.refresh();
  });
  return (
    <div className="tell-row row-open">
      <span className="col" style={{ minWidth: 0 }}>
        <Link href={`/thread/${shortId}`} className="row-go text-sm fw-med">{title}</Link>
        <span className="text-xs muted">{who(people)}</span>
      </span>
      {canTell && (email.length > 0
        ? <Btn sm variant="primary" disabled={busy} onClick={send}>{busy ? "Sending…" : `Email ${email.length} ${email.length === 1 ? "person" : "people"}`}</Btn>
        : <Link className="btn sm" href={`/thread/${shortId}#tell`}>Open request</Link>)}
    </div>
  );
}

// "Erin at Northwind, asked in Zendesk" or "Northwind, Bluefin and 3 more".
function who(people: TellPerson[]): string {
  const [p] = people;
  if (people.length === 1 && p) {
    return `${p.name} at ${p.accountName}${p.how === "by_hand" && p.reason === "source" && p.source ? `, asked in ${sourceLabel(p.source)}` : ""}`;
  }
  const names = [...new Set(people.map((x) => x.accountName))];
  const more = names.length - 2;
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${more} more`;
}
