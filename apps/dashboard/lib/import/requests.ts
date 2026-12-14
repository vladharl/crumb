// Requests from another feedback tool's CSV export (Canny, Featurebase,
// UserVoice and the like). Pure: finds the columns by common header names and
// turns rows into requests; the account-mapping action writes them.
// ponytail: header-name matching, not a per-vendor parser. An export whose
// columns are named differently needs a rename in the file first.
import type { VendorStatus } from "@crumb/ui";

const COLUMNS = {
  title: ["title", "post title", "idea title", "name", "subject", "feature", "request"],
  body: ["details", "description", "body", "content", "idea text", "text", "post details"],
  email: ["author email", "email", "creator email", "user email", "requester email", "submitter email", "created by email"],
  author: ["author name", "author", "creator name", "creator", "user name", "requester", "submitter", "created by"],
  company: ["company", "company name", "account", "account name", "organization", "organisation"],
  status: ["status", "state"],
  type: ["type", "category", "board", "forum"],
  votes: ["votes", "vote count", "upvotes", "score", "requester count", "requesters"],
} as const;

type Field = keyof typeof COLUMNS;
export type ColumnMap = Partial<Record<Field, number>>;

export function mapHeader(header: string[]): ColumnMap {
  const norm = header.map(h => h.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " "));
  const out: ColumnMap = {};
  const used = new Set<number>();
  for (const f of Object.keys(COLUMNS) as Field[]) {
    for (const name of COLUMNS[f]) {
      const i = norm.findIndex((h, j) => h === name && !used.has(j));
      if (i >= 0) { out[f] = i; used.add(i); break; }
    }
  }
  return out;
}

export function mapStatus(raw: string): VendorStatus {
  const s = raw.trim().toLowerCase();
  if (!s || /^(open|new|active|backlog|needs review)$/.test(s)) return "open";
  if (/complete|done|shipped|released|launched|live|fixed/.test(s)) return "shipped";
  if (/declin|reject|won.?t|not planned|closed/.test(s)) return "declined";
  if (/duplicate|merged/.test(s)) return "duplicate";
  if (/progress|started|building|development/.test(s)) return "progress";
  if (/review|consider/.test(s)) return "review";
  if (/plan|roadmap|next|later/.test(s)) return "planned";
  return "open";
}

export type ImportRow = {
  title: string; body: string; email: string; author: string; company: string;
  status: VendorStatus; type: "bug" | "idea";
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// The first row is the header. Rows without a title or a valid email are skipped:
// every Crumb request belongs to a person and their account.
export function readRequestRows(rows: string[][]): { map: ColumnMap; requests: ImportRow[]; skipped: number } {
  const [header, ...data] = rows;
  const map = mapHeader(header ?? []);
  const cell = (r: string[], f: Field) => (map[f] != null ? (r[map[f]!] ?? "").trim() : "");
  const requests: ImportRow[] = [];
  let skipped = 0;
  for (const r of data) {
    const title = cell(r, "title").slice(0, 300);
    const email = cell(r, "email").toLowerCase();
    if (!title || !EMAIL_RE.test(email)) { skipped++; continue; }
    const votes = cell(r, "votes");
    const body = [cell(r, "body"), /^\d+$/.test(votes) && votes !== "0" ? `Imported with ${votes} ${votes === "1" ? "vote" : "votes"}.` : ""]
      .filter(Boolean).join("\n\n").slice(0, 20_000);
    requests.push({
      title, body, email,
      author: cell(r, "author").slice(0, 200),
      company: cell(r, "company").slice(0, 200),
      status: mapStatus(cell(r, "status")),
      type: /bug|issue|defect/i.test(cell(r, "type")) ? "bug" : "idea",
    });
  }
  return { map, requests, skipped };
}
