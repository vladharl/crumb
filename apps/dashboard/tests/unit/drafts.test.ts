import { beforeEach, expect, it, vi } from "vitest";
import { dropDrafts, keepDraft, readDraft } from "@/lib/drafts";

class Store { [k: string]: unknown; }
beforeEach(() => {
  const s = new Store();
  Object.defineProperties(s, {
    getItem: { value: (k: string) => (s[k] as string) ?? null },
    setItem: { value: (k: string, v: string) => { s[k] = v; } },
    removeItem: { value: (k: string) => { delete s[k]; } },
  });
  vi.stubGlobal("sessionStorage", s);
});

it("keeps an unsent reply per member and request, with who it was for", () => {
  keepDraft("lina", "FB-1", { text: "Internal: they churn", mode: "note" });
  expect(readDraft("lina", "FB-1")).toEqual({ text: "Internal: they churn", mode: "note" });
  expect(readDraft("sam", "FB-1")).toBeNull();
  expect(readDraft("lina", "FB-2")).toBeNull();
});

it("forgets it once sent, and all of them on sign-out", () => {
  keepDraft("lina", "FB-1", { text: "a", mode: "reply" });
  keepDraft("lina", "FB-1", { text: "", mode: "reply" });
  expect(readDraft("lina", "FB-1")).toBeNull();
  keepDraft("lina", "FB-2", { text: "b", mode: "reply" });
  sessionStorage.setItem("other", "stays");
  dropDrafts();
  expect(readDraft("lina", "FB-2")).toBeNull();
  expect(sessionStorage.getItem("other")).toBe("stays");
});

it("does without storage", () => {
  vi.stubGlobal("sessionStorage", undefined);
  keepDraft("lina", "FB-1", { text: "a", mode: "reply" });
  expect(readDraft("lina", "FB-1")).toBeNull();
});
