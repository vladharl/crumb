import { describe, expect, it } from "vitest";
import { parseTicketRef } from "@/lib/ticket-ref";

const both = { linear: true, jira: true };

describe("parseTicketRef (link an existing ticket)", () => {
  it("reads Linear, Jira and GitHub URLs", () => {
    expect(parseTicketRef("https://linear.app/acme/issue/ENG-42/export-times-out", both)).toEqual({ provider: "linear", key: "ENG-42" });
    expect(parseTicketRef("https://acme.atlassian.net/browse/PROJ-7", both)).toEqual({ provider: "jira", key: "PROJ-7", site: "https://acme.atlassian.net" });
    expect(parseTicketRef("https://acme.atlassian.net/jira/software/projects/PROJ/boards/1?selectedIssue=PROJ-9", both))
      .toEqual({ provider: "jira", key: "PROJ-9", site: "https://acme.atlassian.net" });
    expect(parseTicketRef("https://github.com/acme/api/issues/12", both)).toEqual({ provider: "github", repo: "acme/api", number: 12 });
  });

  it("takes a bare key only when one of Linear and Jira is connected", () => {
    expect(parseTicketRef("eng-42", { linear: true, jira: false })).toEqual({ provider: "linear", key: "ENG-42" });
    expect(parseTicketRef("PROJ-7", { linear: false, jira: true })).toEqual({ provider: "jira", key: "PROJ-7", site: null });
    expect(parseTicketRef("ENG-42", both)).toBeNull();
  });

  it("refuses anything else", () => {
    expect(parseTicketRef("", both)).toBeNull();
    expect(parseTicketRef("http://linear.app/acme/issue/ENG-1", both)).toBeNull();
    expect(parseTicketRef("https://example.com/whatever", both)).toBeNull();
  });
});
