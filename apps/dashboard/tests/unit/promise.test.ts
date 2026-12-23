import { describe, expect, it } from "vitest";
import { cleanPromise, guessPromise, promiseLabel } from "@/lib/promise";
import { targetText } from "@/lib/roadmap-timeline";

// A Wednesday.
const now = Date.UTC(2026, 11, 23, 12);

describe("the reminder a reply asks for", () => {
  it.each([
    ["6.2.1 goes to beta this week. I'll write here the moment it's live.", "ship"],
    ["We will let you know when it ships.", "ship"],
    ["I’ll get back to you tomorrow.", "2026-12-24"],
    ["We'll follow up on Friday.", "2026-12-25"],
    ["I'll update you by Wednesday.", "2026-12-30"],
    ["I'll let you know in two weeks.", "2027-01-06"],
    ["Thanks, this helps. I'll write here when it moves.", "2026-12-30"],
  ])("%s", (text, on) => expect(guessPromise(text, now)).toBe(on));

  it.each(["Thanks for the detail.", "Let me know if that works.", "This is live now.", "You'll get back to work faster."])(
    "nothing for: %s", (text) => expect(guessPromise(text, now)).toBeNull());

  it("takes only a real day or ship", () => {
    expect(cleanPromise("ship")).toBe("ship");
    expect(cleanPromise("2027-01-06")).toBe("2027-01-06");
    for (const bad of ["2027-02-31", "2027-1-6", "soon", "", null, undefined, 7]) expect(cleanPromise(bad)).toBeNull();
    expect(promiseLabel("2026-12-30", new Date(now))).toBe("30 Dec");
  });
});

describe("a roadmap card's date", () => {
  const at = new Date(now);
  it("says the day, else the quarter, and when it's late", () => {
    expect(targetText("2027-02-14", "2027-Q1", at)).toEqual({ text: "By 14 Feb 2027", late: false });
    expect(targetText("2026-12-23", null, at).late).toBe(false);
    expect(targetText("2026-12-03", "2026-Q4", at)).toEqual({ text: "Late, was 3 Dec", late: true });
    expect(targetText(null, "2027-Q1", at)).toEqual({ text: "Q1 2027", late: false });
    expect(targetText(null, null, at)).toEqual({ text: "No date yet", late: false });
  });
});
