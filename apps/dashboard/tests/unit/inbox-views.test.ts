import { EMPTY_PIPELINE } from "@/lib/pipeline";
import { describe, expect, it } from "vitest";
import {
  ASSIGNEE_ME, ASSIGNEE_NONE, INITIATIVE_NONE, inTab, matchesFilters, readFilters, shownTab, viewQuery, withFilters,
  type InboxFilters,
} from "@/app/(app)/inbox/view-query";
import type { InboxRow } from "@/app/(app)/inbox/InboxTable";
import { EMPTY_ACCOUNT_FILTERS, NOT_SET } from "@/lib/account-filters";

// The inbox view lives in the URL: the tab, sort and filters (and the search,
// which saved views keep too). These pin the URL round trip, the canonical
// string a saved view is stored and matched by, and the row filters behind the
// tab counts.

const NONE: InboxFilters = { tab: "yours", sort: "newest", status: null, type: null, assignee: null, account: null, initiative: null, queue: null, lane: null, line: null, acct: EMPTY_ACCOUNT_FILTERS, pipe: null, closes: null, renews: null };

function row(over: Partial<InboxRow>): InboxRow {
  return {
    id: "i1", shortId: "FB-1", title: "t", preview: null, searchText: "", type: "idea", status: "open",
    source: null, sourceUrl: null, tags: [], assigneeId: null, createdAtIso: "2026-10-01T00:00:00.000Z",
    accountId: "acct-1", accountName: "Acme", accountArrCents: 0, accountFields: {}, itemFields: {}, arrAtStakeCents: 0, reachAccounts: 1, pipeline: EMPTY_PIPELINE, submitterName: "Maya", previewSubmitter: false,
    assigneeInitials: null, replyCount: 0, lastReplySide: null, lastExternalReplyAtIso: null, vendorReplied: false,
    externalProvider: null, externalStatus: null, externalSyncedAtIso: null, lastNotifiedAtIso: null,
    initiativeId: null, initiativeName: null, initiativeColor: null, suggestion: null,
    aiSeverity: null, aiSentiment: null, aiTriageReason: null, aiSuggestedAssignee: null,
    mergedIntoId: null, mergedCount: 0,
    ...over,
  };
}

describe("inbox view URL", () => {
  it("reads known values and drops junk", () => {
    expect(readFilters(new URLSearchParams(""))).toEqual(NONE);
    expect(readFilters(new URLSearchParams("tab=mine&sort=revenue&status=shipped&type=bug&assignee=me&account=a1&initiative=__none")))
      .toEqual({ ...NONE, tab: "mine", sort: "revenue", status: "shipped", type: "bug", assignee: "me", account: "a1", initiative: INITIATIVE_NONE });
    expect(readFilters(new URLSearchParams(`tab=nope&sort=up&status=toString&type=praise&account=${"x".repeat(65)}`)))
      .toEqual(NONE);
  });

  it("writes the filters into the URL, leaving defaults out and keeping the search and other params", () => {
    const out = withFilters(new URLSearchParams("q=export&compose=1&status=open"), { ...NONE, tab: "all", account: "a1" });
    expect(out.toString()).toBe("q=export&compose=1&tab=all&account=a1");
    expect(withFilters(new URLSearchParams("tab=all&sort=revenue"), NONE).toString()).toBe("");
  });

  it("stores a saved view as one canonical string, whatever order the URL had", () => {
    const a = viewQuery("?q= csv export &account=a1&tab=all&compose=1&status=bogus");
    expect(a).toBe("tab=all&account=a1&q=csv+export");
    expect(viewQuery("account=a1&q=csv+export&tab=all")).toBe(a);
    expect(viewQuery("tab=yours&sort=newest")).toBe("");
    expect(viewQuery(`q=${"a".repeat(300)}`)).toBe(`q=${"a".repeat(200)}`);
  });
});

describe("inbox row filters", () => {
  it("narrows by status, type, account, assignee and initiative", () => {
    const r = row({ status: "planned", type: "bug", accountId: "a1", assigneeId: "me-id", initiativeId: "ini-1" });
    const f = (over: Partial<InboxFilters>) => matchesFilters(r, { ...NONE, ...over }, "me-id");
    expect(f({})).toBe(true);
    expect(f({ status: "planned", type: "bug", account: "a1", assignee: ASSIGNEE_ME, initiative: "ini-1" })).toBe(true);
    expect(f({ status: "shipped" })).toBe(false);
    expect(f({ type: "idea" })).toBe(false);
    expect(f({ account: "a2" })).toBe(false);
    expect(f({ assignee: ASSIGNEE_NONE })).toBe(false);
    expect(f({ assignee: "someone-else" })).toBe(false);
    expect(f({ initiative: INITIATIVE_NONE })).toBe(false);
    expect(matchesFilters(row({}), { ...NONE, assignee: ASSIGNEE_NONE, initiative: INITIATIVE_NONE }, "me-id")).toBe(true);
  });

  it("narrows by product line, or to requests with none", () => {
    const f = (r: InboxRow, line: string) => matchesFilters(r, { ...NONE, line }, "me-id");
    expect(f(row({ lineId: "l1" }), "l1")).toBe(true);
    expect(f(row({ lineId: "l2" }), "l1")).toBe(false);
    expect(f(row({ lineId: null }), INITIATIVE_NONE)).toBe(true);
    expect(f(row({ lineId: "l1" }), INITIATIVE_NONE)).toBe(false);
    expect(readFilters(new URLSearchParams("line=l1")).line).toBe("l1");
  });

  it("keeps closed loops out of Mine; they live under Closed", () => {
    const open = row({ assigneeId: "me-id", status: "planned" });
    const shipped = row({ assigneeId: "me-id", status: "shipped" });
    const theirs = row({ assigneeId: "sam", status: "open" });
    expect([open, shipped, theirs].filter(r => inTab(r, "mine", "me-id"))).toEqual([open]);
    expect(inTab(shipped, "closed", "me-id")).toBe(true);
    expect(inTab(shipped, "all", "me-id")).toBe(true);
    expect(inTab(row({ lastReplySide: "vendor" }), "waiting", "me-id")).toBe(true);
    expect(inTab(row({}), "yours", "me-id")).toBe(true);
  });
});

