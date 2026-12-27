"use client";

import { useEffect, useState, type MutableRefObject, type ReactNode } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Btn, Card, CardHead, Ic, Pill } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/toast";
import { errorMessage } from "@/lib/action-error";
import { gmailTime } from "@/lib/timefmt";
import { externalStatusSetup, linkExistingTicket, unlinkExternalTicket } from "./actions";
import { demoTicketApi } from "./demo-tickets";
import { ExternalTicketModal } from "./ExternalTicketModal";
import { PROVIDER_NAMES, type TicketProvider } from "@/lib/ticket-providers";

// Single sidebar tile that handles all three states for the engineering
// link, across all three providers. Derives state internally so we don't
// branch on (provider × state) in the parent.
//
// States:
//   (a) no provider connected on this workspace → empty prompt
//   (b) provider connected, no ticket linked → "Create ticket" button
//   (c) ticket linked → ID + URL + last-known status + Unlink, and the truth
//       about sync: when the tracker last changed the status, or that it can't yet
// Short of (c), a plan without tickets gets a plan note instead of (a) or (b).

export type ExternalTicketTileProps = {
  itemShortId: string;
  itemTitle: string;
  itemBody: string;
  aiAvailable: boolean;
  /** On a Cloud plan without AI: the upgrade notice the modal's locked "Suggest with AI" opens. */
  aiUpgrade?: ReactNode;
  /** Set true by a create here; the linked tile that replaces this one then
   *  focuses the new ticket's link (and clears it). Lives in the parent, since
   *  the tile remounts when the link changes. */
  focusLinkRef?: MutableRefObject<boolean>;
  /** Admins get the self-host fix (env var names); everyone else is pointed at an admin. */
  isAdmin?: boolean;
  workspace: {
    linearInstalledAt: string | null;
    jiraInstalledAt: string | null;
    githubInstalledAt: string | null;
    /** integrationsAllowed(): false on a Cloud plan without integrations,
     *  where a downgrade keeps trackers connected but creating tickets is off. */
    integrationsAllowed: boolean;
    /** Azure DevOps and ServiceNow, when connected (lib/tracker-sync). */
    trackers?: Array<"azure_devops" | "servicenow">;
  };
  item: {
    externalProvider: TicketProvider | null;
    externalTicketId: string | null;
    externalTicketUrl: string | null;
    externalStatus: string | null;
    externalSyncedAt: string | null;
    tickets: TicketView[];
  };
};

/** One linked ticket, as the thread page loads it from item_tickets. */
export type TicketView = {
  id: string;
  provider: TicketProvider;
  key: string;
  url: string | null;
  status: string | null;
  done: boolean;
  project: string | null;
  release: string | null;
  syncedAt: string | null;
};

const PROVIDER_LABEL = PROVIDER_NAMES;
// A ServiceNow customer case that became this request (lib/integrations/servicenow-csm.ts),
// not a ticket the team filed. "csm" matches CSM_PROJECT (server-only module).
const isCase = (t: Pick<TicketView, "provider" | "project">) => t.provider === "servicenow" && t.project === "csm";

// What to do when `provider` can't push status updates here. On Cloud, Jira
// registers a webhook per install, which reconnecting retries; the rest need
// the deployment's own webhook secret, which only an admin can act on (and
// only admins see the setup steps in Settings, Connections).
function syncFix(provider: TicketProvider, cloud: boolean, isAdmin: boolean): ReactNode {
  const settings = <Link href="/settings/integrations" style={{ color: "var(--ink)" }}>Settings, Connections</Link>;
  if (provider === "jira" && cloud) return <>An admin can reconnect Jira in {settings} to set them up.</>;
  if (cloud) return <>This deployment hasn&apos;t configured its {PROVIDER_LABEL[provider]} webhook.</>;
  if (!isAdmin) return <>An admin can set this up in Settings, Connections.</>;
  if (provider === "github") {
    return <>Set <span className="mono">GITHUB_WEBHOOK_SECRET</span> to your GitHub App&apos;s webhook secret, then restart Crumb.</>;
  }
  const secret = provider === "jira" ? "JIRA_WEBHOOK_SECRET" : "LINEAR_WEBHOOK_SECRET";
  return <>They need a webhook in {PROVIDER_LABEL[provider]} signed with <span className="mono">{secret}</span>; {settings} shows how.</>;
}

