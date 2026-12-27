import { execSync } from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A save that gets no answer keeps the page: the hook turns the rejection into
// a toast, where React's own would show the error page and lose what was typed.

const h = vi.hoisted(() => ({ show: vi.fn(), started: null as unknown, stale: false }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useContext: () => ({ show: h.show }),
  useCallback: (fn: unknown) => fn,
  useTransition: () => [false, (fn: () => unknown) => { h.started = fn(); }],
}));
vi.mock("next/navigation", () => ({
  unstable_isUnrecognizedActionError: () => h.stale,
  unstable_rethrow: (e: Error) => { if (e.message === "NEXT_REDIRECT") throw e; },
}));

import { attempt, failureCode, useTransition } from "@/lib/use-save";

beforeEach(() => { h.show.mockClear(); h.stale = false; vi.spyOn(console, "error").mockImplementation(() => {}); });
const run = async (work: () => unknown) => { useTransition()[1](work); await h.started; };

describe("useTransition", () => {
  it("shows a toast when the save gets no answer", async () => {
    await run(async () => { throw new TypeError("Failed to fetch"); });
    expect(h.show).toHaveBeenCalledWith({ message: "Crumb didn't answer, so check your connection and try again.", tone: "error" });
  });

  it("offers a reload when a release replaced the page's code", async () => {
    h.stale = true;
    await run(async () => { throw new Error("Server Action was not found"); });
    expect(h.show.mock.calls[0]![0]).toMatchObject({ message: expect.stringContaining("new version"), action: { label: "Reload" } });
  });

  it("lets a redirect through, and leaves work that lands alone", async () => {
    useTransition()[1](async () => { throw new Error("NEXT_REDIRECT"); });
    await expect(h.started).rejects.toThrow("NEXT_REDIRECT");
    await run(async () => {});
    await run(() => "not async");
    expect(h.show).not.toHaveBeenCalled();
  });
});

describe("attempt", () => {
  it("gives the answer, or a refusal with a sentence to show", async () => {
    expect(await attempt(Promise.resolve({ ok: true as const }))).toEqual({ ok: true });
    expect(await attempt(Promise.reject(new Error("digest")))).toEqual({ ok: false, error: "Something went wrong. Please try again." });
    expect(failureCode(new TypeError("Load failed"))).toBe("network"); // Safari's words
  });
});

it("the app's pages use it, not React's", () => {
  // usePublicForm catches its own, in the reader's language. error.tsx saves nothing.
  const uses = execSync(`grep -rlE "import [^;]*useTransition[^;]*from .react." app components ee --include=*.tsx --include=*.ts || true`, { cwd: new URL("../..", import.meta.url).pathname }).toString().trim().split("\n");
  expect(uses.sort()).toEqual(["app/(app)/error.tsx", "app/[slug]/usePublicForm.ts"]);
});
