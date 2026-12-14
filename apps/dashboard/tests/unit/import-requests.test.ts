import { describe, it, expect } from "vitest";
import { parseCsv } from "@/lib/csv";
import { readRequestRows, mapStatus } from "@/lib/import/requests";

describe("readRequestRows", () => {
  it("reads a Canny-style export and skips rows without a title or email", () => {
    const csv = [
      "Title,Details,Author Name,Author Email,Company,Status,Requester Count,Board",
      'Dark mode,"Please, at night",Ana Ruiz,ana@acme.com,Acme,in progress,12,Feature Requests',
      "Crash on save,,Bo Li,BO@beta.io,,complete,1,Bugs",
      ",no title,X,x@y.com,,open,0,Ideas",
      "No email,,Y,not-an-email,,open,0,Ideas",
    ].join("\n");
    const { requests, skipped } = readRequestRows(parseCsv(csv));
    expect(skipped).toBe(2);
    expect(requests[0]).toMatchObject({ title: "Dark mode", email: "ana@acme.com", company: "Acme", status: "progress", type: "idea" });
    expect(requests[0]!.body).toBe("Please, at night\n\nImported with 12 votes.");
    expect(requests[1]).toMatchObject({ email: "bo@beta.io", status: "shipped", type: "bug", body: "Imported with 1 vote." });
  });

  it("maps vendor statuses", () => {
    expect(mapStatus("Under Review")).toBe("review");
    expect(mapStatus("planned")).toBe("planned");
    expect(mapStatus("Not planned")).toBe("declined");
    expect(mapStatus("Merged")).toBe("duplicate");
    expect(mapStatus("")).toBe("open");
  });
});
