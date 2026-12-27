import { expect, it } from "vitest";
import { cut, firstLetter } from "@/lib/cut";
import { formatDateTime } from "@/lib/timefmt";

it("never cuts an emoji in half", () => {
  expect(cut("ab🍪", 3)).toBe("ab");
  expect(cut("ab🍪", 4)).toBe("ab🍪");
  expect(cut("abc", 2)).toBe("ab");
});

it("takes a whole emoji for an avatar", () => {
  expect([firstLetter("🍪 Bakery"), firstLetter("initech"), firstLetter(" ")]).toEqual(["🍪", "I", "?"]);
});

it("reads a date and time in UTC when asked", () => {
  expect(formatDateTime("2026-10-07T23:30:00Z", { utc: true, now: new Date("2026-12-01") })).toMatch(/^7 Oct, 11:30\sPM$/);
});