export function ExternalTicketTile({
  itemShortId, itemTitle, itemBody, aiAvailable, aiUpgrade, focusLinkRef, isAdmin = false, workspace, item: savedItem, demo = false,
}: ExternalTicketTileProps & { demo?: boolean }) {
  // The public demo links created tickets in this page only (demo-tickets).
  const [demoTickets, setDemoTickets] = useState<TicketView[]>([]);
  const tickets = demo ? [...savedItem.tickets, ...demoTickets] : savedItem.tickets;
  // The modal stays one "create" form whether this is the first ticket or a
  // later one; linking an existing ticket is an inline field instead.
  const [linking, setLinking] = useState(false);
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  // null until first opened. Closed after that, the modal stays mounted (and
  // hidden) so the vendor's edits and a paid-for AI draft survive Esc.
  const [modalOpen, setModalOpen] = useState<boolean | null>(null);
  const [pending, startTransition] = useTransition();

  const linearReady = !!workspace.linearInstalledAt;
  const jiraReady = !!workspace.jiraInstalledAt;
  const githubReady = !!workspace.githubInstalledAt;
  const trackers = workspace.trackers ?? [];
  const anyConnected = linearReady || jiraReady || githubReady || trackers.length > 0;
  const linked = tickets.length > 0;

  // Whether the linked tickets' tracker can push status updates here (the
  // first ticket's; mixing trackers on one item is rare).
  const linkedProvider = linked ? tickets[0]!.provider : null;
  const [sync, setSync] = useState<{ setUp: boolean; cloud: boolean } | null>(null);
  useEffect(() => {
    setSync(null);
    if (!linkedProvider || demo) return;
    let live = true;
    externalStatusSetup(linkedProvider).then(s => { if (live) setSync(s); }, () => {});
    return () => { live = false; };
  }, [linkedProvider, demo]);

  // Multiple providers can be connected at once. The modal lets the vendor
  // pick among the connected ones; this fixed priority (Linear > Jira > GitHub)
  // is just the pre-selected default.
  const connectedProviders = ([
    linearReady ? "linear" : null,
    jiraReady ? "jira" : null,
    githubReady ? "github" : null,
    ...trackers,
  ] as const).filter((p): p is TicketProvider => p !== null);
  // A ticket outlives its tracker's connection: after a disconnect the link
  // stays, and no status comes in any more.
  const cutOff = linkedProvider !== null && !demo && !connectedProviders.includes(linkedProvider);
  const defaultProvider: TicketProvider = connectedProviders[0] ?? "linear";

  const modal = modalOpen !== null && (
    <ExternalTicketModal
      open={modalOpen}
      itemShortId={itemShortId}
      connectedProviders={connectedProviders}
      defaultProvider={defaultProvider}
      initialTitle={itemTitle}
      initialBody={itemBody}
      aiAvailable={aiAvailable}
      aiUpgrade={aiUpgrade}
      onCreated={(t) => {
        if (focusLinkRef) focusLinkRef.current = true;
        if (demo) setDemoTickets(ts => [...ts, demoView(t.provider, t.externalTicketId)]);
        setModalOpen(null);
      }}
      api={demo ? demoTicketApi({ shortId: itemShortId, title: itemTitle, body: itemBody }) : undefined}
      onClose={() => setModalOpen(false)}
    />
  );

  const linkField = linking && (
    <LinkExistingField
      demo={demo}
      onCancel={() => setLinking(false)}
      onLink={async (ref) => {
        if (demo) {
          const key = ref.trim().split("/").filter(Boolean).pop()?.toUpperCase() || "ENG-1";
          setDemoTickets(ts => [...ts, demoView(defaultProvider, key)]);
          setLinking(false);
          return null;
        }
        const r = await linkExistingTicket(itemShortId, ref);
        if (!r.ok) return errorMessage(r.error);
        setLinking(false);
        router.refresh();
        return null;
      }}
    />
  );

  // ── State (c): tickets linked ─────────────────────────────
  if (linked) {
    async function onUnlink(t: TicketView) {
      const providerLabel = PROVIDER_LABEL[t.provider];
      if (!(await confirm({
        title: `Unlink ${t.key}?`,
        body: `The ticket in ${providerLabel} stays; only the link from this Crumb request is removed.`,
        confirmLabel: "Unlink",
        destructive: true,
      }))) return;
      if (demo && !savedItem.tickets.some(s => s.id === t.id)) {
        setDemoTickets(ts => ts.filter(x => x.id !== t.id));
        return;
      }
      if (demo) return;
      startTransition(async () => {
        const r = await unlinkExternalTicket(itemShortId, t.id);
        if (r.ok) router.refresh();
        else toast.show({ message: errorMessage(r.error), tone: "error" });
      });
    }

    // Just created from here: the Create button that had focus is gone, so
    // the new ticket's link takes it (once).
    const focusIfCreated = (el: HTMLElement | null) => {
      if (!el || !focusLinkRef?.current) return;
      focusLinkRef.current = false;
      el.focus();
    };

    const doneCount = tickets.filter(t => t.done).length;
    const head = tickets.length > 1
      ? <Pill solid={doneCount === tickets.length}>{doneCount} of {tickets.length} done</Pill>
      : tickets[0]!.status ? <Pill solid>{tickets[0]!.status}</Pill> : null;
    const providerLabel = PROVIDER_LABEL[linkedProvider!];
    const lastSync = tickets.map(t => t.syncedAt).filter((x): x is string => !!x).sort().pop() ?? null;

    return (
      <Card>
        <CardHead title="Engineering" after={head} />
        <div className="card-body col gap-2">
          <ul className="ticket-list col gap-2" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {tickets.map((t, i) => (
              <li key={t.id} className="col" style={{ gap: 2 }}>
                <div className="row gap-2 center" style={{ minWidth: 0 }}>
                  {t.url ? (
                    <a
                      ref={i === tickets.length - 1 ? focusIfCreated : undefined}
                      href={t.url}
                      target="_blank"
                      rel="noreferrer"
                      className="mono text-sm"
                      style={{ color: "var(--ink)" }}
                    >
                      {t.key}
                    </a>
                  ) : (
                    <span ref={i === tickets.length - 1 ? focusIfCreated : undefined} tabIndex={-1} className="mono text-sm">{t.key}</span>
                  )}
                  <Pill>{PROVIDER_LABEL[t.provider]}</Pill>
                  {tickets.length > 1 && t.status ? <Pill solid={t.done}>{t.status}</Pill> : null}
                  <span style={{ flex: 1 }} />
                  <Btn
                    sm
                    iconOnly
                    variant="ghost"
                    aria-label={`Unlink ${t.key}`}
                    title={`Unlink ${t.key}`}
                    icon={<Ic.x style={{ width: 11, height: 11 }} />}
                    disabled={pending}
                    onClick={() => onUnlink(t)}
                  />
                </div>
                {(t.project || t.release) && (
                  <span className="text-xs muted">
                    {[isCase(t) ? "Customer case" : t.project, t.release && `Release: ${t.release}`].filter(Boolean).join(" · ")}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {cutOff ? (
            <span className="text-xs muted" style={{ lineHeight: 1.55 }}>
              {providerLabel} isn&apos;t connected, so this status can be out of date. {isAdmin
                ? <Link href="/settings/integrations" style={{ color: "var(--ink)" }}>Connect {providerLabel}</Link>
                : "An admin can connect it in Settings, Connections."}
            </span>
          ) : sync && !sync.setUp ? (
            <span className="text-xs muted" style={{ lineHeight: 1.55 }}>
              Status updates aren&apos;t set up for {providerLabel} yet. {syncFix(linkedProvider!, sync.cloud, isAdmin)}
            </span>
          ) : lastSync ? (
            // Local time: the server's render and the browser's can differ.
            <span className="text-xs muted" suppressHydrationWarning>
              Status last changed in {providerLabel}: {gmailTime(lastSync)}
            </span>
          ) : sync && tickets.every(isCase) ? (
            <span className="text-xs muted">Crumb adds a work note to the case when this request&apos;s status changes.</span>
          ) : sync ? (
            <span className="text-xs muted">
              {linkedProvider === "azure_devops" || linkedProvider === "servicenow"
                ? `Crumb checks ${providerLabel} every 15 minutes. Its status changes show up here.`
                : `No updates from ${providerLabel} yet. Its status changes show up here.`}
            </span>
          ) : null}
          {linkField}
          {workspace.integrationsAllowed && anyConnected && !linking && (
            <div className="row gap-2">
              <Btn sm icon={<Ic.plus style={{ width: 11, height: 11 }} />} disabled={pending} onClick={() => setModalOpen(true)}>
                New ticket
              </Btn>
              <Btn sm icon={<Ic.link style={{ width: 11, height: 11 }} />} disabled={pending} onClick={() => setLinking(true)}>
                Link existing
              </Btn>
            </div>
          )}
        </div>
        {modal}
      </Card>
    );
  }

  // ── The plan leaves tickets out ────────────────────────────
  // A downgrade keeps trackers connected, and a Free workspace can't connect
  // one: say so, rather than point at Settings or open a modal that can only
  // refuse.
  if (!workspace.integrationsAllowed) {
    const what = connectedProviders.length === 1 ? `${PROVIDER_LABEL[defaultProvider]} tickets` : "tickets";
    return (
      <Card>
        <CardHead title="Engineering" />
        <div className="card-body">
          <p className="text-sm muted" style={{ margin: 0, lineHeight: 1.55 }}>
            Your plan doesn&apos;t include creating {what}.{" "}
            {isAdmin
              ? <Link href="/settings/billing" style={{ color: "var(--ink)" }}>See plans in Billing</Link>
              : "Ask an admin to upgrade."}
          </p>
        </div>
      </Card>
    );
  }

  // ── State (a): no provider connected ───────────────────────
  if (!anyConnected) {
    return (
      <Card>
        <CardHead title="Engineering" />
        <div className="card-body col gap-2">
          <p className="text-sm muted" style={{ margin: 0, lineHeight: 1.55 }}>
            Connect Linear, Jira, GitHub, Azure DevOps or ServiceNow.
          </p>
          <Link href="/settings/integrations" className="link-back" style={{ alignSelf: "flex-start" }}>
            Settings → Connections →
          </Link>
        </div>
      </Card>
    );
  }

  // ── State (b): provider connected, no ticket linked ────────
  // Pre-select the highest-priority connected provider; if more than one is
  // connected the modal shows a tracker picker, and its target dropdown lets
  // the vendor pick within the chosen provider.
  const createReady = connectedProviders.length > 0;
  const multiProvider = connectedProviders.length > 1;
  const providerLabel = PROVIDER_LABEL[defaultProvider];

  return (
    <Card>
      <CardHead title="Engineering" />
      <div className="card-body col gap-2">
        <p className="text-sm muted" style={{ margin: 0, lineHeight: 1.55 }}>
          {createReady
            ? multiProvider
              ? "Push this request out as a ticket in the tracker you pick."
              : `Push this request out as a ${providerLabel} ticket.`
            : "Connect a provider in Settings to create a ticket from here."}
        </p>
        {linkField}
        {!linking && (
          <div className="row gap-2">
            <Btn
              sm
              variant="primary"
              icon={<Ic.send style={{ width: 11, height: 11 }} />}
              disabled={!createReady || pending}
              onClick={() => setModalOpen(true)}
            >
              {multiProvider ? "Create ticket" : `Create ${providerLabel} ticket`}
            </Btn>
            <Btn sm icon={<Ic.link style={{ width: 11, height: 11 }} />} disabled={!createReady || pending} onClick={() => setLinking(true)}>
              Link existing
            </Btn>
          </div>
        )}
      </div>
      {modal}
    </Card>
  );
}

function demoView(provider: TicketView["provider"], key: string): TicketView {
  return { id: `demo-${key}-${Math.random().toString(36).slice(2, 7)}`, provider, key, url: null, status: "To do", done: false, project: null, release: null, syncedAt: null };
}

// Paste a ticket URL (or a key) and link it. Returns an error message to show,
// or null when it linked.
function LinkExistingField({ onLink, onCancel, demo }: {
  onLink: (ref: string) => Promise<string | null>;
  onCancel: () => void;
  demo: boolean;
}) {
  const [ref, setRef] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startBusy] = useTransition();
  return (
    <form
      className="col gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ref.trim()) return;
        startBusy(async () => { setError(await onLink(ref)); });
      }}
    >
      <label className="eyebrow" htmlFor="ticket-link-ref">Ticket URL or key</label>
      <input
        autoFocus
        id="ticket-link-ref"
        className="input"
        value={ref}
        placeholder={demo ? "ENG-42" : "https://linear.app/…/issue/ENG-42"}
        onChange={e => { setRef(e.target.value); setError(null); }}
        onKeyDown={e => { if (e.key === "Escape") onCancel(); }}
        aria-invalid={!!error}
        aria-describedby={error ? "ticket-link-error" : undefined}
      />
      {error && <span id="ticket-link-error" className="text-xs" style={{ color: "var(--danger, #b42318)" }}>{error}</span>}
      <div className="row gap-2">
        <Btn sm variant="primary" type="submit" disabled={busy || !ref.trim()}>{busy ? "Linking…" : "Link"}</Btn>
        <Btn sm type="button" onClick={onCancel} disabled={busy}>Cancel</Btn>
      </div>
    </form>
  );
}
