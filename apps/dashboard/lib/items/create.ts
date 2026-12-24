import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  db, workspaces, workspaceUsers, accountUsers, items, itemLogs, itemEmbeddings, dedupeSuggestions, replies, statusEvents, attachments,
  type Item, type ItemContext, type PageLog, type Workspace,
} from "@crumb/db";
import { emitEvent } from "@/lib/webhooks";
import { notifyWorkspaceChannel } from "@/lib/notify/chat";
import { notifyNewSubmission } from "@/lib/vendor-notify";
import { isPulledConnectorSource } from "@/lib/feedback/source";
import { clusterConfigured } from "@/lib/ai/cluster";
import { autoClusterItem } from "@/lib/ai/auto-cluster";
import { suggestTriage, triageConfigured, TRIAGE_MODEL } from "@/lib/ai/triage";
import { embedText, embeddingsConfigured, EMBEDDINGS_MODEL, EMBEDDINGS_DIM } from "@/lib/ai/embeddings";
import { findDuplicateCandidates } from "@/lib/ai/dedup";
import { withAiBudget } from "@/lib/ai/run";
import { useVoiceCredit } from "@/lib/usage";
import { aiAllowedFor, privacyFields, redactFor, stripUrlQuery } from "@/lib/privacy/policy";
import { keepOriginals } from "@/lib/privacy/vault";
import { log } from "@/lib/log";
import { routeItem } from "@/lib/routing-db";
import { settleItem } from "@/lib/flow/run";

// The one way an item is born, whatever the source. The widget POST
// (app/api/v1/items) calls it once it has resolved the identified customer;
// composeItem (lib/compose.ts: dashboard Compose, captures accept, Slack
// /crumb, MCP, Autopilot) once it has upserted the account and submitter.
// Session-free. Bumps the short-id sequence, inserts the item, its "Submitted"
// status event and the seed message, then fires the best-effort side effects,
// none awaited and none able to fail the create: item.created, the Teams
// new-submission post, the vendor new-submission alert, AI clustering, and AI
// triage + embedding (so every source shows up in dedup and Similar items).

type WsForAi = Pick<Workspace, "id" | "planId" | "subscriptionStatus" | "trialEndsAt">;

export type CreateItemInput = {
  workspaceId: string;
  accountId: string;
  accountName: string;
  submitterId: string;
  submitterName: string;
  type: string;
  title: string;
  body?: string;
  // Provenance. lib/feedback/source.ts decides from it who may be auto-emailed.
  source?: string | null;
  sourceUrl?: string | null;
  // Widget only: page, browser, app build (capped and redacted by the caller).
  context?: ItemContext | null;
  // Widget only: what the page logged (scrubbed and capped by lib/page-logs).
  logs?: PageLog[];
  // The submitter's own uploads not yet on a message, linked to the seed one.
  attachmentIds?: string[];
  // The emailed capture this came from: its files move to the seed message.
  captureId?: string | null;
  // The teammate who logged it for the customer: the opening status event's
  // actor, which also keeps their own new-submission alert away. Unset when the
  // customer wrote it themselves.
  actorWorkspaceUserId?: string | null;
  // The plan AI is gated on. Read off the workspace row when omitted.
  workspace?: WsForAi;
  // false: the item is born a duplicate folded into an existing one (Autopilot),
  // so nothing announces it as new (no item.created, Teams post or
  // new-submission alert) and it isn't clustered.
  announce?: boolean;
  // false: skip AI triage + embedding. Autopilot already extracted and embedded
  // the item, counted as autopilot_ai.
  triage?: boolean;
  // Its AI action was taken before this (a capture that was read on arrival).
  counted?: boolean;
};

// Thrown by createItem when the submitter's feedback was marked as spam
// (account_users.blocked_at, lib/items/delete.ts). Its message is a sentence a
// teammate can be shown; the widget route answers with its own refusal.
export class SubmitterBlockedError extends Error {
  constructor() {
    super("This person's feedback was marked as spam, so new requests from them are turned away.");
    this.name = "SubmitterBlockedError";
  }
}

// What a workspace with health information protection keeps of where the
// customer was: no query strings, a redacted title, no page errors.
function phiContext(privacy: Awaited<ReturnType<typeof privacyFields>>, c: ItemContext | null | undefined): ItemContext | null {
  if (!c) return null;
  const { errors: _errors, page_url, referrer, page_title, ...rest } = c;
  return {
    ...rest,
    ...(page_url ? { page_url: stripUrlQuery(page_url) ?? undefined } : {}),
    ...(referrer ? { referrer: stripUrlQuery(referrer) ?? undefined } : {}),
    ...(page_title ? { page_title: redactFor(privacy, page_title) } : {}),
  };
}

