import { describe, expect, it } from "vitest";
import { pushError, recentErrors, scrubMessage } from "../../../widget/src/errors";
import { submissionContextSchema } from "@/lib/validation";

// Recent page errors on bug reports (growth plan #42): scrubbed in the widget,
// capped there and again on the server.
describe("widget recent errors", () => {
  it("scrubs emails, long numbers, bearer tokens and secret pairs", () => {
    const m = scrubMessage("TypeError for ana@acme.com card 4111111111111111 Bearer abc.def /x?token=s3cret&page=2");
    expect(m).toBe("TypeError for [email] card [number] Bearer [redacted] /x?token=[redacted]&page=2");
    expect(scrubMessage("x".repeat(500))).toHaveLength(300);
  });

  it("keeps the last ten", () => {
    for (let i = 0; i < 12; i++) pushError("console", `e${i}`);
    const r = recentErrors();
    expect(r).toHaveLength(10);
    expect(r[0]!.msg).toBe("e2");
  });

  it("server keeps valid entries and drops junk", () => {
    const c = submissionContextSchema.parse({
      page_url: "https://app.example.com/a",
      errors: [{ t: "2026-12-14T00:00:00Z", kind: "network", msg: "GET /api → 500" }, { kind: "nope", msg: "" }, 7,
        ...Array.from({ length: 12 }, (_, i) => ({ t: "", kind: "error", msg: `m${i}` }))],
    });
    expect(c?.errors).toHaveLength(10);
    expect(c?.errors?.[9]?.msg).toBe("m11");
    expect(submissionContextSchema.parse({ page_url: "https://a.example/", errors: "x" })?.errors).toBeUndefined();
  });

  it("keeps an empty list: the page had no errors", () => {
    expect(submissionContextSchema.parse({ page_url: "https://a.example/", errors: [] })?.errors).toEqual([]);
    expect(submissionContextSchema.parse({ page_url: "https://a.example/", errors: [7] })?.errors).toBeUndefined();
  });
});
