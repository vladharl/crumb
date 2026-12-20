// The public demo's stand-in for Jira and GitHub. Same shapes as the real
// server actions (./actions), run in the browser: made-up projects and repos,
// an "AI" draft written ahead of time, and a ticket that exists only in this
// page. Nothing leaves the browser and nothing is saved.
import type { CreateExternalTicketInput, CreateExternalTicketResult, SuggestExternalTicketResult } from "./actions";
import type { TicketProvider } from "@/lib/ticket-providers";

type Provider = TicketProvider;

const PRODUCTS: Array<[key: RegExp, jira: string, repo: string, label: string]> = [
  [/mail|send|email/i, "GMAIL", "googol/mail-web", "Googol Mail"],
  [/doc|page|pdf|footer|header/i, "GDOCS", "googol/docs-editor", "Googol Docs"],
  [/meet|caption|record/i, "GMEET", "googol/meet-client", "Googol Meet"],
  [/drive|storage|folder|owner|files/i, "GDRIVE", "googol/drive-api", "Googol Drive"],
  [/map|charger|route|ev\b/i, "GMAPS", "googol/maps-routing", "Googol Maps"],
  [/calendar|focus|invite|time zone/i, "GCAL", "googol/calendar-mobile", "Googol Calendar"],
  [/sheet|lookup/i, "GSHEETS", "googol/sheets-engine", "Googol Sheets"],
  [/audit|admin|log/i, "GADMIN", "googol/admin-console", "Admin console"],
];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const productFor = (title: string) => PRODUCTS.find(([re]) => re.test(title)) ?? PRODUCTS[0]!;

// Drafts for the requests a visitor is most likely to open; the rest get one
// built from the request itself.
const DRAFTS: Record<string, { title: string; body: string; labels: string[] }> = {
  "FB-109": {
    title: "Meet captions language resets to English on every new call",
    body: "**Problem**\nA user sets captions to Spanish. The next Meet call starts with English captions again.\n\n**Expected**\nThe caption language is saved per user and used on the next call.\n\n**Steps**\n1. Join a call and set captions to Spanish.\n2. Leave, then join another call.\n3. Captions are in English.\n\n**Customer impact**\nBluefin Media ($185k ARR). Two more accounts asked for captions in other languages this month.",
    labels: ["bug", "captions", "customer-reported"],
  },
  "FB-110": {
    title: "Warn admins before a shared drive reaches its storage limit",
    body: "**Problem**\nUploads to a full shared drive fail with no warning to admins. Northwind Logistics lost a day of proof-of-delivery uploads.\n\n**Proposal**\n- Email and in-app alert to drive managers at 80% and 95%.\n- Show remaining space on the shared drive page.\n\n**Acceptance criteria**\n- Alerts fire once per threshold per drive.\n- Admins can turn alerts off per drive.\n\n**Customer impact**\nNorthwind Logistics ($420k ARR), Halcyon Health ($310k ARR).",
    labels: ["drive", "admin", "storage"],
  },
  "FB-113": {
    title: "EV charger availability in Maps is stale",
    body: "**Problem**\nMaps shows chargers as free that are in use when the driver arrives.\n\n**Expected**\nAvailability is no older than 5 minutes, or the card shows when it was last updated.\n\n**Customer impact**\nTidewater Retail ($260k ARR). Related roadmap item: live EV charger availability on routes (2 accounts, $680k ARR).",
    labels: ["bug", "maps", "ev"],
  },
  "FB-121": {
    title: "Calendar mobile shows invite times in the recipient's zone as if they were the sender's",
    body: "**Problem**\nAn invite sent for 3pm Lisbon shows as 3pm in the recipient's own time zone on the mobile app.\n\n**Steps**\n1. Sender in Lisbon creates a 3pm event and invites a guest in New York.\n2. Guest opens it in the Calendar mobile app.\n3. It shows 3pm New York time.\n\n**Expected**\n10am New York time.\n\n**Customer impact**\nQuill Studio ($12k ARR). Reported yesterday.",
    labels: ["bug", "calendar", "mobile", "time-zones"],
  },
};

function draftFor(shortId: string, title: string, body: string) {
  const known = DRAFTS[shortId];
  if (known) return known;
  const [, , , product] = productFor(title);
  return {
    title: `${product}: ${title}`,
    body: `**Request**\n${body}\n\n**Why now**\nOpened from Crumb request ${shortId}. See the linked request for the accounts and ARR behind it.\n\n**Acceptance criteria**\n- The customer's case above works end to end.\n- Covered by a test.`,
    labels: ["customer-reported"],
  };
}

export function demoTicketApi(item: { shortId: string; title: string; body: string }) {
  const [, jira, repo] = productFor(item.title);
  return {
    async listProviderTargets(provider: Provider) {
      await wait(300);
      const targets = provider === "github"
        ? PRODUCTS.map(([, , r]) => ({ id: r, label: r }))
        : PRODUCTS.map(([, k, , label]) => ({ id: k, label: `${label} (${k})` }));
      return { ok: true as const, targets, defaultTarget: provider === "github" ? repo : jira };
    },
    async suggestExternalTicket(): Promise<SuggestExternalTicketResult> {
      await wait(1600);
      const d = draftFor(item.shortId, item.title, item.body);
      return { ok: true, ...d, reason: "Written from the request, its thread and the accounts behind it.", confidence: 0.86, suggestionId: "demo" };
    },
    async createExternalTicket(input: CreateExternalTicketInput): Promise<CreateExternalTicketResult> {
      await wait(900);
      const n = 1000 + (Number(item.shortId.replace(/\D/g, "")) * 37) % 900;
      return input.provider === "github"
        ? { ok: true, externalTicketId: `${input.target ?? repo}#${n}`, externalTicketUrl: "" }
        : { ok: true, externalTicketId: `${input.target ?? jira}-${n}`, externalTicketUrl: "" };
    },
  };
}
