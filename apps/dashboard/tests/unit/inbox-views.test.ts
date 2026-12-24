import { EMPTY_PIPELINE } from "@/lib/pipeline";
import { describe, expect, it } from "vitest";
import {
  ASSIGNEE_ME, ASSIGNEE_NONE, INITIATIVE_NONE, NO_FILTERS, inTab, inboxFields, matchesFilter, ownedBy, readFilters, shownTab, viewQuery, withFilters,
} from "@/app/(app)/inbox/view-query";
import type { InboxRow } from "@/app/(app)/inbox/InboxTable";
import { NOT_SET } from "@/lib/account-filters";
import { active, type Cond } from "@/lib/views/query";
import type { FieldDef } from "@/lib/custom-fields";

// The inbox view lives in the URL: the tab, sort, grouping, filter (and the
// search, which saved views keep too). These pin the URL round trip, the links
// older pages and emails still make, the canonical string a saved view is
// stored and matched by, and the row filters behind the tab counts.

const is = (f: string, ...v: string[]): Cond => ({ f, op: "is", v });
const SEG = "11111111-1111-1111-1111-111111111111";
const TAG = "22222222-2222-2222-2222-222222222222";
const def = (id: string, options: string[]) => ({ id, label: id.slice(0, 4), type: "select", options }) as unknown as FieldDef;
const FIELDS = inboxFields({
  people: [], customers: [], initiatives: [{ value: "ini-1", label: "Export" }], lines: [{ value: "l1", label: "Core" }], queues: [], cohorts: [], tags: [],
  fields: [def(SEG, ["SMB", "Enterprise", "EMEA"]), def(TAG, ["Yes", "No"])], lanes: false, pipeline: true, severity: false,
});
/** Whether a row shows for the filter a link carries. */
const shows = (r: InboxRow, qs: string, arrHidden = false) => matchesFilter(r, active(readFilters(new URLSearchParams(qs)).q, FIELDS, arrHidden).q, FIELDS, "me-id");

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
    expect(readFilters(new URLSearchParams(""))).toEqual(NO_FILTERS);
    expect(readFilters(new URLSearchParams("tab=mine&sort=revenue&group=owner&assignee=me")))
      .toEqual({ ...NO_FILTERS, tab: "mine", sort: "revenue", group: "owner", assignee: "me" });
    expect(readFilters(new URLSearchParams(`tab=nope&sort=up&group=x&status=toString&type=praise&account=${"x".repeat(65)}&f={`)))
      .toEqual(NO_FILTERS);
  });

  it("opens links with one value per filter as the same conditions", () => {
    const f = readFilters(new URLSearchParams("status=shipped&type=bug&account=a1&initiative=__none&arr=50k-250k&pipe=none&renews=90"));
    expect(f.q).toEqual({ join: "and", of: [
      is("status", "shipped"), is("type", "bug"), is("customer", "a1"), is("item", INITIATIVE_NONE),
      { f: "arr", op: "min", v: 50_000 }, { f: "arr", op: "under", v: 250_000 }, is("deals", INITIATIVE_NONE), { f: "renewal", op: "in", v: 90 },
    ] });
    // What they are written as next reads back the same.
    expect(readFilters(withFilters(new URLSearchParams(), f))).toEqual(f);
    expect(viewQuery(`cf.${TAG}=Yes&cf.${SEG}=SMB`)).toBe(viewQuery(`cf.${SEG}=SMB&cf.${TAG}=Yes`));
    expect(readFilters(new URLSearchParams("arr=huge")).q.of).toEqual([]);
  });

  it("writes the filters into the URL, leaving defaults out and keeping the search and other params", () => {
    const out = withFilters(new URLSearchParams("q=export&compose=1&status=open"), { ...NO_FILTERS, tab: "all", q: { join: "and", of: [is("customer", "a1")] } });
    expect([...out.keys()]).toEqual(["q", "compose", "tab", "f"]);
    expect(out.get("f")).toBe('{"j":"and","c":[["customer","is",["a1"]]]}');
    expect(withFilters(new URLSearchParams("tab=all&sort=revenue"), NO_FILTERS).toString()).toBe("");
  });

  it("stores a saved view as one canonical string, whatever order the URL had", () => {
    const a = viewQuery("?q= csv export &group=owner&tab=all&compose=1&status=bogus");
    expect(a).toBe("tab=all&group=owner&q=csv+export");
    expect(viewQuery("group=owner&q=csv+export&tab=all")).toBe(a);
    expect(viewQuery("tab=yours&sort=newest")).toBe("");
    expect(viewQuery(`q=${"a".repeat(300)}`)).toBe(`q=${"a".repeat(200)}`);
  });
});

