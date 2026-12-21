import "server-only";
import { open } from "@/lib/crypto-at-rest";
import {
  type ConnectionCreds, type FeedbackAdapter, type FeedbackPage, type FeedbackRecord,
  FeedbackSyncError, cursorIso, readConfig, vendorFetch, vendorSubdomain,
} from "./types";

// Qualtrics survey responses (NPS, CSAT or any survey with free-text answers),
// one survey per connection. Response export API v3, header X-API-TOKEN:
//   start   POST /API/v3/surveys/{surveyId}/export-responses
//   status  GET  /API/v3/surveys/{surveyId}/export-responses/{progressId}
//   file    GET  /API/v3/surveys/{surveyId}/export-responses/{fileId}/file
//   https://api.qualtrics.com/
// Every *_TEXT answer becomes the record's text. The score question, when the
// admin names one (QID1), is put in front ("Score 4 of 10.") so the extraction
// reads it too. The respondent's email maps the account.

const SURVEY = /^SV_[A-Za-z0-9]{5,30}$/;
const QID = /^QID\d{1,6}$/;
const POLLS = 15;
const POLL_MS = 2000;

export const validSurveyId = (s: unknown): s is string => typeof s === "string" && SURVEY.test(s.trim());
export const validQid = (s: unknown): s is string => typeof s === "string" && QID.test(s.trim());

type QxResponse = { responseId?: string; values?: Record<string, unknown> };

function account(conn: ConnectionCreds): { base: string; headers: Record<string, string>; survey: string; scoreQid: string | null } {
  const cfg = readConfig(conn);
  const token = conn.accessToken ? open(conn.accessToken) : null;
  const dc = vendorSubdomain(cfg.datacenter);
  if (!dc || !token || !validSurveyId(cfg.surveyId)) {
    throw new FeedbackSyncError("config", "Qualtrics needs a datacenter ID, an API token and a survey ID (SV_...).");
  }
  const t = process.env.NODE_ENV !== "production" ? process.env.CRUMB_SUCCESS_TEST_ORIGIN?.trim() : "";
  const base = t ? `${t}/qualtrics/${dc}` : `https://${dc}.qualtrics.com`;
  return {
    base: `${base}/API/v3/surveys/${cfg.surveyId}/export-responses`,
    headers: { "x-api-token": token, "content-type": "application/json", accept: "application/json" },
    survey: cfg.surveyId!,
    scoreQid: validQid(cfg.scoreQuestion) ? cfg.scoreQuestion!.trim() : null,
  };
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
// Export keys came as recipientEmail in samples we saw; accept the
// capitalised form too.
const pick = (v: Record<string, unknown>, ...keys: string[]) => keys.map(k => str(v[k])).find(Boolean) ?? "";

// Pure: exported responses → feedback records.
export function responseRecords(
  responses: QxResponse[],
  opts: { datacenter: string; survey: string; scoreQid: string | null },
): FeedbackRecord[] {
  const out: FeedbackRecord[] = [];
  for (const r of responses) {
    const v = r.values ?? {};
    if (!r.responseId) continue;
    const answers = Object.entries(v)
      .filter(([k, x]) => /_TEXT$/.test(k) && str(x))
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .map(([, x]) => str(x));
    if (!answers.length) continue;
    const scoreRaw = opts.scoreQid ? v[opts.scoreQid] : undefined;
    const score = typeof scoreRaw === "number" ? scoreRaw : str(scoreRaw) && Number.isFinite(Number(scoreRaw)) ? Number(scoreRaw) : null;
    const text = [score != null ? `Score ${score} of 10.` : "", ...answers].filter(Boolean).join("\n\n");
    const first = pick(v, "recipientFirstName", "RecipientFirstName");
    const last = pick(v, "recipientLastName", "RecipientLastName");
    const when = pick(v, "recordedDate", "RecordedDate", "endDate", "EndDate");
    out.push({
      externalId: r.responseId,
      authorEmail: pick(v, "recipientEmail", "RecipientEmail").toLowerCase() || null,
      authorName: [first, last].filter(Boolean).join(" ") || null,
      subject: null,
      text,
      url: `https://${opts.datacenter}.qualtrics.com/responses/#/surveys/${opts.survey}`,
      occurredAt: when && Number.isFinite(Date.parse(when)) ? new Date(when) : null,
      raw: { score },
    });
  }
  return out.sort((a, b) => (a.occurredAt?.getTime() ?? 0) - (b.occurredAt?.getTime() ?? 0));
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function exportSince(conn: ConnectionCreds, since: string): Promise<QxResponse[]> {
  const { base, headers } = account(conn);
  const start = (await (await vendorFetch(base, {
    method: "POST", headers, body: JSON.stringify({ format: "json", compress: false, startDate: since }),
  })).json()) as { result?: { progressId?: string } };
  const progressId = start.result?.progressId;
  if (!progressId) throw new FeedbackSyncError("transient", "Qualtrics started no export.");
  for (let i = 0; i < POLLS; i++) {
    const p = (await (await vendorFetch(`${base}/${encodeURIComponent(progressId)}`, { headers })).json()) as {
      result?: { status?: string; fileId?: string };
    };
    const status = p.result?.status?.toLowerCase();
    if (status === "complete" && p.result?.fileId) {
      const file = (await (await vendorFetch(`${base}/${encodeURIComponent(p.result.fileId)}/file`, { headers })).json()) as {
        responses?: QxResponse[];
      };
      return file.responses ?? [];
    }
    if (status === "failed") throw new FeedbackSyncError("transient", "Qualtrics export failed.");
    await sleep(POLL_MS);
  }
  throw new FeedbackSyncError("transient", "Qualtrics export still running; next run tries again.");
}

export const qualtrics: FeedbackAdapter = {
  provider: "qualtrics",
  configured: () => true,

  async listSince(conn, cursor): Promise<FeedbackPage> {
    const { survey, scoreQid } = account(conn);
    const since = cursorIso(cursor);
    const datacenter = vendorSubdomain(readConfig(conn).datacenter)!;
    const records = responseRecords(await exportSince(conn, since), { datacenter, survey, scoreQid })
      .filter(r => !r.occurredAt || r.occurredAt.getTime() > Date.parse(since));
    const last = records.at(-1)?.occurredAt;
    return { records, nextCursor: last ? last.toISOString() : since, done: true };
  },
};
