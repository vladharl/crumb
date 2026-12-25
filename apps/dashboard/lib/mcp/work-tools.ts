import "server-only";
import { decideFix, fixWithAi, moveLane } from "@/app/(app)/thread/[shortId]/fix-actions";
import { linkOpportunity, unlinkOpportunity } from "@/app/(app)/thread/[shortId]/pipeline-actions";
import {
  createExternalTicket, linkExistingTicket, listProviderTargets, suggestExternalTicket, unlinkExternalTicket, updateProviderDefault,
} from "@/app/(app)/thread/[shortId]/actions";
import { loadThread } from "@/app/(app)/thread/[shortId]/load";
import type { Session } from "@/lib/auth";
import { fixAvailable } from "@/lib/fix/run";
import { whyText } from "@/lib/fix/words";
import { CHECK_TEXT, stopText } from "@/lib/flow/words";
import type { CheckKey, Lane } from "@/lib/flow/decide";
import { listTickets } from "@/lib/item-tickets";
import { can, may } from "@/lib/permissions";
import { loadThreadPipeline, type DealView } from "@/lib/pipeline-db";
import { PROVIDER_NAMES, TARGET_NAMES, ticketError, type TicketProvider } from "@/lib/ticket-providers";
import { trackersConnected } from "@/lib/tracker-sync";
import { FIX_ACTIONS } from "@/lib/usage";
import { appTool, bad, CODE, codeOf, findItems, needCode, ok, text, usd } from "./app-session";

// What a request turns into: a ticket in the team's tracker, a deal it could
// win, or a code fix. Each is the matching card on the request's page.

const TOOLS = Object.keys(PROVIDER_NAMES) as TicketProvider[];
const SHORT_ID = { type: "string", description: "The request, like FB-12." };
const TOOL = { type: "string", enum: TOOLS };
const TARGET = { type: "string", description: "The Linear team, Jira or Azure DevOps project, GitHub repository or ServiceNow table, as list_ticket_targets names it. Leave it out for the default." };

const editor = ({ user }: Session) => { if (!may(user, "requests.edit")) bad("Your role can't change requests."); };
const oneItem = async (s: Session, id: unknown) => (await findItems(s.workspace.id, [String(id)]))[0]!;
/** An answer about a ticket, with its error in the words the page uses. */
const ticket = <T extends { ok: boolean }>(r: T, tool: TicketProvider) =>
  (r.ok ? r as Extract<T, { ok: true }> : bad(ticketError((r as unknown as { error: string }).error, tool)));

function connected({ workspace: w }: Session): TicketProvider[] {
  const on: Partial<Record<TicketProvider, unknown>> = { linear: w.linearAccessToken, jira: w.jiraAccessToken, github: w.githubAppInstallId };
  const trackers: string[] = trackersConnected(w.trackers);
  return TOOLS.filter(t => on[t] || trackers.includes(t));
}

/** The id of a target the assistant named, checked against what the tool really has. */
export async function findTarget(tool: TicketProvider, named: unknown): Promise<string | null> {
  const q = text(named)?.toLowerCase();
  if (!q) return null;
  const { targets } = ticket(await listProviderTargets(tool), tool);
  const hits = targets.filter(t => t.id.toLowerCase() === q || t.label.toLowerCase() === q);
  // Labels read "Mobile (MOB)": the name or the key alone is enough when only one has it.
  const loose = hits.length ? hits : targets.filter(t => {
    const m = t.label.toLowerCase().match(/^(.*) \(([^)]+)\)$/);
    return m && (m[1] === q || m[2] === q);
  });
  if (loose.length > 1) bad(`Several match "${String(named)}": ${loose.map(t => t.label).join(", ")}.`);
  return loose[0]?.id ?? bad(`${PROVIDER_NAMES[tool]} has no ${TARGET_NAMES[tool].toLowerCase()} "${String(named)}" that Crumb can use. It has: ${targets.slice(0, 30).map(t => t.label).join(", ") || "none"}.`);
}

export const LANE_WORD: Record<Lane, string> = { fix: "auto_fix", product: "product_team", person: "teammate" };
export const LANE_OF = Object.fromEntries(Object.entries(LANE_WORD).map(([k, v]) => [v, k])) as Record<string, Lane>;

// Tied to the change itself: the yes is for what the person read.
const fixCode = (f: { summary: string | null; diff: string | null; testDiff: string | null }) => codeOf("approve_fix", f.summary, f.diff, f.testDiff);