export async function createItem(input: CreateItemInput): Promise<Item> {
  // Redaction first, so neither the row nor any AI call sees what it removes.
  const privacy = await privacyFields(input.workspaceId);
  const rawTitle = input.title.trim();
  const rawBody = (input.body ?? "").trim();
  const title = redactFor(privacy, rawTitle);
  const body = redactFor(privacy, rawBody);
  // Health information on: the page URL can carry a patient id in its query
  // or hash, so only the origin and path are kept.
  const phi = privacy.redactKinds.includes("phi");
  const sourceUrl = phi ? stripUrlQuery(input.sourceUrl ?? null) : input.sourceUrl ?? null;
  const attachmentIds = input.attachmentIds ?? [];
  const captured = input.captureId
    ? await db.select({ id: attachments.id }).from(attachments).where(eq(attachments.captureId, input.captureId))
    : [];

  // Before anything is written, so a refusal uses no FB number.
  const [submitter] = await db
    .select({ blockedAt: accountUsers.blockedAt, email: accountUsers.email })
    .from(accountUsers)
    .where(eq(accountUsers.id, input.submitterId))
    .limit(1);
  if (submitter?.blockedAt) throw new SubmitterBlockedError();

  const [bumped] = await db
    .update(workspaces)
    .set({ nextItemSeq: sql`${workspaces.nextItemSeq} + 1` })
    .where(eq(workspaces.id, input.workspaceId))
    .returning({
      next: workspaces.nextItemSeq,
      slug: workspaces.slug,
      planId: workspaces.planId,
      subscriptionStatus: workspaces.subscriptionStatus, trialEndsAt: workspaces.trialEndsAt,
    });
  const seq = (bumped?.next ?? 1) - 1;
  const shortId = `FB-${seq}`;

  const [created] = await db.insert(items).values({
    workspaceId: input.workspaceId,
    accountId: input.accountId,
    submitterId: input.submitterId,
    seq,
    shortId,
    title,
    body,
    type: input.type,
    status: "open",
    source: input.source ?? null,
    sourceUrl,
    context: phi ? phiContext(privacy, input.context) : input.context ?? null,
  }).returning();
  // A page's own logs can hold anything, so health information protection
  // keeps none. Best effort: the request is what matters.
  if (input.logs?.length && !phi) {
    await db.insert(itemLogs).values({ itemId: created.id, lines: input.logs })
      .catch((err: unknown) => log.error("saving page logs failed", { scope: "crumb/items", err }));
  }
  // The originals of what redaction removed, if the PHI vault is on.
  await keepOriginals(input.workspaceId, { itemId: created.id }, [["title", rawTitle, title], ["body", rawBody, body]]);

  // The timeline always starts with "Submitted".
  await db.insert(statusEvents).values({
    itemId: created.id,
    fromStatus: null,
    toStatus: "open",
    byWorkspaceUserId: input.actorWorkspaceUserId ?? null,
  });

  // Seed the thread with the customer's own words and the files they attached,
  // linked the way the reply route links them.
  if (body || attachmentIds.length || captured.length) {
    const [first] = await db
      .insert(replies)
      .values({ itemId: created.id, accountUserId: input.submitterId, body, internal: false })
      .returning({ id: replies.id });
    if (attachmentIds.length) {
      await db
        .update(attachments)
        .set({ replyId: first.id })
        .where(and(
          inArray(attachments.id, attachmentIds),
          isNull(attachments.replyId),
          eq(attachments.uploadedByAccountUserId, input.submitterId),
        ));
    }
    if (captured.length) {
      await db
        .update(attachments)
        .set({ replyId: first.id, captureId: null, uploadedByAccountUserId: input.submitterId })
        .where(inArray(attachments.id, captured.map(a => a.id)));
    }
  }

  // Routing rules: queue, reply timer, type and assignee, before anyone is
  // told about it. Never fails the create.
  const placed = await routeItem(input.workspaceId, created.id);

  // The insert above can't succeed without the workspace row, so bumped is set.
  const announce = input.announce !== false;
  if (announce) {
    void emitEvent(input.workspaceId, {
      type: "item.created",
      workspace: bumped.slug,
      item: { short_id: shortId, title, type: input.type },
      account: input.accountName,
      at: new Date().toISOString(),
    });
    // Vendor Teams firehose, then each teammate's own new-submission alert.
    void notifyWorkspaceChannel(input.workspaceId, {
      kind: "new_submission",
      shortId,
      title,
      type: input.type,
      accountName: input.accountName,
      submitterName: input.submitterName,
      url: null,
    });
    // Not for Autopilot's connector records: a first sync can promote dozens
    // at once, and one email each would bury the alerts people act on. They
    // land in the inbox and the digest.
    if (!isPulledConnectorSource(input.source)) {
      void notifyNewSubmission({ workspaceId: input.workspaceId, itemId: created.id });
    }
  }

  // AI enrichment: Cloud deployment capability AND the workspace's plan.
  const ws: WsForAi = input.workspace
    ?? { id: input.workspaceId, planId: bumped.planId, subscriptionStatus: bumped.subscriptionStatus, trialEndsAt: bumped.trialEndsAt };
  // Where it goes: auto-fix, product or a person (lib/flow). Once Crumb AI has
  // read what it is, or right away when it won't. A duplicate goes
  // where its original went.
  const reads = aiAllowedFor({ ...ws, ...privacy }, input.source) && input.triage !== false && (triageConfigured() || embeddingsConfigured());
  const settle = (type: string | null) => (announce ? settleItem(input.workspaceId, created.id, { type, placed }) : null);
  if (!reads) void settle(null);
  if (aiAllowedFor({ ...ws, ...privacy }, input.source)) {
    // One action for the whole of it: read, embedded, matched to the roadmap,
    // and routed (lib/flow). The read counts it, so the match comes after.
    const match = async (counted: boolean) => {
      if (announce && clusterConfigured()) await autoClusterItem(ws, { itemId: created.id, title, body, type: input.type }, counted);
    };
    if (reads) {
      void (async () => {
        // A voice note Crumb filled in was counted when it did.
        const counted = input.context?.voice === "transcribed" && await useVoiceCredit(input.workspaceId);
        const read = await autoTriage(ws, created.id, title, body, input.type, input.counted || counted);
        // Not read (the month is used up): not matched either.
        if (read.ok) void match(true);
        await settle(read.type);
      })();
    } else {
      // Not read here: Autopilot read it, and counted it, before this.
      void match(input.triage === false);
    }
  }

  return created;
}