describe("account filters in the inbox view", () => {
  const SEG = "11111111-1111-1111-1111-111111111111";
  const TAG = "22222222-2222-2222-2222-222222222222";

  it("round-trips the ARR band and field filters in a stable order", () => {
    const f = readFilters(new URLSearchParams(`cf.${TAG}=Yes&arr=50k-250k&cf.${SEG}=SMB&cf.junk=1&arr2=x`));
    expect(f.acct).toEqual({ arr: "50k-250k", fields: { [SEG]: "SMB", [TAG]: "Yes" } });
    const again = readFilters(withFilters(new URLSearchParams(), f));
    expect(again).toEqual(f);
    expect(viewQuery(`cf.${TAG}=Yes&cf.${SEG}=SMB`)).toBe(viewQuery(`cf.${SEG}=SMB&cf.${TAG}=Yes`));
    expect(readFilters(new URLSearchParams("arr=huge")).acct.arr).toBeNull();
  });

  it("matches the ARR band on the account's ARR, lower edge in, upper edge out", () => {
    const f = { ...NONE, acct: { arr: "50k-250k" as const, fields: {} } };
    expect(matchesFilters(row({ accountArrCents: 50_000_00 }), f, "me")).toBe(true);
    expect(matchesFilters(row({ accountArrCents: 250_000_00 }), f, "me")).toBe(false);
    expect(matchesFilters(row({ accountArrCents: 9_000_00 }), f, "me")).toBe(false);
  });

  it("matches pick-one, pick-several and Not set on account or request values", () => {
    const seg = (v: string) => ({ ...NONE, acct: { arr: null, fields: { [SEG]: v } } });
    const known = new Set([SEG, TAG]);
    expect(matchesFilters(row({ accountFields: { [SEG]: "SMB" } }), seg("SMB"), "me", known)).toBe(true);
    expect(matchesFilters(row({ accountFields: { [SEG]: "SMB" } }), seg("Enterprise"), "me", known)).toBe(false);
    expect(matchesFilters(row({ accountFields: { [SEG]: ["SMB", "EMEA"] } }), seg("EMEA"), "me", known)).toBe(true);
    expect(matchesFilters(row({}), seg(NOT_SET), "me", known)).toBe(true);
    expect(matchesFilters(row({ accountFields: { [SEG]: "SMB" } }), seg(NOT_SET), "me", known)).toBe(false);
    const tag = { ...NONE, acct: { arr: null, fields: { [TAG]: "Yes" } } };
    expect(matchesFilters(row({ itemFields: { [TAG]: "Yes" } }), tag, "me", known)).toBe(true);
    expect(matchesFilters(row({ itemFields: { [TAG]: "No" } }), tag, "me", known)).toBe(false);
  });

  it("ignores a filter on a field the workspace no longer has", () => {
    const f = { ...NONE, acct: { arr: null, fields: { [SEG]: "SMB" } } };
    expect(matchesFilters(row({}), f, "me", new Set())).toBe(true);
  });
});

describe("whose reply it is", () => {
  it("counts a waiting request as yours when you own it or nobody does", () => {
    const [free, mine, theirs] = [row({}), row({ assigneeId: "me-1" }), row({ assigneeId: "them-1" })];
    expect([free, mine, theirs].map(r => inTab(r, "yours", "me-1"))).toEqual([true, true, false]);
    expect([free, mine, theirs].map(r => inTab(r, "others", "me-1"))).toEqual([false, false, true]);
    const answered = row({ lastReplySide: "vendor", assigneeId: "them-1" });
    expect(inTab(answered, "yours", "me-1") || inTab(answered, "others", "me-1")).toBe(false);
  });

  it("opens the colleague's view when the list is filtered to a colleague", () => {
    expect(shownTab({ ...NONE, assignee: "them-1" }, "me-1")).toBe("others");
    for (const assignee of [null, ASSIGNEE_ME, ASSIGNEE_NONE, "me-1"]) expect(shownTab({ ...NONE, assignee }, "me-1")).toBe("yours");
    expect(shownTab({ ...NONE, tab: "closed", assignee: "them-1" }, "me-1")).toBe("closed");
  });
});
