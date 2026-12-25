import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";

// Claude's side of connecting to Crumb, with a person approving in the browser:
// 401 -> sign-in address -> register -> consent -> token -> tools.

const VERIFIER = "e2e-verifier-".padEnd(50, "v");
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

test("a person connects Claude by signing in", async ({ page, request }) => {
  const refused = await request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  expect(refused.status()).toBe(401);
  expect(refused.headers()["www-authenticate"]).toContain("/.well-known/oauth-protected-resource");
  // Both forms of the address answer.
  for (const p of ["", "/api/mcp"]) {
    expect((await (await request.get(`/.well-known/oauth-protected-resource${p}`)).json()).scopes_supported).toEqual(["read", "write"]);
  }

  const reg = await request.post("/oauth/register", { data: { client_name: "Claude", redirect_uris: [CALLBACK] } });
  expect(reg.status()).toBe(201);
  const { client_id } = await reg.json();

  // Stand in for claude.ai and keep the code it is sent.
  let landed = "";
  await page.route("https://claude.ai/**", r => { landed = r.request().url(); return r.fulfill({ body: "ok" }); });
  const q = new URLSearchParams({ client_id, redirect_uri: CALLBACK, response_type: "code", scope: "read write admin", state: "s1", code_challenge: CHALLENGE, code_challenge_method: "S256" });
  await page.goto(`/oauth/authorize?${q}`);
  await expect(page.getByRole("heading", { name: /Connect “Claude” to/ })).toBeVisible();
  await expect(page.getByText("You will go back to claude.ai.")).toBeVisible();
  await expect(page.getByText("Read the security log")).toHaveCount(0);
  await expect(page.getByText("Change settings, connections, team and privacy")).toBeVisible();
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => landed).toContain("code=");
  const back = new URL(landed);
  expect(back.searchParams.get("state")).toBe("s1");

  const tok = await request.post("/oauth/token", { form: { grant_type: "authorization_code", client_id, code: back.searchParams.get("code")!, redirect_uri: CALLBACK, code_verifier: VERIFIER } });
  expect(tok.status()).toBe(200);
  const { access_token, scope } = await tok.json();
  expect(scope).toBe("read write settings");
  const list = await request.post("/api/mcp", { headers: { authorization: `Bearer ${access_token}` }, data: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  expect((await list.json()).result.tools[0].annotations.title).toBeTruthy();

  // Settings lists the connection, and disconnecting stops the token.
  await page.goto("/settings/api-keys");
  await expect(page.getByText("Claude", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Disconnect" }).first().click();
  await expect.poll(async () => (await request.post("/api/mcp", { headers: { authorization: `Bearer ${access_token}` }, data: { jsonrpc: "2.0", id: 1, method: "ping" } })).status()).toBe(401);
});

test("a shared app must use PKCE", async ({ page }) => {
  const { client_id } = await (await page.request.post("/oauth/register", { data: { redirect_uris: [CALLBACK] } })).json();
  const res = await page.request.get(`/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri: CALLBACK, response_type: "code" })}`, { maxRedirects: 0 });
  expect(res.headers()["location"]).toMatch(/^https:\/\/claude\.ai\/.*error=invalid_request/);
});
