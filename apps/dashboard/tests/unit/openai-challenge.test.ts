import { afterEach, expect, it, vi } from "vitest";
import { GET } from "@/app/.well-known/openai-apps-challenge/route";

afterEach(() => vi.unstubAllEnvs());

it("answers with exactly the token, as plain text", async () => {
  vi.stubEnv("OPENAI_APPS_CHALLENGE", " tok_123\n");
  const res = GET();
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/plain");
  expect(await res.text()).toBe("tok_123");
});

it("is not found when no token is set", () => {
  vi.stubEnv("OPENAI_APPS_CHALLENGE", "");
  expect(GET().status).toBe(404);
});