export const WORK_READ_TOOLS = [
  appTool({
    name: "list_ticket_targets",
    description: "Which ticket tools are connected (Linear, Jira, GitHub, Azure DevOps, ServiceNow), and with tool, the teams, projects, repositories or tables a ticket can go to there and the default one.",
    input: { properties: { tool: TOOL } },
    async run({ session, args, link }) {
      const on = connected(session);
      if (!args.tool) return { connected: on, ...(on.length ? {} : { connect: link("/settings/integrations") }) };
      const tool = args.tool as TicketProvider;
      const r = ticket(await listProviderTargets(tool), tool);
      return { tool, called: TARGET_NAMES[tool], targets: r.targets.map(t => ({ name: t.label, id: t.id })), default: r.targets.find(t => t.id === r.defaultTarget)?.label ?? r.defaultTarget };
    },
  }),
  appTool({
    name: "list_deals",
    description: "The CRM deals linked to a request, the other deals of the customers who ask for it, and their renewals. Use link_deal to link one. Amounts are US dollars, and null when your role hides ARR.",
    input: { properties: { short_id: SHORT_ID }, required: ["short_id"] },
    async run({ session, args }) {
      const it = await oneItem(session, args.short_id);
      const p = await loadThreadPipeline(session.workspace.id, it.id);
      if (!p) return { short_id: it.shortId, linked: [], others: [], renewals: [], note: "This workspace has no deals or renewal dates. They come from HubSpot or Salesforce." };
      const show = can(session.user.perms!, "arr.view");
      const deal = (d: DealView) => ({ deal_id: d.id, name: d.name, customer: d.accountName, stage: d.stage, state: d.kind, amount_usd: usd(d.amountCents, show), closes: d.closeDate, renewal: d.isRenewal, url: d.url });
      return {
        short_id: it.shortId, open_usd: usd(p.pipelineOpenArrCents, show), won_usd: usd(p.pipelineWonArrCents, show), lost_usd: usd(p.pipelineLostArrCents, show),
        linked: p.linked.map(deal), others: p.candidates.slice(0, 100).map(deal),
        renewals: p.renewals.map(r => ({ customer: r.accountName, on: new Date(r.renewalMs).toISOString().slice(0, 10), arr_usd: usd(r.arrCents, show) })),
      };
    },
  }),
  appTool({
    name: "get_fix",
    description:
      "Where a request's code fix is: its state, the change and its test as diffs, the GitHub links, and why it needs a person. Also who handles the request (auto-fix, the product team or a teammate) and which rule and checks decided that. A held fix waits for a person's yes: show them the change and the test, then approve_fix with the code, or turn_down_fix.",
    input: { properties: { short_id: SHORT_ID }, required: ["short_id"] },
    async run({ session, args, link }) {
      editor(session);
      const it = await oneItem(session, args.short_id);
      const d = (await loadThread(session.workspace, it.shortId, true)) ?? bad("not_found");
      const f = d.fix?.latest, r = d.route, page = link(`/thread/${it.shortId}`);
      return {
        short_id: it.shortId, link: page, available: !!d.fix,
        fix: f ? {
          state: d.fix!.merged ? "merged" : d.fix!.turnedDown ? "turned_down" : f.status === "people" ? "needs_a_person" : f.status,
          why: f.status === "people" ? whyText(f.why) : null, detail: f.detail, summary: f.summary, changed_lines: f.changedLines, change: f.diff, test: f.testDiff,
          issue: f.issueUrl, pull_request: f.prUrl,
          ...(f.status === "held" ? { code: fixCode(f), open_to_approve: page, note: "The repository is public, so a person reads the change before it goes to GitHub. approve_fix with this code says yes, turn_down_fix says no." } : {}),
        } : null,
        handled_by: r && {
          who: LANE_WORD[r.lane], rule: r.decision?.rule ?? null, stopped_because: r.decision ? stopText(r.decision.stopped, r.dial) : null,
          checks: r.decision?.checks.map(c => ({ check: CHECK_TEXT[c.key as CheckKey] ?? c.key, passed: c.ok })) ?? [], moved_by: r.decision?.movedBy ?? null,
        },
      };
    },
  }),
];

