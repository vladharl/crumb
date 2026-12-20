import "server-only";
import { parseSignalUpload } from "./parse";
import { accountIdsByName, upsertSignals } from "./store";

export type UploadResult = { ok: true; written: number; skipped: number } | { ok: false; error: string };

// A bulk upload (Settings > Signals or POST /api/v1/signals). Records are kind
// "api"; their source tool, if named, stays in meta.
export async function importSignals(workspaceId: string, text: string): Promise<UploadResult> {
  const parsed = parseSignalUpload(text);
  if (parsed.error) return { ok: false, error: parsed.error };
  const ids = await accountIdsByName(workspaceId, parsed.records.map(r => r.account ?? ""));
  const records = parsed.records.map(({ account, ...r }) => ({ ...r, accountId: account ? ids.get(account.trim().toLowerCase()) ?? null : null }));
  const written = await upsertSignals(workspaceId, "api", null, records);
  return { ok: true, written, skipped: parsed.skipped + (parsed.records.length - written) };
}