// Triage (advisory ai_* columns) + embedding (item_embeddings, for dedup and
// search) as one AI action, to bound cost on a path that touches every new
// item. `counted`: that action was taken already. `ok`: the month had room for
// it. Best-effort: any failure is swallowed, since the item is already saved
// and these are enrichment.
export async function autoTriage(ws: WsForAi, itemId: string, title: string, body: string, type: string, counted = false): Promise<{ ok: boolean; type: string | null }> {
  let readAs: string | null = null;
  let ok = false;
  try {
    const members = await db
      .select({ id: workspaceUsers.id, name: workspaceUsers.name, role: workspaceUsers.role })
      .from(workspaceUsers)
      .where(eq(workspaceUsers.workspaceId, ws.id))
      .limit(50);

    const res = await withAiBudget(ws, async () => {
      const triage = triageConfigured() ? await suggestTriage({ title, body, type }, members) : null;
      const embedding = embeddingsConfigured() ? await embedText(`${title}\n\n${body}`) : null;
      return { triage, embedding };
    }, { n: counted ? 0 : 1 });
    if (!res.ok) {
      if (res.error === "ai_cap_reached") {
        log.warn("ai cap reached, skipping autoTriage", { scope: "crumb/ai", workspaceId: ws.id });
      }
      return { ok, type: null };
    }
    ok = true;

    const { triage, embedding } = res.value;

    if (triage) {
      readAs = triage.type;
      await db
        .update(items)
        .set({
          aiType: triage.type,
          aiSeverity: triage.severity,
          aiSentiment: triage.sentiment,
          aiUrgency: triage.urgency,
          aiSuggestedAssigneeId: triage.suggestedAssigneeId,
          aiTriageReason: triage.reason,
          aiSummary: triage.summary,
          aiTriagedAt: new Date(),
          aiTriageModel: TRIAGE_MODEL,
          detectedLang: triage.lang,
        })
        .where(eq(items.id, itemId));
    }

    if (embedding) {
      const contentHash = createHash("sha256").update(`${title}\n\n${body}`).digest("hex");
      await db
        .insert(itemEmbeddings)
        .values({ itemId, workspaceId: ws.id, embedding, model: EMBEDDINGS_MODEL, dim: EMBEDDINGS_DIM, contentHash })
        .onConflictDoUpdate({
          target: itemEmbeddings.itemId,
          set: { embedding, model: EMBEDDINGS_MODEL, contentHash, updatedAt: new Date() },
        });

      // With the embedding stored, check for a near-duplicate and record a
      // pending suggestion so the inbox arrives pre-flagged.
      try {
        const [best] = await findDuplicateCandidates({
          workspaceId: ws.id,
          itemId,
          limit: 1,
          threshold: DEDUP_SUGGEST_THRESHOLD,
        });
        if (best) {
          await db.insert(dedupeSuggestions).values({
            itemId,
            candidateItemId: best.itemId,
            similarity: best.similarity,
            model: EMBEDDINGS_MODEL,
          });
        }
      } catch (err) {
        log.error("autoDedup failed", { scope: "crumb/ai", err });
      }
    }
  } catch (err) {
    log.error("autoTriage failed", { scope: "crumb/ai", err });
  }
  return { ok, type: readAs };
}

// Only auto-flag a duplicate at capture when we're quite sure, which keeps the
// inbox chip trustworthy. PMs can still browse looser matches in the thread.
const DEDUP_SUGGEST_THRESHOLD = 0.88;