export const WORK_WRITE_TOOLS = [
  appTool({
    name: "approve_fix",
    writes: true,
    description: "Say yes to a fix that waits in Crumb: it goes to the public GitHub repository, where it is tested and becomes a pull request. Call get_fix first, show the person the whole change and its test, and pass its code after their yes. Needs a role that may approve fixes, and someone else's request for the fix unless you are the only one who may.",
    input: { properties: { short_id: SHORT_ID, code: CODE }, required: ["short_id", "code"] },
    async run({ session, args }) {
      editor(session);
      const it = await oneItem(session, args.short_id), f = (await loadThread(session.workspace, it.shortId, true))?.fix?.latest;
      if (f?.status !== "held") return bad(`No fix waits for an answer on ${it.shortId}.`);
      needCode(args.code, fixCode(f), "get_fix");
      const r = await decideFix(it.shortId, true);
      if (!r.ok) bad(r.error === "forbidden" ? "Your role can't approve fixes." : r.error);
      return { ok: true, short_id: it.shortId, approved: true };
    },
  }),
  appTool({
    name: "create_ticket",
    writes: true,
    description:
      "Create a ticket in the team's tracker and link it to a request. Crumb can't delete it there again, so show the person the title and text first unless they gave them. A request that has a ticket in that tool already gets another one only with another: true. For a ticket that exists, use link_ticket.",
    input: {
      properties: {
        short_id: SHORT_ID, tool: TOOL, title: { type: "string" }, body: { type: "string", description: "The ticket's text, in Markdown." }, target: TARGET,
        labels: { type: "array", items: { type: "string" }, maxItems: 10 },
        another: { type: "boolean", description: "true adds a second ticket in the same tool." },
      },
      required: ["short_id", "tool", "title"],
    },
    async run({ session, args }) {
      editor(session);
      const tool = args.tool as TicketProvider, it = await oneItem(session, args.short_id);
      const has = (await listTickets(it.id)).filter(t => t.provider === tool);
      if (has.length && args.another !== true) bad(`${it.shortId} has ${has.map(t => t.ticketKey).join(", ")} in ${PROVIDER_NAMES[tool]} already. Pass another: true to add one.`);
      const target = await findTarget(tool, args.target);
      const r = ticket(await createExternalTicket({ itemShortId: it.shortId, provider: tool, title: String(args.title), body: String(args.body ?? ""), target, labels: args.labels as string[] | undefined }), tool);
      return { ok: true, short_id: it.shortId, ticket: r.externalTicketId, url: r.externalTicketUrl };
    },
  }),
  appTool({
    name: "link_ticket",
    writes: true,
    description: "Link a ticket that exists to a request, by its link or key (ENG-42, AB#12, INC0010001), or unlink it with unlink: true. The ticket's status then follows into Crumb. Unlinking leaves the ticket where it is.",
    input: { properties: { short_id: SHORT_ID, ticket: { type: "string", description: "The ticket's link or key. GitHub needs the link." }, unlink: { type: "boolean" } }, required: ["short_id", "ticket"] },
    async run({ session, args }) {
      editor(session);
      const it = await oneItem(session, args.short_id), ref = String(args.ticket).trim();
      if (args.unlink === true) {
        const all = await listTickets(it.id), same = (v: string | null) => v?.toLowerCase() === ref.toLowerCase();
        const t = all.find(x => same(x.ticketKey) || same(x.url)) ?? bad(`${it.shortId} isn't linked to "${ref}". Its tickets: ${all.map(x => x.ticketKey).join(", ") || "none"}.`);
        ok(await unlinkExternalTicket(it.shortId, t.id));
        return { ok: true, short_id: it.shortId, unlinked: t.ticketKey };
      }
      const made = await linkExistingTicket(it.shortId, ref);
      // The error names the tool the link or key belongs to.
      const r = ticket(made, (!made.ok && TOOLS.find(t => made.error.startsWith(t))) || "github");
      return { ok: true, short_id: it.shortId, ticket: r.externalTicketId, url: r.externalTicketUrl };
    },
  }),
  appTool({
    name: "draft_ticket",
    writes: true,
    description: "Let Crumb's AI draft a ticket for a request in the style of the tool's recent tickets, with who asks for it. Creates nothing: create_ticket does. Uses one of the workspace's AI actions. You can also write the ticket yourself.",
    input: { properties: { short_id: SHORT_ID, tool: TOOL, target: TARGET }, required: ["short_id", "tool"] },
    async run({ session, args }) {
      editor(session);
      const tool = args.tool as TicketProvider, it = await oneItem(session, args.short_id);
      const r = ticket(await suggestExternalTicket(it.shortId, tool, await findTarget(tool, args.target)), tool);
      return { created: false, title: r.title, body: r.body, labels: r.labels, why: r.reason, confidence: r.confidence };
    },
  }),
  appTool({
    name: "set_ticket_default",
    writes: true,
    description: "Set where new tickets go when nobody picks a place. For GitHub this is also the repository that code fixes work on. Admins only.",
    input: { properties: { tool: TOOL, target: { ...TARGET, description: "As list_ticket_targets names it." } }, required: ["tool", "target"] },
    async run({ session, args }) {
      if (!may(session.user, "settings.manage")) bad("Only workspace admins can change where tickets go.");
      const tool = args.tool as TicketProvider, target = (await findTarget(tool, args.target))!;
      ticket(await updateProviderDefault(tool, target), tool);
      return { ok: true, tool, default: target };
    },
  }),
  appTool({
    name: "link_deal",
    writes: true,
    description: "Link a CRM deal to a request, so its amount counts for it, or unlink it with unlink: true. Changes nothing in the CRM. list_deals has the deals.",
    input: { properties: { short_id: SHORT_ID, deal: { type: "string", description: "The deal_id or the exact name from list_deals." }, unlink: { type: "boolean" } }, required: ["short_id", "deal"] },
    async run({ session, args }) {
      editor(session);
      const it = await oneItem(session, args.short_id), q = String(args.deal).trim().toLowerCase(), off = args.unlink === true;
      const p = await loadThreadPipeline(session.workspace.id, it.id);
      // Linked ones too: linking twice is fine, and unlinking needs one of them.
      const hits = [...(p?.linked ?? []), ...(off ? [] : p?.candidates ?? [])].filter(d => d.id === q || d.name.toLowerCase() === q);
      if (hits.length > 1) bad(`${hits.length} deals are called "${String(args.deal)}". Pass one of these ids: ${hits.map(d => d.id).join(", ")}.`);
      const d = hits[0] ?? bad(off ? `${it.shortId} isn't linked to that deal.` : `No such deal at the customers who ask for ${it.shortId}. list_deals has them.`);
      ok(await (off ? unlinkOpportunity : linkOpportunity)(it.shortId, d.id));
      return { ok: true, short_id: it.shortId, [off ? "unlinked" : "linked"]: d.name };
    },
  }),
  appTool({
    name: "start_fix",
    writes: true,
    description: `Let Crumb's AI write a code fix for a small bug in the workspace's GitHub repository. It opens a pull request that a person reviews on GitHub, or for a public repository waits in Crumb first. It takes a minute or more: get_fix says where it is. Uses up to ${FIX_ACTIONS} of the workspace's AI actions.`,
    input: { properties: { short_id: SHORT_ID }, required: ["short_id"] },
    async run({ session, args, link }) {
      editor(session);
      const it = await oneItem(session, args.short_id);
      ok(await fixWithAi(it.shortId));
      return { ok: true, short_id: it.shortId, started: true, link: link(`/thread/${it.shortId}`) };
    },
  }),
  appTool({
    name: "turn_down_fix",
    writes: true,
    description: "Say no to a fix that waits in Crumb. Nothing goes to GitHub, and a teammate handles the request. A fix that is a pull request already is turned down on GitHub: get_fix has the link.",
    input: { properties: { short_id: SHORT_ID }, required: ["short_id"] },
    async run({ session, args }) {
      editor(session);
      const it = await oneItem(session, args.short_id);
      const r = await decideFix(it.shortId, false);
      if (!r.ok) bad(r.error === "not_found" ? `No fix waits for an answer on ${it.shortId}.` : r.error);
      return { ok: true, short_id: it.shortId, turned_down: true };
    },
  }),
  appTool({
    name: "route_request",
    writes: true,
    description: "Correct who handles a request that Crumb's automation sorted: auto_fix, product_team or teammate. auto_fix starts a code fix like start_fix does, with the same cost. get_fix says who has it now and why.",
    input: { properties: { short_id: SHORT_ID, to: { type: "string", enum: Object.keys(LANE_OF) } }, required: ["short_id", "to"] },
    async run({ session, args }) {
      editor(session);
      const it = await oneItem(session, args.short_id), to = LANE_OF[String(args.to)]!;
      const { route } = (await loadThread(session.workspace, it.shortId, true)) ?? bad("not_found");
      if (!route) return bad(`Crumb's automation hasn't sorted ${it.shortId}, so there is nothing to correct. To give it to someone, use update_items.`);
      if (route.lane === to) return { ok: true, short_id: it.shortId, handled_by: args.to, changed: false };
      if (to === "fix" && !fixAvailable(session.workspace)) bad("Code fixes aren't available here: they need a connected GitHub repository and a plan with AI.");
      ok(await moveLane(it.shortId, to));
      return { ok: true, short_id: it.shortId, handled_by: args.to, changed: true };
    },
  }),
];