describe("inbox row filters", () => {
  it("narrows by status, type, customer, roadmap item and owner", () => {
    const r = row({ status: "planned", type: "bug", accountId: "a1", assigneeId: "me-id", initiativeId: "ini-1" });
    expect(shows(r, "")).toBe(true);
    expect(shows(r, "status=planned&type=bug&account=a1&initiative=ini-1")).toBe(true);
    for (const qs of ["status=shipped", "type=idea", "account=a2", "initiative=__none"]) expect(shows(r, qs), qs).toBe(false);
    expect(shows(row({}), "initiative=__none")).toBe(true);
    expect(shows(row({ mergedAccounts: [{ id: "a2", name: "B" }] }), "account=a2")).toBe(true);
    expect(ownedBy(r, null, "me-id") && ownedBy(r, ASSIGNEE_ME, "me-id") && ownedBy(r, "me-id", "me-id")).toBe(true);
    expect(ownedBy(r, ASSIGNEE_NONE, "me-id") || ownedBy(r, "someone-else", "me-id")).toBe(false);
    expect(ownedBy(row({}), ASSIGNEE_NONE, "me-id")).toBe(true);
  });

  it("narrows by product line, or to requests with none", () => {
    expect(shows(row({ lineId: "l1" }), "line=l1")).toBe(true);
    expect(shows(row({ lineId: "l2" }), "line=l1")).toBe(false);
    expect(shows(row({ lineId: null }), "line=__none")).toBe(true);
    expect(shows(row({ lineId: "l1" }), "line=__none")).toBe(false);
  });

  it("matches the ARR band on the customer's ARR, lower edge in, upper edge out", () => {
    expect(shows(row({ accountArrCents: 50_000_00 }), "arr=50k-250k")).toBe(true);
    expect(shows(row({ accountArrCents: 250_000_00 }), "arr=50k-250k")).toBe(false);
    expect(shows(row({ accountArrCents: 9_000_00 }), "arr=50k-250k")).toBe(false);
    // A role that can't see ARR can't tell who is over the line.
    expect(shows(row({ accountArrCents: 9_000_00 }), "arr=50k-250k", true)).toBe(true);
  });

  it("matches pick-one, pick-several and Not set on customer or request values", () => {
    expect(shows(row({ accountFields: { [SEG]: "SMB" } }), `cf.${SEG}=SMB`)).toBe(true);
    expect(shows(row({ accountFields: { [SEG]: "SMB" } }), `cf.${SEG}=Enterprise`)).toBe(false);
    expect(shows(row({ accountFields: { [SEG]: ["SMB", "EMEA"] } }), `cf.${SEG}=EMEA`)).toBe(true);
    expect(shows(row({}), `cf.${SEG}=${NOT_SET}`)).toBe(true);
    expect(shows(row({ accountFields: { [SEG]: "SMB" } }), `cf.${SEG}=${NOT_SET}`)).toBe(false);
    expect(shows(row({ itemFields: { [TAG]: "Yes" } }), `cf.${TAG}=Yes`)).toBe(true);
    expect(shows(row({ itemFields: { [TAG]: "No" } }), `cf.${TAG}=Yes`)).toBe(false);
    // A field the workspace no longer has filters nothing.
    expect(shows(row({}), "cf.33333333-3333-3333-3333-333333333333=SMB")).toBe(true);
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

describe("whose reply it is", () => {
  it("counts a waiting request as yours when you own it or nobody does", () => {
    const [free, mine, theirs] = [row({}), row({ assigneeId: "me-1" }), row({ assigneeId: "them-1" })];
    expect([free, mine, theirs].map(r => inTab(r, "yours", "me-1"))).toEqual([true, true, false]);
    expect([free, mine, theirs].map(r => inTab(r, "others", "me-1"))).toEqual([false, false, true]);
    const answered = row({ lastReplySide: "vendor", assigneeId: "them-1" });
    expect(inTab(answered, "yours", "me-1") || inTab(answered, "others", "me-1")).toBe(false);
  });

  it("opens the colleague's view when the list is filtered to a colleague", () => {
    expect(shownTab({ ...NO_FILTERS, assignee: "them-1" }, "me-1")).toBe("others");
    for (const assignee of [null, ASSIGNEE_ME, ASSIGNEE_NONE, "me-1"]) expect(shownTab({ ...NO_FILTERS, assignee }, "me-1")).toBe("yours");
    expect(shownTab({ ...NO_FILTERS, tab: "closed", assignee: "them-1" }, "me-1")).toBe("closed");
  });
});
